// Height-field solids over the outline: organic inflation and beveled extrusion.
// Both triangulate the outline WITH interior points (earcut + Steiner points, then Lawson edge flips
// toward a constrained Delaunay triangulation), then lift every point by a height that depends only on
// its exact distance to the outline. Inflation: thick inside, zero at the edge (front and back meet).
// Bevel: flat top, rounded rim of the given radius, straight side walls between the rims.
import earcut from 'earcut';
import type { BevelSettings, InflateSettings } from '../types';
import type { ComponentShape, ConversionMethodImpl, MethodContext, PartGeometry } from './types';
import { EdgeIndex, insideRings, MeshBuilder, projectedMaterials, texU, texV, uvInset, worldX, worldY } from './shared';

const SPLIT_COS = Math.cos((30 * Math.PI) / 180);

export interface Sampling {
  /** xy pairs, document px. The first `boundary` points are the (subdivided) rings, in ring order. */
  pts: number[];
  boundary: number;
  ringStarts: number[];
  /** Outward unit normal per boundary point (document px, y down). */
  outward: number[];
  dist: number[];
  tris: number[];
  /** Exact distance to the outline. */
  edges: EdgeIndex;
  /** Largest distance to the outline (inscribed radius). */
  maxDist: number;
}

/** Subdivides ring edges longer than maxLen (shape unchanged). */
function subdivide(r: Float64Array, maxLen: number): number[] {
  const n = r.length / 2;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = r[2 * i], y0 = r[2 * i + 1], x1 = r[2 * j], y1 = r[2 * j + 1];
    out.push(x0, y0);
    const L = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
    const k = Math.ceil(L / maxLen);
    // Inserted points get a tiny alternating sideways offset: earcut drops exactly collinear points.
    const nx = L > 0 ? -(y1 - y0) / L : 0, ny = L > 0 ? (x1 - x0) / L : 0;
    for (let s = 1; s < k; s++) {
      const j = (s % 2 ? 1 : -1) * 1e-3;
      out.push(x0 + ((x1 - x0) * s) / k + nx * j, y0 + ((y1 - y0) * s) / k + ny * j);
    }
  }
  return out;
}

class PointHash {
  private readonly m = new Map<number, number[]>();
  constructor(private readonly cell: number) {}
  private key(x: number, y: number) { return Math.floor(x / this.cell) * 100003 + Math.floor(y / this.cell); }
  near(x: number, y: number, r: number): boolean {
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell);
    const k = Math.ceil(r / this.cell);
    for (let i = cx - k; i <= cx + k; i++) for (let j = cy - k; j <= cy + k; j++) {
      const l = this.m.get(i * 100003 + j);
      if (!l) continue;
      for (let q = 0; q < l.length; q += 2) if ((l[q] - x) ** 2 + (l[q + 1] - y) ** 2 < r * r) return true;
    }
    return false;
  }
  add(x: number, y: number): void {
    const k = this.key(x, y);
    let l = this.m.get(k);
    if (!l) { l = []; this.m.set(k, l); }
    l.push(x, y);
  }
}

/**
 * Samples the outline and its interior, then triangulates. `stations` are inset distances (px) at which
 * points are placed along every boundary normal; `grid` is the interior spacing (px).
 */
