// Drawing workspace. Pixels come from the engine's deterministic rasterizer; Canvas2D is used
// only for transient previews (the stroke being drawn, shape rubber bands, grid, overlays).
import { applyOp, compositeOver, createRaster, renderLayer, type AnatomyDebug, type DrawOp, type Point, type RasterImage, type RGBA } from '../engine';
import { History, rgbaToHex, type LabState } from './state';
import { PART_COLORS } from './partColors';
import { drawDepthOverlay } from './depthOverlay';
import { drawReferenceOverlay } from './referenceOverlay';
import { correctionRegionAt, setCorrectionPivot } from './corrections';

let opSeq = 0;
const newId = () => `op-${Date.now().toString(36)}-${(opSeq++).toString(36)}`;

export class Editor {
  readonly root: HTMLElement;
  private display: HTMLCanvasElement;
  private overlay: HTMLCanvasElement;
  private dctx: CanvasRenderingContext2D;
  private octx: CanvasRenderingContext2D;
  private zoom = 1;
  private layerCache = new Map<string, RasterImage>();
  private composite: RasterImage | null = null;
  private drag: { start: Point; points: Point[]; shift: boolean } | null = null;
  private polygon: Point[] = [];
  private hover: Point | null = null;

  constructor(private state: LabState, private history: History, host: HTMLElement, private settingsChanged: () => void) {
    this.root = host;
    host.innerHTML = '';
    const stack = document.createElement('div');
    stack.className = 'canvas-stack';
    this.display = document.createElement('canvas');
    this.overlay = document.createElement('canvas');
    this.display.dataset.testid = 'draw-canvas';
    this.overlay.dataset.testid = 'draw-overlay';
    stack.append(this.display, this.overlay);
    host.append(stack);
    this.dctx = this.display.getContext('2d')!;
    this.octx = this.overlay.getContext('2d')!;
    this.resizeToDoc();
    this.bindPointer();
    const ro = new ResizeObserver(() => this.fit());
    ro.observe(host);
    state.on('overlays', () => this.drawOverlay());
    state.on('result', () => this.drawOverlay());
    state.on('editor', () => this.drawOverlay());
    state.on('corrections', () => this.drawOverlay());
  }

  /** Call after the document object is replaced (load, undo, gallery). */
  reset(): void {
    this.layerCache.clear();
    this.polygon = [];
    this.drag = null;
    this.resizeToDoc();
    this.recomposite();
  }

  private resizeToDoc(): void {
    const { width, height } = this.state.doc;
    for (const c of [this.display, this.overlay]) { c.width = width; c.height = height; }
    this.fit();
  }

  private fit(): void {
    const host = this.root;
    const pad = 8;
    const aw = host.clientWidth - pad * 2, ah = host.clientHeight - pad * 2;
    if (aw <= 0 || ah <= 0) return;
    const { width, height } = this.state.doc;
    const s = Math.min(aw / width, ah / height);
    const stack = this.display.parentElement as HTMLElement;
    stack.style.width = `${Math.floor(width * s)}px`;
    stack.style.height = `${Math.floor(height * s)}px`;
    if (this.zoom !== s) {
      this.zoom = s;
      if (this.state.overlays.depthOrder || this.state.overlays.anatomy) this.drawOverlay();
    }
  }

  private layerRaster(id: string): RasterImage {
    let r = this.layerCache.get(id);
    if (!r) {
      const layer = this.state.doc.layers.find((l) => l.id === id)!;
      r = renderLayer(layer, this.state.doc.width, this.state.doc.height, this.state.assets);
      this.layerCache.set(id, r);
    }
    return r;
  }

