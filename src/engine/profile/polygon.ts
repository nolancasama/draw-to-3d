/**
 * Planar polygon helpers for profile solids. Written to be ported line-for-line to
 * GDScript (godot/addons/draw_to_3d/profile_polygon.gd): plain number arrays, fixed
 * iteration order, no library calls. Keep the two files in step.
 */
import type { Pt } from './types';

/** sqrt(x² + y²) written out (not Math.hypot) so the GDScript port matches bit for bit. */
export function hyp(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

export function orient(a: Pt, b: Pt, c: Pt): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

export function signedArea(ring: Pt[]): number {
  let s = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s * 0.5;
}

export function perimeter(ring: Pt[]): number {
  let s = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    s += hyp(b[0] - a[0], b[1] - a[1]);
  }
  return s;
}

/** Drops repeated points, the closing duplicate and collinear/spike vertices. */
export function cleanRing(ring: Pt[], eps: number): Pt[] {
  const out: Pt[] = [];
  for (const p of ring) {
    if (out.length > 0) {
      const q = out[out.length - 1];
      if (hyp(p[0] - q[0], p[1] - q[1]) <= eps) continue;
    }
    out.push([p[0], p[1]]);
  }
  if (out.length > 1) {
    const f = out[0], l = out[out.length - 1];
    if (hyp(f[0] - l[0], f[1] - l[1]) <= eps) out.pop();
  }
  let changed = true;
  while (changed && out.length >= 3) {
    changed = false;
    let i = 0;
    while (i < out.length && out.length >= 3) {
      const n = out.length;
      const a = out[(i - 1 + n) % n], b = out[i], c = out[(i + 1) % n];
      const lab = hyp(b[0] - a[0], b[1] - a[1]);
      const lbc = hyp(c[0] - b[0], c[1] - b[1]);
      const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (lab <= eps || lbc <= eps || Math.abs(cr) <= 1e-7 * lab * lbc) {
        out.splice(i, 1);
        changed = true;
      } else {
        i += 1;
      }
    }
  }
  return out;
}

function pointSegmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = 0;
  if (len2 > 0) t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return hyp(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Closed-ring Douglas–Peucker, anchored at point 0 and the point farthest from it. */
export function simplifyRing(ring: Pt[], tol: number): Pt[] {
  const n = ring.length;
  if (n <= 4 || !(tol > 0)) return ring.map((p) => [p[0], p[1]] as Pt);
  let far = 0, best = -1;
  for (let i = 1; i < n; i++) {
    const d = hyp(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]);
    if (d > best) { best = d; far = i; }
  }
  const keep: boolean[] = new Array(n).fill(false);
  keep[0] = true;
  keep[far] = true;
  // Chains as (start, end) index pairs on the closed ring; end may wrap to n (== 0).
  const stack: [number, number][] = [[0, far], [far, n]];
  while (stack.length > 0) {
    const [s, e] = stack.pop()!;
    const a = ring[s % n], b = ring[e % n];
    let idx = -1, dmax = -1;
    for (let i = s + 1; i < e; i++) {
      const d = pointSegmentDistance(ring[i % n], a, b);
      if (d > dmax) { dmax = d; idx = i; }
    }
    if (idx >= 0 && dmax > tol) {
      keep[idx % n] = true;
      stack.push([s, idx]);
      stack.push([idx, e]);
    }
  }
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push([ring[i][0], ring[i][1]]);
  return out;
}

function onSegment(a: Pt, b: Pt, p: Pt): boolean {
  return Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0])
    && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
}

/** True when segments ab and cd intersect or touch. */
export function segmentsIntersect(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = orient(c, d, a), d2 = orient(c, d, b), d3 = orient(a, b, c), d4 = orient(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  if (d1 === 0 && onSegment(c, d, a)) return true;
  if (d2 === 0 && onSegment(c, d, b)) return true;
  if (d3 === 0 && onSegment(a, b, c)) return true;
  if (d4 === 0 && onSegment(a, b, d)) return true;
  return false;
}

/** True when segments ab and cd cross at a point interior to both (no touching). */
export function segmentsCrossProperly(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = orient(c, d, a), d2 = orient(c, d, b), d3 = orient(a, b, c), d4 = orient(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export function selfIntersects(ring: Pt[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsIntersect(a, b, ring[j], ring[(j + 1) % n])) return true;
    }
  }
  return false;
}

export function ringsIntersect(r: Pt[], s: Pt[]): boolean {
  for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length];
    for (let j = 0; j < s.length; j++) {
      if (segmentsIntersect(a, b, s[j], s[(j + 1) % s.length])) return true;
    }
  }
  return false;
}

