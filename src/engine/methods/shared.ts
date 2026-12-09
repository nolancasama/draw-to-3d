// Helpers shared by the volumetric methods (sphere, revolve, height field, tube).
import type { BackFace, FaceGroup, MaterialDescription, RasterImage, RGBA } from '../types';
import type { ComponentShape, MethodContext, PartGeometry, WorldFrame } from './types';

/** UVs of volumetric methods sample the drawing at least this far inside the outline (document px), like extrude's sides. */
export const UV_INSET = 3;

/** How far inside the outline a volumetric part samples its texture: past the drawn outline stroke. */
export function uvInset(shape: ComponentShape): number {
  return Math.max(UV_INSET, (shape.outlineInk ?? 0) + 1.5);
}

/**
 * Typical width of the drawn outline along the outer ring: walking inward from each sample, the
 * depth at which the colour (over paper) first changes clearly. Samples whose colour never changes
 * have none; the result is the median of the samples that have one, so a plain filled shape measures
 * 0 and a cartoon outline measures its stroke width.
 */
export function measureOutlineInk(img: RasterImage, paper: RGBA, rings: Float64Array[]): number {
  const r = rings[0];
  const n = r.length / 2;
  if (n < 3) return 0;
  let area = 0;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += r[2 * i] * r[2 * j + 1] - r[2 * j] * r[2 * i + 1]; }
  const maxT = Math.min(24, Math.max(2, 0.3 * Math.sqrt(Math.abs(area / 2) / Math.PI)));
  const W = img.width, H = img.height, d = img.data;
  const colour = (x: number, y: number): [number, number, number] => {
    const xi = Math.min(W - 1, Math.max(0, Math.round(x))), yi = Math.min(H - 1, Math.max(0, Math.round(y)));
    const p = (yi * W + xi) * 4, a = d[p + 3] / 255;
    return [d[p] * a + paper[0] * (1 - a), d[p + 1] * a + paper[1] * (1 - a), d[p + 2] * a + paper[2] * (1 - a)];
  };
  // Evenly spaced along the perimeter, each with its own segment's normal (vertices are corners).
  const perim = ringPerimeter(r);
  if (!(perim > 0)) return 0;
  const samples = 96, step = perim / samples;
  const widths: number[] = [];
  let seg = 0, segStart = 0;
  for (let s = 0; s < samples; s++) {
    const at = (s + 0.5) * step;
    let len = 0;
    for (;;) {
      const j = (seg + 1) % n;
      len = Math.hypot(r[2 * j] - r[2 * seg], r[2 * j + 1] - r[2 * seg + 1]);
      if (segStart + len >= at || seg === n - 1) break;
      segStart += len; seg++;
    }
    if (len < 1e-9) continue;
    const j = (seg + 1) % n;
    const tx = (r[2 * j] - r[2 * seg]) / len, ty = (r[2 * j + 1] - r[2 * seg + 1]) / len;
    const f = Math.min(1, Math.max(0, (at - segStart) / len));
    const x0 = r[2 * seg] + tx * len * f, y0 = r[2 * seg + 1] + ty * len * f;
    // Pick the normal that points inside the part.
    let nx = -ty, ny = tx;
    if (!insideRings(x0 + nx * 2, y0 + ny * 2, rings)) { nx = -nx; ny = -ny; }
    const c0 = colour(x0 + nx, y0 + ny);
    let w = 0;
    for (let t = 2; t <= maxT; t++) {
      const c = colour(x0 + nx * t, y0 + ny * t);
      if (Math.abs(c[0] - c0[0]) + Math.abs(c[1] - c0[1]) + Math.abs(c[2] - c0[2]) > 90) { w = t; break; }
    }
    widths.push(w);
  }
  // An outline counts when at least 30% of the edge has one (a solid handle or a filled lobe may have none).
  const found = widths.filter((x) => x > 0).sort((p, q) => p - q);
  if (found.length < 0.3 * widths.length) return 0;
  return found[Math.floor(found.length / 2)];
}

const GROUPS: FaceGroup[] = ['front', 'back', 'side'];

/** Growable mesh with per-group triangle lists; normals are computed at the end unless given. */
export class MeshBuilder {
  pos: number[] = [];
  uv: number[] = [];
  /** Explicit normals (NaN = compute from faces). */
  nrm: number[] = [];
  tris: Record<FaceGroup, number[]> = { front: [], back: [], side: [] };

  get count(): number { return this.pos.length / 3; }

  vertex(x: number, y: number, z: number, u: number, v: number, normal?: [number, number, number]): number {
    this.pos.push(x, y, z);
    this.uv.push(u, v);
    if (normal) this.nrm.push(normal[0], normal[1], normal[2]); else this.nrm.push(NaN, NaN, NaN);
    return this.pos.length / 3 - 1;
  }

