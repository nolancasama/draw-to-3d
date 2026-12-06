// Ring smoothing + Douglas–Peucker with a validity fallback.
import { signedArea } from './contours';

/** Laplacian smoothing (closed ring). strength 0..1 -> up to 3 iterations at lambda 0.5. */
export function smoothRing(p: Float64Array, strength: number): Float64Array {
  const iters = Math.round(Math.max(0, Math.min(1, strength)) * 3);
  const n = p.length / 2;
  if (iters === 0 || n < 4) return p;
  let cur = p.slice();
  let nxt = new Float64Array(p.length);
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < n; i++) {
      const a = (i + n - 1) % n, b = (i + 1) % n;
      nxt[2 * i] = cur[2 * i] + 0.5 * ((cur[2 * a] + cur[2 * b]) / 2 - cur[2 * i]);
      nxt[2 * i + 1] = cur[2 * i + 1] + 0.5 * ((cur[2 * a + 1] + cur[2 * b + 1]) / 2 - cur[2 * i + 1]);
    }
    [cur, nxt] = [nxt, cur];
  }
  return cur;
}

/** Closed-ring Douglas–Peucker anchored at point 0 and the point farthest from it. */
export function simplifyRing(p: Float64Array, tol: number): Float64Array {
  const n = p.length / 2;
  if (tol <= 0 || n <= 4) return removeDuplicates(p);
  let far = 0, best = -1;
  for (let i = 1; i < n; i++) {
    const dx = p[2 * i] - p[0], dy = p[2 * i + 1] - p[1];
    const d = dx * dx + dy * dy;
    if (d > best) { best = d; far = i; }
  }
  const keep = new Uint8Array(n);
  keep[0] = 1; keep[far] = 1;
  const tol2 = tol * tol;
  const stack: [number, number][] = [[0, far], [far, n]];
  while (stack.length) {
    const [a, bRaw] = stack.pop()!;
    const b = bRaw % n;
    if (bRaw - a < 2) continue;
    const ax = p[2 * a], ay = p[2 * a + 1], bx = p[2 * b], by = p[2 * b + 1];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let idx = -1, md = tol2;
    for (let i = a + 1; i < bRaw; i++) {
      const k = i % n;
      const px = p[2 * k] - ax, py = p[2 * k + 1] - ay;
      let d: number;
      if (len2 === 0) d = px * px + py * py;
      else { const c = px * dy - py * dx; d = (c * c) / len2; }
      if (d > md) { md = d; idx = i; }
    }
    if (idx >= 0) { keep[idx % n] = 1; stack.push([a, idx], [idx, bRaw]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[2 * i], p[2 * i + 1]);
  return removeDuplicates(Float64Array.from(out));
}

export function removeDuplicates(p: Float64Array): Float64Array {
  const n = p.length / 2;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = p[2 * i], y = p[2 * i + 1];
    const m = out.length;
    if (m >= 2 && Math.abs(out[m - 2] - x) < 1e-6 && Math.abs(out[m - 1] - y) < 1e-6) continue;
    out.push(x, y);
  }
  while (out.length >= 4 && Math.abs(out[0] - out[out.length - 2]) < 1e-6 && Math.abs(out[1] - out[out.length - 1]) < 1e-6) {
    out.length -= 2;
  }
  return Float64Array.from(out);
}

interface Seg { ring: number; i: number; x0: number; y0: number; x1: number; y1: number; minX: number; maxX: number }

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function segmentsTouch(a: Seg, b: Seg): boolean {
  const d1 = orient(a.x0, a.y0, a.x1, a.y1, b.x0, b.y0);
  const d2 = orient(a.x0, a.y0, a.x1, a.y1, b.x1, b.y1);
  const d3 = orient(b.x0, b.y0, b.x1, b.y1, a.x0, a.y0);
  const d4 = orient(b.x0, b.y0, b.x1, b.y1, a.x1, a.y1);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const on = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    Math.min(px, qx) <= rx && rx <= Math.max(px, qx) && Math.min(py, qy) <= ry && ry <= Math.max(py, qy);
  if (d1 === 0 && on(a.x0, a.y0, a.x1, a.y1, b.x0, b.y0)) return true;
  if (d2 === 0 && on(a.x0, a.y0, a.x1, a.y1, b.x1, b.y1)) return true;
  if (d3 === 0 && on(b.x0, b.y0, b.x1, b.y1, a.x0, a.y0)) return true;
  if (d4 === 0 && on(b.x0, b.y0, b.x1, b.y1, a.x1, a.y1)) return true;
  return false;
}

/** Returns the set of ring indices involved in any self- or mutual intersection. */
export function findIntersectingRings(rings: Float64Array[]): Set<number> {
  const segs: Seg[] = [];
  const lens: number[] = [];
  rings.forEach((p, r) => {
    const n = p.length / 2;
    lens[r] = n;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = p[2 * i], y0 = p[2 * i + 1], x1 = p[2 * j], y1 = p[2 * j + 1];
      segs.push({ ring: r, i, x0, y0, x1, y1, minX: Math.min(x0, x1), maxX: Math.max(x0, x1) });
    }
  });
  segs.sort((a, b) => a.minX - b.minX || a.ring - b.ring || a.i - b.i);
  const bad = new Set<number>();
  for (let s = 0; s < segs.length; s++) {
    const a = segs[s];
    for (let t = s + 1; t < segs.length && segs[t].minX <= a.maxX; t++) {
      const b = segs[t];
      if (Math.max(a.y0, a.y1) < Math.min(b.y0, b.y1) || Math.max(b.y0, b.y1) < Math.min(a.y0, a.y1)) continue;
      if (a.ring === b.ring) {
        const n = lens[a.ring];
        const di = Math.abs(a.i - b.i);
        if (di === 1 || di === n - 1) continue; // neighbours share an endpoint
      }
      if (segmentsTouch(a, b)) { bad.add(a.ring); bad.add(b.ring); }
    }
  }
  return bad;
}

