// Foreground field, downsampling, connected components and distance transforms.
import type { ExtractionSettings, RasterImage } from '../types';

export interface Field {
  width: number;
  height: number;
  /** Foreground strength 0..1 (alpha, zeroed where background-keyed). */
  value: Float32Array;
  /** iso level corresponding to the alpha threshold. */
  iso: number;
  /** Analysis px -> document px. */
  scale: number;
  /** Document-resolution mask of pixels removed by the background key (null if no key). */
  keyed: Uint8Array | null;
}

export interface Mask { width: number; height: number; data: Uint8Array }

/** Builds the analysis field from a document raster. */
export function buildField(img: RasterImage, ex: ExtractionSettings): Field {
  const W = img.width, H = img.height, d = img.data;
  const keyed = backgroundKeyMask(img, ex);
  const k = Math.max(1, Math.ceil(Math.max(W, H) / Math.max(16, ex.analysisResolution)));
  const aw = Math.ceil(W / k), ah = Math.ceil(H / k);
  const value = new Float32Array(aw * ah);
  const inv = 1 / (k * k * 255);
  for (let y = 0; y < H; y++) {
    const ay = (y / k) | 0;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (keyed && keyed[i]) continue;
      const a = d[i * 4 + 3];
      if (a) value[ay * aw + ((x / k) | 0)] += a * inv;
    }
  }
  return { width: aw, height: ah, value, iso: ex.alphaThreshold / 255, scale: k, keyed };
}

function backgroundKeyMask(img: RasterImage, ex: ExtractionSettings): Uint8Array | null {
  const key = ex.backgroundKey;
  if (!key) return null;
  const W = img.width, H = img.height, d = img.data;
  const [kr, kg, kb] = key.color;
  const tol = key.tolerance;
  const near = (i: number) => {
    const p = i * 4;
    return Math.max(Math.abs(d[p] - kr), Math.abs(d[p + 1] - kg), Math.abs(d[p + 2] - kb)) <= tol;
  };
  const out = new Uint8Array(W * H);
  if (!key.connectedToBorderOnly) {
    for (let i = 0; i < W * H; i++) if (near(i)) out[i] = 1;
    return out;
  }
  const stack: number[] = [];
  const seed = (i: number) => { if (!out[i] && near(i)) { out[i] = 1; stack.push(i); } };
  for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W, y = (i - x) / W;
    if (x > 0) seed(i - 1); if (x < W - 1) seed(i + 1);
    if (y > 0) seed(i - W); if (y < H - 1) seed(i + W);
  }
  return out;
}

export function thresholdField(f: Field): Mask {
  const data = new Uint8Array(f.width * f.height);
  for (let i = 0; i < data.length; i++) data[i] = f.value[i] >= f.iso ? 1 : 0;
  return { width: f.width, height: f.height, data };
}

export interface Labels {
  /** 0 = none, otherwise component id 1..count */
  label: Int32Array;
  count: number;
  area: number[];      // index by id
  touchesBorder: boolean[];
}

/** Labels pixels equal to `on`. conn8 for foreground, 4 for background (dual topology). */
export function labelComponents(m: Mask, on: 0 | 1, conn8: boolean): Labels {
  const W = m.width, H = m.height, data = m.data;
  const label = new Int32Array(W * H);
  const area: number[] = [0];
  const touches: boolean[] = [false];
  let count = 0;
  const stack: number[] = [];
  for (let start = 0; start < W * H; start++) {
    if (data[start] !== on || label[start]) continue;
    count++;
    let a = 0, border = false;
    label[start] = count;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      a++;
      const x = i % W, y = (i - x) / W;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) border = true;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx === 0 && dy === 0) || (!conn8 && dx !== 0 && dy !== 0)) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= W) continue;
          const n = ny * W + nx;
          if (data[n] === on && !label[n]) { label[n] = count; stack.push(n); }
        }
      }
    }
    area.push(a);
    touches.push(border);
  }
  return { label, count, area, touchesBorder: touches };
}

/** Exact squared Euclidean distance from each pixel to the nearest pixel where target[i] === 1
 *  (Felzenszwalb–Huttenlocher). Pixels outside the grid are never targets. */
export function squaredDistance(target: Uint8Array, W: number, H: number): Float64Array {
  const INF = 1e20;
  const out = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = target[i] ? 0 : INF;
  const n = Math.max(W, H);
  const f = new Float64Array(n), dd = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n);
  // 1D lower envelope of parabolas over f[0..len), result in dd.
  const pass = (len: number) => {
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      dd[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  };
  for (let x = 0; x < W; x++) {
    let any = false;
    for (let i = 0; i < H; i++) { f[i] = out[i * W + x]; if (f[i] === 0) any = true; }
    if (!any) continue; // column stays INF; the row pass fills it in
    pass(H);
    for (let i = 0; i < H; i++) out[i * W + x] = dd[i];
  }
  for (let y = 0; y < H; y++) {
    const o = y * W;
    for (let i = 0; i < W; i++) f[i] = out[o + i];
    pass(W);
    for (let i = 0; i < W; i++) out[o + i] = dd[i];
  }
  return out;
}