/** Even–odd point in polygon. */
export function pointInRing(p: Pt, ring: Pt[]): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > p[1]) !== (b[1] > p[1])) {
      const x = ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0];
      if (p[0] < x) inside = !inside;
    }
  }
  return inside;
}

function inCone(u: Pt, v: Pt, w: Pt, p: Pt): boolean {
  if (orient(u, v, w) > 0) return orient(u, v, p) > 0 && orient(v, w, p) > 0;
  return !(orient(u, v, p) <= 0 && orient(v, w, p) <= 0);
}

export interface Triangulation {
  /** All points referenced by `triangles` (outer first, then holes in input order). */
  points: Pt[];
  /** Index triples, CCW. */
  triangles: number[];
  /** Holes that could not be bridged (indices into the holes array). */
  droppedHoles: number[];
  /** Ear clipping needed a degenerate-vertex fallback. */
  fallback: boolean;
}

/**
 * Ear clipping of a CCW outer ring with CW holes. Holes are joined to the outline by
 * a zero-width bridge to the nearest visible vertex (the bridge reuses vertex indices,
 * so it lies in the interior and Hertel–Mehlhorn may merge across it).
 */
export function triangulate(outer: Pt[], holes: Pt[][]): Triangulation {
  const points: Pt[] = outer.map((p) => [p[0], p[1]] as Pt);
  let poly: number[] = outer.map((_, i) => i);
  const holeIdx: number[][] = [];
  for (const h of holes) {
    const start = points.length;
    const ids: number[] = [];
    for (let i = 0; i < h.length; i++) { points.push([h[i][0], h[i][1]]); ids.push(start + i); }
    holeIdx.push(ids);
  }
  // Bridge holes in order of descending max x (ties: input order).
  const order: number[] = holes.map((_, i) => i);
  const maxX = holes.map((h) => { let m = -Infinity; for (const p of h) if (p[0] > m) m = p[0]; return m; });
  order.sort((a, b) => (maxX[b] - maxX[a]) || (a - b));
  const dropped: number[] = [];
  const bridged: boolean[] = holes.map(() => false);
  for (const hi of order) {
    const ids = holeIdx[hi];
    let mi = 0;
    for (let i = 1; i < ids.length; i++) if (points[ids[i]][0] > points[ids[mi]][0]) mi = i;
    const M = points[ids[mi]];
    let bestK = -1, bestD = Infinity;
    for (let k = 0; k < poly.length; k++) {
      const P = points[poly[k]];
      const d = hyp(P[0] - M[0], P[1] - M[1]);
      if (!(d < bestD)) continue;
      const n = poly.length;
      if (!inCone(points[poly[(k - 1 + n) % n]], P, points[poly[(k + 1) % n]], M)) continue;
      let blocked = false;
      for (let e = 0; e < n && !blocked; e++) {
        const a = points[poly[e]], b = points[poly[(e + 1) % n]];
        if (segmentsCrossProperly(M, P, a, b)) blocked = true;
      }
      for (let h2 = 0; h2 < holes.length && !blocked; h2++) {
        if (bridged[h2]) continue;
        const r = holeIdx[h2];
        for (let e = 0; e < r.length && !blocked; e++) {
          const a = points[r[e]], b = points[r[(e + 1) % r.length]];
          if (segmentsCrossProperly(M, P, a, b)) blocked = true;
        }
      }
      if (!blocked) { bestD = d; bestK = k; }
    }
    if (bestK < 0) { dropped.push(hi); continue; }
    const cycle: number[] = [];
    for (let i = 0; i <= ids.length; i++) cycle.push(ids[(mi + i) % ids.length]);
    poly = [...poly.slice(0, bestK + 1), ...cycle, poly[bestK], ...poly.slice(bestK + 1)];
    bridged[hi] = true;
  }
  const triangles: number[] = [];
  let fallback = false;
  const V = poly.slice();
  let start = 0;
  while (V.length > 3) {
    const n = V.length;
    let clipped = false;
    for (let s = 0; s < n; s++) {
      const k = (start + s) % n;
      const ia = V[(k - 1 + n) % n], ib = V[k], ic = V[(k + 1) % n];
      const a = points[ia], b = points[ib], c = points[ic];
      if (!(orient(a, b, c) > 0)) continue;
      const minx = Math.min(a[0], b[0], c[0]), maxx = Math.max(a[0], b[0], c[0]);
      const miny = Math.min(a[1], b[1], c[1]), maxy = Math.max(a[1], b[1], c[1]);
      let ear = true;
      for (let j = 0; j < n; j++) {
        const iv = V[j];
        if (iv === ia || iv === ib || iv === ic) continue;
        const p = points[iv];
        if (p[0] < minx || p[0] > maxx || p[1] < miny || p[1] > maxy) continue;
        if ((p[0] === a[0] && p[1] === a[1]) || (p[0] === b[0] && p[1] === b[1]) || (p[0] === c[0] && p[1] === c[1])) continue;
        if (orient(a, b, p) >= 0 && orient(b, c, p) >= 0 && orient(c, a, p) >= 0) { ear = false; break; }
      }
      if (!ear) continue;
      triangles.push(ia, ib, ic);
      V.splice(k, 1);
      start = k % V.length;
      clipped = true;
      break;
    }
    if (clipped) continue;
    // Numerical fallback: drop the vertex with the largest turn; emit it only if convex.
    fallback = true;
    let bk = 0, bo = -Infinity;
    for (let k = 0; k < n; k++) {
      const o = orient(points[V[(k - 1 + n) % n]], points[V[k]], points[V[(k + 1) % n]]);
      if (o > bo) { bo = o; bk = k; }
    }
    if (bo > 0) triangles.push(V[(bk - 1 + n) % n], V[bk], V[(bk + 1) % n]);
    V.splice(bk, 1);
    start = bk % V.length;
  }
  if (V.length === 3 && orient(points[V[0]], points[V[1]], points[V[2]]) > 0) triangles.push(V[0], V[1], V[2]);
  return { points, triangles, droppedHoles: dropped, fallback };
}

