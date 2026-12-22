// Independent anatomical volumes. All distance fields are cropped to this part's local bounds;
// inferred pixels are admitted only inside the already drawn animal silhouette.
import { traceRings } from '../pipeline/contours';
import { labelComponents, squaredDistance } from '../pipeline/mask';
import type { AnatomyControls, AnatomyRole, RasterImage } from '../types';
import { DEFAULT_ANATOMY_CONTROLS } from '../settings';
import type { AnatomyLayout, LayoutPart } from './layout';
import { solvePoisson } from './poisson';
import { ROLE_DEPTH } from './thickness';

/**
 * Geometric contact fillet: blur radius of the union surface as a share of the fillet radius. At
 * jointBlend 0 parts meet as two independently rounded volumes pressed together, leaving a natural
 * crease. The skin collar (articulation) never depends on it.
 */
export const CONTACT_FLARE = 0.5;
/** Ear root half-depth as a share of the half root width at earInflation 0.65; tip keeps EAR_TIP of it. */
export const EAR_ROOT_DEPTH = 0.5, EAR_TIP = 0.3, EAR_MAX_LENGTH_SHARE = 0.35, EAR_MAX_INSCRIBED_SHARE = 0.75;

/** Neck-to-torso joints default to a moderate fillet (DESIGN_DECISIONS "Head attachment"). */
export const NECK_BLEND = 0.3;
/** Hidden completion between a head and its parent, × this (1 at the 0.5 headOverlap default). */
export function headCompletionScale(c: AnatomyControls): number { return 0.4 + 1.2 * c.headOverlap; }
/**
 * The controls one part's joint to its parent uses. A head (to its torso or neck) takes the dedicated
 * head blend in place of the global joint blend; a neck gets at least a moderate fillet onto the torso.
 */
export function jointControls(c: AnatomyControls, role: AnatomyRole): AnatomyControls {
  if (role === 'head') return { ...c, jointBlend: c.headBlend };
  if (role === 'neck') return { ...c, jointBlend: Math.max(c.jointBlend, NECK_BLEND) };
  return c;
}
/** Completion tangent shrink steps tried before a cut falls back to buried overlap. */
const CAP_SHRINK = [1, 0.7, 0.5, 0.35];

/** The controls' physical parameters. Calibrated so the defaults reproduce the hand-tuned constants. */
export function volumeParameters(c: AnatomyControls) {
  return {
    /** Buried extension reach into the parent, × inscribed radius (0.8 at 0, 1.5 at the 0.25 default, 3.6 at 1). */
    overlapReach: 0.8 + 2.8 * c.partOverlap,
    /** Rigid depth placement: share of the default limb/ear tuck (1 at overlap 0.25). */
    overlapDepth: 1.25 - c.partOverlap,
    /** Geometric fillet radius × skin blend radius (0.5 to 2.5), and its blur share (0 = no geometric blending). */
    blendRadius: 0.5 + 2 * c.jointBlend,
    flare: c.jointBlend > 0 ? CONTACT_FLARE : 0,
    /** Ear depth factor (1 at earInflation 0.65; 0.16 at 0; 1.45 at 1). */
    ear: 0.16 + 1.292 * c.earInflation,
    /** Hidden cap tangent scale and added-area cap (1 and 0.355 at 0.85; none at 0). */
    capTangent: c.hiddenCompletion / 0.85,
    capArea: c.hiddenCompletion > 0.02 ? 0.1 + 0.3 * c.hiddenCompletion : 0,
  };
}

export interface PartVolume {
  rings: Float64Array[];
  mode: 'completed' | 'extended' | 'drawn';
  inferred: Uint8Array;
  crop: {
    x: number; y: number; width: number; height: number; scale: number;
    mask: Uint8Array; drawn: Uint8Array; dist: Float32Array; radius: Float32Array;
  };
  /** Analysis pixels, before scaling into document/world coordinates. */
  inscribedRadius: number;
  blendRadius: number;
  /** Maximum local half-depth, metres. */
  halfDepth: number;
  /** Outline origin per crop pixel: 1 drawn, 2 hidden completion, 3 buried overlap, 4 geometric fillet. */
  zones: Uint8Array;
  /** Geometric fillet radius, analysis px (0 = none). */
  filletRadius: number;
  /** Analysis pixels of this volume's outline that lie over its parent's drawn region (the overlap). */
  parentOverlapPx: number;
  /**
   * Set by the builder before each mesh build (a mirrored far leg shares its volume): the parent's local
   * half-depth (metres) and the parent's depth centre minus this part's. Used only by the fillet.
   */
  contact: { parentHalfAt: ((x: number, y: number) => number) | null; dz: number };
  heightAt: (x: number, y: number, distance: number) => number;
  localHalfDepthAt: (x: number, y: number) => number;
  /** The lens and geometric fillet, sampled independently of the experimental profile. */
  lensHalfDepthAt: (x: number, y: number) => number;
  /** Parent skin influence; exactly zero outside the local joint collar. */
  collarWeightAt: (x: number, y: number) => number;
  isDrawnAt: (x: number, y: number) => boolean;
  representativeUV: (texture: RasterImage) => [number, number] | null;
  /**
   * UV for a front point outside the drawn region (completed or buried): the nearest drawn pixel of this
   * part, clear of its edge. Local, so its triangles never sweep across the face texture, and always
   * this part's own drawing, never a neighbour's.
   */
  hiddenUVAt: (x: number, y: number, texture: RasterImage) => [number, number] | null;
}

