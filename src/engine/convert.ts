// convert(): the 13-stage pipeline (docs/ARCHITECTURE.md). Pure, deterministic, never throws.
import earcut from 'earcut';
import type {
  CollisionShape, ConversionResult, ConversionSettings, ConvertRequest, Contour, DebugStages, Diagnostic, Diagnostics, DrawingDocument,
  MeshPart, PhysicalProperties, RasterImage, RGBA, SpineData,
} from './types';
import { ENGINE_FORMAT_VERSION } from './types';
import { validateSettings } from './settings';
import { missingAssets, renderDocument } from './raster/rasterize';
import { buildField, labelComponents, squaredDistance, thresholdField, type Mask } from './pipeline/mask';
import { applyRepairs } from './pipeline/repairs';
import { pointInRing, signedArea, traceRings, type Ring } from './pipeline/contours';
import { simplifyComponent } from './pipeline/simplify';
import { buildTexture } from './pipeline/texture';
import { getMethod } from './methods/registry';
import { measureOutlineInk } from './methods/shared';
import type { ComponentShape, WorldFrame } from './methods/types';
import { validateMesh } from './mesh/validate';
import { computeProperties } from './mesh/properties';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function emptyDiagnostics(): Diagnostics {
  return {
    messages: [], repairs: [], fallbacks: [], timings: [], totalMs: 0,
    stats: {
      documentPixels: 0, foregroundPixels: 0, components: 0, holes: 0, contourPointsRaw: 0,
      contourPointsSimplified: 0, vertices: 0, triangles: 0, textureWidth: 0, textureHeight: 0,
    },
  };
}

function isDocument(d: unknown): d is DrawingDocument {
  return !!d && typeof d === 'object' && Array.isArray((d as DrawingDocument).layers);
}

/** Engine-internal hooks (not part of the public request): used by anatomical reconstruction. */
export interface ConvertHooks {
  /** Inflation half-depth per document point; see MethodContext.heightAt. */
  heightAt?: (x: number, y: number, d: number) => number;
  /** Unseen-side colour per document point; see MethodContext.backUVAt. */
  backUVAt?: (x: number, y: number) => [number, number] | null;
  /** Receives the world frame and the re-centring shift (final world = frame mapping minus [dx, dy]). */
  onFrame?: (frame: WorldFrame, dx: number, dy: number) => void;
}

export function convert(req: ConvertRequest, preserveDrawing = false, hooks: ConvertHooks = {}): ConversionResult {
  const t0 = now();
  const diagnostics = emptyDiagnostics();
  const method = (req?.settings?.method?.method ?? 'extrude') as ConversionResult['method'];
  let result: ConversionResult;
  try {
    result = run(req, diagnostics, method, preserveDrawing, hooks);
  } catch (e) {
    diagnostics.messages.push({
      severity: 'error', code: 'INTERNAL_ERROR',
      message: `Conversion failed unexpectedly: ${e instanceof Error ? e.message : String(e)}`,
      suggestion: 'Your drawing is unchanged. Try another quality preset, or report this drawing as a bug.',
    });
    result = failed(diagnostics, method);
  }
  result.diagnostics.totalMs = now() - t0;
  return result;
}

function failed(diagnostics: Diagnostics, method: ConversionResult['method']): ConversionResult {
  return { ok: false, formatVersion: ENGINE_FORMAT_VERSION, method, parts: [], texture: null, materials: [], properties: null, diagnostics };
}

