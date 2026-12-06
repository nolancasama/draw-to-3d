import type { RasterImage, RGBA } from '../types';

/**
 * Full-resolution texture: visible colours kept, fully transparent pixels take the average
 * colour of already-coloured 4-neighbours in breadth-first rings (colour bleed), alpha 255.
 * Pixels flagged in `paperMask` (analysis grid, scale k) whose alpha is below threshold get
 * the paper colour (regions added by "fill enclosed" / "fill holes").
 */
export function buildTexture(img: RasterImage, paper: RGBA, paperMask: Uint8Array | null, maskW: number,
  scale: number, alphaThreshold: number, keyed: Uint8Array | null = null): RasterImage {
  const W = img.width, H = img.height, s = img.data;
  const out = new Uint8ClampedArray(W * H * 4);
  const known = new Uint8Array(W * H);
  let anyKnown = false;
  for (let i = 0; i < W * H; i++) {
    const p = i * 4;
    // background-keyed pixels are not part of the object: let object colours bleed into them
    if (keyed && keyed[i]) continue;
    if (paperMask && s[p + 3] < alphaThreshold) {
      const x = i % W, y = (i - x) / W;
      if (paperMask[((y / scale) | 0) * maskW + ((x / scale) | 0)]) {
        out[p] = paper[0]; out[p + 1] = paper[1]; out[p + 2] = paper[2]; out[p + 3] = 255;
        known[i] = 1; anyKnown = true;
        continue;
      }
    }
    if (s[p + 3] > 0) {
      out[p] = s[p]; out[p + 1] = s[p + 1]; out[p + 2] = s[p + 2]; out[p + 3] = 255;
      known[i] = 1; anyKnown = true;
    }
  }
  if (!anyKnown) {
    for (let i = 0; i < W * H; i++) { out[i * 4] = paper[0]; out[i * 4 + 1] = paper[1]; out[i * 4 + 2] = paper[2]; out[i * 4 + 3] = 255; }
    return { width: W, height: H, data: out };
  }
  // Multi-source BFS in scan order: each unknown pixel copies the colour of the known
  // pixel that reached it first (nearest seed by 4-connected distance). O(N), typed arrays.
  const queue = new Int32Array(W * H);
  let head = 0, tail = 0;
  for (let i = 0; i < W * H; i++) if (known[i]) queue[tail++] = i;
  while (head < tail) {
    const i = queue[head++];
    const x = i % W;
    const p = i * 4;
    for (let k = 0; k < 4; k++) {
      let n: number;
      if (k === 0) { if (x === 0) continue; n = i - 1; }
      else if (k === 1) { if (x === W - 1) continue; n = i + 1; }
      else if (k === 2) { if (i < W) continue; n = i - W; }
      else { if (i >= W * (H - 1)) continue; n = i + W; }
      if (known[n]) continue;
      known[n] = 1;
      const q = n * 4;
      out[q] = out[p]; out[q + 1] = out[p + 1]; out[q + 2] = out[p + 2]; out[q + 3] = 255;
      queue[tail++] = n;
    }
  }
  return { width: W, height: H, data: out };
}