/**
 * Hertel–Mehlhorn: merge triangles across shared diagonals while the union stays
 * convex. Each diagonal is considered once, in discovery order. Returns CCW convex
 * polygons as point-index lists.
 */
export function mergeConvex(points: Pt[], triangles: number[]): number[][] {
  const pieces: number[][] = [];
  const parent: number[] = [];
  const edgeOwner = new Map<string, number>();
  const diagonals: [number, number, number, number][] = []; // triA, triB, u, v (u->v in triB)
  const tcount = triangles.length / 3;
  for (let t = 0; t < tcount; t++) {
    const tri = [triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2]];
    pieces.push(tri);
    parent.push(t);
    for (let e = 0; e < 3; e++) {
      const u = tri[e], v = tri[(e + 1) % 3];
      const rev = edgeOwner.get(v + ',' + u);
      if (rev !== undefined) diagonals.push([rev, t, u, v]);
      else edgeOwner.set(u + ',' + v, t);
    }
  }
  const find = (x: number): number => { while (parent[x] !== x) x = parent[x]; return x; };
  for (const [ta, tb, u, v] of diagonals) {
    const pa = find(ta), pb = find(tb);
    if (pa === pb) continue;
    const A = pieces[pa], B = pieces[pb];
    // A holds directed edge v->u, B holds u->v.
    let ia = -1;
    for (let i = 0; i < A.length; i++) if (A[i] === v && A[(i + 1) % A.length] === u) { ia = i; break; }
    let ib = -1;
    for (let i = 0; i < B.length; i++) if (B[i] === u && B[(i + 1) % B.length] === v) { ib = i; break; }
    if (ia < 0 || ib < 0) continue;
    // Rotate A to start at u and end at v; append B's vertices strictly between v and u.
    const merged: number[] = [];
    for (let i = 0; i < A.length; i++) merged.push(A[(ia + 1 + i) % A.length]);
    for (let i = 2; i < B.length; i++) merged.push(B[(ib + i) % B.length]);
    const m = merged.length;
    // Only the two junction vertices can have become reflex.
    const iu = 0, iv = A.length - 1;
    const okU = orient(points[merged[(iu - 1 + m) % m]], points[merged[iu]], points[merged[(iu + 1) % m]]) >= 0;
    const okV = orient(points[merged[(iv - 1 + m) % m]], points[merged[iv]], points[merged[(iv + 1) % m]]) >= 0;
    if (!okU || !okV) continue;
    pieces[pa] = merged;
    parent[pb] = pa;
  }
  const out: number[][] = [];
  for (let t = 0; t < tcount; t++) if (find(t) === t) out.push(pieces[t]);
  return out;
}