export function sampleShape(shape: ComponentShape, stations: number[], grid: number, splitChords: boolean): Sampling {
  const rings = shape.rings.map((r) => subdivide(r, Math.max(2, grid * 0.75)));
  const edgeIndex = new EdgeIndex(rings.map((r) => Float64Array.from(r)));
  const ringF = rings.map((r) => Float64Array.from(r));
  const pts: number[] = [];
  const ringStarts: number[] = [];
  const outward: number[] = [];
  const hash = new PointHash(Math.max(1, grid / 2));
  for (const r of rings) {
    ringStarts.push(pts.length / 2);
    const n = r.length / 2;
    for (let i = 0; i < n; i++) {
      const p = (i + n - 1) % n, q = (i + 1) % n;
      // edge normals (rotate edge direction by -90° in y-down coords), averaged
      let nx = 0, ny = 0;
      for (const [a, b] of [[p, i], [i, q]]) {
        const ex = r[2 * b] - r[2 * a], ey = r[2 * b + 1] - r[2 * a + 1];
        const l = Math.sqrt(ex * ex + ey * ey) || 1;
        nx += ey / l; ny += -ex / l;
      }
      const l = Math.sqrt(nx * nx + ny * ny) || 1;
      nx /= l; ny /= l;
      // make it point outward
      if (insideRings(r[2 * i] + nx * 0.5, r[2 * i + 1] + ny * 0.5, ringF)) { nx = -nx; ny = -ny; }
      pts.push(r[2 * i], r[2 * i + 1]);
      outward.push(nx, ny);
      hash.add(r[2 * i], r[2 * i + 1]);
    }
  }
  const boundary = pts.length / 2;
  const dist: number[] = new Array(boundary).fill(0);
  const steiner: number[] = [];
  const tryAdd = (x0: number, y0: number, minGap: number): boolean => {
    // Deterministic jitter so no three points are exactly collinear (earcut needs that).
    const h = Math.sin(steiner.length * 12.9898 + 78.233) * 43758.5453;
    const j = (h - Math.floor(h) - 0.5) * 0.02 * Math.max(1, minGap);
    const x = x0 + j, y = y0 - j * 0.7;
    if (!insideRings(x, y, ringF)) return false;
    if (hash.near(x, y, minGap)) return false;
    const d = edgeIndex.distance(x, y);
    if (d < 0.25 * minGap) return false;
    hash.add(x, y); steiner.push(x, y); dist.push(d);
    return true;
  };
  // Inset stations along boundary normals. Where the shape is thinner than a station, the point would
  // cross the middle: halve the distance until it fits, so thin parts still get interior points.
  for (let s = 0; s < stations.length; s++) {
    const ds = stations[s];
    const gap = Math.max(1, Math.min(grid * 0.5, (s ? ds - stations[s - 1] : ds) * 0.8));
    for (let i = 0; i < boundary; i++) {
      const x = pts[2 * i], y = pts[2 * i + 1];
      let d = ds;
      for (let attempt = 0; attempt < 4; attempt++, d /= 2) {
        const qx = x - outward[2 * i] * d, qy = y - outward[2 * i + 1] * d;
        if (!insideRings(qx, qy, ringF)) continue;
        const actual = edgeIndex.distance(qx, qy);
        if (actual < 0.6 * d) continue; // crossed the medial axis
        tryAdd(qx, qy, Math.min(gap, d * 0.8));
        break;
      }
    }
  }
  // Interior grid (offset rows, close to a triangular lattice).
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < boundary; i++) {
    minX = Math.min(minX, pts[2 * i]); maxX = Math.max(maxX, pts[2 * i]);
    minY = Math.min(minY, pts[2 * i + 1]); maxY = Math.max(maxY, pts[2 * i + 1]);
  }
  const dy = grid * 0.866;
  for (let row = 0, y = minY + dy / 2; y < maxY; row++, y += dy) {
    for (let x = minX + (row % 2 ? grid / 2 : 0); x < maxX; x += grid) tryAdd(x, y, grid * 0.6);
  }
  pts.push(...steiner);

  // Earcut with holes + Steiner points (single-point holes), then make every triangle CCW (raw coords).
  const flat: number[] = [];
  const holeIdx: number[] = [];
  rings.forEach((r, i) => { if (i > 0) holeIdx.push(flat.length / 2); flat.push(...r); });
  for (let k = 0; k < steiner.length; k += 2) { holeIdx.push(flat.length / 2); flat.push(steiner[k], steiner[k + 1]); }
  const tris = earcut(flat, holeIdx, 2);
  for (let t = 0; t < tris.length; t += 3) {
    if (orient(pts, tris[t], tris[t + 1], tris[t + 2]) < 0) { const tmp = tris[t + 1]; tris[t + 1] = tris[t + 2]; tris[t + 2] = tmp; }
  }
  // Constraint edges: consecutive boundary points of each ring.
  const N = pts.length / 2;
  const constrained = new Set<number>();
  rings.forEach((r, ri) => {
    const s0 = ringStarts[ri], n = r.length / 2;
    for (let i = 0; i < n; i++) constrained.add(ekey(s0 + i, s0 + ((i + 1) % n), N + 1e6));
  });
  const out = { pts, boundary, ringStarts, outward, dist, tris, maxDist: 0, edges: edgeIndex };
  lawsonFlips(out, constrained, N + 1e6);
  if (splitChords) splitBoundaryChords(out, constrained, N + 1e6, edgeIndex);
  out.maxDist = Math.max(0, ...out.dist);
  return out;
}

