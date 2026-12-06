// Marching squares on the analysis field.
// Topology: foreground 8-connected, background 4-connected. Saddle cells always join the
// two foreground corners, so each 8-connected component has exactly one outer ring and
// rings never cross. Rings are traced with the foreground on their LEFT as seen on screen:
// outer rings are counter-clockwise on screen, holes clockwise.
import type { Mask } from './mask';

export interface Ring {
  /** xy pairs in document px. */
  points: Float64Array;
  isHole: boolean;
  /** 0-based component index (into the 8-connected labelling of the mask). */
  component: number;
  /** Signed area in document px² using a y-up convention (outer > 0, hole < 0). */
  area: number;
}

/**
 * @param value  coverage field (analysis px)
 * @param mask   binary mask that decides inside/outside (must agree with value >= iso where unchanged)
 * @param changed pixels altered by repairs: their field value is forced to 0/1
 * @param labels 8-connected component labels of `mask` (1-based ids)
 */
export function traceRings(value: Float32Array, mask: Mask, changed: Uint8Array | null, iso: number,
  labels: Int32Array, scale: number): Ring[] {
  const W = mask.width, H = mask.height;
  const GW = W + 2, GH = H + 2;
  // padded sample grid
  const inside = new Uint8Array(GW * GH);
  const v = new Float32Array(GW * GH);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const s = y * W + x, g = (y + 1) * GW + x + 1;
    inside[g] = mask.data[s];
    let val = changed && changed[s] ? (mask.data[s] ? 1 : 0) : value[s];
    // keep the field consistent with the mask decision (repairs or rounding)
    if (mask.data[s] && val < iso) val = 1;
    if (!mask.data[s] && val >= iso) val = 0;
    v[g] = val;
  }
  const lab = new Int32Array(GW * GH);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) lab[(y + 1) * GW + x + 1] = labels[y * W + x];

  // Crossing on the grid edge between samples a (lower index) and b.
  const px = new Float64Array(2);
  const crossing = (a: number, b: number) => {
    let t = (iso - v[a]) / (v[b] - v[a]);
    if (!(t >= 1e-3)) t = 1e-3; else if (t > 1 - 1e-3) t = 1 - 1e-3;
    const ax = a % GW, ay = (a - ax) / GW, bx = b % GW, by = (b - bx) / GW;
    px[0] = ((ax + (bx - ax) * t) - 1 + 0.5) * scale;
    px[1] = ((ay + (by - ay) * t) - 1 + 0.5) * scale;
  };
  // edge keys: horizontal edge from sample s to s+1 -> 2s; vertical from s to s+GW -> 2s+1
  const next = new Map<number, number>();
  const cellOf = new Map<number, number>();
  const ends: number[] = [];
  for (let cy = 0; cy < GH - 1; cy++) {
    for (let cx = 0; cx < GW - 1; cx++) {
      const tl = cy * GW + cx, tr = tl + 1, bl = tl + GW, br = bl + 1;
      const s = (inside[tl] << 3) | (inside[tr] << 2) | (inside[br] << 1) | inside[bl];
      if (s === 0 || s === 15) continue;
      // clockwise walk on screen: top (tl->tr), right (tr->br), bottom (br->bl), left (bl->tl)
      const corners = [tl, tr, br, bl];
      const keys = [2 * tl, 2 * tr + 1, 2 * bl, 2 * tl + 1];
      const outIn: number[] = [], inOut: number[] = [];
      for (let e = 0; e < 4; e++) {
        const a = inside[corners[e]], b = inside[corners[(e + 1) & 3]];
        if (a === b) continue;
        if (a) inOut.push(e); else outIn.push(e);
      }
      // pair each out->in crossing with the previous in->out crossing (clockwise order);
      // with 2 crossings previous == next, with 4 (saddle) this joins the foreground.
      for (const e of outIn) {
        let p = (e + 3) & 3;
        while (!inOut.includes(p)) p = (p + 3) & 3;
        next.set(keys[e], keys[p]);
        cellOf.set(keys[e], tl);
        ends.push(keys[e]);
      }
    }
  }

  const keyPoint = (key: number) => {
    const s = key >> 1;
    if (key & 1) crossing(s, s + GW); else crossing(s, s + 1);
  };
  const rings: Ring[] = [];
  const used = new Set<number>();
  ends.sort((a, b) => a - b);
  for (const start of ends) {
    if (used.has(start)) continue;
    const coords: number[] = [];
    let key = start;
    let comp = -1;
    let guard = 0;
    while (!used.has(key)) {
      used.add(key);
      keyPoint(key);
      coords.push(px[0], px[1]);
      if (comp < 0) {
        const tl = cellOf.get(key)!;
        for (const c of [tl, tl + 1, tl + GW, tl + GW + 1]) if (inside[c]) { comp = lab[c] - 1; break; }
      }
      const n = next.get(key);
      if (n === undefined || ++guard > 4 * GW * GH) break;
      key = n;
    }
    if (coords.length < 6) continue;
    const pts = Float64Array.from(coords);
    const area = -signedArea(pts); // screen y-down -> y-up sign
    rings.push({ points: pts, isHole: area < 0, component: comp, area });
  }
  return rings;
}

/** Shoelace area of an xy ring in its own coordinate system. */
export function signedArea(p: ArrayLike<number>): number {
  let a = 0;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) a += p[2 * j] * p[2 * i + 1] - p[2 * i] * p[2 * j + 1];
  return a / 2;
}

export function pointInRing(x: number, y: number, p: ArrayLike<number>): boolean {
  let inside = false;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = p[2 * i], yi = p[2 * i + 1], xj = p[2 * j], yj = p[2 * j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
