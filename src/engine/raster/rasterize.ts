// Deterministic pure-TS rasterizer. Same document -> same pixels everywhere.
// Straight (non-premultiplied) alpha, source-over compositing, pixel centres at +0.5.
import type { DrawOp, DrawingDocument, Layer, Point, RasterImage, RGBA } from '../types';

export interface DirtyRect { x: number; y: number; w: number; h: number }

export function createRaster(width: number, height: number): RasterImage {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
}

export function createDocument(width: number, height: number): DrawingDocument {
  return {
    width: Math.max(1, Math.floor(width)),
    height: Math.max(1, Math.floor(height)),
    paper: [255, 255, 255, 255],
    layers: [{ id: 'layer-1', name: 'Layer 1', visible: true, opacity: 1, ops: [] }],
    assets: {},
  };
}

const fin = (v: number, d = 0) => (Number.isFinite(v) ? v : d);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Coverage buffer over an integer pixel rect, composited once per op. */
interface Coverage { x0: number; y0: number; w: number; h: number; c: Float32Array }

function makeCoverage(target: RasterImage, minX: number, minY: number, maxX: number, maxY: number): Coverage | null {
  const x0 = Math.max(0, Math.floor(fin(minX)));
  const y0 = Math.max(0, Math.floor(fin(minY)));
  const x1 = Math.min(target.width, Math.ceil(fin(maxX)));
  const y1 = Math.min(target.height, Math.ceil(fin(maxY)));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, w: x1 - x0, h: y1 - y0, c: new Float32Array((x1 - x0) * (y1 - y0)) };
}

function compositeCoverage(target: RasterImage, cov: Coverage, color: RGBA): void {
  const d = target.data;
  const sa0 = clamp01(fin(color[3]) / 255);
  const sr = fin(color[0]), sg = fin(color[1]), sb = fin(color[2]);
  for (let j = 0; j < cov.h; j++) {
    for (let i = 0; i < cov.w; i++) {
      const c = cov.c[j * cov.w + i];
      if (c <= 0) continue;
      const p = ((cov.y0 + j) * target.width + cov.x0 + i) * 4;
      blendPixel(d, p, sr, sg, sb, sa0 * c);
    }
  }
}

function blendPixel(d: Uint8ClampedArray, p: number, sr: number, sg: number, sb: number, sa: number): void {
  if (sa <= 0) return;
  const da = d[p + 3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa <= 0) return;
  const k = da * (1 - sa);
  d[p] = Math.round((sr * sa + d[p] * k) / oa);
  d[p + 1] = Math.round((sg * sa + d[p + 1] * k) / oa);
  d[p + 2] = Math.round((sb * sa + d[p + 2] * k) / oa);
  d[p + 3] = Math.round(oa * 255);
}

function cleanPoints(points: Point[] | undefined): Point[] {
  const out: Point[] = [];
  if (!Array.isArray(points)) return out;
  for (const p of points) {
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) out.push({ x: p.x, y: p.y });
  }
  return out;
}

/** Capsule (round cap/join) coverage of a polyline; max over segments so joints don't double-blend. */
function polylineCoverage(target: RasterImage, pts: Point[], width: number, closed: boolean): Coverage | null {
  if (pts.length === 0) return null;
  const r = Math.max(0.25, fin(width, 1) / 2);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y;
  }
  const cov = makeCoverage(target, minX - r - 1, minY - r - 1, maxX + r + 2, maxY + r + 2);
  if (!cov) return null;
  const segs = pts.length === 1 ? 1 : closed ? pts.length : pts.length - 1;
  for (let s = 0; s < segs; s++) {
    const a = pts[s];
    const b = pts.length === 1 ? pts[0] : pts[(s + 1) % pts.length];
    const sx0 = Math.max(cov.x0, Math.floor(Math.min(a.x, b.x) - r - 1));
    const sy0 = Math.max(cov.y0, Math.floor(Math.min(a.y, b.y) - r - 1));
    const sx1 = Math.min(cov.x0 + cov.w, Math.ceil(Math.max(a.x, b.x) + r + 1));
    const sy1 = Math.min(cov.y0 + cov.h, Math.ceil(Math.max(a.y, b.y) + r + 1));
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    for (let y = sy0; y < sy1; y++) {
      const py = y + 0.5;
      for (let x = sx0; x < sx1; x++) {
        const px = x + 0.5;
        let t = len2 > 0 ? ((px - a.x) * dx + (py - a.y) * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = px - (a.x + t * dx), ey = py - (a.y + t * dy);
        const c = clamp01(r + 0.5 - Math.sqrt(ex * ex + ey * ey));
        if (c > 0) {
          const idx = (y - cov.y0) * cov.w + (x - cov.x0);
          if (c > cov.c[idx]) cov.c[idx] = c;
        }
      }
    }
  }
  return cov;
}

