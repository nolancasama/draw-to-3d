// Curved tube: the outline's centre line (skeleton of the filled shape, longest path) is swept with a
// round cross-section whose radius is the drawing's own half-width at each point, with rounded ends.
// The drawing lies in a plane, so the sweep frame is the in-plane normal + Z: no twisting.
import type { TubeSettings } from '../types';
import type { ComponentShape, ConversionMethodImpl, MethodContext, PartGeometry } from './types';
import { EdgeIndex, insideRings, MeshBuilder, projectedMaterials, texU, texV, uvInset, worldX, worldY } from './shared';

export const TUBE_MIN_ELONGATION = 2.2;
export const TUBE_MIN_COVERAGE = 0.82;

export interface Centerline {
  /** xy pairs, document px, resampled and smoothed. */
  pts: number[];
  radii: number[];
  length: number;
  meanRadius: number;
  /** Fraction of the drawn area covered by the swept tube. */
  coverage: number;
  elongation: number;
}

const cache = new WeakMap<ComponentShape, Centerline | null>();

/** Zhang–Suen thinning of a binary grid (in place). */
function thin(g: Uint8Array, W: number, H: number): void {
  const del: number[] = [];
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 200) {
    changed = false;
    for (let step = 0; step < 2; step++) {
      del.length = 0;
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!g[i]) continue;
        const p2 = g[i - W], p3 = g[i - W + 1], p4 = g[i + 1], p5 = g[i + W + 1], p6 = g[i + W], p7 = g[i + W - 1], p8 = g[i - 1], p9 = g[i - W - 1];
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
        let A = 0;
        for (let k = 0; k < 8; k++) if (seq[k] === 0 && seq[k + 1] === 1) A++;
        if (A !== 1) continue;
        if (step === 0 ? (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) : (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0)) continue;
        del.push(i);
      }
      for (const i of del) g[i] = 0;
      if (del.length) changed = true;
    }
  }
}

function farthest(g: Uint8Array, W: number, start: number): { end: number; parent: Int32Array; dist: Float64Array } {
  const dist = new Float64Array(g.length).fill(Infinity);
  const parent = new Int32Array(g.length).fill(-1);
  dist[start] = 0;
  // Dijkstra with a simple binary heap (steps 1 or √2).
  const heap: [number, number][] = [[0, start]];
  const push = (d: number, i: number) => {
    heap.push([d, i]);
    let k = heap.length - 1;
    while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1, r = l + 1;
        let m = k;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k], heap[m]]; k = m;
      }
    }
    return top;
  };
  let end = start;
  while (heap.length) {
    const [d, i] = pop();
    if (d > dist[i]) continue;
    if (d > dist[end] || (d === dist[end] && i < end)) end = i;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const j = i + dy * W + dx;
      if (j < 0 || j >= g.length || !g[j]) continue;
      const nd = d + (dx && dy ? Math.SQRT2 : 1);
      if (nd < dist[j]) { dist[j] = nd; parent[j] = i; push(nd, j); }
    }
  }
  return { end, parent, dist };
}

function smooth(a: number[], stride: number, passes: number, window: number): number[] {
  let cur = a.slice();
  const n = cur.length / stride;
  for (let p = 0; p < passes; p++) {
    const next = cur.slice();
    for (let i = 1; i < n - 1; i++) {
      for (let k = 0; k < stride; k++) {
        let s = 0, c = 0;
        for (let w = -window; w <= window; w++) {
          const j = Math.min(n - 1, Math.max(0, i + w));
          s += cur[j * stride + k]; c++;
        }
        next[i * stride + k] = s / c;
      }
    }
    cur = next;
  }
  return cur;
}

export function centerline(shape: ComponentShape): Centerline | null {
  if (cache.has(shape)) return cache.get(shape)!;
  const result = computeCenterline(shape);
  cache.set(shape, result);
  return result;
}

