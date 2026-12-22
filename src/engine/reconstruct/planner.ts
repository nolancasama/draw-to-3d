// reconstruct(): category-aware method selection on top of convert().
// Recognition (optional) -> category -> family -> ordered method chain -> first method that works.
// Every fallback is recorded with its reason; a fallback never claims a capability it lacks.
import { analyzeAnatomyDetailed, prepareAnatomyInput } from '../anatomy/analyze';
import { correctionLine } from '../anatomy/overrides';
import { buildAnatomy, eraseBoundaryInk, eraseOutlineInk, regionBackUV, smoothContactNormals, type AnatomyBuild } from '../anatomy/build';
import type { AnatomyLayout } from '../anatomy/layout';
import { compareSilhouette, projectPartSilhouette } from '../anatomy/validate';
import { measureOutlineInk } from '../methods/shared';
import { ANATOMY_FAMILIES_IMPLEMENTED, ANATOMY_MIN_CONFIDENCE } from '../anatomy/layout';
import { textureField } from '../anatomy/thickness';
import type { WorldFrame } from '../methods/types';
import { convert } from '../convert';
import { computeProperties } from '../mesh/properties';
import { anatomyControls, defaultMethodSettings } from '../settings';
import { tryMultipart } from './multipart';
import type {
  ConversionMethod, ConversionResult, ConversionSettings, ConvertRequest, Diagnostic, DrawingDocument, MethodSettings, RasterImage, RGBA,
  RecognitionResult, ReconstructionInfo,
} from '../types';
import {
  categoryForLabel, createRegistry, FAMILIES, REGISTRY_VERSION,
  type CategoryDefinition, type CategoryRegistry, type FamilyDefinition, type MethodStep,
} from './registry';

/** Recognition confidence at or above which the category is used without asking (see DESIGN_DECISIONS). */
export const AUTO_CONFIDENCE = 0.5;

export interface ReconstructRequest extends ConvertRequest {
  /** Category chosen by the host or the player (skips recognition). */
  category?: string | null;
  /** A classifier's result, used when no category is given. */
  recognition?: RecognitionResult | null;
  /** 'manual' converts with settings.method exactly as given. Default 'auto'. */
  selection?: 'auto' | 'manual';
  /** Drawing-preserving organic volumes (default), or the original fitted methods. */
  style?: ReconstructionStyle;
  /** Extra or overriding category definitions (plain data, so it can cross a worker boundary). */
  categories?: CategoryDefinition[];
  /** Confidence needed to act on recognition without confirmation. */
  autoThreshold?: number;
  /** Anatomical multipart reconstruction for animal categories. Default 'auto'. */
  anatomy?: 'auto' | 'off';
  /** Add far-side legs a side view hides (disclosed as inferred). Default true. */
  inferHiddenLegs?: boolean;
}

type AnatomyOutcome = { status: 'built' | 'fallback' | 'unsupported' | 'off' | null; reason?: string; inferred?: string[] };
type Placement = { frame: WorldFrame; dx: number; dy: number };

/** The anatomy stages no control changes: segmentation and the cleaned texture (cached per drawing). */
interface PreparedAnatomy { layout: AnatomyLayout; original: RasterImage; clean: RasterImage; ink: Uint8Array }
/** Slider-independent results of the last request, so moving an anatomy control reruns only what it changes. */
interface StageCache {
  key: string;
  planned: Planned;
  anatomy?: PreparedAnatomy | AnatomyOutcome;
  build?: { key: string; b: AnatomyBuild | string };
}
let stageCache: StageCache | null = null;
/**
 * The cleaned texture and ink classes of the last drawing, keyed without the triangle budget: changing
 * the triangle count rebuilds geometry only, so the texture cleanup can never depend on it.
 */
let preparedCache: { key: string; value: PreparedAnatomy | AnatomyOutcome } | null = null;

/**
 * Content key of a request without its anatomy controls (typed arrays hashed, not stringified).
 * With `withoutBudget`, also without the triangle budget.
 */