function run(req: ConvertRequest, diag: Diagnostics, methodId: ConversionResult['method'], preserveDrawing: boolean, hooks: ConvertHooks): ConversionResult {
  const msg = (m: Diagnostic) => diag.messages.push(m);
  const err = (code: string, message: string, suggestion?: string) => {
    msg({ severity: 'error', code, message, suggestion });
    return failed(diag, methodId);
  };
  let t = now();
  const stage = (name: string) => { const n = now(); diag.timings.push({ stage: name, ms: n - t }); t = n; };

  // 1. Settings and input
  if (!req || typeof req !== 'object' || !req.settings) return err('INVALID_SETTINGS', 'No conversion settings were given.', 'Reset settings to defaults.');
  const settings = req.settings;
  const settingErrors = validateSettings(settings);
  if (settingErrors.length) { diag.messages.push(...settingErrors); return failed(diag, methodId); }
  const method = getMethod(settings.method.method);
  if (!method) return err('INVALID_SETTINGS', `Conversion method "${settings.method.method}" is not available.`);

  const drawing = req.drawing;
  if (!drawing || typeof drawing !== 'object') return err('EMPTY_DRAWING', 'No drawing was given.');
  const W = Math.floor((drawing as { width: number }).width), H = Math.floor((drawing as { height: number }).height);
  if (!(W > 0 && H > 0)) return err('EMPTY_DRAWING', 'The drawing has no size.');
  diag.stats.documentPixels = W * H;
  if (W * H > settings.limits.maxInputPixels) {
    return err('LIMIT_INPUT_PIXELS', `The drawing is ${W}×${H} px, above the ${settings.limits.maxInputPixels} px limit.`, 'Use a smaller canvas or image.');
  }
  let image: RasterImage;
  let paper: RGBA = [255, 255, 255, 255];
  if (isDocument(drawing)) {
    for (const id of missingAssets(drawing, req.assets)) {
      msg({ severity: 'warning', code: 'MISSING_ASSET', message: `Image "${id}" could not be loaded and was left out.`, suggestion: 'Re-import the image.' });
    }
    if (Array.isArray(drawing.paper) && drawing.paper.length === 4) paper = drawing.paper;
    image = renderDocument(drawing, req.assets);
  } else {
    const r = drawing as RasterImage;
    if (!r.data || r.data.length !== W * H * 4) return err('EMPTY_DRAWING', 'The image data does not match its size.');
    image = { width: W, height: H, data: r.data };
  }
  stage('input');

  // 2. Mask
  const field = buildField(image, settings.extraction);
  const rawMask = thresholdField(field);
  const k = field.scale;
  const px2 = k * k;
  let rawCount = 0;
  for (let i = 0; i < rawMask.data.length; i++) rawCount += rawMask.data[i];
  stage('mask');
  if (rawCount === 0) {
    return err('EMPTY_DRAWING', 'There is nothing drawn to convert.', 'Draw a shape, or lower the transparency threshold for faint drawings.');
  }

  // 3. Requested repairs
  const rep = applyRepairs(rawMask, settings.repairs, k);
  diag.repairs.push(...rep.records);
  const mask = rep.mask;
  let fgCount = 0;
  for (let i = 0; i < mask.data.length; i++) fgCount += mask.data[i];
  diag.stats.foregroundPixels = fgCount * px2;
  stage('repairs');
  if (fgCount === 0) {
    return err('EMPTY_DRAWING', 'Every mark was removed as a stray speck by the assisted repairs.', 'Switch to faithful mode, or lower "remove specks".');
  }
  if (fgCount * px2 < 4) {
    return err('TOO_SMALL', 'The drawing is too small to make an object (under 4 px²).', 'Draw a larger shape or use a wider brush.');
  }

  // 4. Components + shape diagnostics
  const fgLabels = labelComponents(mask, 1, true);
  diag.stats.components = fgLabels.count;
  if (!settings.repairs.fillEnclosedRegions) {
    const bg = labelComponents(mask, 0, false);
    let enclosed = 0;
    for (let id = 1; id <= bg.count; id++) if (!bg.touchesBorder[id]) enclosed += bg.area[id];
    if (enclosed > 2 * fgCount) {
      msg({
        severity: 'warning', code: 'OUTLINE_ONLY',
        message: 'The drawing looks like an outline: most of the shape is empty space inside lines, so it will become a thin frame.',
        suggestion: 'Colour the inside with the Fill tool, or turn on "Fill enclosed regions".',
      });
    }
  }
  {
    const bgTarget = new Uint8Array(mask.data.length);
    for (let i = 0; i < bgTarget.length; i++) bgTarget[i] = mask.data[i] ? 0 : 1;
    const toBg = squaredDistance(bgTarget, mask.width, mask.height);
    const maxD = new Float64Array(fgLabels.count + 1);
    for (let i = 0; i < mask.data.length; i++) {
      const l = fgLabels.label[i];
      if (l && toBg[i] > maxD[l]) maxD[l] = toBg[i];
    }
    const thin: number[] = [];
    for (let id = 1; id <= fgLabels.count; id++) if (maxD[id] <= 2) thin.push(id - 1);
    if (thin.length) {
      msg({
        severity: 'warning', code: 'THIN_FEATURES',
        message: `${thin.length === 1 ? 'One part is' : `${thin.length} parts are`} only 1–2 analysis pixels thick and may come out fragile or jagged.`,
        suggestion: 'Use a wider brush, or a higher quality preset.',
        componentIndex: thin.length === 1 ? thin[0] : undefined,
      });
    }
  }
  stage('components');

  // 5. Contours
  const rings = traceRings(field.value, mask, rep.changed, field.iso, fgLabels.label, k);
  const perComp: Ring[][] = Array.from({ length: fgLabels.count }, () => []);
  for (const r of rings) if (r.component >= 0 && r.component < fgLabels.count) perComp[r.component].push(r);
  const compRaw: Float64Array[][] = [];
  for (let c = 0; c < perComp.length; c++) {
    const list = perComp[c];
    const outers = list.filter((r) => !r.isHole).sort((a, b) => b.area - a.area);
    const holes = list.filter((r) => r.isHole);
    if (outers.length !== 1) {
      diag.fallbacks.push(`Component ${c}: expected one outline, found ${outers.length}; used the largest.`);
    }
    if (!outers.length) { compRaw.push([]); continue; }
    compRaw.push([outers[0].points, ...holes.map((h) => h.points)]);
    diag.stats.holes += holes.length;
    for (const r of [outers[0], ...holes]) diag.stats.contourPointsRaw += r.points.length / 2;
  }
  stage('contours');

  // 6. Simplify (+ fallbacks, numerical repairs)
  const tol = settings.extraction.simplifyTolerance;
  const smoothing = settings.extraction.smoothing;
  if (smoothing > 0) {
    diag.repairs.push({ kind: 'smooth', origin: 'requested', description: `Smoothed outlines (strength ${smoothing}).` });
  }
  const compFinal: Float64Array[][] = [];
  for (let c = 0; c < compRaw.length; c++) {
    if (!compRaw[c].length) { compFinal.push([]); continue; }
    const s = simplifyComponent(compRaw[c], tol, smoothing, c);
    diag.fallbacks.push(...s.fallbacks);
    for (const d of s.dropped) {
      diag.repairs.push({
        kind: 'drop-degenerate-ring', origin: 'numerical', amount: 1,
        description: `Component ${c}: ${d.ring === 0 ? 'the whole part' : `hole ${d.ring}`} was dropped (${d.reason}).`,
      });
    }
    if (!s.rings[0].length) { compFinal.push([]); continue; }
    compFinal.push(s.rings.filter((r) => r.length >= 6));
  }
  for (const rs of compFinal) for (const r of rs) diag.stats.contourPointsSimplified += r.length / 2;
  stage('simplify');
  if (diag.stats.contourPointsSimplified > settings.limits.maxContourPoints) {
    return err('LIMIT_CONTOUR_POINTS', `The outline has ${diag.stats.contourPointsSimplified} points, above the ${settings.limits.maxContourPoints} limit.`,
      'Increase contour simplification or use a lower quality preset.');
  }

  // 7. Triangulate caps
  const shapes: ComponentShape[] = [];
  const capDebug: DebugStages['capTriangulations'] = [];
  for (let c = 0; c < compFinal.length; c++) {
    const rs = compFinal[c];
    if (!rs.length) continue;
    let total = 0;
    for (const r of rs) total += r.length;
    const flat = new Float64Array(total);
    const holeIdx: number[] = [];
    let o = 0;
    rs.forEach((r, i) => { if (i > 0) holeIdx.push(o / 2); flat.set(r, o); o += r.length; });
    const tri = earcut(flat as unknown as number[], holeIdx, 2);
    if (!tri.length) {
      msg({ severity: 'warning', code: 'COMPONENT_FAILED', componentIndex: c,
        message: `Part ${c + 1} could not be triangulated and was left out.`, suggestion: 'Try faithful mode or a higher quality preset.' });
      continue;
    }
    let triArea = 0;
    for (let i = 0; i < tri.length; i += 3) {
      const a = tri[i] * 2, b = tri[i + 1] * 2, cc = tri[i + 2] * 2;
      triArea += Math.abs((flat[b] - flat[a]) * (flat[cc + 1] - flat[a + 1]) - (flat[b + 1] - flat[a + 1]) * (flat[cc] - flat[a])) / 2;
    }
    let polyArea = 0;
    rs.forEach((r) => { polyArea += -signedArea(r); }); // y-up: outer +, holes -
    if (Math.abs(triArea - polyArea) > 1e-6 * Math.max(1, Math.abs(polyArea))) {
      msg({ severity: 'warning', code: 'TRIANGULATION_MISMATCH', componentIndex: c,
        message: `Part ${c + 1}: the triangulated surface differs from the outline area by ${(Math.abs(triArea - polyArea) / Math.max(1e-9, polyArea) * 100).toFixed(2)}%.` });
    }
    const capIndices = Uint32Array.from(tri);
    shapes.push({ componentIndex: c, rings: rs, capIndices, ...(method.id !== 'extrude' ? { outlineInk: measureOutlineInk(image, paper, rs) } : {}) });
    capDebug.push({ componentIndex: c, positions: Float32Array.from(flat), indices: capIndices });
  }
  stage('triangulate');
  if (!shapes.length) return err('COMPONENT_FAILED', 'No part of the drawing could be turned into a surface.', 'Try faithful mode or a higher quality preset.');

  // 8a. Methods that build one object (sphere, revolve) take the main part; separate marks must be small.
  if (method.singleComponent && shapes.length > 1) {
    const areas = shapes.map((s) => Math.abs(signedArea(s.rings[0])));
    const totalArea = areas.reduce((a, b) => a + b, 0);
    let best = 0;
    for (let i = 1; i < areas.length; i++) if (areas[i] > areas[best]) best = i;
    if (areas[best] < 0.8 * totalArea) {
      return err('METHOD_UNSUITABLE', `${method.label} builds one object, but this drawing has ${shapes.length} separate parts of similar size.`,
        'Join the parts, or choose organic inflation or extrusion.');
    }
    const dropped = shapes.length - 1;
    shapes.splice(0, shapes.length, shapes[best]);
    diag.repairs.push({ kind: 'method-main-part', origin: 'requested', amount: dropped,
      description: `${method.label} builds one object from the main part; ${dropped} small separate mark${dropped === 1 ? ' was' : 's were'} left out.` });
  }

  // 8. Method build
  let minX = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of shapes) {
    const r = s.rings[0];
    for (let i = 0; i < r.length; i += 2) {
      if (r[i] < minX) minX = r[i]; if (r[i] > maxX) maxX = r[i];
      if (r[i + 1] > maxY) maxY = r[i + 1];
    }
  }
  const frame: WorldFrame = { metersPerPixel: settings.metersPerPixel, originX: (minX + maxX) / 2, originY: maxY, docWidth: W, docHeight: H };
  // Over the triangle budget, a resolution-driven method is built coarser rather than refused.
  let methodSettings = settings.method;
  const estimateAll = () => shapes.reduce((sum, s) => sum + method.estimateTriangles(s, methodSettings), 0);
  let estimate = estimateAll();
  const requested = estimate, limit = settings.limits.maxTriangles;
  for (let attempt = 0; attempt < 8 && estimate > limit; attempt++) {
    const next = coarsenMethod(methodSettings, limit / estimate);
    if (!next) break;
    methodSettings = next; estimate = estimateAll();
  }
  if (estimate > limit) {
    return err('LIMIT_TRIANGLES', `The object would have about ${estimate} triangles, above the ${limit} limit.`,
      'Increase contour simplification or use a lower quality preset.');
  }
  if (methodSettings !== settings.method) diag.repairs.push({ kind: 'triangle-budget', origin: 'numerical', amount: requested,
    description: `Built with a coarser mesh (about ${estimate} instead of ${requested} triangles) to stay within the ${limit} triangle limit.` });
  // The drawing-preserving planner samples the already colour-bled texture when
  // inferring unseen surfaces. Ordinary/manual methods keep their original path.
  const paperMask = rep.records.some((r) => r.kind === 'fill-enclosed' || r.kind === 'fill-holes') ? rep.filledHoles : null;
  const drawingTexture = preserveDrawing && method.id === 'inflate' && settings.preset !== 'faithful'
    ? buildTexture(image, paper, paperMask, mask.width, k, settings.extraction.alphaThreshold, field.keyed) : undefined;
  const ctx = { frame, settings, drawingTexture, heightAt: hooks.heightAt, backUVAt: hooks.backUVAt };
  if (method.check) {
    for (const s of shapes) {
      const why = method.check(s, methodSettings, ctx);
      if (why) {
        diag.messages.push({ severity: 'error', code: 'METHOD_UNSUITABLE', componentIndex: s.componentIndex,
          message: `${method.label} can't be used${shapes.length > 1 ? ` for part ${s.componentIndex + 1}` : ''}: ${why}`,
          suggestion: 'Choose another method (organic inflation works on any outline).' });
        return failed(diag, methodId);
      }
    }
  }
  const parts: MeshPart[] = [];
  const collision: CollisionShape[] = [];
  const spines: SpineData[] = [];
  let methodCollision = false;
  for (const s of shapes) {
    const g = method.build(s, methodSettings, ctx);
    const id = `part-${s.componentIndex}`;
    parts.push({
      id, componentIndex: s.componentIndex,
      positions: g.positions, normals: g.normals, uvs: g.uvs, indices: g.indices, groups: g.groups,
      validation: null as unknown as MeshPart['validation'], properties: null as unknown as PhysicalProperties,
      ...(g.capacity !== undefined ? { capacity: g.capacity } : {}),
    });
    if (g.collision) { methodCollision = true; for (const c of g.collision) collision.push({ ...c, partId: id } as CollisionShape); }
    else collision.push({ kind: 'triangle-mesh', partId: id, convex: false });
    if (g.spine) spines.push({ partId: id, ...g.spine });
    if (g.notes) diag.messages.push(...g.notes);
    diag.stats.vertices += g.positions.length / 3;
    diag.stats.triangles += g.indices.length / 3;
  }
  // Volumetric methods need not match the outline's bounding box exactly (a fitted sphere, round ends):
  // re-centre in x and re-ground in y so the placement convention holds for every method.
  let lowest = Infinity, left = Infinity, right = -Infinity;
  for (const p of parts) for (let i = 0; i < p.positions.length; i += 3) {
    if (p.positions[i + 1] < lowest) lowest = p.positions[i + 1];
    if (p.positions[i] < left) left = p.positions[i];
    if (p.positions[i] > right) right = p.positions[i];
  }
  const dx = Number.isFinite(left) ? (left + right) / 2 : 0, dy = Number.isFinite(lowest) ? lowest : 0;
  if (Math.abs(dx) > 1e-7 || Math.abs(dy) > 1e-7) {
    for (const p of parts) for (let i = 0; i < p.positions.length; i += 3) { p.positions[i] -= dx; p.positions[i + 1] -= dy; }
    const shift = (a: number[] | Float32Array, o = 0) => { for (let i = o; i < a.length; i += 3) { a[i] -= dx; a[i + 1] -= dy; } };
    for (const c of collision) {
      if (c.kind === 'sphere') shift(c.center);
      else if (c.kind === 'capsule') { shift(c.a); shift(c.b); }
      else if (c.kind === 'convex-hull') shift(c.points);
    }
    for (const sp of spines) shift(sp.points);
  }
  hooks.onFrame?.(frame, dx, dy);
  stage('build');

  // 9–10. Materials + texture
  const materials = method.materials(methodSettings, ctx);
  const texture = drawingTexture ?? buildTexture(image, paper, paperMask, mask.width, k, settings.extraction.alphaThreshold, field.keyed);
  diag.stats.textureWidth = texture.width;
  diag.stats.textureHeight = texture.height;
  stage('texture');

  // 11. Validate
  let allSolid = true;
  for (const p of parts) {
    p.validation = validateMesh(p.positions, p.indices);
    const v = p.validation;
    const solid = v.closed && v.manifold && v.consistentWinding && v.outwardOriented && v.nonFiniteValues === 0;
    if (!solid) {
      allSolid = false;
      msg({ severity: 'warning', code: 'MESH_NOT_CLOSED', componentIndex: p.componentIndex,
        message: `Part ${p.componentIndex + 1} is not a closed solid (${v.boundaryEdges} open edges, ${v.nonManifoldEdges} non-manifold edges); volume and mass are not shown for it.` });
    }
    if (v.nonFiniteValues > 0) {
      msg({ severity: 'error', code: 'INTERNAL_ERROR', componentIndex: p.componentIndex, message: `Part ${p.componentIndex + 1} contains invalid numbers.` });
    }
  }
  stage('validate');

  // 12. Properties
  const rho = settings.material.densityKgPerM3;
  for (const p of parts) {
    const v = p.validation;
    const solid = v.closed && v.manifold && v.consistentWinding && v.outwardOriented && v.nonFiniteValues === 0;
    p.properties = computeProperties(p.positions, p.indices, rho, solid);
  }
  let total = 0, totalIdx = 0;
  for (const p of parts) { total += p.positions.length; totalIdx += p.indices.length; }
  const allPos = new Float32Array(total);
  const allIdx = new Uint32Array(totalIdx);
  let po = 0, io = 0;
  for (const p of parts) {
    allPos.set(p.positions, po);
    for (let i = 0; i < p.indices.length; i++) allIdx[io + i] = p.indices[i] + po / 3;
    po += p.positions.length; io += p.indices.length;
  }
  const properties = computeProperties(allPos, allIdx, rho, allSolid,
    'At least one part is not a closed solid, so totals for the whole object are not available.');
  stage('properties');

  // Debug stages
  if (req.debug) diag.stages = buildStages(rawMask, mask, k, compRaw, compFinal, capDebug);

  const ok = parts.length > 0 && !diag.messages.some((m) => m.severity === 'error');
  const out: ConversionResult = { ok, formatVersion: ENGINE_FORMAT_VERSION, method: methodId, parts, texture, materials, properties, diagnostics: diag };
  if (methodCollision) out.collision = collision;
  if (spines.length) out.spines = spines;
  return out;
}