  tri(group: FaceGroup, a: number, b: number, c: number): void { this.tris[group].push(a, b, c); }

  /** Concatenates groups (front, back, side), orients the closed mesh outward and fills missing normals. */
  finish(orient = true): PartGeometry {
    const total = this.tris.front.length + this.tris.back.length + this.tris.side.length;
    const indices = new Uint32Array(total);
    const groups: PartGeometry['groups'] = [];
    let o = 0;
    for (const g of GROUPS) {
      const t = this.tris[g];
      if (!t.length) continue;
      indices.set(t, o);
      groups.push({ group: g, start: o, count: t.length });
      o += t.length;
    }
    const positions = Float32Array.from(this.pos);
    if (orient && signedVolume(positions, indices) < 0) {
      for (let i = 0; i < indices.length; i += 3) { const t = indices[i + 1]; indices[i + 1] = indices[i + 2]; indices[i + 2] = t; }
    }
    const normals = faceNormals(positions, indices);
    for (let i = 0; i < this.nrm.length; i += 3) {
      if (!Number.isNaN(this.nrm[i])) { normals[i] = this.nrm[i]; normals[i + 1] = this.nrm[i + 1]; normals[i + 2] = this.nrm[i + 2]; }
    }
    return { positions, normals, uvs: Float32Array.from(this.uv), indices, groups };
  }
}

export function signedVolume(p: ArrayLike<number>, idx: ArrayLike<number>): number {
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/** Area-weighted vertex normals (vertices are shared only where the surface is smooth). */
export function faceNormals(p: Float32Array, idx: Uint32Array): Float32Array {
  const n = new Float32Array(p.length);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { n[k] += nx; n[k + 1] += ny; n[k + 2] += nz; }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.sqrt(n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2]);
    if (l > 0) { n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; } else { n[i + 2] = 1; }
  }
  return n;
}

export const worldX = (f: WorldFrame, x: number) => (x - f.originX) * f.metersPerPixel;
export const worldY = (f: WorldFrame, y: number) => (f.originY - y) * f.metersPerPixel;
export const texU = (f: WorldFrame, x: number) => Math.min(1, Math.max(0, x / f.docWidth));
export const texV = (f: WorldFrame, y: number) => Math.min(1, Math.max(0, y / f.docHeight));

/** Front shows the drawing; back shows it seen through, or one colour. Every other surface samples the texture. */
export function projectedMaterials(s: { backFace: BackFace; backColor: RGBA }, ctx: MethodContext,
  side?: { coloring: 'edge-sample' | 'solid'; color: RGBA }): MaterialDescription[] {
  const m = ctx.settings.material;
  const base = { roughness: m.roughness, metalness: m.metalness, opacity: m.opacity };
  const tex = (group: FaceGroup): MaterialDescription => ({ group, source: 'texture', color: [255, 255, 255, 255], ...base });
  const col = (group: FaceGroup, c: RGBA): MaterialDescription => ({ group, source: 'color', color: [...c] as RGBA, ...base });
  return [
    tex('front'),
    s.backFace === 'through' ? tex('back') : col('back', s.backColor),
    side && side.coloring === 'solid' ? col('side', side.color) : tex('side'),
  ];
}

// ─── 2D polygon utilities (document px) ─────────────────────────────────────

/** Area-weighted centroid, area and second moments of the outer ring minus holes. */
export function polygonMoments(rings: Float64Array[]): { area: number; cx: number; cy: number; ixx: number; iyy: number; ixy: number } {
  let A = 0, Sx = 0, Sy = 0, Sxx = 0, Syy = 0, Sxy = 0;
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = r[2 * i], y0 = r[2 * i + 1], x1 = r[2 * j], y1 = r[2 * j + 1];
      const c = x0 * y1 - x1 * y0;
      A += c; Sx += (x0 + x1) * c; Sy += (y0 + y1) * c;
      Sxx += (x0 * x0 + x0 * x1 + x1 * x1) * c;
      Syy += (y0 * y0 + y0 * y1 + y1 * y1) * c;
      Sxy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c;
    }
  }
  // Rings are CCW in y-up = CW in y-down document space, so the shoelace sum is negative for the solid.
  const sign = A < 0 ? -1 : 1;
  A = (A / 2) * sign; Sx = (Sx / 6) * sign; Sy = (Sy / 6) * sign;
  Sxx = (Sxx / 12) * sign; Syy = (Syy / 12) * sign; Sxy = (Sxy / 24) * sign;
  if (!(A > 0)) return { area: 0, cx: 0, cy: 0, ixx: 0, iyy: 0, ixy: 0 };
  const cx = Sx / A, cy = Sy / A;
  return { area: A, cx, cy, ixx: Sxx / A - cx * cx, iyy: Syy / A - cy * cy, ixy: Sxy / A - cx * cy };
}