function computeCenterline(shape: ComponentShape): Centerline | null {
  const rings = shape.rings;
  const outer = rings[0];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < outer.length; i += 2) {
    minX = Math.min(minX, outer[i]); maxX = Math.max(maxX, outer[i]); minY = Math.min(minY, outer[i + 1]); maxY = Math.max(maxY, outer[i + 1]);
  }
  const span = Math.max(maxX - minX, maxY - minY);
  if (!(span > 4)) return null;
  const c = Math.max(0.5, span / 140);
  const W = Math.ceil((maxX - minX) / c) + 3, H = Math.ceil((maxY - minY) / c) + 3;
  const x0 = minX - c, y0 = minY - c;
  const grid = new Uint8Array(W * H);
  let area = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (insideRings(x0 + (x + 0.5) * c, y0 + (y + 0.5) * c, rings)) { grid[y * W + x] = 1; area++; }
  }
  if (area < 8) return null;
  const inside = grid.slice();
  thin(grid, W, H);
  let start = -1;
  for (let i = 0; i < grid.length; i++) if (grid[i]) { start = i; break; }
  if (start < 0) return null;
  const a = farthest(grid, W, start).end;
  const fb = farthest(grid, W, a);
  const cells: number[] = [];
  for (let i = fb.end; i >= 0; i = fb.parent[i]) { cells.push(i); if (i === a) break; }
  if (cells.length < 3) return null;
  let raw: number[] = [];
  for (const i of cells) { const x = i % W, y = (i - x) / W; raw.push(x0 + (x + 0.5) * c, y0 + (y + 0.5) * c); }
  raw = smooth(raw, 2, 3, 2);
  const edges = new EdgeIndex(rings);
  // resample by arc length
  let L = 0;
  const cum = [0];
  for (let i = 1; i < raw.length / 2; i++) {
    L += Math.sqrt((raw[2 * i] - raw[2 * i - 2]) ** 2 + (raw[2 * i + 1] - raw[2 * i - 1]) ** 2);
    cum.push(L);
  }
  let rs = 0;
  for (let i = 0; i < raw.length / 2; i++) rs += edges.distance(raw[2 * i], raw[2 * i + 1]);
  const meanR0 = rs / (raw.length / 2);
  const step = Math.max(c, Math.min(meanR0 * 0.5, L / 12));
  const n = Math.min(400, Math.max(4, Math.round(L / step) + 1));
  const pts: number[] = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const s = (L * i) / (n - 1);
    while (k < cum.length - 2 && cum[k + 1] < s) k++;
    const t = cum[k + 1] > cum[k] ? (s - cum[k]) / (cum[k + 1] - cum[k]) : 0;
    pts.push(raw[2 * k] + t * (raw[2 * k + 2] - raw[2 * k]), raw[2 * k + 1] + t * (raw[2 * k + 3] - raw[2 * k + 1]));
  }
  let radii = [];
  for (let i = 0; i < n; i++) radii.push(Math.max(c * 0.5, edges.distance(pts[2 * i], pts[2 * i + 1])));
  radii = smooth(radii, 1, 2, 1);
  // Keep the cross-section smaller than the bend radius so the inside of a curve does not fold over.
  for (let i = 1; i < n - 1; i++) {
    const ax = pts[2 * i - 2], ay = pts[2 * i - 1], bx = pts[2 * i], by = pts[2 * i + 1], cx = pts[2 * i + 2], cy = pts[2 * i + 3];
    const ab = Math.hypot(bx - ax, by - ay), bc = Math.hypot(cx - bx, cy - by), ca = Math.hypot(ax - cx, ay - cy);
    const cross = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
    if (cross > 1e-9) radii[i] = Math.min(radii[i], 0.95 * ((ab * bc * ca) / (2 * cross)));
  }
  const meanRadius = radii.reduce((p, q) => p + q, 0) / n;
  // Coverage: share of the drawn cells inside the swept disks (+ end caps).
  const covered = new Uint8Array(W * H);
  for (let i = 0; i < n; i++) {
    const r = radii[i] * 1.1 + c;
    const gx = (pts[2 * i] - x0) / c, gy = (pts[2 * i + 1] - y0) / c, gr = r / c;
    for (let y = Math.max(0, Math.floor(gy - gr)); y <= Math.min(H - 1, Math.ceil(gy + gr)); y++) {
      for (let x = Math.max(0, Math.floor(gx - gr)); x <= Math.min(W - 1, Math.ceil(gx + gr)); x++) {
        if ((x + 0.5 - gx) ** 2 + (y + 0.5 - gy) ** 2 <= gr * gr) covered[y * W + x] = 1;
      }
    }
  }
  let hit = 0;
  for (let i = 0; i < inside.length; i++) if (inside[i] && covered[i]) hit++;
  const length = L + radii[0] + radii[n - 1];
  return { pts, radii, length, meanRadius, coverage: hit / area, elongation: length / Math.max(1e-6, 2 * meanRadius) };
}

export const tubeMethod: ConversionMethodImpl<TubeSettings> = {
  id: 'tube',
  label: 'Curved tube',

  check(shape) {
    const cl = centerline(shape);
    if (!cl) return 'No centre line could be found in this part.';
    if (cl.elongation < TUBE_MIN_ELONGATION) return `The part is not long and thin enough for a tube (length ${cl.elongation.toFixed(1)}× its width, needs ${TUBE_MIN_ELONGATION}×).`;
    if (cl.coverage < TUBE_MIN_COVERAGE) return `A single tube would cover only ${Math.round(cl.coverage * 100)}% of the drawing (needs ${Math.round(TUBE_MIN_COVERAGE * 100)}%): it probably branches or has parts that touch.`;
    return null;
  },

  estimateTriangles(shape, s) {
    const cl = centerline(shape);
    const M = Math.max(6, Math.round(s.segments));
    return ((cl ? cl.pts.length / 2 : 100) + 16) * M * 2;
  },

  build(shape, s, ctx) {
    const cl = centerline(shape)!;
    return sweep(cl, s, ctx, uvInset(shape));
  },

  materials(s, ctx) { return projectedMaterials(s, ctx); },
};

