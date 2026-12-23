import type { AnatomyDebug, AnatomyOverrides } from '../types';
import { generateRegionCenterline } from './geometry';
import { measureOutlineInk } from '../methods/shared';
import { labelComponents, squaredDistance, type Mask } from '../pipeline/mask';
import { ANATOMY_MIN_CONFIDENCE, type AnatomyLayout, type LayoutPart } from './layout';
import type { AnatomyInput } from './input';
import { describeRegions, enclosedRegions, regionRings, type Region } from './regions';
import { splitConstrictions } from './constrictions';
import { splitHeadByProfile } from './neck';
import { contacts, labelQuadruped } from './template-quadruped';
import { anatomyDepthPriors, applyDepthSides, findContourEvidence, resolveDepthOrder } from './depth';
import { AnatomyCorrections, hasAnatomyOverrides, pointLabel } from './overrides';
import { fitReference } from './reference/fit';

export { prepareAnatomyInput } from './input';
export type { AnatomyInput } from './input';

/** The main piece must hold this share of the foreground; smaller separate pieces are surface marks. */
export const ANATOMY_MAIN_COMPONENT = 0.8;

export interface AnatomyAnalysis {
  layout: AnatomyLayout | null;
  /** Why no layout was produced, plain English (null when a layout exists). */
  reason: string | null;
  overrides?: AnatomyDebug['overrides'];
}

/** Pure 2D, deterministic, and safe for unsegmentable/malformed drawings. */
export function analyzeAnatomy(input: AnatomyInput | null, overrides?: AnatomyOverrides): AnatomyLayout | null {
  return analyzeAnatomyDetailed(input, { overrides }).layout;
}