function requestKey(req: ReconstructRequest, withoutBudget = false): string {
  return JSON.stringify(req, function (this: unknown, k, v) {
    if (k === 'anatomy' && this === req.settings) return undefined;
    if (withoutBudget && k === 'maxTriangles' && this === req.settings?.limits) return undefined;
    // The preset's name alone (the lab's triangle slider switches it to custom); its values stay keyed.
    if (withoutBudget && k === 'quality' && this === req.settings) return undefined;
    if (ArrayBuffer.isView(v)) {
      const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      let h1 = 0x811c9dc5, h2 = 0x01000193;
      for (let i = 0; i < bytes.length; i++) { h1 = Math.imul(h1 ^ bytes[i], 16777619); h2 = Math.imul(h2 + bytes[i], 2654435761) ^ (h2 >>> 13); }
      return `#${bytes.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
    }
    return typeof v === 'function' ? undefined : v;
  });
}

/** A region at least this share unpainted is an outline drawing: its unpainted inside is paper. */
const OUTLINE_ONLY_SHARE = 0.4;

function prepareAnatomy(req: ReconstructRequest, r: ConversionResult, used: ConversionSettings, family: NonNullable<CategoryDefinition['anatomy']>): PreparedAnatomy | AnatomyOutcome {
  const input = prepareAnatomyInput({ drawing: req.drawing, assets: req.assets, settings: used }, family);
  const { layout, reason, overrides } = analyzeAnatomyDetailed(input, { overrides: req.settings.anatomyOverrides });
  if (!layout && overrides?.length) return { status: 'fallback', reason: `${reason ?? 'The drawing could not be divided into body parts.'} ${overrides.map(correctionLine).join(' ')}` };
  if (!layout) return { status: 'fallback', reason: reason ?? 'The drawing could not be divided into body parts.' };
  if (layout.confidence < ANATOMY_MIN_CONFIDENCE) {
    return { status: 'fallback', reason: `The body parts could not be told apart reliably (${Math.round(layout.confidence * 100)}%): ${layout.notes[0] ?? 'unclear structure'}` };
  }
  const original = { ...r.texture!, data: r.texture!.data.slice() };
  // Use the same seams for texture cleanup and volume building. Absorbing a
  // recovered tail for cleanup hides its join and leaves the stroke as a mark.
  const { labels: L, regions, decorations } = layout.debug;
  const field = textureField(layout);
  const paper: RGBA = Array.isArray((req.drawing as DrawingDocument).layers) ? (req.drawing as DrawingDocument).paper : [255, 255, 255, 255];
  // An outline the analysis closed (bridged strokes, wider gap closing) but conversion did not leaves an
  // unpainted interior that the texture filled by bleeding the nearest colour: the ink. Inside a part
  // that interior is paper. This is the drawing's own state, so it applies to the original too.
  const empty = input?.empty, k = layout.boundaryInk.scale;
  // Only in regions that are mostly unpainted (an outline drawing): a small unpainted crevice inside a
  // coloured region keeps the bled body colour, which is what the child painted around it.
  if (empty && empty.length === original.width * original.height) {
    const W = original.width, d = original.data, R = regions.length + 1;
    const labelAt = (i: number) => {
      const x = Math.floor((i % W) / k), y = Math.floor(Math.floor(i / W) / k);
      return x < L.width && y < L.height ? L.data[y * L.width + x] : 0;
    };
    const total = new Float64Array(R), unpainted = new Float64Array(R);
    for (let i = 0; i < empty.length; i++) { const l = labelAt(i); if (l) { total[l]++; unpainted[l] += empty[i]; } }
    for (let i = 0; i < empty.length; i++) {
      if (!empty[i]) continue;
      const l = labelAt(i);
      if (!l || unpainted[l] < OUTLINE_ONLY_SHARE * total[l]) continue;
      d[i * 4] = paper[0]; d[i * 4 + 1] = paper[1]; d[i * 4 + 2] = paper[2]; d[i * 4 + 3] = 255;
    }
  }
  const clean = { ...original, data: original.data.slice() };
  const backUVAt = regionBackUV(field, L, clean);
  const rootLayout = layout.parts.find((p) => p.parent === null) ?? layout.parts[0];
  const inkPx = measureOutlineInk(clean, paper, [rootLayout.rings[0]]);
  const ink = new Uint8Array(clean.width * clean.height);
  eraseBoundaryInk(clean, field, inkPx, L, decorations, backUVAt, ink);
  eraseOutlineInk(clean, field, inkPx, L, decorations, backUVAt, ink);
  return { layout, original, clean, ink };
}

/**
 * Replaces an organic single-body result with anatomical parts when the category has an implemented
 * body plan and the drawing segments reliably. Mutates r only on success. The anatomy controls never
 * change the 2D analysis; with `cache` (this request's slider-independent stages) only the stages a
 * control affects run again: the texture blend (inkRemoval), the normals (normalSmoothing), or the volumes.
 */
function attemptAnatomy(req: ReconstructRequest, r: ConversionResult, used: ConversionSettings, category: CategoryDefinition | null, at: Placement | null,
  cache: StageCache): AnatomyOutcome {
  const family = category?.anatomy;
  if (!family) return { status: null };
  if (req.anatomy === 'off') return { status: 'off' };
  if (!ANATOMY_FAMILIES_IMPLEMENTED.includes(family)) return { status: 'unsupported' };
  if (!r.ok || r.method !== 'inflate' || !r.texture || !at) return { status: 'fallback', reason: 'The drawing could not be prepared for anatomical volumes.' };
  const controls = anatomyControls(req.settings);
  if (!cache.anatomy) {
    const key = requestKey(req, true);
    if (preparedCache?.key !== key) preparedCache = { key, value: prepareAnatomy(req, r, used, family) };
    cache.anatomy = preparedCache.value;
  }
  const prepared = cache.anatomy;
  if ('status' in prepared) return { ...prepared };
  const { layout } = prepared;
  // The main piece is the animal; separate small marks stay as they are and move with the torso.
  const main = r.parts.reduce((a, p) => (p.indices.length > a.indices.length ? p : a), r.parts[0]);
  // The separate marks keep their triangles; the body parts get the rest of the budget.
  const markTriangles = r.parts.reduce((sum, p) => sum + (p === main ? 0 : p.indices.length / 3), 0);
  const partBudget = { ...used, anatomy: controls, limits: { ...used.limits, maxTriangles: Math.max(1, used.limits.maxTriangles - markTriangles) } };
  const { inkRemoval: _ink, normalSmoothing: _normals, ...geometry } = controls;
  const buildKey = JSON.stringify(geometry);
  if (cache.build?.key !== buildKey) {
    let built: AnatomyBuild | string;
    try {
      // UVs are chosen on the fully cleaned texture, so the ink control never moves geometry or UVs.
      built = buildAnatomy(layout, partBudget, { inferHiddenLegs: req.inferHiddenLegs !== false, ...at, texture: prepared.clean, debug: true });
    } catch (error) {
      return { status: 'fallback', reason: `The part volumes could not be built: ${error instanceof Error ? error.message : String(error)}` };
    }
    cache.build = { key: buildKey, b: built };
  }
  if (typeof cache.build.b === 'string') return { status: 'fallback', reason: cache.build.b };
  // The cached build stays pristine: this result gets its own copy to place and shade.
  const b: AnatomyBuild = structuredClone(cache.build.b);
  smoothContactNormals(b.parts, b.anatomy.parts, partBudget);
  // Construction ink: fade from the drawing to the cleaned texture. Untouched pixels are equal in both.
  const texture = { ...prepared.original, data: prepared.original.data.slice() };
  const s = controls.inkRemoval, o = prepared.original.data, c = prepared.clean.data, t = texture.data;
  if (s >= 1) t.set(c);
  else if (s > 0) for (let i = 0; i < t.length; i++) if (o[i] !== c[i]) t[i] = Math.round(o[i] + (c[i] - o[i]) * s);
  const extras = r.parts.filter((p) => p !== main).map((p) => {
    const weights = new Float32Array(p.positions.length / 3 * 4);
    for (let v = 0; v < p.positions.length / 3; v++) weights[v * 4] = 1;
    return { ...p, anatomyId: b.anatomy.parts[0].id, skin: { joints: new Uint16Array(weights.length), weights } };
  });
  const all = [...b.parts, ...extras];
  // The parts still share the input drawing's frame here, before the final rest-pose recentering.
  const labels = layout.debug.labels, scale = layout.boundaryInk.scale;
  const { frame, dx, dy } = at;
  const silhouette = req.debug && r.diagnostics.stages ? compareSilhouette(projectPartSilhouette(all, labels, {
    originX: (frame.originX + dx / frame.metersPerPixel) / scale,
    originY: (frame.originY - dy / frame.metersPerPixel) / scale,
    pixelsPerMeter: 1 / (frame.metersPerPixel * scale),
  }), labels) : undefined;
  // Placement convention for the assembled animal (independent volumes, offset in depth): lowest
  // point on y = 0, centred in x and in z. The rig moves with the meshes.
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of all) for (let i = 0; i < p.positions.length; i += 3) for (let k = 0; k < 3; k++) {
    const v = p.positions[i + k];
    if (v < lo[k]) lo[k] = v;
    if (v > hi[k]) hi[k] = v;
  }
  const move = [-(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2];
  if (move.some((m) => Number.isFinite(m) && m !== 0)) {
    for (const p of all) {
      for (let i = 0; i < p.positions.length; i += 3) for (let k = 0; k < 3; k++) p.positions[i + k] += move[k];
      p.properties = computeProperties(p.positions, p.indices, used.material.densityKgPerM3, p.properties.volume.available);
    }
    for (const a of b.anatomy.parts) {
      a.pivot = [a.pivot[0] + move[0], a.pivot[1] + move[1], a.pivot[2] + move[2]];
      if (a.attach) a.attach = [a.attach[0] + move[0], a.attach[1] + move[1], a.attach[2] + move[2]];
    }
  }
  let total = 0, totalIdx = 0;
  for (const p of all) { total += p.positions.length; totalIdx += p.indices.length; }
  if (totalIdx / 3 > used.limits.maxTriangles) return { status: 'fallback', reason: `The animal would need ${totalIdx / 3} triangles, above the ${used.limits.maxTriangles} limit.` };
  const allPos = new Float32Array(total), allIdx = new Uint32Array(totalIdx);
  let po = 0, io = 0;
  for (const p of all) {
    allPos.set(p.positions, po);
    for (let i = 0; i < p.indices.length; i++) allIdx[io + i] = p.indices[i] + po / 3;
    po += p.positions.length; io += p.indices.length;
  }
  r.parts = all;
  r.texture = texture;
  r.collision = [...b.collision, ...extras.map((p) => ({ kind: 'triangle-mesh' as const, partId: p.id, convex: false }))];
  delete r.spines;
  r.properties = computeProperties(allPos, allIdx, used.material.densityKgPerM3, false,
    'Independent anatomical volumes overlap at their joints; aggregate volume and mass are unavailable.');
  r.anatomy = b.anatomy;
  r.diagnostics.stats.vertices = total / 3;
  r.diagnostics.stats.triangles = totalIdx / 3;
  const drawn = b.anatomy.parts.filter((p) => p.source === 'drawn').map((p) => p.id);
  const hidden = b.anatomy.parts.filter((p) => p.source === 'inferred').length;
  r.diagnostics.messages.push(...b.notes, { severity: 'info', code: 'ANATOMY_BUILT',
    message: `Built as ${drawn.length} separate closed anatomical volumes (${drawn.join(', ')}) with local flare collars${hidden ? `, plus ${hidden} hidden ${hidden === 1 ? 'leg' : 'legs'}` : ''}. Overlapping joints are excluded from aggregate volume and mass.` });
  if (req.debug && r.diagnostics.stages) r.diagnostics.stages.anatomy = {
    ...structuredClone(layout.debug), silhouette, ink: { width: texture.width, height: texture.height, data: prepared.ink.slice() },
    originalTexture: { ...prepared.original, data: prepared.original.data.slice() },
  };
  const corrections = layout.debug.overrides?.map(correctionLine) ?? [];
  if (corrections.length) b.anatomy.inferred.push(...corrections);
  return { status: 'built', inferred: b.anatomy.inferred };
}
export type ReconstructionStyle = 'drawing' | 'standardized';

/** Only categories whose forms are meaningfully organic use silhouette inflation.
 * True spheres, containers, tubes and manufactured shapes retain their structural methods. */
function drawingStep(cat: CategoryDefinition | null): MethodStep | null {
  if (!cat) return null;
  const depths: Record<string, number> = { apple: 1.12, pear: 1.08, orange: 1.04, carrot: 0.95, strawberry: 0.92, potato: 0.85 };
  if (cat.structure === 'fruit-top' || cat.structure === 'root-top' || cat.id === 'potato')
    return { method: 'inflate', params: { thickness: depths[cat.id] ?? 1 } };
  if (cat.family === 'organic' && !cat.structure)
    return { method: 'inflate' };
  return null;
}

/** Errors that mean "this method can't represent the drawing": try the next one. Others stop. */
const RETRYABLE = new Set(['METHOD_UNSUITABLE', 'LIMIT_TRIANGLES', 'COMPONENT_FAILED', 'INTERNAL_ERROR']);

const METHOD_LABEL: Record<ConversionMethod, string> = {
  extrude: 'flat extrusion', bevel: 'beveled extrusion', inflate: 'organic inflation', sphere: 'sphere',
  ellipsoid: 'ellipsoid', lathe: 'rotational solid', tube: 'curved tube',
};

export interface CategoryScore { category: CategoryDefinition; p: number }

/** Sums classifier probabilities per category (several labels may mean one category), best first. */
export function scoreCategories(rec: RecognitionResult, reg: CategoryRegistry): CategoryScore[] {
  const m = new Map<string, CategoryScore>();
  for (const r of rec.ranked) {
    const cat = categoryForLabel(reg, r.label);
    if (!cat) continue;
    const e = m.get(cat.id);
    if (e) e.p += r.p; else m.set(cat.id, { category: cat, p: r.p });
  }
  return [...m.values()].sort((a, b) => b.p - a.p || a.category.id.localeCompare(b.category.id));
}

/** Method settings for one step: defaults, then the step's params, then the category's params. */
export function stepSettings(base: ConversionSettings, step: MethodStep, cat: CategoryDefinition | null): ConversionSettings {
  const m = { ...defaultMethodSettings(step.method), backFace: base.method.backFace, backColor: base.method.backColor } as Record<string, unknown>;
  for (const src of [cat?.params, step.params]) {
    if (!src) continue;
    for (const [k, v] of Object.entries(src)) if (k !== 'method' && k in m && typeof m[k] === typeof v) m[k] = v;
  }
  return { ...base, method: m as unknown as MethodSettings };
}

function inferredFor(r: ConversionResult, s: ConversionSettings): string[] {
  const out: string[] = [];
  const m = s.method;
  switch (m.method) {
    case 'extrude': out.push(`Depth is a uniform ${(m.depth * 100).toFixed(1)} cm thickness.`); break;
    case 'bevel': out.push(`Depth is a uniform ${(m.depth * 100).toFixed(1)} cm thickness with rounded edges.`); break;
    case 'sphere': out.push('Depth equals the drawn width: a sphere is round in every direction.'); break;
    case 'ellipsoid': out.push(`Depth inferred from the drawn width by rotational symmetry (depth ${m.depthRatio}× width).`); break;
    case 'lathe':
      out.push(`Depth inferred by rotational symmetry about the ${m.axis === 'principal' ? 'long' : m.axis} axis.`);
      if (m.hollow && r.parts.some((p) => p.capacity !== undefined)) out.push(`The cavity, opening and ${(m.wallThickness * 100).toFixed(1)} cm walls are inferred.`);
      break;
    case 'inflate': out.push('Thickness inferred from the distance to the outline: thick inside, thin at the edge.'); break;
    case 'tube': out.push('The centre line and the round cross-section are inferred from the drawn width.'); break;
  }
  if (m.backFace === 'through') out.push('The back shows the drawing seen through; hidden sides were not drawn.');
  if (r.diagnostics.repairs.some((x) => x.kind === 'fill-enclosed')) out.push('Empty areas inside the outline were filled to make a solid.');
  return out;
}

/** Everything reconstruct() decides before the anatomy attempt. No anatomy control changes it. */
interface Planned {
  category: CategoryDefinition | null; confidence: number | null; source: ReconstructionInfo['source'];
  alternatives: ReconstructionInfo['alternatives']; needsConfirmation: boolean; family: FamilyDefinition | null;
  preferred: MethodStep | null; chain: MethodStep[]; fallbacks: ReconstructionInfo['fallbacks']; extraMessages: Diagnostic[];
  result: ConversionResult; usedSettings: ConversionSettings; placement: Placement | null;
  multipartInferred: string[] | null;
}

export function reconstruct(req: ReconstructRequest): ConversionResult {
  const started = performance.now();
  const key = requestKey(req);
  // The last request's slider-independent stages are reused when only anatomy controls changed.
  if (stageCache?.key !== key) stageCache = { key, planned: plan(req) };
  const cache = stageCache;
  const { category, confidence, source, alternatives, needsConfirmation, family, preferred, chain, usedSettings, placement, multipartInferred } = cache.planned;
  const fallbacks = cache.planned.fallbacks.map((f) => ({ ...f }));
  const extraMessages = cache.planned.extraMessages.map((m) => ({ ...m }));
  const selection = req.selection ?? 'auto';
  const classifier = req.recognition?.classifier ?? null;
  const r: ConversionResult = structuredClone(cache.planned.result);
  const anatomy = selection === 'auto' ? attemptAnatomy(req, r, usedSettings, category, placement, cache) : { status: (category?.anatomy ? 'off' : null) as AnatomyOutcome['status'] };
  return finish(req, r, { category, confidence, source, alternatives, needsConfirmation, family, preferred, chain, fallbacks, extraMessages, usedSettings, classifier, anatomy, started, multipartInferred });
}

function plan(req: ReconstructRequest): Planned {
  const reg = createRegistry(req.categories ?? []);
  const base = req.settings;
  const selection = req.selection ?? 'auto';
  const threshold = req.autoThreshold ?? AUTO_CONFIDENCE;
  const classifier = req.recognition?.classifier ?? null;

  let category: CategoryDefinition | null = null;
  let confidence: number | null = null;
  let source: ReconstructionInfo['source'] = 'manual';
  let alternatives: ReconstructionInfo['alternatives'] = [];
  let needsConfirmation = false;

  if (selection === 'auto') {
    if (req.category) {
      category = reg.categories.get(req.category) ?? null;
      if (category) { source = 'external'; confidence = 1; } else source = 'unrecognized';
    } else if (req.recognition && req.recognition.ranked.length) {
      const scores = scoreCategories(req.recognition, reg);
      alternatives = scores.slice(0, 6).map((x) => ({ category: x.category.id, name: x.category.name, p: x.p }));
      if (scores.length && scores[0].p >= threshold) {
        category = scores[0].category; confidence = scores[0].p; source = 'recognized';
        alternatives = alternatives.slice(1);
      } else {
        source = 'unrecognized'; needsConfirmation = true;
        confidence = scores.length ? scores[0].p : 0;
      }
    } else source = 'unrecognized';
  }

  const family: FamilyDefinition | null = category ? FAMILIES[category.family] : null;
  const preferred = req.style !== 'standardized' && base.preset !== 'faithful' ? drawingStep(category) : null;
  const chain: MethodStep[] = preferred && family ? [preferred, ...family.chain.filter(s => s.method !== preferred.method)] :
    family ? family.chain : [{ method: base.method.method }];
  const fallbacks: ReconstructionInfo['fallbacks'] = [];
  const extraMessages: Diagnostic[] = [];

  const multipart = selection === 'auto' && category?.structure && base.preset !== 'faithful'
    ? tryMultipart(req, category, chain, (step, cat) => stepSettings(base, step, cat), !!preferred) : null;
  let result: ConversionResult | null = multipart?.result ?? null;
  let usedSettings = multipart?.settings ?? base;
  let placement: Placement | null = null;
  if (!multipart && selection === 'auto' && category?.structure && base.preset !== 'faithful') {
    extraMessages.push({ severity: 'info', code: 'MULTIPART_FALLBACK', message: 'Separate parts could not be identified and built reliably. Used the existing shape reconstruction instead.' });
  }
  for (let i = 0; !multipart && i < chain.length; i++) {
    let s = family ? stepSettings(base, chain[i], category) : base;
    if (family && category) {
      if (family.fillOutline && base.preset !== 'faithful') s = { ...s, repairs: { ...s.repairs, fillEnclosedRegions: true } };
      if (category.densityKgPerM3) s = { ...s, material: { ...s.material, densityKgPerM3: category.densityKgPerM3 } };
    }
    const r = convert({ drawing: req.drawing, assets: req.assets, settings: s, debug: req.debug }, !!preferred && s.method.method === 'inflate',
      category?.anatomy ? { onFrame: (frame, dx, dy) => { placement = { frame, dx, dy }; } } : {});
    const blocking = r.diagnostics.messages.find((m) => m.severity === 'error');
    if (r.ok || i === chain.length - 1 || !blocking || !RETRYABLE.has(blocking.code)) { result = r; usedSettings = s; break; }
    fallbacks.push({ method: chain[i].method, reason: blocking.message });
  }
  return { category, confidence, source, alternatives, needsConfirmation, family, preferred, chain, fallbacks, extraMessages, result: result!, usedSettings, placement, multipartInferred: multipart?.inferred ?? null };
}

function finish(req: ReconstructRequest, r: ConversionResult, p: Omit<Planned, 'result' | 'placement'> & { classifier: string | null; anatomy: AnatomyOutcome; started: number }): ConversionResult {
  const { category, confidence, source, alternatives, needsConfirmation, family, preferred, chain, fallbacks, extraMessages, usedSettings, classifier, anatomy, multipartInferred } = p;
  const requested = chain[0].method;
  const used = usedSettings.method.method;
  const hollow = r.parts.some((p) => p.capacity !== undefined);
  const capacity = hollow ? r.parts.reduce((a, p) => a + (p.capacity ?? 0), 0) : null;
  const spine = !!r.spines?.length;
  const preserved = !!preferred && used === 'inflate' && r.ok && anatomy.status !== 'built';
  if (preserved) extraMessages.push({ severity: 'info', code: 'DRAWING_FIDELITY',
    message: 'Faithful 3D retains the repaired front outline and drawn colours. Depth is inferred from local thickness. ' +
      (usedSettings.method.backFace === 'solid' ? 'The back uses your selected colour.' : 'Unseen backs use a representative interior colour.') });

  if (fallbacks.length && r.ok) {
    extraMessages.push({ severity: 'warning', code: 'METHOD_FALLBACK',
      message: `${category ? `${category.name}: ` : ''}used ${METHOD_LABEL[used]} instead of ${METHOD_LABEL[requested]}${fallbacks.length > 1 ? ` (after ${fallbacks.length} attempts)` : ''}. ${fallbacks[0].reason}` });
  }
  if (family?.capability === 'hollow' && r.ok && !hollow) {
    extraMessages.push({ severity: 'warning', code: 'CAPABILITY_LOST',
      message: `This ${category!.name.toLowerCase()} is solid: a hollow container could not be built, so it cannot hold other objects.` });
  }
  if (family?.capability === 'spine' && r.ok && !spine) {
    extraMessages.push({ severity: 'info', code: 'CAPABILITY_LOST', message: 'No centre line was produced, so this body has no spine for animation.' });
  }
  if (anatomy.status === 'unsupported' && r.ok) {
    extraMessages.push({ severity: 'info', code: 'ANATOMY_NOT_AVAILABLE',
      message: `Anatomical (${category!.anatomy}) reconstruction is not implemented yet: the ${category!.name.toLowerCase()} is one rounded body with no limbs or skeleton.` });
  }
  if (anatomy.status === 'fallback' && r.ok) {
    extraMessages.push({ severity: 'info', code: 'ANATOMY_FALLBACK',
      message: `Built as one rounded body instead of separate body parts. ${anatomy.reason ?? ''}`.trim(),
      suggestion: 'Draw the head, body and legs as clear shapes joined to each other.' });
  }
  if (needsConfirmation) {
    extraMessages.push({ severity: 'info', code: 'NEEDS_CONFIRMATION',
      message: alternatives.length
        ? `Not sure what this is (best guess: ${alternatives[0].name}, ${Math.round(alternatives[0].p * 100)}%). Used ${METHOD_LABEL[used]}; pick what it is to get a better shape.`
        : `This drawing was not recognised. Used ${METHOD_LABEL[used]}; pick what it is to get a better shape.` });
  }
  r.diagnostics.messages.unshift(...extraMessages);

  r.reconstruction = {
    source, category: category?.id ?? null, categoryName: category?.name ?? null, confidence, alternatives, needsConfirmation,
    family: family?.id ?? null, requestedMethod: requested, usedMethod: used, fallbacks,
    inferred: !r.ok ? [] : anatomy.status === 'built' ? anatomy.inferred ?? [] : multipartInferred ?? (preserved ? [
      'The front retains its drawn silhouette and projected colour. Depth is inferred from the outline and category.',
      usedSettings.method.backFace === 'solid' ? 'The back uses your selected solid colour.' : 'Unseen back surfaces use a representative interior colour, not a mirrored drawing.',
    ] : inferredFor(r, usedSettings)),
    capabilities: { hollow, capacityM3: capacity, spine: spine && anatomy.status !== 'built', articulated: anatomy.status === 'built' },
    animationReadiness: anatomy.status === 'built' ? 'rig' : spine ? 'spine' : 'static',
    anatomy: anatomy.status,
    registryVersion: REGISTRY_VERSION, classifier,
  };
  // The whole reconstruction, cached stages included (convert() timed only the single-body build).
  r.diagnostics.totalMs = performance.now() - p.started;
  return r;
}

/** The settings reconstruct() actually used (handy for "switch to manual with this method"). */
export function settingsFor(base: ConversionSettings, method: ConversionMethod, categoryId: string | null, extra: CategoryDefinition[] = [], style: ReconstructionStyle = 'drawing'): ConversionSettings {
  const reg = createRegistry(extra);
  const cat = categoryId ? reg.categories.get(categoryId) ?? null : null;
  const fam = cat ? FAMILIES[cat.family] : null;
  const preferred = style === 'drawing' && base.preset !== 'faithful' ? drawingStep(cat) : null;
  const step = preferred?.method === method ? preferred : fam?.chain.find((s) => s.method === method) ?? { method };
  return stepSettings(base, step, cat);
}
