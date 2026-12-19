// Width-profile neck finder for side-view bodies whose neck is too thick for the distance-field
// constriction stage (a horse's neck, a puppy's head drawn straight onto its body). Scans the torso's
// column thickness from its centre toward each end for a narrowing followed by a thick or raised mass:
// that mass is the head. A thin mass with no bulge is a tail and is left alone.
import type { Region } from './regions';

/** Mass beyond the neck, as a share of the torso: below this it is a bump, above the max a half-body. */
export const NECK_MIN_SHARE = 0.06;
export const NECK_MAX_SHARE = 0.45;
/** The neck must be at most this thick relative to the body's middle. */
export const NECK_MAX_RATIO = 0.85;

/**
 * Returns the label array with the head mass relabelled `headLabel`, or null when no end of the torso
 * looks like a head. Only torso pixels change; other regions keep their labels.
 */
export function splitHeadByProfile(labels: Int32Array, W: number, torso: Region, headLabel: number): Int32Array | null {
  const x0 = torso.minX, x1 = torso.maxX, n = x1 - x0 + 1;
  if (n < 8) return null;
  const thick = new Float64Array(n), top = new Float64Array(n).fill(Infinity), mass = new Float64Array(n);
  for (let y = torso.minY; y <= torso.maxY; y++) for (let x = x0; x <= x1; x++) {
    if (labels[y * W + x] !== torso.label) continue;
    thick[x - x0]++; mass[x - x0]++;
    if (y < top[x - x0]) top[x - x0] = y;
  }
  // Light smoothing so one ragged column is not a neck.
  const p = thick.map((_, i) => (thick[Math.max(0, i - 1)] + 2 * thick[i] + thick[Math.min(n - 1, i + 1)]) / 4);
  const mid = p.slice(Math.floor(n * 0.3), Math.ceil(n * 0.7)).sort((a, b) => a - b);
  const body = mid[mid.length >> 1] || 1;
  const backTop = (() => { const t = top.slice(Math.floor(n * 0.3), Math.ceil(n * 0.7)).filter(Number.isFinite).sort((a, b) => a - b); return t[t.length >> 1] ?? torso.minY; })();
  const total = mass.reduce((a, b) => a + b, 0);
  const c = Math.round(torso.x - x0);

  let best: { cut: number; dir: 1 | -1; score: number } | null = null;
  for (const dir of [1, -1] as const) {
    const end = dir === 1 ? n - 1 : 0;
    let beyond = 0;
    // Walk inward from the end, accumulating the mass beyond each candidate neck column.
    for (let i = end; dir === 1 ? i > c : i < c; i -= dir) {
      beyond += mass[i];
      const share = beyond / total;
      if (share < NECK_MIN_SHARE) continue;
      if (share > NECK_MAX_SHARE) break;
      const neck = p[i - dir] ?? p[i];
      if (neck > body * NECK_MAX_RATIO) continue;
      let bulge = 0, raised = Infinity;
      for (let j = i; dir === 1 ? j <= end : j >= end; j += dir) { bulge = Math.max(bulge, p[j]); raised = Math.min(raised, top[j]); }
      // A head is thick (not a thin tail) and either bulges past its neck or rises above the back.
      if (bulge < body * 0.45) continue;
      const bulges = bulge >= neck * 1.15, rises = raised < backTop - body * 0.15;
      if (!bulges && !rises) continue;
      const score = share * (1 - neck / body) * (rises ? 1.5 : 1) * (bulges ? 1.2 : 1);
      if (!best || score > best.score) best = { cut: x0 + i - dir, dir, score };
    }
  }
  if (!best) return null;
  // The head stays above the belly line: a front leg below the neck is not part of the head.
  const bottoms: number[] = [];
  for (let i = Math.floor(n * 0.3); i < Math.ceil(n * 0.7); i++) {
    for (let y = torso.maxY; y >= torso.minY; y--) if (labels[y * W + x0 + i] === torso.label) { bottoms.push(y); break; }
  }
  bottoms.sort((a, b) => a - b);
  const belly = bottoms.length ? bottoms[bottoms.length >> 1] : torso.maxY;
  const out = labels.slice();
  for (let y = torso.minY; y <= Math.min(torso.maxY, belly); y++) for (let x = x0; x <= x1; x++) {
    const k = y * W + x;
    if (out[k] === torso.label && (best.dir === 1 ? x > best.cut : x < best.cut)) out[k] = headLabel;
  }
  return out;
}
