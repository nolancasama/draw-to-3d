// Conservative, deterministic semantic segmentation. No object is substituted for a drawing.
// A structure is attempted only when the drawing supplies evidence for its parts.
import type { ConversionMethod, RasterImage } from '../types';
import { labelComponents } from '../pipeline/mask';
import type { StructureId } from './registry';

export interface PixelBounds { x0: number; y0: number; x1: number; y1: number; count: number }
export interface PartPlan {
  role: string;
  mask: Uint8Array;
  bounds: PixelBounds;
  methods: ConversionMethod[];
}

export function boundsOf(mask: Uint8Array, w: number): PixelBounds | null {
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, count = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) {
    const x = i % w, y = Math.floor(i / w);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); count++;
  }
  return count ? { x0, y0, x1, y1, count } : null;
}
export const widthOf = (b: PixelBounds) => b.x1 - b.x0 + 1;
export const heightOf = (b: PixelBounds) => b.y1 - b.y0 + 1;
export const centerX = (b: PixelBounds) => (b.x0 + b.x1) / 2;

function makePart(role: string, mask: Uint8Array, w: number, methods: ConversionMethod[]): PartPlan | null {
  const bounds = boundsOf(mask, w);
  return bounds && bounds.count >= 12 ? { role, mask, bounds, methods } : null;
}

// Colour is evidence, not a universal object rule. Restrict candidates to small, protruding
// components in the upper portion of a fruit. Seeds, highlights, stripes and interior marks
// remain texture. Unusual or monochrome drawings fall back to the existing method.
function fruitParts(image: RasterImage, foreground: Uint8Array, all: PixelBounds,
  bodyMethods: ConversionMethod[], structure: StructureId): PartPlan[] | null {
  const w = image.width, h = image.height, data = image.data;
  const bw = widthOf(all), bh = heightOf(all);
  const candidates: PartPlan[] = [];
  for (const variant of ['brown', 'dark', 'green'] as const) {
    const role = variant === 'green' ? 'leaf' : 'stem';
    const mask = new Uint8Array(foreground.length);
    for (let i = 0; i < mask.length; i++) if (foreground[i]) {
      const p = i * 4, r = data[p], g = data[p + 1], b = data[p + 2];
      const green = g > r * 1.16 && g > b * 1.08 && g > 45;
      const brown = r > g * 1.17 && g > b * 1.12 && r < 205 && r > 45;
      const dark = Math.max(r, g, b) < 70;
      if (variant === 'green' ? green : variant === 'brown' ? brown : dark) mask[i] = 1;
    }
    const labels = labelComponents({ width: w, height: h, data: mask }, 1, true);
    // Reject the large coloured body before allocating a separate mask for each small region.
    const eligible = labels.area.map((a, i) => ({ a, i })).filter(({ a, i }) => i > 0 && a >= Math.max(12, all.count * 0.001) && a <= all.count * 0.23)
      .sort((a, b) => b.a - a.a || a.i - b.i).slice(0, 8);
    for (const { i: id } of eligible) {
      const cm = Uint8Array.from(labels.label, (l) => l === id ? 1 : 0);
      const part = makePart(role, cm, w, role === 'stem' ? ['tube', 'lathe', 'inflate'] : ['inflate']);
      if (!part) continue;
      const b = part.bounds, pw = widthOf(b), ph = heightOf(b);
      if (b.y0 > all.y0 + bh * 0.22 || b.y1 > all.y0 + bh * 0.47 || ph < bh * 0.035) continue;
      if (Math.abs(centerX(b) - centerX(all)) > bw * 0.36) continue;
      if (role === 'stem' && (pw > bw * 0.23 || ph < pw * 1.15)) continue;
      if (role === 'leaf' && pw > bw * (structure === 'fruit-top' ? 0.7 : 0.95)) continue;
      candidates.push(part);
    }
  }
  if (!candidates.length) return null;
  const bodyMask = foreground.slice();
  const remove = (part: PartPlan) => { for (let i = 0; i < bodyMask.length; i++) if (part.mask[i]) bodyMask[i] = 0; };
  candidates.forEach(remove);
  const initial = boundsOf(bodyMask, w);
  if (!initial || initial.count < all.count * 0.65) return null;
  // A geometrical protrusion must actually sit above the body; a differently coloured mark on
  // the body is paint. Restore all rejected pixels, and don't synthesize a missing stem.
  const keep = candidates.filter(({ bounds: b }) => b.y0 < initial.y0 - Math.max(2, bh * 0.025) &&
    b.y1 >= initial.y0 - bh * 0.19);
  if (!keep.length || keep.length > 4 || keep.filter(p => p.role === 'stem').length > 1) return null;
  bodyMask.set(foreground); keep.forEach(remove);
  const body = makePart('body', bodyMask, w, bodyMethods);
  if (!body || body.bounds.count < all.count * 0.65) return null;
  // Reject detached decoration far away horizontally or vertically; a small hand-drawn gap is OK.
  if (keep.some(p => p.bounds.y0 >= body.bounds.y0 || p.bounds.y1 < body.bounds.y0 - bh * 0.19)) return null;
  return [body, ...keep.sort((a, b) => (a.role === b.role ? a.bounds.x0 - b.bounds.x0 : a.role === 'stem' ? -1 : 1))];
}