const ekey = (a: number, b: number, n: number) => (a < b ? a * n + b : b * n + a);
function orient(p: number[], a: number, b: number, c: number): number {
  return (p[2 * b] - p[2 * a]) * (p[2 * c + 1] - p[2 * a + 1]) - (p[2 * b + 1] - p[2 * a + 1]) * (p[2 * c] - p[2 * a]);
}
/** > 0 when d lies inside the circumcircle of the positively oriented triangle abc. */
function inCircle(p: number[], a: number, b: number, c: number, d: number): number {
  const adx = p[2 * a] - p[2 * d], ady = p[2 * a + 1] - p[2 * d + 1];
  const bdx = p[2 * b] - p[2 * d], bdy = p[2 * b + 1] - p[2 * d + 1];
  const cdx = p[2 * c] - p[2 * d], cdy = p[2 * c + 1] - p[2 * d + 1];
  return (adx * adx + ady * ady) * (bdx * cdy - cdx * bdy) - (bdx * bdx + bdy * bdy) * (adx * cdy - cdx * ady) + (cdx * cdx + cdy * cdy) * (adx * bdy - bdx * ady);
}

function edgeMap(tris: number[], n: number): Map<number, number[]> {
  const m = new Map<number, number[]>();
  for (let t = 0; t < tris.length / 3; t++) {
    for (let e = 0; e < 3; e++) {
      const k = ekey(tris[3 * t + e], tris[3 * t + ((e + 1) % 3)], n);
      const l = m.get(k);
      if (l) l.push(t); else m.set(k, [t]);
    }
  }
  return m;
}

function third(tris: number[], t: number, a: number, b: number): number {
  for (let e = 0; e < 3; e++) { const v = tris[3 * t + e]; if (v !== a && v !== b) return v; }
  return -1;
}

function replaceTri(m: Map<number, number[]>, k: number, from: number, to: number): void {
  const l = m.get(k);
  if (!l) return;
  const i = l.indexOf(from);
  if (i >= 0) l[i] = to;
}