export function ringPerimeter(r: Float64Array): number {
  const n = r.length / 2;
  let L = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = r[2 * j] - r[2 * i], dy = r[2 * j + 1] - r[2 * i + 1];
    L += Math.sqrt(dx * dx + dy * dy);
  }
  return L;
}

/** Edge list of all rings, for distance queries, bucketed on a uniform grid. */
export class EdgeIndex {
  private readonly ex: Float64Array;
  private readonly cells: Map<number, number[]> = new Map();
  private readonly cell: number;
  private readonly x0: number; private readonly y0: number;
  private readonly nx: number; private readonly ny: number;
  readonly count: number;

  constructor(rings: Float64Array[]) {
    let n = 0;
    for (const r of rings) n += r.length / 2;
    this.count = n;
    this.ex = new Float64Array(n * 4);
    let k = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of rings) {
      const m = r.length / 2;
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        this.ex[4 * k] = r[2 * i]; this.ex[4 * k + 1] = r[2 * i + 1]; this.ex[4 * k + 2] = r[2 * j]; this.ex[4 * k + 3] = r[2 * j + 1];
        k++;
        if (r[2 * i] < minX) minX = r[2 * i]; if (r[2 * i] > maxX) maxX = r[2 * i];
        if (r[2 * i + 1] < minY) minY = r[2 * i + 1]; if (r[2 * i + 1] > maxY) maxY = r[2 * i + 1];
      }
    }
    const span = Math.max(1, maxX - minX, maxY - minY);
    this.cell = Math.max(1, span / Math.max(4, Math.sqrt(n)));
    this.x0 = minX; this.y0 = minY;
    this.nx = Math.floor((maxX - minX) / this.cell) + 1;
    this.ny = Math.floor((maxY - minY) / this.cell) + 1;
    for (let e = 0; e < n; e++) {
      const ax = this.ex[4 * e], ay = this.ex[4 * e + 1], bx = this.ex[4 * e + 2], by = this.ex[4 * e + 3];
      const c0 = this.cx(Math.min(ax, bx)), c1 = this.cx(Math.max(ax, bx));
      const r0 = this.cy(Math.min(ay, by)), r1 = this.cy(Math.max(ay, by));
      for (let cy = r0; cy <= r1; cy++) for (let cx = c0; cx <= c1; cx++) {
        const key = cy * this.nx + cx;
        let list = this.cells.get(key);
        if (!list) { list = []; this.cells.set(key, list); }
        list.push(e);
      }
    }
  }

  private cx(x: number): number { return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.x0) / this.cell))); }
  private cy(y: number): number { return Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.y0) / this.cell))); }

  private segDist2(e: number, x: number, y: number): number {
    const ax = this.ex[4 * e], ay = this.ex[4 * e + 1], bx = this.ex[4 * e + 2], by = this.ex[4 * e + 3];
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const qx = ax + t * dx - x, qy = ay + t * dy - y;
    return qx * qx + qy * qy;
  }

  /** Exact distance from (x, y) to the nearest ring edge. Searches rings of cells outward. */
  distance(x: number, y: number): number {
    if (this.count === 0) return 0;
    const gx = this.cx(x), gy = this.cy(y);
    let best = Infinity;
    const maxRing = Math.max(this.nx, this.ny);
    for (let ring = 0; ring <= maxRing; ring++) {
      // a cell at Chebyshev ring `ring` is at least (ring - 1) * cell away
      const minPossible = (ring - 1) * this.cell;
      if (minPossible > 0 && minPossible * minPossible > best) break;
      for (let cy = gy - ring; cy <= gy + ring; cy++) {
        if (cy < 0 || cy >= this.ny) continue;
        for (let cx = gx - ring; cx <= gx + ring; cx++) {
          if (cx < 0 || cx >= this.nx) continue;
          if (Math.max(Math.abs(cx - gx), Math.abs(cy - gy)) !== ring) continue;
          const list = this.cells.get(cy * this.nx + cx);
          if (!list) continue;
          for (const e of list) { const d = this.segDist2(e, x, y); if (d < best) best = d; }
        }
      }
    }
    return Math.sqrt(best);
  }
}

/** Even-odd point-in-polygon over all rings (outer + holes). */
export function insideRings(x: number, y: number, rings: Float64Array[]): boolean {
  let inside = false;
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = r[2 * i], yi = r[2 * i + 1], xj = r[2 * j], yj = r[2 * j + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}
