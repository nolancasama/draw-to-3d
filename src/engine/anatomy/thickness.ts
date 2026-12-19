// Depth field for anatomical reconstruction: the whole animal is inflated as ONE surface from its
// drawn outline, and this field decides how deep each point is.
//
// - Local radius R(p): the radius of the largest disc inside the silhouette that covers p ("local
//   thickness"). With height sqrt(R² − (R − d)²), d = distance to the outline, every limb, the head and
//   the torso get a round cross-section at their own drawn width, instead of a single global profile
//   that makes thin legs as deep as the body.
// - Role depth k(p): how round each part is (torso a little narrower than tall, ears thin).
// - Both are blurred across part boundaries, so a leg widens smoothly into the body (a fillet) and
//   the head flows into the neck; there are no separate meshes to join.
import { squaredDistance } from '../pipeline/mask';
import type { AnatomyRole } from '../types';
import type { AnatomyLayout } from './layout';

/** Depth of each role relative to its drawn width (1 = round cross-section). */
export const ROLE_DEPTH: Partial<Record<AnatomyRole, number>> = {
  torso: 0.78, body: 0.78, head: 0.9, neck: 0.85, muzzle: 0.85, ear: 0.3, leg: 0.95, arm: 0.95, tail: 1, trunk: 1,
};
const DEFAULT_DEPTH = 0.8;
/** Join blend width, as a share of the root (torso) radius. */
export const BLEND_SHARE = 0.3;

export interface ThicknessField {
  width: number;
  height: number;
  /** Document px per analysis px. */
  scale: number;
  /** Smoothed local radius (analysis px) and role depth per analysis pixel; filled a few px outside. */
  radius: Float32Array;
  depth: Float32Array;
  /** Distance to the outline, analysis px (0 outside the silhouette). */
  dist: Float32Array;
  /** Region index (1-based, as layout.debug.labels) of every pixel, nearest region outside the silhouette. */
  nearest: Int32Array;
  /** Root radius, analysis px (the torso's largest inscribed radius). */
  rootRadius: number;
  /** Join blend width, analysis px. */
  blend: number;
  /** Half-depth in metres at document point (x, y), `d` document px inside the outline. */
  heightAt: (x: number, y: number, d: number) => number;
}

/** Masked separable box blur (`passes` times): averages only over mask pixels. */
function maskedBlur(v: Float32Array, mask: Uint8Array, W: number, H: number, r: number, passes: number): Float32Array {
  if (r < 1) return v.slice();
  let val = new Float32Array(v.length), wt = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) { wt[i] = mask[i]; val[i] = mask[i] ? v[i] : 0; }
  const tmpV = new Float32Array(v.length), tmpW = new Float32Array(v.length);
  const line = (src: Float32Array, dst: Float32Array, n: number, at: (k: number) => number) => {
    let s = 0;
    for (let k = -r; k <= r; k++) if (k >= 0 && k < n) s += src[at(k)];
    for (let k = 0; k < n; k++) {
      dst[at(k)] = s;
      const out = k - r, inn = k + r + 1;
      if (out >= 0) s -= src[at(out)];
      if (inn < n) s += src[at(inn)];
    }
  };
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < H; y++) { line(val, tmpV, W, (k) => y * W + k); line(wt, tmpW, W, (k) => y * W + k); }
    const nv = new Float32Array(v.length), nw = new Float32Array(v.length);
    for (let x = 0; x < W; x++) { line(tmpV, nv, H, (k) => k * W + x); line(tmpW, nw, H, (k) => k * W + x); }
    // Renormalise to a weighted mean inside the mask, then use it as the next pass's input.
    for (let i = 0; i < v.length; i++) { const m = mask[i] && nw[i] > 0 ? nv[i] / nw[i] : 0; val[i] = m * mask[i]; wt[i] = mask[i]; }
  }
  void tmpW;
  return val;
}