function buildStages(rawMask: Mask, mask: Mask, k: number, raw: Float64Array[][], fin: Float64Array[][],
  caps: DebugStages['capTriangulations']): DebugStages {
  return {
    rawMask: { width: rawMask.width, height: rawMask.height, data: rawMask.data.slice() },
    repairedMask: { width: mask.width, height: mask.height, data: mask.data.slice() },
    maskScale: k,
    rawContours: contourList(raw),
    simplifiedContours: contourList(fin),
    capTriangulations: caps,
  };
}

/** Flattens per-component rings into Contours with parent/depth from containment. */
function contourList(comps: Float64Array[][]): Contour[] {
  const out: Contour[] = [];
  const outerIdx: number[] = [];
  comps.forEach((rs, c) => {
    if (!rs.length) return;
    const o = out.length;
    outerIdx.push(o);
    rs.forEach((r, i) => out.push({ points: Float32Array.from(r), isHole: i > 0, parent: i > 0 ? o : -1, depth: 0, componentIndex: c }));
  });
  // outer rings: parent = the smallest hole (of another component) containing them
  const holes = out.map((c, i) => ({ c, i })).filter((h) => h.c.isHole);
  for (const oi of outerIdx) {
    const p = out[oi].points;
    let best = -1, bestArea = Infinity;
    for (const h of holes) {
      if (h.c.componentIndex === out[oi].componentIndex) continue;
      const a = Math.abs(signedArea(h.c.points));
      if (a < bestArea && pointInRing(p[0], p[1], h.c.points)) { best = h.i; bestArea = a; }
    }
    out[oi].parent = best;
  }
  const depthOf = (i: number, guard = 0): number => (out[i].parent < 0 || guard > out.length ? 0 : depthOf(out[i].parent, guard + 1) + 1);
  for (let i = 0; i < out.length; i++) out[i].depth = depthOf(i);
  return out;
}

/**
 * A coarser copy of resolution-driven method settings for a triangle budget (`ratio` = limit / estimate),
 * or null when the method has no such resolution or it is already at its minimum.
 */
export function coarsenMethod(m: ConversionSettings['method'], ratio: number): ConversionSettings['method'] | null {
  const area = Math.sqrt(Math.max(0.01, ratio)) * 0.97;
  switch (m.method) {
    case 'inflate': { const r = Math.max(8, Math.floor(m.resolution * area)); return r < m.resolution ? { ...m, resolution: r } : null; }
    case 'sphere': case 'ellipsoid': case 'lathe': { const n = Math.max(8, Math.floor(m.segments * area)); return n < m.segments ? { ...m, segments: n } : null; }
    // The tube closes its caps only for a multiple of four segments.
    case 'tube': { const n = Math.max(8, Math.floor(m.segments * Math.max(0.01, ratio) * 0.97 / 4) * 4); return n < m.segments ? { ...m, segments: n } : null; }
    default: return null;
  }
}