/** Lawson flips toward the constrained Delaunay triangulation (constraint edges never flip). */
function lawsonFlips(s: { pts: number[]; tris: number[] }, constrained: Set<number>, n: number): void {
  const { pts, tris } = s;
  const m = edgeMap(tris, n);
  const stack: number[][] = [];
  for (const [k, l] of m) if (l.length === 2 && !constrained.has(k)) stack.push([k]);
  const keyEdge = new Map<number, [number, number]>();
  for (let t = 0; t < tris.length / 3; t++) for (let e = 0; e < 3; e++) {
    const a = tris[3 * t + e], b = tris[3 * t + ((e + 1) % 3)];
    keyEdge.set(ekey(a, b, n), [a, b]);
  }
  let budget = 40 * tris.length + 1000;
  while (stack.length && budget-- > 0) {
    const k = stack.pop()![0];
    const l = m.get(k);
    if (!l || l.length !== 2 || constrained.has(k)) continue;
    const e = keyEdge.get(k)!;
    let t1 = l[0], t2 = l[1];
    let a = e[0], b = e[1];
    // orient so t1 = (a, b, c) in CCW order
    const t1v = [tris[3 * t1], tris[3 * t1 + 1], tris[3 * t1 + 2]];
    const ia = t1v.indexOf(a);
    if (t1v[(ia + 1) % 3] !== b) { const tmp = t1; t1 = t2; t2 = tmp; }
    const c = third(tris, t1, a, b), d = third(tris, t2, a, b);
    // t1 = (a, b, c), t2 = (b, a, d); recompute orientation with a, b swapped if needed
    const t1w = [tris[3 * t1], tris[3 * t1 + 1], tris[3 * t1 + 2]];
    const ja = t1w.indexOf(a);
    if (t1w[(ja + 1) % 3] !== b) { const tmp = a; a = b; b = tmp; }
    if (inCircle(pts, a, b, c, d) <= 1e-9) continue;
    // only flip a convex quad: c and d on opposite sides of ab, a and b on opposite sides of cd
    if (orient(pts, c, d, a) * orient(pts, c, d, b) >= 0) continue;
    // new triangles: t1 = (c, a, d), t2 = (d, b, c)
    tris[3 * t1] = c; tris[3 * t1 + 1] = a; tris[3 * t1 + 2] = d;
    tris[3 * t2] = d; tris[3 * t2 + 1] = b; tris[3 * t2 + 2] = c;
    m.delete(k);
    const kcd = ekey(c, d, n);
    m.set(kcd, [t1, t2]); keyEdge.set(kcd, [c, d]);
    replaceTri(m, ekey(a, d, n), t2, t1);
    replaceTri(m, ekey(b, c, n), t1, t2);
    for (const kk of [ekey(a, d, n), ekey(d, b, n), ekey(b, c, n), ekey(c, a, n)]) if (!constrained.has(kk)) stack.push([kk]);
  }
}

/**
 * Splits every interior edge whose two ends both lie on the outline. With zero height at the outline
 * (inflation) such an edge would be shared by four faces (front and back) and break the solid.
 */
function splitBoundaryChords(s: Sampling, constrained: Set<number>, n: number, edges: EdgeIndex): void {
  for (let pass = 0; pass < 4; pass++) {
    const m = edgeMap(s.tris, n);
    let changed = false;
    const done = new Set<number>();
    for (const [k, l] of m) {
      if (constrained.has(k) || l.length !== 2) continue;
      const t1 = l[0], t2 = l[1];
      if (done.has(t1) || done.has(t2)) continue;
      const a = Math.floor(k / n), b = k - a * n;
      if (a >= s.boundary || b >= s.boundary) continue;
      const mx = (s.pts[2 * a] + s.pts[2 * b]) / 2, my = (s.pts[2 * a + 1] + s.pts[2 * b + 1]) / 2;
      const mi = s.pts.length / 2;
      s.pts.push(mx, my); s.dist.push(edges.distance(mx, my));
      for (const t of [t1, t2]) {
        const v = [s.tris[3 * t], s.tris[3 * t + 1], s.tris[3 * t + 2]];
        const ia = v.indexOf(a);
        const x = v[ia], y = v[(ia + 1) % 3], z = v[(ia + 2) % 3];
        // (a, b, z) -> (a, m, z) + (m, b, z);  (a, y, b) -> (a, y, m) + (m, y, b)
        if (y === b) { s.tris[3 * t] = x; s.tris[3 * t + 1] = mi; s.tris[3 * t + 2] = z; s.tris.push(mi, y, z); }
        else { s.tris[3 * t] = x; s.tris[3 * t + 1] = y; s.tris[3 * t + 2] = mi; s.tris.push(mi, y, z); }
        done.add(t);
      }
      changed = true;
    }
    if (!changed) break;
  }
}

// ─── Shared mesh assembly ───────────────────────────────────────────────────

/**
 * Front surface z = +h, back z = -h. When `rim` is 0 front and back share the outline points
 * (inflation); otherwise side walls of height 2*rim join them (bevel).
 */