export interface SimplifiedComponent {
  rings: Float64Array[];
  fallbacks: string[];
  dropped: { ring: number; reason: string }[];
}

/**
 * Smooth + simplify all rings of one component (index 0 = outer), then fall back per ring
 * (halving tolerance, then unsmoothed raw) until no ring crosses itself or another.
 */
export function simplifyComponent(raw: Float64Array[], tol: number, smoothing: number, componentIndex: number): SimplifiedComponent {
  const fallbacks: string[] = [];
  const levels: number[][] = raw.map(() => [] as number[]);
  // candidate tolerances per ring: tol, tol/2, ... (> 0.05), then 0 (smoothed), then raw
  const tols: number[] = [];
  for (let t = tol; t > 0.05; t /= 2) tols.push(t);
  tols.push(0);
  const smoothed = raw.map((p) => (smoothing > 0 ? smoothRing(p, smoothing) : p));
  const RAW = tols.length; // level index meaning "raw, unsmoothed"
  const level = raw.map(() => 0);
  const build = (r: number) => (level[r] >= RAW ? removeDuplicates(raw[r]) : simplifyRing(smoothed[r], tols[level[r]]));
  const rings = raw.map((_, r) => build(r));
  for (let guard = 0; guard < RAW + 2; guard++) {
    const bad = findIntersectingRings(rings);
    // rings too small to be valid count as bad too
    rings.forEach((p, r) => { if (p.length < 6 && level[r] < RAW) bad.add(r); });
    if (bad.size === 0) break;
    let progressed = false;
    for (const r of [...bad].sort((a, b) => a - b)) {
      if (level[r] >= RAW) continue;
      level[r]++;
      levels[r].push(level[r]);
      rings[r] = build(r);
      progressed = true;
    }
    if (!progressed) break;
  }
  level.forEach((l, r) => {
    if (l === 0) return;
    const what = l >= RAW ? 'unsimplified, unsmoothed contour' : `simplification tolerance ${tols[l].toFixed(3)} px`;
    fallbacks.push(`Component ${componentIndex}, ${r === 0 ? 'outline' : `hole ${r}`}: simplified shape crossed itself or a neighbour; used ${what}.`);
  });
  const dropped: { ring: number; reason: string }[] = [];
  const out: Float64Array[] = [];
  rings.forEach((p, r) => {
    if (p.length < 6) { dropped.push({ ring: r, reason: 'fewer than 3 points' }); out.push(new Float64Array(0)); return; }
    if (Math.abs(signedArea(p)) < 0.5) { dropped.push({ ring: r, reason: 'area below 0.5 px²' }); out.push(new Float64Array(0)); return; }
    out.push(p);
  });
  return { rings: out, fallbacks, dropped };
}