/** 4x4 supersampled coverage from an inside test in document space. `inside` must describe a
 *  convex shape: a pixel whose four corners are inside is then fully covered (fast path). */
function shapeCoverage(target: RasterImage, minX: number, minY: number, maxX: number, maxY: number,
  inside: (x: number, y: number) => boolean): Coverage | null {
  const cov = makeCoverage(target, minX - 1, minY - 1, maxX + 1, maxY + 1);
  if (!cov) return null;
  // corner insideness on the (w+1) x (h+1) pixel-corner lattice
  const cw = cov.w + 1;
  const corner = new Uint8Array(cw * (cov.h + 1));
  for (let j = 0; j <= cov.h; j++) for (let i = 0; i <= cov.w; i++) corner[j * cw + i] = inside(cov.x0 + i, cov.y0 + j) ? 1 : 0;
  for (let j = 0; j < cov.h; j++) {
    for (let i = 0; i < cov.w; i++) {
      const c = j * cw + i;
      if (corner[c] & corner[c + 1] & corner[c + cw] & corner[c + cw + 1]) { cov.c[j * cov.w + i] = 1; continue; }
      let n = 0;
      for (let sy = 0; sy < 4; sy++) {
        const y = cov.y0 + j + (sy + 0.5) / 4;
        for (let sx = 0; sx < 4; sx++) {
          if (inside(cov.x0 + i + (sx + 0.5) / 4, y)) n++;
        }
      }
      cov.c[j * cov.w + i] = n / 16;
    }
  }
  return cov;
}

/** Non-zero polygon coverage by supersampled scanlines (O(rows * edges)). */
function polygonCoverage(target: RasterImage, pts: Point[]): Coverage | null {
  if (pts.length < 3) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y;
  }
  const cov = makeCoverage(target, minX - 1, minY - 1, maxX + 1, maxY + 1);
  if (!cov) return null;
  const n = pts.length;
  const xs: number[] = [];
  const ds: number[] = [];
  const order: number[] = [];
  for (let j = 0; j < cov.h; j++) {
    for (let sy = 0; sy < 4; sy++) {
      const y = cov.y0 + j + (sy + 0.5) / 4;
      xs.length = 0; ds.length = 0;
      for (let e = 0; e < n; e++) {
        const a = pts[e], b = pts[(e + 1) % n];
        if (a.y === b.y) continue;
        const up = a.y < b.y;
        const ylo = up ? a.y : b.y, yhi = up ? b.y : a.y;
        if (y < ylo || y >= yhi) continue;
        xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
        ds.push(up ? 1 : -1);
      }
      if (xs.length === 0) continue;
      order.length = 0;
      for (let k = 0; k < xs.length; k++) order.push(k);
      order.sort((p, q) => xs[p] - xs[q] || ds[p] - ds[q]);
      let wind = 0;
      for (let k = 0; k < order.length - 1; k++) {
        wind += ds[order[k]];
        if (wind === 0) continue;
        const xa = xs[order[k]], xb = xs[order[k + 1]];
        // sample columns at cov.x0 + i + (sx+0.5)/4 inside [xa, xb)
        const s0 = Math.max(0, Math.ceil((xa - cov.x0) * 4 - 0.5));
        const s1 = Math.min(cov.w * 4 - 1, Math.ceil((xb - cov.x0) * 4 - 0.5) - 1);
        for (let s = s0; s <= s1; s++) cov.c[j * cov.w + (s >> 2)] += 1 / 16;
      }
    }
  }
  return cov;
}