function assemble(sm: Sampling, height: (d: number, x: number, y: number) => number, rim: number, ctx: MethodContext, inset: number,
  side: { coloring: 'edge-sample' | 'solid' } | null): PartGeometry {
  const { frame } = ctx;
  const mpp = frame.metersPerPixel;
  const mb = new MeshBuilder();
  const N = sm.pts.length / 2;
  const front: number[] = new Array(N), back: number[] = new Array(N);
  // Texture is sampled past the drawn outline: distance d from the edge maps to w + d/2 within 2w,
  // so the band nearest the silhouette (steep, seen edge-on) never stretches the outline stroke.
  const preserve = !!ctx.drawingTexture && rim === 0;
  // Preserve exact projection except for the very steep outer rim. A 5px
  // cartoon outline projected onto that curved surface becomes a much wider
  // black belt when rotated. Keep interior paint, but sample the rim inward.
  const w = Math.min(inset, 0.45 * sm.maxDist);
  const backUV = preserve && ctx.settings.method.backFace === 'through' ? inferredBackUV(sm, ctx.drawingTexture!) : null;
  // Per-point representative colour (anatomy: each body part's own colour on its unseen side).
  const backAt = backUV && ctx.backUVAt ? ctx.backUVAt : null;
  const uvOf = (i: number) => {
    let x = sm.pts[2 * i], y = sm.pts[2 * i + 1];
    if (i < sm.boundary) { x -= sm.outward[2 * i] * w; y -= sm.outward[2 * i + 1] * w; }
    else if (sm.dist[i] < 2 * w) {
      const h = 0.5;
      const gx = sm.edges.distance(x + h, y) - sm.edges.distance(x - h, y);
      const gy = sm.edges.distance(x, y + h) - sm.edges.distance(x, y - h);
      const gl = Math.hypot(gx, gy);
      if (gl > 1e-9) { const shift = w - sm.dist[i] / 2; x += (gx / gl) * shift; y += (gy / gl) * shift; }
    }
    return ctx.frontUVAt?.(sm.pts[2 * i], sm.pts[2 * i + 1]) ?? [texU(frame, x), texV(frame, y)] as const;
  };
  for (let i = 0; i < N; i++) {
    const x = worldX(frame, sm.pts[2 * i]), y = worldY(frame, sm.pts[2 * i + 1]);
    const [u, v] = uvOf(i);
    const h = i < sm.boundary ? rim : height(sm.dist[i], sm.pts[2 * i], sm.pts[2 * i + 1]);
    const nrm: [number, number, number] | undefined = i < sm.boundary ? [sm.outward[2 * i], -sm.outward[2 * i + 1], 0] : undefined;
    front[i] = mb.vertex(x, y, h, u, v, nrm);
    // A separate UV seam does not change the closed geometry: positions are
    // welded by validation. The front retains the source projection apart from the rim.
    const bu = backAt?.(sm.pts[2 * i], sm.pts[2 * i + 1]) ?? backUV;
    back[i] = rim === 0 && i < sm.boundary && !backUV ? front[i] :
      mb.vertex(x, y, -h, bu?.[0] ?? u, bu?.[1] ?? v, nrm);
  }
  for (let t = 0; t < sm.tris.length; t += 3) {
    const a = sm.tris[t], b = sm.tris[t + 1], c = sm.tris[t + 2];
    // document y-down CCW = world y-up CW, so reverse for an outward (+Z) front face
    mb.tri('front', front[a], front[c], front[b]);
    mb.tri('back', back[a], back[b], back[c]);
  }
  if (rim > 0) {
    for (let r = 0; r < sm.ringStarts.length; r++) {
      const s0 = sm.ringStarts[r], s1 = r + 1 < sm.ringStarts.length ? sm.ringStarts[r + 1] : sm.boundary;
      const n = s1 - s0;
      const onx: number[] = [], ony: number[] = [];
      // per-edge outward normals in world coords (y flipped)
      for (let i = 0; i < n; i++) {
        const a = s0 + i, b = s0 + ((i + 1) % n);
        const ex = sm.pts[2 * b] - sm.pts[2 * a], ey = -(sm.pts[2 * b + 1] - sm.pts[2 * a + 1]);
        const l = Math.sqrt(ex * ex + ey * ey) || 1;
        let nx = ey / l, ny = -ex / l;
        // make it agree with the outward vertex normal
        const ox = sm.outward[2 * a] + sm.outward[2 * b], oy = -(sm.outward[2 * a + 1] + sm.outward[2 * b + 1]);
        if (nx * ox + ny * oy < 0) { nx = -nx; ny = -ny; }
        onx.push(nx); ony.push(ny);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const pa = s0 + i, pb = s0 + j;
        const vn = (k: number, edge: number): [number, number, number] => {
          const prev = (k + n - 1) % n;
          const dot = onx[prev] * onx[k] + ony[prev] * ony[k];
          if (dot < SPLIT_COS) return [onx[edge], ony[edge], 0];
          const sx = onx[prev] + onx[k], sy = ony[prev] + ony[k];
          const l = Math.sqrt(sx * sx + sy * sy) || 1;
          return [sx / l, sy / l, 0];
        };
        const na = vn(i, i), nb = vn(j, i);
        const [ua, va] = uvOf(pa), [ub, vb] = uvOf(pb);
        const xa = worldX(frame, sm.pts[2 * pa]), ya = worldY(frame, sm.pts[2 * pa + 1]);
        const xb = worldX(frame, sm.pts[2 * pb]), yb = worldY(frame, sm.pts[2 * pb + 1]);
        const af = mb.vertex(xa, ya, rim, ua, va, na), ab = mb.vertex(xa, ya, -rim, ua, va, na);
        const bf = mb.vertex(xb, yb, rim, ub, vb, nb), bb = mb.vertex(xb, yb, -rim, ub, vb, nb);
        mb.tri('side', af, ab, bb); mb.tri('side', af, bb, bf);
      }
    }
  }
  void side; void mpp;
  return mb.finish();
}