/** analyzeAnatomy with the reason when it gives up. Never throws. */
export function analyzeAnatomyDetailed(input: AnatomyInput | null, { overrides }: { overrides?: AnatomyOverrides } = {}): AnatomyAnalysis {
  const corrections = overrides && hasAnatomyOverrides(overrides) ? new AnatomyCorrections(overrides) : undefined;
  const fallback = (reason: string): AnatomyAnalysis => ({ layout: null, reason, ...(corrections ? { overrides: corrections.reports } : {}) });
  if (!input) return fallback('The drawing could not be prepared for analysis.');
  try {
    const r = analyze(input, corrections);
    return typeof r === 'string' ? fallback(r) : { layout: r, reason: null };
  } catch (e) {
    return fallback(`Anatomy analysis failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Keeps only the largest 8-connected piece; null when it is not dominant. */
function mainComponent(mask: Mask, preFill: Mask): { mask: Mask; preFill: Mask } | null {
  const cc = labelComponents(mask, 1, true);
  if (cc.count <= 1) return { mask, preFill };
  let best = 1, total = 0;
  for (let id = 1; id <= cc.count; id++) { total += cc.area[id]; if (cc.area[id] > cc.area[best]) best = id; }
  if (cc.area[best] < total * ANATOMY_MAIN_COMPONENT) return null;
  const N = mask.data.length, m = new Uint8Array(N), p = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (cc.label[i] === best) { m[i] = 1; p[i] = preFill.data[i]; }
  return { mask: { width: mask.width, height: mask.height, data: m }, preFill: { width: mask.width, height: mask.height, data: p } };
}

/**
 * Splits each region at its own constrictions, so limbs drawn as part of an enclosed body outline (or
 * as single lines hanging from it) become regions of their own. The biggest piece keeps the label.
 */
function refineRegions(labels: Int32Array, W: number, H: number): Int32Array {
  const regions = describeRegions(labels, W, H);
  const out = labels.slice();
  let next = regions.length;
  for (const r of regions) {
    if (r.area < 16) continue;
    const x0 = Math.max(0, r.minX - 1), y0 = Math.max(0, r.minY - 1);
    const w = Math.min(W - 1, r.maxX + 1) - x0 + 1, h = Math.min(H - 1, r.maxY + 1) - y0 + 1;
    const data = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = labels[(y + y0) * W + x + x0] === r.label ? 1 : 0;
    const sub = splitConstrictions({ width: w, height: h, data });
    const pieces = describeRegions(sub, w, h).filter((p) => p.area);
    if (pieces.length < 2) continue;
    const keep = pieces.reduce((a, b) => (b.area > a.area ? b : a)).label;
    const map = new Int32Array(pieces.reduce((m, p) => Math.max(m, p.label), 0) + 1);
    for (const p of pieces) map[p.label] = p.label === keep ? r.label : ++next;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const s = sub[y * w + x];
      if (s) out[(y + y0) * W + x + x0] = map[s];
    }
  }
  return out;
}

/** Enclosed regions with at least two substantial parts; otherwise null (constrictions decide). */
function usefulEnclosure(labels: Int32Array | null, W: number, H: number, area: number): Int32Array | null {
  if (!labels) return null;
  const big = describeRegions(labels, W, H).filter((r) => r.area >= area * 0.04).length;
  return big >= 2 ? labels : null;
}

function analyze(input: AnatomyInput, corrections?: AnatomyCorrections): AnatomyLayout | string {
  const { image, maskScale: scale, paper } = input;
  const W = input.mask.width, H = input.mask.height, N = W * H;
  if (input.family !== 'quadruped') return `No ${input.family} template yet.`;
  if (!Number.isInteger(W) || !Number.isInteger(H)
    || W < 1 || H < 1 || N > 4096 * 4096 || !Number.isInteger(scale) || scale < 1
    || input.mask.data.length !== N || input.preFillMask.data.length !== N || input.preFillMask.width !== W || input.preFillMask.height !== H
    || image.width !== W || image.height !== H || image.data.length !== N * 4) return 'The analysis input is malformed.';
  // Separate small pieces (eye dots, whiskers, a scribbled mane) are surface marks of the main piece.
  const main = mainComponent(input.mask, input.preFillMask);
  if (!main) return 'The drawing is in several separate pieces, so its parts cannot be joined.';
  const mask = main.mask, preFillMask = main.preFill;
  let area = 0;
  for (let i = 0; i < N; i++) area += mask.data[i] ? 1 : 0;
  if (area < 4) return 'The drawing is empty.';
  // Ink-enclosed regions decide only when they actually separate parts. A whole animal drawn as one
  // continuous outline encloses one interior: its legs, head and tail are found as constrictions.
  const paperEnclosed = usefulEnclosure(enclosedRegions(preFillMask, mask), W, H, area);
  // A coloured-in animal has no paper inside, so the paper test finds nothing; its dark drawn lines
  // still separate the parts the child meant (an ear from the head at its drawn base, not at the
  // narrowest point of the silhouette).
  const enclosed = paperEnclosed ?? usefulEnclosure(enclosedRegions(darkLines(image, mask, paper), mask), W, H, area);
  let labels = enclosed ? refineRegions(enclosed, W, H) : splitConstrictions(mask);
  let regions = describeRegions(labels, W, H);
  if (!regions.length) return 'No regions were found.';
  if (regions.length > 64) return 'The drawing splits into too many pieces to label.';
  let template = labelQuadruped(regions, contacts(labels, W, H, regions.length), corrections?.view);
  // A neck as thick as the body hides the head from the constriction stage: look along the torso.
  if (![...template.assignments.values()].some((a) => a.role === 'head')) {
    const rootLabel = [...template.assignments.entries()].find(([, a]) => a.parent === null)?.[0];
    const torso = rootLabel ? regions[rootLabel - 1] : undefined;
    if (torso && torso.maxX - torso.minX > (torso.maxY - torso.minY) * 1.1) {
      const cut = splitHeadByProfile(labels, W, torso, regions.length + 1);
      // Re-split after the cut: a front leg left under the neck becomes its own region.
      const split = cut ? refineRegions(cut, W, H) : null;
      if (split) {
        const candidate = describeRegions(split, W, H);
        const retry = labelQuadruped(candidate, contacts(split, W, H, candidate.length), corrections?.view);
        if ([...retry.assignments.values()].some((a) => a.role === 'head')) {
          labels = split; regions = candidate; template = retry;
          template.notes.push('The head was separated where the body narrows into the neck.');
        }
      }
    }
  }
  if (corrections) {
    const corrected = corrections.relabel(template, labels, regions, W, H, scale);
    if (corrected !== labels) { labels = corrected; regions = describeRegions(labels, W, H); }
  }
  const { assignments, view, notes } = template;
  const root = [...assignments.entries()].find(([, a]) => a.parent === null)![0];
  const oldRegions = regions;
  const absorbed = new Int32Array(regions.length + 1);
  const adjacency = contacts(labels, W, H, regions.length), side = regions.length + 1;
  for (const r of regions) {
    if (!r.area) continue;
    if (assignments.has(r.label)) { absorbed[r.label] = r.label; continue; }
    let best = 0, target = root;
    for (const [id] of assignments) if (adjacency[r.label * side + id] > best) {
      target = id; best = adjacency[r.label * side + id];
    }
    absorbed[r.label] = target;
  }
  if (regions.some(r => r.area && !assignments.has(r.label))) notes.push('Uncertain regions were retained in their adjacent recognised part.');
  labels = labels.map(id => absorbed[id]);
  regions = describeRegions(labels, W, H);
  const lookup = pointLabel(labels, W, H, scale);
  corrections?.reparent(assignments, lookup);
  const parts: LayoutPart[] = [];
  const regionToPart = new Map<number, LayoutPart>();
  const cue: LayoutPart['cue'] = enclosed ? 'ink-enclosed' : regions.filter(r => r.area).length > 1 ? 'constriction' : 'whole';
  for (const [id, a] of assignments) {
    const r = regions[id - 1];
    if (!r?.area) continue;
    const rings = regionRings(labels, W, r, scale);
    if (!rings.length) return `The ${a.id} region has no single outline.`;
    const cuts = a.parent === null ? [] : cutLines(labels, W, H, id, a.parent, scale);
    // Labelled children always touch their parent (the template requires contact), so a missing
    // cut means a degenerate one-pixel contact: pivot at the region's nearest point to the parent.
    const main = cuts[0];
    const pivot: [number, number] = main ? cutMidpoint(main) : [r.x * scale, r.y * scale];
    const dx = r.x * scale - pivot[0], dy = r.y * scale - pivot[1], length = Math.hypot(dx, dy);
    const p: LayoutPart = {
      id: a.id, role: a.role, parent: a.parent === null ? null : assignments.get(a.parent)!.id,
      rings, cuts, pivot, axis: length > 1e-8 ? [dx / length, dy / length] : [0, -1],
      centerline: null, widths: null, confidence: a.role === 'body' ? 0.2 : enclosed ? 0.88 : 0.68, cue,
    };
    if (a.role === 'leg' || a.role === 'tail') {
      const g = generateRegionCenterline(labels, W, H, id, pivot, scale, r);
      if (g) {
        p.centerline = g.points; p.widths = g.widths;
        if (g.singleLine) notes.push(`The ${a.id} is drawn as a single line: give it a minimum radius.`);
      } else {
        straightCenterline(p, r, scale);
        notes.push(`The ${a.id} centre line was estimated as a straight line.`);
        p.confidence *= 0.85;
      }
      const cl = p.centerline!, n = cl.length / 2;
      const dx = cl[2 * n - 2] - cl[0], dy = cl[2 * n - 1] - cl[1], len = Math.hypot(dx, dy);
      if (len > 1e-8) p.axis = [dx / len, dy / len];
    }
    parts.push(p); regionToPart.set(id, p);
  }
  const rootPart = regionToPart.get(root)!;
  const rank = (p: LayoutPart) => p.parent === null ? 0 : p.parent === rootPart.id ? 1 : 2;
  parts.sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const wholeRings = regionRings(Int32Array.from(mask.data), W, {
    label: 1, area, x: 0, y: 0, minX: 0, minY: 0, maxX: W - 1, maxY: H - 1, exposure: 0,
  }, 1);
  const inkWidth = wholeRings.length ? measureOutlineInk(image, paper, wholeRings) : 0;
  const boundary = boundaryInk(input, labels, inkWidth, paperEnclosed !== null);
  const decorations = findDecorations(input, labels, regionToPart, boundary, inkWidth);
  const debugLabels = new Uint16Array(N), debugRegions: AnatomyDebug['regions'] = [];
  const index = new Int32Array(regions.length + 1);
  for (const r of regions) if (r.area) {
    const part = regionToPart.get(r.label)!;
    index[r.label] = debugRegions.length + 1;
    debugRegions.push({ partId: part.id, outline: Float32Array.from(part.rings[0]), areaPx: r.area * scale * scale, cue: part.cue });
  }
  for (let i = 0; i < N; i++) debugLabels[i] = index[labels[i]];
  const labelGrid = { width: W, height: H, data: debugLabels };
  const contour = findContourEvidence(labelGrid, debugRegions, scale);
  const manualDepth = corrections?.depth(regionToPart, lookup) ?? [];
  const explicitSides = corrections && new Set([...corrections.explicitSides].map(label => regionToPart.get(label)?.id));
  // Rename sides in place so the original region sequence and texture labels stay stable.
  const evidence = [...contour, ...manualDepth];
  // A first reference fit tells whether the drawing depicts a turned animal (feet order near/far then).
  const fitOptions = { viewYawDeg: corrections?.viewYawDeg, pose: corrections?.pose, viewOverride: corrections?.view };
  const preliminary = rootPart.role === 'torso' ? fitReference(parts, view, decorations, fitOptions) : null;
  const renamed = applyDepthSides(view, parts, evidence, explicitSides, preliminary?.threeQuarter ?? false);
  for (const r of debugRegions) if (r.partId) r.partId = renamed.get(r.partId) ?? r.partId;
  const occlusion = resolveDepthOrder(parts.map(p => p.id), [...evidence, ...anatomyDepthPriors(view, parts)]);
  corrections?.pivots(regionToPart, lookup);
  corrections?.setPartIds(regionToPart, absorbed);
  const full = parts.some(p => p.role === 'head') && parts.filter(p => p.role === 'leg').length >= 2 && view !== 'unknown';
  const unassigned = oldRegions.filter(r => !assignments.has(r.label)).reduce((s, r) => s + r.area, 0) / area;
  const estimated = rootPart.role === 'body' ? 0.2 : Math.max(0.1, Math.min(full ? 0.95 : 0.45,
    (enclosed ? 0.88 : 0.7) - unassigned * 0.7 - (view === 'unknown' ? 0.25 : 0)));
  const confidence = corrections?.changedPartRoles && rootPart.role === 'torso' ? Math.max(ANATOMY_MIN_CONFIDENCE, estimated) : estimated;
  if (!full && !notes.length) notes.push('Only part of the quadruped structure could be recovered.');
  let boundaryInkPx = 0;
  for (let i = 0; i < N; i++) boundaryInkPx += boundary[i];
  // v10: fit the reference body plan last, on the final part ids and sides.
  const reference = rootPart.role === 'torso' ? fitReference(parts, view, decorations, fitOptions) : null;
  return {
    reference,
    family: 'quadruped', view, status: full ? 'full' : 'partial', confidence, parts,
    hiddenLegsLikely: (view === 'side-left' || view === 'side-right') && parts.filter(p => p.role === 'leg').length <= 2,
    boundaryInk: { width: W, height: H, scale, data: boundary },
    debug: { labels: labelGrid, regions: debugRegions, decorations, boundaryInkPx, occlusion, ...(reference ? { reference: reference.debug } : {}), ...(corrections ? { overrides: corrections.reports } : {}) }, notes,
  };
}

/** Exact shared pixel edges, ordered into connected polylines; longest is the main cut. */
function cutLines(labels: Int32Array, W: number, H: number, child: number, parent: number, scale: number): Float64Array[] {
  const edges = new Map<number, number[]>(), stride = W + 1;
  const add = (a: number, b: number) => { const list = edges.get(a) ?? []; list.push(b); edges.set(a, list); const back = edges.get(b) ?? []; back.push(a); edges.set(b, back); };
  const pair = (a: number, b: number) => a === child && b === parent || a === parent && b === child;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (x + 1 < W && pair(labels[i], labels[i + 1])) add(y * stride + x + 1, (y + 1) * stride + x + 1);
    if (y + 1 < H && pair(labels[i], labels[i + W])) add((y + 1) * stride + x, (y + 1) * stride + x + 1);
  }
  const result: Float64Array[] = [];
  while (edges.size) {
    let start = edges.keys().next().value as number;
    for (const [key, value] of edges) if (value.length === 1) { start = key; break; }
    const points: number[] = []; let at = start;
    for (;;) {
      points.push(at % stride * scale, Math.floor(at / stride) * scale);
      const next = edges.get(at)?.[0];
      if (next === undefined) break;
      const a = edges.get(at)!, b = edges.get(next)!;
      a.splice(a.indexOf(next), 1); b.splice(b.indexOf(at), 1);
      if (!a.length) edges.delete(at); if (!b.length) edges.delete(next);
      at = next;
    }
    if (points.length >= 4) result.push(Float64Array.from(points));
  }
  return result.sort((a, b) => b.length - a.length);
}

/** Last resort: pivot to the region point farthest from it, at the region's mean width. */
function straightCenterline(part: LayoutPart, r: Region, scale: number): void {
  const corners: [number, number][] = [[r.minX, r.minY], [r.maxX, r.minY], [r.minX, r.maxY], [r.maxX, r.maxY], [r.x, r.y]];
  let tip: [number, number] = [r.x * scale, r.y * scale], far = -1;
  for (const [x, y] of corners) {
    const d = Math.hypot(x * scale - part.pivot[0], y * scale - part.pivot[1]);
    if (d > far) { far = d; tip = [x * scale, y * scale]; }
  }
  const width = Math.max(scale, (r.area * scale * scale) / Math.max(scale, far));
  part.centerline = Float64Array.from([part.pivot[0], part.pivot[1], tip[0], tip[1]]);
  part.widths = Float64Array.from([width, width]);
}

function cutLength(cut: Float64Array): number {
  let length = 0;
  for (let i = 2; i < cut.length; i += 2) length += Math.hypot(cut[i] - cut[i - 2], cut[i + 1] - cut[i - 1]);
  return length;
}

function cutMidpoint(cut: Float64Array): [number, number] {
  let remaining = cutLength(cut) / 2;
  for (let i = 2; i < cut.length; i += 2) {
    const dx = cut[i] - cut[i - 2], dy = cut[i + 1] - cut[i - 1], length = Math.hypot(dx, dy);
    if (length >= remaining && length > 0) {
      const t = remaining / length;
      return [cut[i - 2] + dx * t, cut[i - 1] + dy * t];
    }
    remaining -= length;
  }
  return [cut[0], cut[1]];
}

function boundaryInk(input: AnatomyInput, labels: Int32Array, width: number, outline: boolean): Uint8Array {
  const { width: W, height: H } = input.mask, N = labels.length;
  const out = new Uint8Array(N), distance = new Uint8Array(N), normal = new Uint8Array(N);
  const queue = new Int32Array(N), radius = Math.max(2, Math.min(12, Math.ceil(width || 2)));
  let head = 0, tail = 0;
  const seed = (i: number, axis: number) => {
    if (distance[i]) return;
    distance[i] = 1; normal[i] = axis; queue[tail++] = i;
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, a = labels[i];
    if (!a) continue;
    if (x + 1 < W && labels[i + 1] && labels[i + 1] !== a) { seed(i, 1); seed(i + 1, 1); }
    if (y + 1 < H && labels[i + W] && labels[i + W] !== a) { seed(i, 2); seed(i + W, 2); }
  }
  const d = input.image.data;
  // This bounded dilation visits only the cut band. Its orientation is inherited
  // from the nearest shared edge, permitting a two-sided stroke test below.
  const visit = (i: number, from: number) => {
    if (distance[i] || !labels[i]) return;
    distance[i] = distance[from] + 1; normal[i] = normal[from]; queue[tail++] = i;
  };
  while (head < tail) {
    const i = queue[head++], x = i % W, y = Math.floor(i / W), p = i * 4;
    if (input.preFillMask.data[i] && d[p + 3] >= 100) {
      if (outline) out[i] = 1;
      else {
        // A solid fill may have the same colour as its exterior edge. It is
        // boundary ink only if a narrow drawn band contrasts with BOTH sides;
        // colour never creates or moves a geometric part boundary.
        const step = radius + 1, horizontal = normal[i] === 1;
        if (horizontal ? x >= step && x + step < W : y >= step && y + step < H) {
          const offset = horizontal ? step : step * W, a = i - offset, b = i + offset;
          if (labels[a] && labels[b] && labels[a] !== labels[b]) {
            const pa = a * 4, pb = b * 4;
            let ca = 0, cb = 0;
            for (let channel = 0; channel < 3; channel++) {
              const c = d[p + channel] * d[p + 3] / 255 + input.paper[channel] * (1 - d[p + 3] / 255);
              ca += Math.abs(c - d[pa + channel] * d[pa + 3] / 255 - input.paper[channel] * (1 - d[pa + 3] / 255));
              cb += Math.abs(c - d[pb + channel] * d[pb + 3] / 255 - input.paper[channel] * (1 - d[pb + 3] / 255));
            }
            if (ca > 100 && cb > 100) out[i] = 1;
          }
        }
      }
    }
    if (distance[i] <= radius) {
      if (x) visit(i - 1, i); if (x + 1 < W) visit(i + 1, i);
      if (y) visit(i - W, i); if (y + 1 < H) visit(i + W, i);
    }
  }
  return out;
}

function findDecorations(input: AnatomyInput, labels: Int32Array, parts: Map<number, LayoutPart>, boundary: Uint8Array, inkWidth: number): AnatomyDebug['decorations'] {
  const W = input.mask.width, H = input.mask.height, N = labels.length, d = input.image.data;
  const interior = new Uint8Array(N), edge = new Uint8Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, id = labels[i];
    if (!id || !x || !y || x === W - 1 || y === H - 1 || labels[i - 1] !== id || labels[i + 1] !== id || labels[i - W] !== id || labels[i + W] !== id) edge[i] = 1;
  }
  const distance = squaredDistance(edge, W, H);
  const count = Math.max(...parts.keys()) + 1, hist = new Uint32Array(count * 4096), dominant = new Int32Array(count);
  const colour = new Uint16Array(N);
  const r = new Uint8Array(N), g = new Uint8Array(N), b = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (labels[i]) {
    const p = 4 * i, a = d[p + 3] / 255;
    r[i] = d[p] * a + input.paper[0] * (1 - a); g[i] = d[p + 1] * a + input.paper[1] * (1 - a); b[i] = d[p + 2] * a + input.paper[2] * (1 - a);
    colour[i] = (r[i] >> 4) * 256 + (g[i] >> 4) * 16 + (b[i] >> 4);
    if (distance[i] > (inkWidth + 1) ** 2 && !boundary[i]) {
      const id = labels[i], c = colour[i];
      const value = ++hist[id * 4096 + c];
      if (value > hist[id * 4096 + dominant[id]]) dominant[id] = c;
    }
  }
  for (let i = 0; i < N; i++) if (labels[i] && distance[i] > (inkWidth + 0.5) ** 2 && !boundary[i]) {
    const c = dominant[labels[i]], dr = (c >> 8) * 16 + 8, dg = ((c >> 4) & 15) * 16 + 8, db = (c & 15) * 16 + 8;
    if (Math.abs(r[i] - dr) + Math.abs(g[i] - dg) + Math.abs(b[i] - db) > 100) interior[i] = 1;
  }
  const marks = labelComponents({ width: W, height: H, data: interior }, 1, true);
  const regions = describeRegions(marks.label, W, H), result: AnatomyDebug['decorations'] = [];
  const partArea = new Uint32Array(count);
  for (let i = 0; i < N; i++) partArea[labels[i]]++;
  for (const mark of regions) {
    if (mark.area < 2) continue;
    let owner = 0, mixed = false;
    for (let y = mark.minY; y <= mark.maxY; y++) for (let x = mark.minX; x <= mark.maxX; x++) {
      const i = y * W + x;
      if (marks.label[i] === mark.label) { if (owner && owner !== labels[i]) mixed = true; owner = labels[i]; }
    }
    if (!owner || mixed || mark.area > partArea[owner] * 0.2) continue;
    const s = input.maskScale;
    result.push({ kind: parts.get(owner)?.role === 'head' && mark.area < partArea[owner] * 0.025 ? 'eye' : 'marking',
      box: [mark.minX * s, mark.minY * s, (mark.maxX - mark.minX + 1) * s, (mark.maxY - mark.minY + 1) * s] });
  }
  return result;
}

/** Dark drawn lines inside the silhouette (composited on the paper): the enclosure ink of a coloured drawing. */
function darkLines(image: AnatomyInput['image'], silhouette: Mask, paper: AnatomyInput['paper']): Mask {
  const N = silhouette.data.length, d = image.data, out = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (silhouette.data[i]) {
    const p = 4 * i, a = d[p + 3] / 255;
    const r = d[p] * a + paper[0] * (1 - a), g = d[p + 1] * a + paper[1] * (1 - a), b = d[p + 2] * a + paper[2] * (1 - a);
    if (0.299 * r + 0.587 * g + 0.114 * b < 85) out[i] = 1;
  }
  return { width: silhouette.width, height: silhouette.height, data: out };
}