interface Crop { x: number; y: number; width: number; height: number }
interface Cut { points: Float64Array; neighbour: string }

function distance(mask: Uint8Array, W: number, H: number): Float32Array {
  const background = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) background[i] = mask[i] ? 0 : 1;
  const d2 = squaredDistance(background, W, H), d = new Float32Array(mask.length);
  // The analysis canvas can itself cut an animal. Its virtual outside still bounds that solid.
  for (let i = 0; i < mask.length; i++) if (mask[i]) {
    const x = i % W, y = Math.floor(i / W);
    d[i] = Math.min(Math.sqrt(d2[i]), x + 0.5, y + 0.5, W - x - 0.5, H - y - 0.5);
  }
  return d;
}

/** Largest inscribed discs paint a local radius, without smoothing between parts. */
function localRadii(mask: Uint8Array, d: Float32Array, W: number, H: number): Float32Array {
  const radius = new Float32Array(mask.length);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x, r = d[i];
    if (r < 1) continue;
    let ridge = true;
    for (let dy = -1; dy <= 1 && ridge; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (d[i + dy * W + dx] > r) { ridge = false; break; }
    }
    if (!ridge) continue;
    const extent = Math.ceil(r);
    for (let dy = -extent; dy <= extent; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= H) continue;
      const span = Math.floor(Math.sqrt(Math.max(0, r * r - dy * dy)));
      for (let dx = -span; dx <= span; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= W) continue;
        const j = yy * W + xx;
        if (mask[j] && radius[j] < r) radius[j] = r;
      }
    }
  }
  for (let i = 0; i < mask.length; i++) if (radius[i] < d[i]) radius[i] = d[i];
  return radius;
}

/** In place: two passes of a box blur of radius r over mask pixels only, then at least `floor`. */
function smoothWithin(v: Float32Array, mask: Uint8Array, floor: Float32Array, W: number, H: number, r: number): void {
  const val = new Float32Array(v.length), wt = new Float32Array(v.length), tv = new Float32Array(v.length), tw = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) { wt[i] = mask[i]; val[i] = mask[i] ? v[i] : 0; }
  const line = (src: Float32Array, dst: Float32Array, n: number, at: (k: number) => number) => {
    let s = 0;
    for (let k = 0; k <= r && k < n; k++) s += src[at(k)];
    for (let k = 0; k < n; k++) {
      dst[at(k)] = s;
      if (k - r >= 0) s -= src[at(k - r)];
      if (k + r + 1 < n) s += src[at(k + r + 1)];
    }
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < H; y++) { line(val, tv, W, (k) => y * W + k); line(wt, tw, W, (k) => y * W + k); }
    for (let x = 0; x < W; x++) { line(tv, val, H, (k) => k * W + x); line(tw, wt, H, (k) => k * W + x); }
    // Renormalise to a weighted mean inside the mask; that is the next pass's input.
    for (let i = 0; i < v.length; i++) { val[i] = mask[i] && wt[i] > 0 ? val[i] / wt[i] : 0; wt[i] = mask[i]; }
  }
  for (let i = 0; i < v.length; i++) if (mask[i]) v[i] = Math.max(val[i], floor[i]);
}