/** Pick a representative interior colour, not a mirrored face, seed or line.
 * Sample the existing texture at a texel centre so the atlas needs no new material.
 * Each disconnected part gets its own colour. Quantisation tolerates hand-painted variation. */
function inferredBackUV(sm: Sampling, im: NonNullable<MethodContext['drawingTexture']>): [number, number] | null {
  const bins = new Map<number, { count: number; x: number; y: number; depth: number }>();
  for (let i = sm.boundary; i < sm.dist.length; i++) {
    if (sm.dist[i] < sm.maxDist * 0.25) continue;
    const x = Math.max(0, Math.min(im.width - 1, Math.floor(sm.pts[i * 2])));
    const y = Math.max(0, Math.min(im.height - 1, Math.floor(sm.pts[i * 2 + 1])));
    const p = (y * im.width + x) * 4;
    const key = (im.data[p] >> 4) * 256 + (im.data[p + 1] >> 4) * 16 + (im.data[p + 2] >> 4);
    const b = bins.get(key);
    if (!b) bins.set(key, { count: 1, x, y, depth: sm.dist[i] });
    else {
      b.count++;
      if (sm.dist[i] > b.depth) Object.assign(b, { x, y, depth: sm.dist[i] });
    }
  }
  const best = [...bins.values()].sort((a, b) => b.count - a.count || b.depth - a.depth)[0];
  return best ? [(best.x + 0.5) / im.width, (best.y + 0.5) / im.height] : null;
}

// ─── Organic inflation ──────────────────────────────────────────────────────

function inflateGrid(shape: ComponentShape, s: InflateSettings): number {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const r = shape.rings[0];
  for (let i = 0; i < r.length; i += 2) {
    minX = Math.min(minX, r[i]); maxX = Math.max(maxX, r[i]); minY = Math.min(minY, r[i + 1]); maxY = Math.max(maxY, r[i + 1]);
  }
  // Settings validation keeps user resolutions at 8 or more; anatomy parts may coarsen to 4.
  return Math.max(2, Math.max(maxX - minX, maxY - minY) / Math.max(4, s.resolution));
}

