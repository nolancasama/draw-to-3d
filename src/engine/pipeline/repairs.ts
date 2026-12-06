// Requested (user/preset) repairs on the analysis mask. Each one logs what it changed.
import type { RepairRecord, RepairSettings } from '../types';
import { labelComponents, squaredDistance, type Mask } from './mask';

export interface RepairOutcome {
  mask: Mask;
  /** 1 where a repair changed the pixel. */
  changed: Uint8Array;
  /** 1 where a repair filled an enclosed/small hole (texture uses paper colour there). */
  filledHoles: Uint8Array;
  records: RepairRecord[];
}

export function applyRepairs(input: Mask, r: RepairSettings, scale: number): RepairOutcome {
  const W = input.width, H = input.height;
  let data: Uint8Array = input.data.slice();
  const filledHoles = new Uint8Array(W * H);
  const records: RepairRecord[] = [];
  const px2 = scale * scale;

  const radius = Math.round(r.closeGapsRadius / scale);
  if (r.closeGapsRadius > 0 && radius >= 1) {
    const closed = closeMask(data, W, H, radius);
    let added = 0;
    for (let i = 0; i < W * H; i++) if (closed[i] && !data[i]) added++;
    if (added > 0) {
      records.push({ kind: 'close-gaps', origin: 'requested', amount: added * px2,
        description: `Closed gaps up to ${r.closeGapsRadius} px wide (${added * px2} px² added).` });
      data = closed;
    }
  }

  if (r.removeSpecksBelowArea > 0) {
    const lab = labelComponents({ width: W, height: H, data }, 1, true);
    const remove = new Uint8Array(lab.count + 1);
    let n = 0, area = 0;
    for (let id = 1; id <= lab.count; id++) {
      if (lab.area[id] * px2 < r.removeSpecksBelowArea) { remove[id] = 1; n++; area += lab.area[id]; }
    }
    if (n > 0) {
      for (let i = 0; i < W * H; i++) if (remove[lab.label[i]]) data[i] = 0;
      records.push({ kind: 'remove-specks', origin: 'requested', amount: area * px2,
        description: `Removed ${n} stray mark${n === 1 ? '' : 's'} smaller than ${r.removeSpecksBelowArea} px².` });
    }
  }

  const fillHoles = (limit: number, kind: string, describe: (n: number) => string) => {
    const lab = labelComponents({ width: W, height: H, data }, 0, false);
    let n = 0, area = 0;
    const fill = new Uint8Array(lab.count + 1);
    for (let id = 1; id <= lab.count; id++) {
      if (lab.touchesBorder[id]) continue;
      if (lab.area[id] * px2 < limit) { fill[id] = 1; n++; area += lab.area[id]; }
    }
    if (n === 0) return;
    for (let i = 0; i < W * H; i++) if (fill[lab.label[i]]) { data[i] = 1; filledHoles[i] = 1; }
    records.push({ kind, origin: 'requested', amount: area * px2, description: describe(n) });
  };
  if (r.fillHolesBelowArea > 0) {
    fillHoles(r.fillHolesBelowArea, 'fill-holes', (n) => `Filled ${n} small hole${n === 1 ? '' : 's'} under ${r.fillHolesBelowArea} px².`);
  }
  if (r.fillEnclosedRegions) {
    fillHoles(Infinity, 'fill-enclosed', (n) => `Filled ${n} enclosed region${n === 1 ? '' : 's'} (outline treated as solid).`);
  }

  const changed = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (data[i] !== input.data[i]) changed[i] = 1;
  return { mask: { width: W, height: H, data }, changed, filledHoles, records };
}

/** Morphological closing with a disk, on a grid padded so shapes at the edge aren't eaten. */
function closeMask(data: Uint8Array, W: number, H: number, r: number): Uint8Array {
  const P = r + 1;
  const PW = W + 2 * P, PH = H + 2 * P;
  const padded = new Uint8Array(PW * PH);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) padded[(y + P) * PW + x + P] = data[y * W + x];
  const r2 = r * r;
  const toFg = squaredDistance(padded, PW, PH);
  const dil = new Uint8Array(PW * PH);
  for (let i = 0; i < PW * PH; i++) dil[i] = toFg[i] <= r2 ? 1 : 0;
  const bg = new Uint8Array(PW * PH);
  for (let i = 0; i < PW * PH; i++) bg[i] = dil[i] ? 0 : 1;
  const toBg = squaredDistance(bg, PW, PH);
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y + P) * PW + x + P;
    out[y * W + x] = toBg[i] > r2 || data[y * W + x] ? 1 : 0;
  }
  return out;
}