function sample(a: Float32Array, W: number, H: number, x: number, y: number): number {
  const fx = Math.max(0, Math.min(W - 1, x - 0.5)), fy = Math.max(0, Math.min(H - 1, y - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  return (a[y0 * W + x0] * (1 - tx) + a[y0 * W + x1] * tx) * (1 - ty)
    + (a[y1 * W + x0] * (1 - tx) + a[y1 * W + x1] * tx) * ty;
}

function pointSegment2(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay, den = dx * dx + dy * dy;
  const t = den ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / den)) : 0;
  return (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2;
}

function cutDistance2(x: number, y: number, cut: Float64Array): number {
  let best = Infinity;
  for (let i = 2; i < cut.length; i += 2) best = Math.min(best, pointSegment2(x, y, cut[i - 2], cut[i - 1], cut[i], cut[i + 1]));
  return best;
}

/** Hermite cap between cut endpoints, following the two exposed-outline tangents. */
function hiddenCap(ring: Float64Array, cut: Float64Array, scale: number, cx: number, cy: number, tangentScale = 1): number[] {
  if (cut.length < 4 || ring.length < 8) return [];
  const n = ring.length / 2;
  const nearest = (x: number, y: number) => {
    let best = Infinity, at = 0;
    for (let i = 0; i < n; i++) {
      const d = (ring[2 * i] - x) ** 2 + (ring[2 * i + 1] - y) ** 2;
      if (d < best) { best = d; at = i; }
    }
    return at;
  };
  let a = nearest(cut[0], cut[1]), b = nearest(cut[cut.length - 2], cut[cut.length - 1]);
  if (a === b) return [];
  // The cut can run either way. Its path is the boundary arc nearest the analysis cut.
  const score = (from: number, to: number) => {
    let sum = 0, count = 0;
    for (let i = from; i !== to && count < n; i = (i + 1) % n) {
      sum += cutDistance2(ring[2 * i], ring[2 * i + 1], cut); count++;
    }
    return sum / Math.max(1, count);
  };
  if (score(b, a) < score(a, b)) { const t = a; a = b; b = t; }
  const x0 = ring[2 * a], y0 = ring[2 * a + 1], x1 = ring[2 * b], y1 = ring[2 * b + 1];
  const chord = Math.hypot(x1 - x0, y1 - y0);
  if (chord < scale) return [];
  // Read several pixels along the exposed outline: one raster edge has an axis-aligned tangent.
  const exposed = (start: number, step: number) => {
    let i = start, travelled = 0;
    const reach = Math.max(3 * scale, Math.min(chord * 0.22, 9 * scale));
    for (let k = 0; k < n - 2 && travelled < reach; k++) {
      const next = (i + step + n) % n;
      travelled += Math.hypot(ring[2 * next] - ring[2 * i], ring[2 * next + 1] - ring[2 * i + 1]); i = next;
    }
    return i;
  };
  const before = exposed(a, -1), after = exposed(b, 1);
  let tx0 = x0 - ring[2 * before], ty0 = y0 - ring[2 * before + 1];
  let tx1 = ring[2 * after] - x1, ty1 = ring[2 * after + 1] - y1;
  const len0 = Math.hypot(tx0, ty0) || 1, len1 = Math.hypot(tx1, ty1) || 1;
  tx0 /= len0; ty0 /= len0; tx1 /= len1; ty1 /= len1;
  // Convexity: the tangents must turn away from the part's centre, as a round head or torso does.
  // Tangent length is the exact cubic fit of a circular arc that turns by the tangents' angle θ:
  // |m| = chord · 2·tan(θ/4) / sin(θ/2) (1× chord for a flat cap, 2× for a half circle).
  void cx; void cy;
  const turn = Math.min(Math.PI * 1.5, Math.max(0.05, Math.acos(Math.max(-1, Math.min(1, tx0 * tx1 + ty0 * ty1)))));
  const magnitude = tangentScale * chord * Math.min(2.4, 2 * Math.tan(turn / 4) / Math.max(0.2, Math.sin(turn / 2)));
  const curve: number[] = [];
  const steps = Math.max(8, Math.ceil(chord / scale));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    curve.push(h00 * x0 + h10 * tx0 * magnitude + h01 * x1 + h11 * tx1 * magnitude,
      h00 * y0 + h10 * ty0 * magnitude + h01 * y1 + h11 * ty1 * magnitude);
  }
  // Close the hidden band along the actual cut arc, retaining its small raster irregularities.
  for (let i = b, count = 0; i !== a && count < n; i = (i - 1 + n) % n, count++) curve.push(ring[2 * i], ring[2 * i + 1]);
  curve.push(x0, y0);
  return curve;
}

/** Scan-line rasterisation of only the inferred band, clipped to the drawn silhouette. */
function fillBand(polygon: number[], crop: Crop, scale: number, allowed: Uint8Array, out: Uint8Array): void {
  if (polygon.length < 6) return;
  const W = crop.width, H = crop.height, n = polygon.length / 2;
  let minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < polygon.length; i += 2) { minY = Math.min(minY, polygon[i]); maxY = Math.max(maxY, polygon[i]); }
  for (let y = Math.max(0, Math.floor(minY / scale) - crop.y); y <= Math.min(H - 1, Math.ceil(maxY / scale) - crop.y); y++) {
    const yy = (y + crop.y + 0.5) * scale, crossings: number[] = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ax = polygon[2 * i], ay = polygon[2 * i + 1], bx = polygon[2 * j], by = polygon[2 * j + 1];
      if ((ay > yy) !== (by > yy)) crossings.push(ax + (yy - ay) * (bx - ax) / (by - ay));
    }
    crossings.sort((a, b) => a - b);
    for (let j = 0; j + 1 < crossings.length; j += 2) {
      const lo = Math.max(0, Math.ceil(crossings[j] / scale - crop.x - 0.5));
      const hi = Math.min(W - 1, Math.floor(crossings[j + 1] / scale - crop.x - 0.5));
      for (let x = lo; x <= hi; x++) if (allowed[y * W + x]) out[y * W + x] = 1;
    }
  }
}