/** Row spans, smoothed over a small relative window to ignore shaky outlines. */
function rowWidths(mask: Uint8Array, w: number, b: PixelBounds): number[] {
  const raw: number[] = [];
  for (let y = b.y0; y <= b.y1; y++) {
    let lo = w, hi = -1;
    for (let x = b.x0; x <= b.x1; x++) if (mask[y * w + x]) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
    raw.push(hi >= lo ? hi - lo + 1 : 0);
  }
  const k = Math.max(1, Math.round(raw.length * 0.012));
  return raw.map((_, i) => { let sum = 0, n = 0; for (let j = Math.max(0, i - k); j <= Math.min(raw.length - 1, i + k); j++) { sum += raw[j]; n++; } return sum / n; });
}

function splitRows(mask: Uint8Array, w: number, b: PixelBounds, cuts: number[], roles: string[], methods: ConversionMethod[][]): PartPlan[] | null {
  const out: PartPlan[] = [];
  let top = b.y0;
  for (let k = 0; k <= cuts.length; k++) {
    const bottom = k < cuts.length ? b.y0 + cuts[k] : b.y1 + 1;
    const m = new Uint8Array(mask.length);
    m.set(mask.subarray(top * w, bottom * w), top * w);
    const part = makePart(roles[k], m, w, methods[k]);
    if (!part || part.bounds.count < b.count * 0.055 || heightOf(part.bounds) < heightOf(b) * 0.11) return null;
    out.push(part); top = bottom;
  }
  return out;
}

function mushroomParts(mask: Uint8Array, w: number, b: PixelBounds): PartPlan[] | null {
  const rows = rowWidths(mask, w, b), n = rows.length, k = Math.max(2, Math.round(n * 0.045));
  const wide = Math.max(...rows);
  let best = -1, score = 0;
  // The underside of a cap should have a decisive broad-to-narrow transition; the
  // remaining stalk must stay relatively narrow. Don't split an ordinary oval.
  for (let i = Math.floor(n * 0.22); i < n * 0.78; i++) {
    const above = rows[Math.max(0, i - k)], below = rows[Math.min(n - 1, i + k)];
    const lower = rows.slice(i + k, Math.floor(n * 0.94));
    if (!lower.length || above < wide * 0.65 || below > above * 0.72 || Math.max(...lower) > wide * 0.76) continue;
    const s = (above - below) / wide;
    if (s > score) { score = s; best = i; }
  }
  if (best < 0 || score < 0.26) return null;
  const parts = splitRows(mask, w, b, [best], ['cap', 'stalk'], [['lathe', 'inflate'], ['lathe', 'inflate']]);
  if (!parts || Math.abs(centerX(parts[0].bounds) - centerX(parts[1].bounds)) > widthOf(b) * 0.24) return null;
  return parts;
}

function snowmanParts(mask: Uint8Array, w: number, b: PixelBounds): PartPlan[] | null {
  const rows = rowWidths(mask, w, b), n = rows.length;
  const window = Math.max(4, Math.round(n * 0.32)), separation = Math.round(n * 0.17);
  const candidates: { y: number; score: number }[] = [];
  for (let i = separation; i < n - separation; i++) {
    if (rows[i] > rows[i - 1] || rows[i] > rows[i + 1]) continue;
    const a = Math.max(...rows.slice(Math.max(0, i - window), i));
    const c = Math.max(...rows.slice(i + 1, Math.min(n, i + window + 1)));
    const peak = Math.min(a, c);
    if (peak > widthOf(b) * 0.25 && rows[i] < peak * 0.75) candidates.push({ y: i, score: 1 - rows[i] / peak });
  }
  const cuts: number[] = [];
  for (const v of candidates.sort((a, b) => b.score - a.score || a.y - b.y)) {
    if (cuts.every(y => Math.abs(y - v.y) >= separation)) cuts.push(v.y);
    if (cuts.length === 2) break;
  }
  if (!cuts.length) return null;
  cuts.sort((a, b) => a - b);
  const roles = cuts.length === 2 ? ['head', 'torso', 'base'] : ['head', 'base'];
  const parts = splitRows(mask, w, b, cuts, roles, roles.map(() => ['sphere', 'ellipsoid', 'inflate']));
  if (!parts || parts.some(p => Math.abs(centerX(p.bounds) - centerX(b)) > widthOf(b) * 0.22 ||
    widthOf(p.bounds) / heightOf(p.bounds) > 1.8 || heightOf(p.bounds) / widthOf(p.bounds) > 1.8)) return null;
  return parts;
}

export function segmentParts(image: RasterImage, foreground: Uint8Array, structure: StructureId,
  bodyMethods: ConversionMethod[]): PartPlan[] | null {
  const b = boundsOf(foreground, image.width);
  if (!b || widthOf(b) < 24 || heightOf(b) < 24) return null;
  switch (structure) {
    case 'fruit-top': case 'root-top': return fruitParts(image, foreground, b, bodyMethods, structure);
    case 'cap-stalk': return mushroomParts(foreground, image.width, b);
    case 'stacked-round': return snowmanParts(foreground, image.width, b);
  }
}