function rotatedFrame(cx: number, cy: number, rotation: number) {
  const c = Math.cos(fin(rotation)), s = Math.sin(fin(rotation));
  return {
    toLocal: (x: number, y: number): [number, number] => {
      const dx = x - cx, dy = y - cy;
      return [dx * c + dy * s, -dx * s + dy * c];
    },
    toWorld: (lx: number, ly: number): Point => ({ x: cx + lx * c - ly * s, y: cy + lx * s + ly * c }),
  };
}

function rectOutline(x: number, y: number, w: number, h: number, rot: number): Point[] {
  const f = rotatedFrame(x + w / 2, y + h / 2, rot);
  return [f.toWorld(-w / 2, -h / 2), f.toWorld(w / 2, -h / 2), f.toWorld(w / 2, h / 2), f.toWorld(-w / 2, h / 2)];
}

function ellipseOutline(cx: number, cy: number, rx: number, ry: number, rot: number): Point[] {
  const f = rotatedFrame(cx, cy, rot);
  const n = Math.max(16, Math.min(720, Math.ceil(Math.PI * (Math.abs(rx) + Math.abs(ry)) / 2)));
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    out.push(f.toWorld(rx * Math.cos(t), ry * Math.sin(t)));
  }
  return out;
}

function boundsOf(pts: Point[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function covRect(c: Coverage | null): DirtyRect | null {
  return c ? { x: c.x0, y: c.y0, w: c.w, h: c.h } : null;
}

function unionRect(a: DirtyRect | null, b: DirtyRect | null): DirtyRect | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** Premultiplied distance between two pixels (max channel delta). */
function pixelDistance(d: Uint8ClampedArray, p: number, r: number, g: number, b: number, a: number): number {
  const pa = d[p + 3];
  const dr = Math.abs((d[p] * pa - r * a) / 255);
  const dg = Math.abs((d[p + 1] * pa - g * a) / 255);
  const db = Math.abs((d[p + 2] * pa - b * a) / 255);
  return Math.max(dr, dg, db, Math.abs(pa - a));
}

function floodFill(target: RasterImage, op: Extract<DrawOp, { kind: 'fill' }>): DirtyRect | null {
  const W = target.width, H = target.height, d = target.data;
  const sx = Math.floor(fin(op.x, -1)), sy = Math.floor(fin(op.y, -1));
  if (sx < 0 || sy < 0 || sx >= W || sy >= H) return null;
  const tol = Math.max(0, fin(op.tolerance, 0));
  const sp = (sy * W + sx) * 4;
  const r0 = d[sp], g0 = d[sp + 1], b0 = d[sp + 2], a0 = d[sp + 3];
  const filled = new Uint8Array(W * H);
  const stack: number[] = [sy * W + sx];
  filled[sy * W + sx] = 1;
  let minX = sx, minY = sy, maxX = sx, maxY = sy;
  const region: number[] = [];
  while (stack.length) {
    const idx = stack.pop()!;
    region.push(idx);
    const x = idx % W, y = (idx - x) / W;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    const nb = [x > 0 ? idx - 1 : -1, x < W - 1 ? idx + 1 : -1, y > 0 ? idx - W : -1, y < H - 1 ? idx + W : -1];
    for (const n of nb) {
      if (n < 0 || filled[n]) continue;
      if (pixelDistance(d, n * 4, r0, g0, b0, a0) <= tol) { filled[n] = 1; stack.push(n); }
    }
  }
  const [cr, cg, cb, ca] = op.color;
  // Paint the region, then paint the colour *behind* translucent border pixels so
  // anti-aliased outline edges don't leave a see-through crack between outline and fill.
  // The behind-band reaches up to 2 px (the anti-aliasing ramp) through translucent pixels.
  const behind: number[] = [];
  for (const idx of region) {
    const p = idx * 4;
    d[p] = fin(cr); d[p + 1] = fin(cg); d[p + 2] = fin(cb); d[p + 3] = fin(ca);
  }
  let ring: number[] = region;
  for (let depth = 0; depth < 2; depth++) {
    const nextRing: number[] = [];
    for (const idx of ring) {
      const x = idx % W, y = (idx - x) / W;
      const nb = [x > 0 ? idx - 1 : -1, x < W - 1 ? idx + 1 : -1, y > 0 ? idx - W : -1, y < H - 1 ? idx + W : -1];
      for (const n of nb) {
        if (n >= 0 && !filled[n] && d[n * 4 + 3] < 255 && d[n * 4 + 3] > 0) { filled[n] = 2; behind.push(n); nextRing.push(n); }
      }
    }
    ring = nextRing;
  }
  behind.sort((a, b) => a - b);
  const fa = clamp01(fin(ca) / 255);
  for (const n of behind) {
    const p = n * 4;
    const sa = d[p + 3] / 255; // existing pixel is the "source" over the fill colour
    const oa = sa + fa * (1 - sa);
    if (oa <= 0) continue;
    const k = fa * (1 - sa);
    d[p] = Math.round((d[p] * sa + fin(cr) * k) / oa);
    d[p + 1] = Math.round((d[p + 1] * sa + fin(cg) * k) / oa);
    d[p + 2] = Math.round((d[p + 2] * sa + fin(cb) * k) / oa);
    d[p + 3] = Math.round(oa * 255);
    const x = n % W, y = (n - x) / W;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function drawImage(target: RasterImage, op: Extract<DrawOp, { kind: 'image' }>, asset: RasterImage): DirtyRect | null {
  const w = fin(op.w), h = fin(op.h);
  if (w <= 0 || h <= 0 || asset.width <= 0 || asset.height <= 0) return null;
  const cov = makeCoverage(target, fin(op.x), fin(op.y), fin(op.x) + w, fin(op.y) + h);
  if (!cov) return null;
  const s = asset.data, d = target.data;
  for (let j = 0; j < cov.h; j++) {
    const v = ((cov.y0 + j + 0.5 - op.y) / h) * asset.height - 0.5;
    for (let i = 0; i < cov.w; i++) {
      const u = ((cov.x0 + i + 0.5 - op.x) / w) * asset.width - 0.5;
      const x0 = Math.floor(u), y0 = Math.floor(v);
      const fx = u - x0, fy = v - y0;
      // bilinear in premultiplied space
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < 4; k++) {
        const xx = Math.min(asset.width - 1, Math.max(0, x0 + (k & 1)));
        const yy = Math.min(asset.height - 1, Math.max(0, y0 + (k >> 1)));
        const wgt = ((k & 1) ? fx : 1 - fx) * ((k >> 1) ? fy : 1 - fy);
        const p = (yy * asset.width + xx) * 4;
        const pa = s[p + 3] / 255;
        r += s[p] * pa * wgt; g += s[p + 1] * pa * wgt; b += s[p + 2] * pa * wgt; a += pa * wgt;
      }
      if (a <= 0) continue;
      blendPixel(d, ((cov.y0 + j) * target.width + cov.x0 + i) * 4, r / a, g / a, b / a, a);
    }
  }
  return { x: cov.x0, y: cov.y0, w: cov.w, h: cov.h };
}

/** Applies one op in place. Returns the changed rect (or null if nothing changed). */
export function applyOp(target: RasterImage, op: DrawOp, assets?: Record<string, RasterImage>): DirtyRect | null {
  if (!op || typeof op !== 'object') return null;
  switch (op.kind) {
    case 'stroke': {
      const cov = polylineCoverage(target, cleanPoints(op.points), op.width, false);
      if (cov) compositeCoverage(target, cov, op.color);
      return covRect(cov);
    }
    case 'erase': {
      const cov = polylineCoverage(target, cleanPoints(op.points), op.width, false);
      if (!cov) return null;
      const d = target.data;
      for (let j = 0; j < cov.h; j++) for (let i = 0; i < cov.w; i++) {
        const c = cov.c[j * cov.w + i];
        if (c <= 0) continue;
        const p = ((cov.y0 + j) * target.width + cov.x0 + i) * 4 + 3;
        d[p] = Math.round(d[p] * (1 - c));
      }
      return covRect(cov);
    }
    case 'line': {
      const cov = polylineCoverage(target, cleanPoints([op.a, op.b]), op.width, false);
      if (cov) compositeCoverage(target, cov, op.color);
      return covRect(cov);
    }
    case 'rect': {
      const x = fin(op.x), y = fin(op.y), w = fin(op.w), h = fin(op.h);
      const pts = rectOutline(x, y, w, h, op.rotation);
      return filledShape(target, pts, op.fill, op.stroke, op.strokeWidth, (() => {
        const f = rotatedFrame(x + w / 2, y + h / 2, op.rotation);
        const hw = Math.abs(w) / 2, hh = Math.abs(h) / 2;
        return (px: number, py: number) => { const [lx, ly] = f.toLocal(px, py); return Math.abs(lx) <= hw && Math.abs(ly) <= hh; };
      })());
    }
    case 'ellipse': {
      const rx = Math.abs(fin(op.rx)), ry = Math.abs(fin(op.ry));
      const pts = ellipseOutline(fin(op.cx), fin(op.cy), rx, ry, op.rotation);
      const f = rotatedFrame(fin(op.cx), fin(op.cy), op.rotation);
      return filledShape(target, pts, op.fill, op.stroke, op.strokeWidth, (px, py) => {
        if (rx <= 0 || ry <= 0) return false;
        const [lx, ly] = f.toLocal(px, py);
        return (lx / rx) * (lx / rx) + (ly / ry) * (ly / ry) <= 1;
      });
    }
    case 'polygon': {
      const pts = cleanPoints(op.points);
      return filledShape(target, pts, op.fill, op.stroke, op.strokeWidth, null);
    }
    case 'fill':
      return floodFill(target, op);
    case 'image': {
      const asset = assets?.[op.assetId];
      return asset ? drawImage(target, op, asset) : null;
    }
    default:
      return null;
  }
}

function filledShape(target: RasterImage, outline: Point[], fill: RGBA | null, stroke: RGBA | null,
  strokeWidth: number, inside: ((x: number, y: number) => boolean) | null): DirtyRect | null {
  let dirty: DirtyRect | null = null;
  if (fill && outline.length >= 3) {
    const b = boundsOf(outline);
    const cov = inside ? shapeCoverage(target, b.minX, b.minY, b.maxX, b.maxY, inside) : polygonCoverage(target, outline);
    if (cov) { compositeCoverage(target, cov, fill); dirty = covRect(cov); }
  }
  if (stroke && fin(strokeWidth) > 0 && outline.length >= 2) {
    const cov = polylineCoverage(target, outline, strokeWidth, true);
    if (cov) { compositeCoverage(target, cov, stroke); dirty = unionRect(dirty, covRect(cov)); }
  }
  return dirty;
}

export function renderLayer(layer: Layer, width: number, height: number, assets?: Record<string, RasterImage>): RasterImage {
  const img = createRaster(width, height);
  for (const op of layer.ops ?? []) applyOp(img, op, assets);
  return img;
}

/** Composites `src` onto `dst` with an extra opacity factor. */
export function compositeOver(dst: RasterImage, src: RasterImage, opacity = 1): void {
  const o = clamp01(fin(opacity, 1));
  if (o <= 0) return;
  const s = src.data, d = dst.data;
  const n = Math.min(s.length, d.length);
  for (let p = 0; p < n; p += 4) {
    if (s[p + 3] === 0) continue;
    blendPixel(d, p, s[p], s[p + 1], s[p + 2], (s[p + 3] / 255) * o);
  }
}

export function renderDocument(doc: DrawingDocument, assets?: Record<string, RasterImage>): RasterImage {
  const out = createRaster(doc.width, doc.height);
  for (const layer of doc.layers ?? []) {
    if (!layer || !layer.visible) continue;
    const img = renderLayer(layer, out.width, out.height, assets);
    compositeOver(out, img, layer.opacity);
  }
  return out;
}

/** Asset ids referenced by image ops of visible layers that are missing from `assets`. */
export function missingAssets(doc: DrawingDocument, assets?: Record<string, RasterImage>): string[] {
  const out: string[] = [];
  for (const layer of doc.layers ?? []) {
    if (!layer?.visible) continue;
    for (const op of layer.ops ?? []) {
      if (op?.kind === 'image' && !assets?.[op.assetId] && !out.includes(op.assetId)) out.push(op.assetId);
    }
  }
  return out;
}