export const inflateMethod: ConversionMethodImpl<InflateSettings> = {
  id: 'inflate',
  label: 'Organic inflation',

  estimateTriangles(shape, s) {
    const g = inflateGrid(shape, s);
    let area = 0, per = 0;
    for (const r of shape.rings) {
      const n = r.length / 2;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        area += r[2 * i] * r[2 * j + 1] - r[2 * j] * r[2 * i + 1];
        per += Math.sqrt((r[2 * j] - r[2 * i]) ** 2 + (r[2 * j + 1] - r[2 * i + 1]) ** 2);
      }
    }
    const pts = Math.abs(area / 2) / (g * g * 0.866) + (per / (g * 0.75)) * 5;
    return Math.ceil(pts * 4);
  },

  build(shape, s, ctx) {
    const g = inflateGrid(shape, s);
    // Stations crowd toward the edge, where a round profile changes fastest.
    const stations = [0.08, 0.25, 0.5].map((f) => f * g * 2.5);
    const sm = sampleShape(shape, stations, g, true);
    const D = Math.max(1e-6, sm.maxDist);
    const half = s.thickness * D * ctx.frame.metersPerPixel;
    const rnd = Math.min(1, Math.max(0, s.roundness));
    const height = (d: number) => {
      const t = Math.min(1, d / D);
      return half * (rnd * Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t))) + (1 - rnd) * t);
    };
    const inset = ctx.drawingTexture && !(shape.outlineInk && shape.outlineInk >= 1)
      ? 0 : uvInset(shape);
    const heightAt = ctx.heightAt;
    return assemble(sm, heightAt ? (d, x, y) => heightAt(x, y, d) : height, 0, ctx, inset, null);
  },

  materials(s, ctx) { return projectedMaterials(s, ctx); },
};

// ─── Beveled extrusion ──────────────────────────────────────────────────────

export const bevelMethod: ConversionMethodImpl<BevelSettings> = {
  id: 'bevel',
  label: 'Beveled extrusion',

  estimateTriangles(shape, s) {
    let pts = 0;
    for (const r of shape.rings) pts += r.length / 2;
    return pts * (Math.max(1, s.bevelSegments) + 2) * 6 + shape.capIndices.length * 2;
  },

  build(shape, s, ctx) {
    const mpp = ctx.frame.metersPerPixel;
    const hd = s.depth / 2;
    const b = Math.min(s.bevelSize, hd * 0.95);
    const bpx = Math.max(0.5, b / mpp);
    const seg = Math.max(1, Math.round(s.bevelSegments));
    const stations: number[] = [];
    for (let i = 1; i <= seg; i++) stations.push(bpx * (1 - Math.cos((i / seg) * (Math.PI / 2))));
    // The flat top needs few interior points; keep them well clear of the bevel.
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const r0 = shape.rings[0];
    for (let i = 0; i < r0.length; i += 2) {
      minX = Math.min(minX, r0[i]); maxX = Math.max(maxX, r0[i]); minY = Math.min(minY, r0[i + 1]); maxY = Math.max(maxY, r0[i + 1]);
    }
    const grid = Math.max(bpx * 2, Math.max(maxX - minX, maxY - minY) / 12);
    const sm = sampleShape(shape, stations, grid, false);
    const rim = hd - b;
    const height = (d: number) => {
      const t = Math.min(1, d / bpx);
      return rim + b * Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
    };
    const g = assemble(sm, height, rim, ctx, uvInset(shape), { coloring: s.sideColoring });
    if (sm.maxDist < bpx) {
      g.notes = [{ severity: 'info', code: 'BEVEL_REDUCED', componentIndex: shape.componentIndex,
        message: 'This part is narrower than the bevel, so its rounding is shallower than requested.' }];
    }
    return g;
  },

  materials(s, ctx) { return projectedMaterials(s, ctx, { coloring: s.sideColoring, color: s.sideColor }); },
};