  /** Re-composites visible layers from caches and shows them. */
  recomposite(): void {
    const { doc } = this.state;
    const out = createRaster(doc.width, doc.height);
    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      compositeOver(out, this.layerRaster(layer.id), layer.opacity);
    }
    this.composite = out;
    this.dctx.putImageData(new ImageData(new Uint8ClampedArray(out.data), out.width, out.height), 0, 0);
    this.display.style.background = rgbaToHex(doc.paper);
    this.drawOverlay();
  }

  /** The currently displayed pixels (identical to renderDocument(doc)). */
  get pixels(): RasterImage | null { return this.composite; }

  /** Adds ops to the active layer as one undoable step. */
  commit(ops: DrawOp[]): void {
    if (!ops.length) return;
    const layer = this.state.activeLayer();
    if (!layer) return;
    this.history.push(this.state.doc);
    // replace the layer object so history snapshots stay immutable
    const idx = this.state.doc.layers.indexOf(layer);
    const next = { ...layer, ops: [...layer.ops, ...ops] };
    this.state.doc = { ...this.state.doc, layers: this.state.doc.layers.map((l, i) => (i === idx ? next : l)) };
    const cache = this.layerRaster(layer.id);
    for (const op of ops) applyOp(cache, op, this.state.assets);
    this.recomposite();
    this.state.emit('doc');
  }

  invalidateLayer(id?: string): void {
    if (id) this.layerCache.delete(id); else this.layerCache.clear();
  }

  // ─── Input ───────────────────────────────────────────────────────────────

  private toDoc(e: PointerEvent | MouseEvent): Point {
    const r = this.overlay.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * this.state.doc.width,
      y: ((e.clientY - r.top) / r.height) * this.state.doc.height,
    };
  }

  private snap(p: Point): Point {
    const ed = this.state.editor;
    if (!ed.snap) return p;
    const g = ed.gridSize;
    return { x: Math.round(p.x / g) * g, y: Math.round(p.y / g) * g };
  }

  private mirror(op: DrawOp): DrawOp {
    const W = this.state.doc.width;
    const mp = (p: Point): Point => ({ x: W - p.x, y: p.y });
    const id = newId();
    switch (op.kind) {
      case 'stroke': case 'erase': return { ...op, id, points: op.points.map(mp) };
      case 'line': return { ...op, id, a: mp(op.a), b: mp(op.b) };
      case 'rect': return { ...op, id, x: W - op.x - op.w, rotation: -op.rotation };
      case 'ellipse': return { ...op, id, cx: W - op.cx, rotation: -op.rotation };
      case 'polygon': return { ...op, id, points: op.points.map(mp) };
      case 'fill': return { ...op, id, x: W - op.x };
      case 'image': return op;
    }
  }

  private withSymmetry(ops: DrawOp[]): DrawOp[] {
    if (!this.state.editor.symmetry) return ops;
    return [...ops, ...ops.filter((o) => o.kind !== 'image').map((o) => this.mirror(o))];
  }

  private pickCorrectionPoint(p: Point): boolean {
    const st = this.state.anatomyStagesForDrawing;
    const { at, pickingPivot } = this.state.correctionSelection;
    if (pickingPivot && at && st?.anatomy) {
      setCorrectionPivot(this.state, [...at], [p.x, p.y], this.settingsChanged);
      return true;
    }
    if ((this.state.overlays.anatomy || this.state.overlays.depthOrder) && correctionRegionAt(st, [p.x, p.y])) {
      this.state.selectCorrectionRegion([p.x, p.y]);
      return true;
    }
    return false;
  }

  private bindPointer(): void {
    const el = this.overlay;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const p = this.toDoc(e);
      if (this.pickCorrectionPoint(p)) return;
      el.setPointerCapture(e.pointerId);
      const tool = this.state.editor.tool;
      if (tool === 'fill') {
        const ed = this.state.editor;
        this.commit(this.withSymmetry([{ id: newId(), kind: 'fill', x: p.x, y: p.y, color: [...ed.color] as RGBA, tolerance: ed.fillTolerance }]));
        return;
      }
      if (tool === 'polygon') {
        const sp = this.snap(p);
        if (this.polygon.length >= 3 && Math.hypot(sp.x - this.polygon[0].x, sp.y - this.polygon[0].y) < 12) { this.finishPolygon(); return; }
        this.polygon.push(sp);
        this.drawOverlay();
        return;
      }
      const start = tool === 'brush' || tool === 'eraser' ? p : this.snap(p);
      this.drag = { start, points: [start], shift: e.shiftKey };
    });
    el.addEventListener('pointermove', (e) => {
      const p = this.toDoc(e);
      this.hover = p;
      if (this.drag) {
        const tool = this.state.editor.tool;
        this.drag.shift = e.shiftKey;
        if (tool === 'brush' || tool === 'eraser') {
          const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
          for (const ce of events.length ? events : [e]) {
            const q = this.toDoc(ce);
            const last = this.drag.points[this.drag.points.length - 1];
            if (Math.hypot(q.x - last.x, q.y - last.y) >= 0.75) this.drag.points.push(q);
          }
        } else {
          this.drag.points = [this.drag.start, this.snap(p)];
        }
      }
      this.drawOverlay();
    });
    el.addEventListener('pointerup', () => this.endDrag());
    el.addEventListener('pointercancel', () => { this.drag = null; this.drawOverlay(); });
    el.addEventListener('pointerleave', () => { this.hover = null; if (!this.drag) this.drawOverlay(); });
    el.addEventListener('dblclick', () => { if (this.state.editor.tool === 'polygon') this.finishPolygon(); });
  }

  /** Enter closes a polygon, Escape cancels it. Returns true if handled. */
  handleKey(e: KeyboardEvent): boolean {
    const { at, pickingPivot } = this.state.correctionSelection;
    if (e.key === 'Escape' && pickingPivot) { this.state.selectCorrectionRegion(at); return true; }
    if (this.state.editor.tool !== 'polygon' || !this.polygon.length) return false;
    if (e.key === 'Enter') { this.finishPolygon(); return true; }
    if (e.key === 'Escape') { this.polygon = []; this.drawOverlay(); return true; }
    return false;
  }

  cancelInProgress(): void { this.polygon = []; this.drag = null; this.drawOverlay(); }

  private finishPolygon(): void {
    // a double-click adds a duplicate final point; drop near-duplicates
    const pts = this.polygon.filter((p, i, a) => i === 0 || Math.hypot(p.x - a[i - 1].x, p.y - a[i - 1].y) > 0.5);
    this.polygon = [];
    if (pts.length >= 3) this.commit(this.withSymmetry([this.shapeOp('polygon', pts)]));
    this.drawOverlay();
  }

  private shapeOp(kind: 'rect' | 'ellipse' | 'polygon', pts: Point[], shift = false): DrawOp {
    const ed = this.state.editor;
    const fill = ed.shapeFilled ? ([...ed.color] as RGBA) : null;
    const stroke = ed.shapeFilled ? null : ([...ed.color] as RGBA);
    const strokeWidth = ed.shapeFilled ? 0 : ed.width;
    if (kind === 'polygon') return { id: newId(), kind, points: pts, fill, stroke, strokeWidth };
    const [a, b0] = pts;
    let b = b0;
    if (shift) {
      const s = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      b = { x: a.x + Math.sign(b.x - a.x || 1) * s, y: a.y + Math.sign(b.y - a.y || 1) * s };
    }
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    if (kind === 'rect') return { id: newId(), kind, x, y, w, h, rotation: 0, fill, stroke, strokeWidth };
    return { id: newId(), kind, cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2, rotation: 0, fill, stroke, strokeWidth };
  }

  private endDrag(): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const ed = this.state.editor;
    const color = [...ed.color] as RGBA;
    let op: DrawOp | null = null;
    switch (ed.tool) {
      case 'brush': op = { id: newId(), kind: 'stroke', points: d.points, width: ed.width, color }; break;
      case 'eraser': op = { id: newId(), kind: 'erase', points: d.points, width: ed.width }; break;
      case 'line': if (d.points.length > 1) op = { id: newId(), kind: 'line', a: d.points[0], b: d.points[1], width: ed.width, color }; break;
      case 'rect': case 'ellipse': {
        if (d.points.length < 2) break;
        const o = this.shapeOp(ed.tool, d.points, d.shift);
        if ((o.kind === 'rect' && o.w >= 1 && o.h >= 1) || (o.kind === 'ellipse' && o.rx >= 0.5 && o.ry >= 0.5)) op = o;
        break;
      }
    }
    if (op) this.commit(this.withSymmetry([op]));
    else this.drawOverlay();
  }

  // ─── Overlay ─────────────────────────────────────────────────────────────

  drawOverlay(): void {
    const c = this.octx;
    const { width: W, height: H } = this.state.doc;
    const ed = this.state.editor;
    c.clearRect(0, 0, W, H);
    if (ed.grid || ed.snap) {
      c.strokeStyle = 'rgba(80,120,200,0.18)';
      c.lineWidth = 1;
      c.beginPath();
      for (let x = ed.gridSize; x < W; x += ed.gridSize) { c.moveTo(x + 0.5, 0); c.lineTo(x + 0.5, H); }
      for (let y = ed.gridSize; y < H; y += ed.gridSize) { c.moveTo(0, y + 0.5); c.lineTo(W, y + 0.5); }
      c.stroke();
    }
    if (ed.symmetry) {
      c.strokeStyle = 'rgba(220,60,120,0.6)';
      c.setLineDash([8, 6]);
      c.beginPath(); c.moveTo(W / 2, 0); c.lineTo(W / 2, H); c.stroke();
      c.setLineDash([]);
    }
    this.drawDebug(c);
    const css = `rgba(${ed.color[0]},${ed.color[1]},${ed.color[2]},${ed.color[3] / 255})`;
    c.lineCap = 'round'; c.lineJoin = 'round';
    const mirrorToo = (fn: () => void) => {
      fn();
      if (ed.symmetry) { c.save(); c.translate(W, 0); c.scale(-1, 1); fn(); c.restore(); }
    };
    if (this.drag) {
      const d = this.drag;
      mirrorToo(() => {
        if (ed.tool === 'brush' || ed.tool === 'eraser') {
          c.strokeStyle = ed.tool === 'eraser' ? 'rgba(255,80,120,0.55)' : css;
          c.fillStyle = c.strokeStyle;
          c.lineWidth = ed.width;
          if (d.points.length === 1) { c.beginPath(); c.arc(d.points[0].x, d.points[0].y, ed.width / 2, 0, Math.PI * 2); c.fill(); }
          else { c.beginPath(); d.points.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.stroke(); }
        } else if (d.points.length > 1) {
          this.previewShape(c, d.points, d.shift, css);
        }
      });
    }
    if (this.polygon.length) {
      mirrorToo(() => {
        c.strokeStyle = css; c.lineWidth = 2;
        c.beginPath();
        this.polygon.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
        if (this.hover) { const h = this.snap(this.hover); c.lineTo(h.x, h.y); }
        c.stroke();
        c.fillStyle = '#fff'; c.strokeStyle = '#333'; c.lineWidth = 1.5;
        for (const p of this.polygon) { c.beginPath(); c.arc(p.x, p.y, 4, 0, Math.PI * 2); c.fill(); c.stroke(); }
      });
    }
    const pick = this.state.correctionSelection.pickingPivot;
    const selecting = this.hover && (this.state.overlays.anatomy || this.state.overlays.depthOrder) &&
      correctionRegionAt(this.state.anatomyStagesForDrawing, [this.hover.x, this.hover.y]);
    this.overlay.style.cursor = selecting && !pick ? 'pointer' : '';
    if (this.hover && !this.drag && !pick && !selecting && (ed.tool === 'brush' || ed.tool === 'eraser')) {
      c.strokeStyle = 'rgba(0,0,0,0.45)'; c.lineWidth = 1;
      c.beginPath(); c.arc(this.hover.x, this.hover.y, ed.width / 2, 0, Math.PI * 2); c.stroke();
    }
  }

  private previewShape(c: CanvasRenderingContext2D, pts: Point[], shift: boolean, css: string): void {
    const ed = this.state.editor;
    if (ed.tool === 'line') {
      c.strokeStyle = css; c.lineWidth = ed.width;
      c.beginPath(); c.moveTo(pts[0].x, pts[0].y); c.lineTo(pts[1].x, pts[1].y); c.stroke();
      return;
    }
    const op = this.shapeOp(ed.tool as 'rect' | 'ellipse', pts, shift);
    c.beginPath();
    if (op.kind === 'rect') c.rect(op.x, op.y, op.w, op.h);
    else if (op.kind === 'ellipse') c.ellipse(op.cx, op.cy, Math.max(0.1, op.rx), Math.max(0.1, op.ry), 0, 0, Math.PI * 2);
    if (ed.shapeFilled) { c.fillStyle = css; c.fill(); } else { c.strokeStyle = css; c.lineWidth = ed.width; c.stroke(); }
  }

  /** Paints a class grid (one class per cell) at `scale` document px per cell, offset by (x, y) cells. */
  private paintGrid(c: CanvasRenderingContext2D, grid: { width: number; height: number; data: Uint8Array }, colors: Record<number, [number, number, number, number]>, scale: number, x = 0, y = 0): void {
    const img = new ImageData(grid.width, grid.height);
    for (let i = 0; i < grid.data.length; i++) {
      const col = colors[grid.data[i]];
      if (!col) continue;
      const p = i * 4;
      img.data[p] = col[0]; img.data[p + 1] = col[1]; img.data[p + 2] = col[2]; img.data[p + 3] = col[3];
    }
    const tmp = document.createElement('canvas');
    tmp.width = grid.width; tmp.height = grid.height;
    tmp.getContext('2d')!.putImageData(img, 0, 0);
    c.imageSmoothingEnabled = false;
    c.drawImage(tmp, x * scale, y * scale, grid.width * scale, grid.height * scale);
  }

  /** Draw the anatomy diagnostics stored as pixel grids. */
  private drawAnatomyMaps(c: CanvasRenderingContext2D, an: AnatomyDebug, maskScale: number): void {
    const ov = this.state.overlays;
    if (ov.zones) for (const v of an.volumes ?? []) {
      if (v.zones) this.paintGrid(c, v.zones, { 2: [40, 110, 255, 150], 3: [255, 140, 0, 150], 4: [150, 60, 220, 150] }, v.zones.scale, v.zones.x, v.zones.y);
    }
    if (ov.missing && an.missing) this.paintGrid(c, an.missing, { 1: [230, 0, 200, 190] }, maskScale);
    // The ink map is on the texture grid: the result texture spans the document.
    if (ov.inkClasses && an.ink) this.paintGrid(c, an.ink, { 1: [230, 20, 20, 235], 2: [255, 120, 120, 170], 3: [0, 190, 60, 235], 4: [255, 215, 0, 235] }, this.state.doc.width / an.ink.width);
    if (ov.silhouette && an.silhouette) this.paintGrid(c, an.silhouette, { 1: [235, 30, 45, 215], 2: [20, 100, 255, 215] }, maskScale);
  }

  private drawDebug(c: CanvasRenderingContext2D): void {
    const st = this.state.result?.diagnostics.stages;
    const ov = this.state.overlays;
    if (!st) return;
    if (ov.mask) {
      const m = st.repairedMask, raw = st.rawMask;
      const img = new ImageData(m.width, m.height);
      for (let i = 0; i < m.data.length; i++) {
        const p = i * 4;
        if (m.data[i] && !raw.data[i]) { img.data[p] = 0; img.data[p + 1] = 200; img.data[p + 2] = 90; img.data[p + 3] = 170; }      // added by repair
        else if (!m.data[i] && raw.data[i]) { img.data[p] = 230; img.data[p + 1] = 40; img.data[p + 2] = 40; img.data[p + 3] = 170; } // removed by repair
        else if (m.data[i]) { img.data[p] = 60; img.data[p + 1] = 110; img.data[p + 2] = 255; img.data[p + 3] = 70; }
      }
      const tmp = document.createElement('canvas');
      tmp.width = m.width; tmp.height = m.height;
      tmp.getContext('2d')!.putImageData(img, 0, 0);
      c.imageSmoothingEnabled = false;
      c.drawImage(tmp, 0, 0, m.width * st.maskScale, m.height * st.maskScale);
    }
    const ring = (pts: Float32Array) => {
      c.beginPath();
      for (let i = 0; i < pts.length; i += 2) (i ? c.lineTo(pts[i], pts[i + 1]) : c.moveTo(pts[i], pts[i + 1]));
      c.closePath();
    };
    if (ov.triangulation) {
      c.strokeStyle = 'rgba(120,60,200,0.55)'; c.lineWidth = 0.8;
      for (const t of st.capTriangulations) {
        c.beginPath();
        for (let i = 0; i < t.indices.length; i += 3) {
          const a = t.indices[i] * 2, b = t.indices[i + 1] * 2, d = t.indices[i + 2] * 2;
          c.moveTo(t.positions[a], t.positions[a + 1]); c.lineTo(t.positions[b], t.positions[b + 1]);
          c.lineTo(t.positions[d], t.positions[d + 1]); c.closePath();
        }
        c.stroke();
      }
    }
    if (ov.rawContours) {
      c.lineWidth = 1;
      for (const k of st.rawContours) { c.strokeStyle = k.isHole ? 'rgba(255,140,0,0.9)' : 'rgba(230,30,30,0.9)'; ring(k.points); c.stroke(); }
    }
    const an = st.anatomy;
    if (ov.anatomy && an) {
      // Same colours as the 3D "Parts" view: region i takes the colour of its part's index.
      const partIndex = new Map((this.state.result?.anatomy?.parts ?? []).map((p, i) => [p.id, i]));
      const L = an.labels, img = new ImageData(L.width, L.height);
      const rgb = an.regions.map((g) => {
        const i = g.partId ? partIndex.get(g.partId) : undefined;
        const hex = i === undefined ? 0x9e9e9e : PART_COLORS[i % PART_COLORS.length];
        return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
      });
      for (let i = 0; i < L.data.length; i++) {
        const k = L.data[i];
        if (!k) continue;
        const [r, g, b] = rgb[k - 1], p = i * 4;
        img.data[p] = r; img.data[p + 1] = g; img.data[p + 2] = b; img.data[p + 3] = 150;
      }
      const tmp = document.createElement('canvas');
      tmp.width = L.width; tmp.height = L.height;
      tmp.getContext('2d')!.putImageData(img, 0, 0);
      c.imageSmoothingEnabled = false;
      c.drawImage(tmp, 0, 0, L.width * st.maskScale, L.height * st.maskScale);
      c.strokeStyle = '#ffffff'; c.lineWidth = 1.5;
      for (const d of an.decorations) c.strokeRect(d.box[0], d.box[1], d.box[2], d.box[3]);
      c.font = '12px system-ui, sans-serif';
      for (const g of an.regions) {
        if (!g.partId || g.outline.length < 2) continue;
        let x = 0, y = 0;
        for (let i = 0; i < g.outline.length; i += 2) { x += g.outline[i]; y += g.outline[i + 1]; }
        x /= g.outline.length / 2; y /= g.outline.length / 2;
        c.fillStyle = 'rgba(0,0,0,0.65)'; c.fillText(g.partId, x - c.measureText(g.partId).width / 2, y);
      }
    }
    if (ov.volumes && an) {
      // Each part's volume outline: drawn segments solid in the part colour, inferred (hidden) contour
      // segments dashed in magenta; each joint's pivot with its blend (flare collar) radius.
      const partIndex = new Map((this.state.result?.anatomy?.parts ?? []).map((p, i) => [p.id, i]));
      const css = (id: string) => `#${(PART_COLORS[(partIndex.get(id) ?? 0) % PART_COLORS.length]).toString(16).padStart(6, '0')}`;
      for (const v of an.volumes ?? []) {
        const n = v.ring.length / 2;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n, hidden = v.inferred[i] === 1 && v.inferred[j] === 1;
          c.beginPath(); c.moveTo(v.ring[2 * i], v.ring[2 * i + 1]); c.lineTo(v.ring[2 * j], v.ring[2 * j + 1]);
          c.setLineDash(hidden ? [5, 4] : []);
          c.strokeStyle = hidden ? '#e0008a' : css(v.partId); c.lineWidth = hidden ? 2.5 : 1.5;
          c.stroke();
        }
      }
      c.setLineDash([]);
      for (const jn of an.joints ?? []) {
        c.beginPath(); c.arc(jn.pivot[0], jn.pivot[1], Math.max(1, jn.blendRadiusPx), 0, Math.PI * 2);
        c.fillStyle = 'rgba(255,196,0,0.25)'; c.fill();
        c.strokeStyle = '#c79100'; c.lineWidth = 1; c.stroke();
        c.fillStyle = '#ff6d00'; c.fillRect(jn.pivot[0] - 2.5, jn.pivot[1] - 2.5, 5, 5);
      }
    }
    if (an && (ov.inkClasses || ov.zones || ov.missing || ov.silhouette)) this.drawAnatomyMaps(c, an, st.maskScale);
    if (ov.attachment && an) {
      // Head attachment: where head and body continue into each other (each one's hidden completion
      // behind the other), the pivot, the fillet radius, and the forward (depth) offset as text.
      for (const a of an.attachments ?? []) {
        for (const v of an.volumes ?? []) if ((v.partId === a.partId || v.partId === a.parentId) && v.zones)
          this.paintGrid(c, v.zones, { 2: [0, 160, 176, 150] }, v.zones.scale, v.zones.x, v.zones.y);
        if (a.filletRadiusPx > 0) {
          c.beginPath(); c.arc(a.pivot[0], a.pivot[1], a.filletRadiusPx, 0, Math.PI * 2);
          c.strokeStyle = '#9640dc'; c.lineWidth = 1.5; c.setLineDash([4, 3]); c.stroke(); c.setLineDash([]);
        }
        c.fillStyle = '#ff6d00'; c.fillRect(a.pivot[0] - 3, a.pivot[1] - 3, 6, 6);
        const view = this.state.result?.anatomy?.view;
        const label = view === 'front' || a.forwardM !== 0
          ? `${a.treatment}, ${(Math.abs(a.forwardM) * 1000).toFixed(0)} mm ${a.forwardM < 0 ? 'away from' : 'towards'} viewer${view === 'front' ? '' : ' (three-quarter view)'}`
          : `${a.treatment}, no depth offset (side view)`;
        c.font = '12px system-ui, sans-serif';
        const w = c.measureText(label).width;
        c.fillStyle = 'rgba(255,255,255,0.85)'; c.fillRect(a.pivot[0] + 6, a.pivot[1] - 16, w + 6, 16);
        c.fillStyle = '#00363d'; c.fillText(label, a.pivot[0] + 9, a.pivot[1] - 4);
      }
    }
    if (ov.simplified) {
      c.lineWidth = 2;
      for (const k of st.simplifiedContours) {
        c.strokeStyle = k.isHole ? '#1e90ff' : '#00a86b';
        ring(k.points); c.stroke();
        c.fillStyle = c.strokeStyle;
        for (let i = 0; i < k.points.length; i += 2) c.fillRect(k.points[i] - 1.5, k.points[i + 1] - 1.5, 3, 3);
      }
    }
    if (ov.depthOrder && an) drawDepthOverlay(c, an, st.maskScale, this.zoom);
    if (ov.reference && an?.reference) drawReferenceOverlay(c, an.reference, this.state.result?.anatomy?.reference, this.zoom);
    const { at, pickingPivot } = this.state.correctionSelection;
    if (at && (ov.anatomy || ov.depthOrder || pickingPivot)) {
      const selection = correctionRegionAt(this.state.anatomyStagesForDrawing, at);
      if (selection?.outline.length) {
        ring(selection.outline);
        c.strokeStyle = '#fff'; c.lineWidth = 4 / this.zoom; c.stroke();
        c.strokeStyle = '#1755a8'; c.lineWidth = 2 / this.zoom; c.stroke();
      }
    }
  }
}