export function thicknessField(layout: AnatomyLayout, metersPerPixel: number): ThicknessField {
  const L = layout.debug.labels, W = L.width, H = L.height, N = W * H, scale = layout.boundaryInk.scale;
  const inside = new Uint8Array(N), bg = new Uint8Array(N);
  for (let i = 0; i < N; i++) { inside[i] = L.data[i] > 0 ? 1 : 0; bg[i] = 1 - inside[i]; }
  const d2 = squaredDistance(bg, W, H);
  const dist = new Float32Array(N);
  for (let i = 0; i < N; i++) dist[i] = inside[i] ? Math.sqrt(d2[i]) : 0;

  // Local thickness: every ridge pixel (a local maximum of the distance) paints its inscribed disc.
  const R = new Float32Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, r = dist[i];
    if (r < 1) continue;
    let ridge = true;
    for (let dy = -1; dy <= 1 && ridge; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if ((dx || dy) && xx >= 0 && yy >= 0 && xx < W && yy < H && dist[yy * W + xx] > r) { ridge = false; break; }
    }
    if (!ridge) continue;
    const rr = Math.ceil(r), r2 = r * r;
    for (let dy = -rr; dy <= rr; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= H) continue;
      const span = Math.floor(Math.sqrt(Math.max(0, r2 - dy * dy)));
      for (let dx = -span; dx <= span; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= W) continue;
        const j = yy * W + xx;
        if (inside[j] && R[j] < r) R[j] = r;
      }
    }
  }
  for (let i = 0; i < N; i++) if (inside[i] && R[i] < dist[i]) R[i] = dist[i];

  // Role depth per region.
  const roleOf = new Map<string, AnatomyRole>(layout.parts.map((p) => [p.id, p.role]));
  const regionK = layout.debug.regions.map((r) => (r.partId ? ROLE_DEPTH[roleOf.get(r.partId) ?? 'torso'] : undefined) ?? DEFAULT_DEPTH);
  const K = new Float32Array(N);
  for (let i = 0; i < N; i++) if (inside[i]) K[i] = regionK[L.data[i] - 1] ?? DEFAULT_DEPTH;

  const root = layout.parts.find((p) => p.parent === null);
  const rootIdx = root ? layout.debug.regions.findIndex((r) => r.partId === root.id) + 1 : 0;
  let rootRadius = 0;
  for (let i = 0; i < N; i++) if (L.data[i] === rootIdx && dist[i] > rootRadius) rootRadius = dist[i];
  if (!rootRadius) for (let i = 0; i < N; i++) rootRadius = Math.max(rootRadius, dist[i]);
  const blend = Math.max(2, Math.round(BLEND_SHARE * rootRadius));
  const radius = maskedBlur(R, inside, W, H, Math.round(blend / 2), 2);
  // Role depth blends over a shorter distance so small parts (ears) keep their own depth.
  const depth = maskedBlur(K, inside, W, H, Math.max(1, Math.round(blend / 4)), 2);

  // Nearest region (and its values) for every pixel: the mesh outline is traced at full resolution and
  // can fall just outside the analysis silhouette.
  const nearest = new Int32Array(N);
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  for (let i = 0; i < N; i++) if (inside[i]) { nearest[i] = L.data[i]; queue[tail++] = i; }
  while (head < tail) {
    const i = queue[head++], x = i % W;
    const go = (j: number) => {
      if (nearest[j]) return;
      nearest[j] = nearest[i]; radius[j] = radius[i]; depth[j] = depth[i];
      queue[tail++] = j;
    };
    if (x > 0) go(i - 1); if (x < W - 1) go(i + 1); if (i >= W) go(i - W); if (i < N - W) go(i + W);
  }

  const bilinear = (a: Float32Array, x: number, y: number) => {
    const fx = Math.max(0, Math.min(W - 1.001, x - 0.5)), fy = Math.max(0, Math.min(H - 1.001, y - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0, i = y0 * W + x0;
    return (a[i] * (1 - tx) + a[i + 1] * tx) * (1 - ty) + (a[i + W] * (1 - tx) + a[i + W + 1] * tx) * ty;
  };
  const heightAt = (x: number, y: number, d: number) => {
    const ax = x / scale, ay = y / scale;
    const k = bilinear(depth, ax, ay) || DEFAULT_DEPTH;
    const Rpx = Math.max(bilinear(radius, ax, ay) * scale, d, 1e-6);
    return k * Math.sqrt(Math.max(0, 2 * Rpx * d - d * d)) * metersPerPixel;
  };
  return { width: W, height: H, scale, radius, depth, dist, nearest, rootRadius, blend, heightAt };
}