export function sweep(cl: Centerline, s: TubeSettings, ctx: MethodContext, inset: number): PartGeometry {
  const { frame } = ctx;
  const mpp = frame.metersPerPixel;
  let M = Math.max(6, Math.round(s.segments));
  if (M % 2) M++;
  const n = cl.pts.length / 2;
  const P = cl.pts, R = cl.radii;
  const tx: number[] = [], ty: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    const dx = P[2 * b] - P[2 * a], dy = P[2 * b + 1] - P[2 * a + 1];
    const l = Math.hypot(dx, dy) || 1;
    tx.push(dx / l); ty.push(dy / l);
  }
  // Rings: centre, in-plane normal, radius. Rounded caps add shrinking rings past each end.
  // Cap rings sample their texture centre `inset` back from the tip, so the outline there is not smeared.
  const rings: { x: number; y: number; nx: number; ny: number; r: number; ux: number; uy: number }[] = [];
  const K = Math.max(3, M / 4);
  for (let k = K; k >= 1; k--) {
    const phi = (k / K) * (Math.PI / 2);
    const r = k === K ? 0 : R[0] * Math.cos(phi);
    const back = Math.max(0, R[0] * Math.sin(phi) - inset);
    rings.push({ x: P[0] - tx[0] * R[0] * Math.sin(phi), y: P[1] - ty[0] * R[0] * Math.sin(phi), nx: -ty[0], ny: tx[0], r, ux: P[0] - tx[0] * back, uy: P[1] - ty[0] * back });
  }
  for (let i = 0; i < n; i++) rings.push({ x: P[2 * i], y: P[2 * i + 1], nx: -ty[i], ny: tx[i], r: R[i], ux: P[2 * i], uy: P[2 * i + 1] });
  const e = n - 1;
  for (let k = 1; k <= K; k++) {
    const phi = (k / K) * (Math.PI / 2);
    const r = k === K ? 0 : R[e] * Math.cos(phi);
    const back = Math.max(0, R[e] * Math.sin(phi) - inset);
    rings.push({ x: P[2 * e] + tx[e] * R[e] * Math.sin(phi), y: P[2 * e + 1] + ty[e] * R[e] * Math.sin(phi), nx: -ty[e], ny: tx[e], r, ux: P[2 * e] + tx[e] * back, uy: P[2 * e + 1] + ty[e] * back });
  }
  const mb = new MeshBuilder();
  const loops = rings.map((g) => {
    if (g.r <= 0) return [mb.vertex(worldX(frame, g.x), worldY(frame, g.y), 0, texU(frame, g.ux), texV(frame, g.uy))];
    const out: number[] = [];
    const ru = Math.max(0, g.r - inset);
    for (let j = 0; j < M; j++) {
      const t = (j / M) * Math.PI * 2;
      const c = Math.cos(t), sn = Math.sin(t);
      const x = g.x + g.nx * g.r * c, y = g.y + g.ny * g.r * c;
      out.push(mb.vertex(worldX(frame, x), worldY(frame, y), g.r * sn * s.depthRatio * mpp,
        texU(frame, g.ux + g.nx * ru * c), texV(frame, g.uy + g.ny * ru * c)));
    }
    return out;
  });
  for (let i = 1; i < loops.length; i++) {
    const L1 = loops[i - 1], L2 = loops[i];
    for (let j = 0; j < M; j++) {
      const j1 = (j + 1) % M;
      const group = j < M / 2 ? 'front' : 'back';
      if (L1.length === 1) { mb.tri(group, L1[0], L2[j], L2[j1]); continue; }
      if (L2.length === 1) { mb.tri(group, L1[j], L2[0], L1[j1]); continue; }
      mb.tri(group, L1[j], L2[j], L2[j1]); mb.tri(group, L1[j], L2[j1], L1[j1]);
    }
  }
  const g = mb.finish();
  const wp = (i: number): [number, number, number] => [worldX(frame, P[2 * i]), worldY(frame, P[2 * i + 1]), 0];
  const collision: NonNullable<PartGeometry['collision']> = [];
  const stride = Math.max(1, Math.round(n / 16));
  for (let i = 0; i < n - 1; i += stride) {
    const j = Math.min(n - 1, i + stride);
    let r = 0;
    for (let k = i; k <= j; k++) r = Math.max(r, R[k]);
    collision.push({ kind: 'capsule', a: wp(i), b: wp(j), radius: r * mpp });
  }
  g.collision = collision;
  const spinePts: number[] = [];
  for (let i = 0; i < n; i++) spinePts.push(...wp(i));
  g.spine = { points: spinePts, radii: R.map((r) => r * mpp) };
  return g;
}