function ringsOf(mask: Uint8Array, crop: Crop, scale: number): Float64Array[] {
  const cc = labelComponents({ width: crop.width, height: crop.height, data: mask }, 1, true);
  // Trace the 0.5 level of a lightly blurred mask (two 3×3 box passes): sub-pixel smooth outlines at
  // the same place, instead of a pixel staircase that the inflation shows as facets on big parts.
  const W = crop.width, H = crop.height;
  let field = Float32Array.from(mask);
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(field.length);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < W && yy < H) s += field[yy * W + xx];
      }
      next[y * W + x] = s / 9;
    }
    field = next;
  }
  const all = traceRings(field, { width: W, height: H, data: mask }, null, 0.5, cc.label, scale);
  const outer = all.filter((r) => !r.isHole).sort((a, b) => b.area - a.area)[0];
  if (!outer) return [];
  const rings = [outer, ...all.filter((r) => r.isHole && r.component === outer.component)].map((r) => r.points);
  for (const ring of rings) for (let i = 0; i < ring.length; i += 2) { ring[i] += crop.x * scale; ring[i + 1] += crop.y * scale; }
  return rings;
}

export function buildPartVolume(layout: AnatomyLayout, part: LayoutPart, metersPerPixel: number,
  controls: AnatomyControls = DEFAULT_ANATOMY_CONTROLS): PartVolume | string {
  const P = volumeParameters(jointControls(controls, part.role));
  const labels = layout.debug.labels, scale = layout.boundaryInk.scale;
  const selfLabels = new Set<number>(), parentLabels = new Set<number>();
  layout.debug.regions.forEach((r, i) => { if (r.partId === part.id) selfLabels.add(i + 1); if (r.partId === part.parent) parentLabels.add(i + 1); });
  if (!selfLabels.size || !part.rings.length) return `The ${part.id} has no drawn region.`;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of part.rings) for (let i = 0; i < r.length; i += 2) {
    minX = Math.min(minX, r[i] / scale); maxX = Math.max(maxX, r[i] / scale);
    minY = Math.min(minY, r[i + 1] / scale); maxY = Math.max(maxY, r[i + 1] / scale);
  }
  const cropped = (padding: number): Crop => {
    const x = Math.max(0, Math.floor(minX) - padding), y = Math.max(0, Math.floor(minY) - padding);
    return { x, y, width: Math.min(labels.width, Math.ceil(maxX) + padding + 1) - x,
      height: Math.min(labels.height, Math.ceil(maxY) + padding + 1) - y };
  };
  const ownMask = (c: Crop) => {
    const m = new Uint8Array(c.width * c.height);
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      if (selfLabels.has(labels.data[(y + c.y) * labels.width + x + c.x])) m[y * c.width + x] = 1;
    }
    return m;
  };
  const small = cropped(2), initial = ownMask(small), initialD = distance(initial, small.width, small.height);
  let inscribedRadius = 0;
  for (const d of initialD) inscribedRadius = Math.max(inscribedRadius, d);
  if (!inscribedRadius) return `The ${part.id} has no volume pixels.`;
  const blendRadius = part.parent ? Math.max(2, 0.35 * inscribedRadius) : 0;
  // Hidden contours run only between major volumes (head, torso, neck). Limbs, ears and the tail are
  // buried into their parent instead, so the torso is never "completed" into a leg.
  const major = (id: string | null) => { const r = layout.parts.find((p) => p.id === id)?.role; return r === 'head' || r === 'torso' || r === 'neck'; };
  const cuts: Cut[] = part.parent && major(part.parent) ? part.cuts.map((points) => ({ points, neighbour: part.parent! })) : [];
  for (const child of layout.parts) if (child.parent === part.id && major(child.id)) for (const points of child.cuts) cuts.push({ points, neighbour: child.id });
  // Cuts between a head and its parent complete by the head overlap control instead of the global one.
  const roleOf = (id: string) => layout.parts.find((p) => p.id === id)?.role;
  const headCut = (cut: Cut) => part.role === 'head' || roleOf(cut.neighbour) === 'head';
  const headScale = headCompletionScale(controls);
  const tangentOf = (cut: Cut) => P.capTangent * (headCut(cut) ? headScale : 1);
  const headHC = controls.hiddenCompletion * headScale;
  const headCapArea = headHC > 0.02 ? 0.1 + 0.3 * Math.min(1.5, headHC) : 0;
  const capArea = cuts.length && cuts.every(headCut) ? headCapArea : cuts.some(headCut) ? Math.max(P.capArea, headCapArea) : P.capArea;
  const maxTangent = cuts.reduce((m, c) => Math.max(m, tangentOf(c)), P.capTangent);
  let cutReach = 0;
  for (const cut of cuts) if (cut.points.length >= 4) cutReach = Math.max(cutReach,
    Math.hypot(cut.points[0] - cut.points[cut.points.length - 2], cut.points[1] - cut.points[cut.points.length - 1]) / scale);
  const fillet = P.flare > 0 && part.parent ? blendRadius * P.blendRadius : 0;
  const crop = cropped(Math.ceil(Math.max(P.overlapReach * inscribedRadius + Math.max(blendRadius, fillet) + 3, cutReach * 0.8 * Math.max(1, maxTangent) + 3)));
  const W = crop.width, H = crop.height, N = W * H, drawn = ownMask(crop), mask = drawn.slice();
  const allowed = new Uint8Array(N), parent = new Uint8Array(N), neighbour = new Uint8Array(N);
  const localLabels = new Uint16Array(N);
  const neighbourLabels = new Set<number>();
  layout.debug.regions.forEach((r, i) => { if (cuts.some((c) => c.neighbour === r.partId)) neighbourLabels.add(i + 1); });
  let area = 0, cx = 0, cy = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, label = labels.data[(y + crop.y) * labels.width + x + crop.x];
    localLabels[i] = label;
    allowed[i] = label ? 1 : 0; parent[i] = parentLabels.has(label) ? 1 : 0; neighbour[i] = neighbourLabels.has(label) ? 1 : 0;
    if (drawn[i]) { area++; cx += (x + crop.x + 0.5) * scale; cy += (y + crop.y + 0.5) * scale; }
  }
  cx /= Math.max(1, area); cy /= Math.max(1, area);
  let mode: PartVolume['mode'] = 'drawn';
  const completion = part.role === 'head' || part.role === 'torso' || part.role === 'neck';
  if (completion && cuts.length && capArea > 0) {
    // A cap belongs to this cut's neighbour, rather than any other part touching this volume.
    const cutAllowed = cuts.map((cut) => {
      const a = new Uint8Array(N);
      for (let i = 0; i < N; i++) a[i] = layout.debug.regions[localLabels[i] - 1]?.partId === cut.neighbour ? 1 : 0;
      return a;
    });
    // A cap too large for the area limit is retried flatter before giving up: falling back to buried
    // overlap would fuse a head into its torso instead of leaving two rounded volumes.
    let added = 0;
    for (const shrink of CAP_SHRINK) {
      mask.set(drawn);
      cuts.forEach((cut, c) => fillBand(hiddenCap(part.rings[0], cut.points, scale, cx, cy, tangentOf(cut) * shrink), crop, scale, cutAllowed[c], mask));
      added = 0;
      for (let i = 0; i < N; i++) if (mask[i] && !drawn[i]) added++;
      if (added <= capArea * area) break;
    }
    if (added <= capArea * area && added > 0) mode = 'completed';
    else mask.set(drawn);
  }
  const extend = (): 'extended' | 'drawn' => {
    mask.set(drawn);
    const fromOwn = squaredDistance(drawn, W, H), reach2 = (P.overlapReach * inscribedRadius) ** 2;
    // An ear's root wedges into the thick middle of the head: near the head's outline the head is thin
    // and a buried root running along it would poke out of its side.
    const silhouette = part.role === 'ear' ? distance(allowed, W, H) : null;
    for (let i = 0; i < N; i++) if (!drawn[i] && (part.parent ? parent[i] : neighbour[i]) && fromOwn[i] <= reach2
      && (!silhouette || silhouette[i] >= 0.8 * Math.sqrt(fromOwn[i]))) mask[i] = 1;
    for (let i = 0; i < N; i++) if (mask[i] && !drawn[i]) return 'extended';
    return 'drawn';
  };
  // Plain buried overlap is also the fallback when a cut cannot be completed reliably.
  if (mode !== 'completed' && (part.parent || (completion && cuts.length))) mode = extend();
  const parentD2 = part.parent ? squaredDistance(parent, W, H) : null;
  const zones = new Uint8Array(N);
  for (let i = 0; i < N; i++) zones[i] = drawn[i] ? 1 : mask[i] ? (mode === 'completed' ? 2 : 3) : 0;
  // The geometric fillet (jointBlend) never widens the outline: a widened mask reached where the parent
  // is too thin to hide its rim and showed as a shelf or fins (the old "plaster collar"). It only raises
  // this surface inside its own outline (see height()), and fades out towards the animal's silhouette,
  // where there is no crease to fill.
  const silhouetteDist = fillet ? distance(allowed, W, H) : null;
  const rings = ringsOf(mask, crop, scale);
  if (!rings.length) return `The ${part.id} volume has no closed outline.`;
  const dist = distance(mask, W, H), ownDist = distance(drawn, W, H);
  const radius = localRadii(mode === 'extended' ? drawn : mask, mode === 'extended' ? ownDist : dist, W, H);
  // Painted inscribed discs leave steps (lumps on the surface): average the radius within the part,
  // never below the distance to its edge, so the cross-section stays round.
  smoothWithin(radius, mode === 'extended' ? drawn : mask, mode === 'extended' ? ownDist : dist, W, H, Math.max(1, Math.round(0.3 * inscribedRadius)));
  // Radius is transported, never blurred, into the buried extension.
  if (mode === 'extended') {
    const queue = new Int32Array(N), seen = drawn.slice(); let head = 0, tail = 0;
    for (let i = 0; i < N; i++) if (drawn[i]) queue[tail++] = i;
    while (head < tail) {
      const i = queue[head++], x = i % W;
      for (const j of [x ? i - 1 : -1, x + 1 < W ? i + 1 : -1, i - W, i + W]) {
        if (j < 0 || j >= N || seen[j] || !mask[j]) continue;
        seen[j] = 1; radius[j] = radius[i]; queue[tail++] = j;
      }
    }
  }
  // A buried edge is not a depth boundary. Parent pixels remain transparent to this distance query;
  // the final mesh still closes at its deeply buried perimeter, where inflate meets its back.
  let openDist: Float32Array | null = null;
  if (mode === 'extended' && part.parent) {
    const exposedBackground = new Uint8Array(N);
    for (let i = 0; i < N; i++) exposedBackground[i] = !mask[i] && !parent[i] ? 1 : 0;
    const d2 = squaredDistance(exposedBackground, W, H);
    openDist = Float32Array.from(d2, Math.sqrt);
  }
  const inflation = controls.poissonInflation ?? 0;
  // Keep zero flux where a cut still meets a neighbour. A completed cap can round off at
  // its hidden perimeter; only the remaining cuts on the original drawn region stay open.
  const openBoundary = inflation > 0 && (part.parent || cuts.length) ? parent.map((v, i) => v | neighbour[i]) : undefined;
  const poisson = inflation > 0 ? solvePoisson(mask, W, H, dist, radius, openBoundary, mode === 'completed' ? drawn : undefined) : null;
  const k = ROLE_DEPTH[part.role] ?? 0.8;
  // An ear is its own closed volume, tapered from a thick root to a thin rounded tip, rather than a
  // uniformly thin sheet: its depth follows the distance from the pivot along the ear's axis.
  let earRoot = 0, earLength = 1;
  if (part.role === 'ear') {
    const main = part.cuts[0];
    let cut = 0;
    if (main) for (let i = 2; i < main.length; i += 2) cut += Math.hypot(main[i] - main[i - 2], main[i + 1] - main[i - 1]);
    const rootHalf = Math.max(inscribedRadius, cut / scale / 2);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (drawn[y * W + x]) {
      const along = ((x + crop.x + 0.5) * scale - part.pivot[0]) * part.axis[0] + ((y + crop.y + 0.5) * scale - part.pivot[1]) * part.axis[1];
      earLength = Math.max(earLength, along / scale);
    }
    earRoot = P.ear * Math.min(EAR_ROOT_DEPTH * rootHalf, EAR_MAX_INSCRIBED_SHARE * inscribedRadius, EAR_MAX_LENGTH_SHARE * earLength);
  }
  const roleHeight = (xDoc: number, yDoc: number, lens: number, r: number): number => {
    if (!earRoot) return k * lens;
    const along = ((xDoc - part.pivot[0]) * part.axis[0] + (yDoc - part.pivot[1]) * part.axis[1]) / scale;
    const t = Math.max(0, Math.min(1, along / earLength));
    // The buried root narrows inside the head, so its end never pokes out of the head's side.
    const buried = along < 0 ? Math.max(0.45, 1 + along / (1.6 * Math.max(1, inscribedRadius))) : 1;
    const depth = Math.min(earRoot * (1 - (1 - EAR_TIP) * t) * buried, 0.9 * r);
    return depth * lens / r;
  };
  /** Rounded cross-section height (analysis px) at distance d from the edge, local radius r. */
  const profile = (x: number, y: number, d: number, r: number) => roleHeight(x, y, Math.sqrt(Math.max(0, 2 * r * d - d * d)), r);
  const coords = (x: number, y: number): [number, number] => [x / scale - crop.x, y / scale - crop.y];
  const cell = (x: number, y: number) => {
    const [ax, ay] = coords(x, y), xx = Math.floor(ax), yy = Math.floor(ay);
    return xx >= 0 && yy >= 0 && xx < W && yy < H ? yy * W + xx : -1;
  };
  const parentDistance = parentD2 ? Float32Array.from(parentD2, Math.sqrt) : null;
  const collarWeightAt = (x: number, y: number): number => {
    if (!parentDistance || !blendRadius) return 0;
    const [ax, ay] = coords(x, y), d = sample(parentDistance, W, H, ax, ay);
    const t = Math.max(0, Math.min(1, 1 - d / blendRadius));
    return t * t * (3 - 2 * t);
  };
  const contact: PartVolume['contact'] = { parentHalfAt: null, dz: 0 };
  // Blurred union of this part's surface and its parent's (metres), per crop pixel; rebuilt per contact.
  let union: Float32Array | null = null, unionFor: PartVolume['contact']['parentHalfAt'] = null, unionDz = 0;
  const unionField = (): Float32Array => {
    if (union && unionFor === contact.parentHalfAt && unionDz === contact.dz) return union;
    const u = new Float32Array(N), all = new Uint8Array(N).fill(1), zero = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const px = (i % W + crop.x + 0.5) * scale, py = (Math.floor(i / W) + crop.y + 0.5) * scale;
      const r = Math.max(radius[i], 0.5), own = mask[i] ? profile(px, py, Math.min(r, dist[i]), r) * scale * metersPerPixel : 0;
      const parentHalf = contact.parentHalfAt!(px, py);
      u[i] = Math.max(own, parentHalf > 0 ? parentHalf - Math.abs(contact.dz) : 0);
    }
    smoothWithin(u, all, zero, W, H, Math.max(1, Math.round(P.flare * fillet)));
    unionFor = contact.parentHalfAt; unionDz = contact.dz;
    return (union = u);
  };
  const filletDistance = fillet && parentD2 ? Float32Array.from(parentD2, Math.sqrt) : null;
  const inflatedProfile = (x: number, y: number, ax: number, ay: number, d: number, r: number): number => {
    const h = profile(x, y, d, r);
    if (!poisson) return h;
    // Leave the lens in the fillet zone, then ease into Poisson through one more fillet radius.
    const t = filletDistance ? Math.max(0, Math.min(1, sample(filletDistance, W, H, ax, ay) / fillet - 1)) : 1;
    if (!t) return h;
    // On a disc, f = (R² - r²)/4. Multiply sqrt(f) by 2 to match the circular lens.
    const lens = 2 * Math.sqrt(sample(poisson, W, H, ax, ay));
    const target = roleHeight(x, y, earRoot ? Math.min(r, lens) : lens, r);
    return h + inflation * t * t * (3 - 2 * t) * (target - h);
  };
  const filletWeightAt = (ax: number, ay: number): number => {
    if (!filletDistance) return 0;
    const t = Math.max(0, Math.min(1, 1 - sample(filletDistance, W, H, ax, ay) / fillet));
    return t * t * (3 - 2 * t);
  };
  // Zone 4: where the geometric fillet raises this surface (inside its own outline, near the parent).
  if (filletDistance) for (let i = 0; i < N; i++) if (mask[i] && !parent[i] && filletDistance[i] < fillet) zones[i] = 4;
  let parentOverlapPx = 0;
  for (let i = 0; i < N; i++) if (mask[i] && parent[i]) parentOverlapPx++;
  const height = (x: number, y: number, dDoc: number, lensOnly = false): number => {
    const [ax, ay] = coords(x, y);
    let d = dDoc / scale;
    if (openDist && parentDistance && sample(parentDistance, W, H, ax, ay) <= blendRadius) d = Math.max(d, sample(openDist, W, H, ax, ay));
    const r = Math.max(sample(radius, W, H, ax, ay), 0.5);
    d = Math.min(r, d);
    const h = (lensOnly || !poisson ? profile(x, y, d, r) : inflatedProfile(x, y, ax, ay, d, r)) * scale * metersPerPixel;
    if (!contact.parentHalfAt || !fillet) return h;
    // Fillet: the blurred union of this surface and the parent's fills only the concave crease where
    // they meet (blurring lowers every convex dome, so nothing else rises). Where it lies above this
    // surface, this surface rises to it; over the parent away from the crease it stays hidden inside.
    const edge = Math.min(1, sample(silhouetteDist!, W, H, ax, ay) / Math.max(1, 2 * fillet));
    const w = filletWeightAt(ax, ay) * Math.min(1, Math.max(0, dDoc / scale)) * edge * edge * (3 - 2 * edge);
    if (w <= 0) return h;
    // Towards the blurred union both ways: up into the crease, and down where this part stands proud of
    // its parent next to the contact, so at full blend the surface runs smoothly onto the parent's.
    const u = sample(unionField(), W, H, ax, ay);
    return Math.max(0, h + w * (u - h));
  };
  const inferred = new Uint8Array(rings[0].length / 2);
  // Only a point over this part's own drawn pixels samples the drawing where it is. Anything else, the
  // half-pixel rim of the traced outline included, takes the nearest clean pixel of this part
  // (hiddenUVAt: local, so no triangle sweeps across the face). A rim tolerance let a torso vertex
  // beside the head sample the head's pixels: its eye, or the drawn join line, on the torso.
  const isDrawnAt = (x: number, y: number): boolean => { const i = cell(x, y); return i >= 0 && drawn[i] === 1; };
  // Ring points fall halfway between pixels; test a one-pixel neighbourhood on the drawn side.
  for (let i = 0; i < inferred.length; i++) {
    const x = rings[0][2 * i], y = rings[0][2 * i + 1];
    const c = cell(x, y);
    if (c >= 0 && !drawn[c]) inferred[i] = 1;
    else if (c >= 0) {
      const xx = c % W;
      for (const j of [xx ? c - 1 : -1, xx + 1 < W ? c + 1 : -1, c - W, c + W]) {
        if (j >= 0 && j < N && mask[j] && !drawn[j]) { inferred[i] = 1; break; }
      }
    }
  }
  let halfDepth = 0;
  for (let i = 0; i < N; i++) if (mask[i]) {
    const r = Math.max(radius[i], 0.5), parentD = parentDistance?.[i] ?? Infinity;
    const d = Math.min(r, openDist && parentD <= blendRadius ? Math.max(dist[i], openDist[i]) : dist[i]);
    const ax = i % W + 0.5, ay = Math.floor(i / W) + 0.5;
    const px = (ax + crop.x) * scale, py = (ay + crop.y) * scale;
    const h = poisson ? inflatedProfile(px, py, ax, ay, d, r) : profile(px, py, d, r);
    halfDepth = Math.max(halfDepth, h * scale * metersPerPixel);
  }
  const representativeUV = (texture: RasterImage): [number, number] | null => {
    const bins = new Map<number, { count: number; x: number; y: number; depth: number }>();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!drawn[i] || ownDist[i] < inscribedRadius * 0.4) continue;
      const xx = Math.max(0, Math.min(texture.width - 1, Math.floor((x + crop.x + 0.5) * scale)));
      const yy = Math.max(0, Math.min(texture.height - 1, Math.floor((y + crop.y + 0.5) * scale)));
      const p = (yy * texture.width + xx) * 4, data = texture.data;
      const key = (data[p] >> 4) * 256 + (data[p + 1] >> 4) * 16 + (data[p + 2] >> 4);
      const bin = bins.get(key);
      if (!bin) bins.set(key, { count: 1, x: xx, y: yy, depth: ownDist[i] });
      else { bin.count++; if (ownDist[i] > bin.depth) Object.assign(bin, { x: xx, y: yy, depth: ownDist[i] }); }
    }
    const best = [...bins.values()].sort((a, b) => b.count - a.count || b.depth - a.depth)[0];
    return best ? [(best.x + 0.5) / texture.width, (best.y + 0.5) / texture.height] : null;
  };
  // Nearest drawn pixel of the part's own colour (clear of its edge, never an eye or stripe) for every
  // crop pixel: multi-source BFS, built once per texture.
  let nearestDrawn: Int32Array | null = null, nearestFor: RasterImage | null = null;
  const nearestOf = (texture: RasterImage): Int32Array => {
    if (nearestDrawn && nearestFor === texture) return nearestDrawn;
    const rep = representativeUV(texture), d = texture.data, TW = texture.width, TH = texture.height;
    const at = (i: number) => 4 * (Math.max(0, Math.min(TH - 1, Math.floor((Math.floor(i / W) + crop.y + 0.5) * scale))) * TW
      + Math.max(0, Math.min(TW - 1, Math.floor((i % W + crop.x + 0.5) * scale))));
    const rp = rep ? 4 * (Math.min(TH - 1, Math.floor(rep[1] * TH)) * TW + Math.min(TW - 1, Math.floor(rep[0] * TW))) : -1;
    const own = (i: number) => rp < 0 || Math.abs(d[at(i)] - d[rp]) + Math.abs(d[at(i) + 1] - d[rp + 1]) + Math.abs(d[at(i) + 2] - d[rp + 2]) < 60;
    const near = new Int32Array(N).fill(-1), bfs = new Int32Array(N);
    let qh = 0, qt = 0;
    for (const strict of [true, false]) {
      for (let i = 0; i < N; i++) if (drawn[i] && (!strict || (ownDist[i] >= 2 && own(i)))) { near[i] = i; bfs[qt++] = i; }
      if (qt) break;
    }
    while (qh < qt) {
      const i = bfs[qh++], x = i % W;
      for (const j of [x ? i - 1 : -1, x + 1 < W ? i + 1 : -1, i - W, i + W]) {
        if (j < 0 || j >= N || near[j] >= 0) continue;
        near[j] = near[i]; bfs[qt++] = j;
      }
    }
    nearestFor = texture;
    return (nearestDrawn = near);
  };
  const hiddenUVAt = (x: number, y: number, texture: RasterImage): [number, number] | null => {
    const [ax, ay] = coords(x, y);
    const c = Math.max(0, Math.min(H - 1, Math.floor(ay))) * W + Math.max(0, Math.min(W - 1, Math.floor(ax)));
    const n = nearestOf(texture)[c];
    if (n < 0) return null;
    return [((n % W + crop.x + 0.5) * scale) / texture.width, ((Math.floor(n / W) + crop.y + 0.5) * scale) / texture.height];
  };
  const localHalfDepth = (x: number, y: number, lensOnly = false) => {
    const i = cell(x, y);
    if (i < 0 || !mask[i]) return 0;
    const [ax, ay] = coords(x, y);
    return height(x, y, sample(dist, W, H, ax, ay) * scale, lensOnly);
  };
  return {
    rings, mode, inferred, hiddenUVAt, crop: { ...crop, scale, mask, drawn, dist, radius }, inscribedRadius, blendRadius, halfDepth, zones, filletRadius: fillet, parentOverlapPx, contact,
    heightAt: height, localHalfDepthAt: localHalfDepth, lensHalfDepthAt: (x, y) => localHalfDepth(x, y, true),
    collarWeightAt, isDrawnAt, representativeUV,
  };
}
