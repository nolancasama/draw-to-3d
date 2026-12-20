// Multipart reconstruction composes existing working conversion methods. The result uses the
// same MeshPart, collision and texture contract as convert(), with an atlas for isolated parts.
import { convert } from '../convert';
import { computeProperties } from '../mesh/properties';
import { validateMesh } from '../mesh/validate';
import { buildField } from '../pipeline/mask';
import { missingAssets, renderDocument } from '../raster/rasterize';
import { validateSettings } from '../settings';
import type { CollisionShape, ConversionResult, ConversionSettings, ConvertRequest, DebugStages, Diagnostics, DrawingDocument, RasterImage } from '../types';
import type { CategoryDefinition, MethodStep } from './registry';
import { centerX, heightOf, segmentParts, widthOf, type PartPlan } from './parts';

type SettingsForPart = (step: MethodStep, category: CategoryDefinition | null) => ConversionSettings;
interface BuiltPart { plan: PartPlan; result: ConversionResult; settings: ConversionSettings; x: number; y: number }
export interface MultipartResult { result: ConversionResult; settings: ConversionSettings; inferred: string[] }

function crop(image: RasterImage, part: PartPlan): { image: RasterImage; x: number; y: number } {
  // Keep a transparent border even when a part was originally drawn at the canvas edge.
  const b = part.bounds, pad = 5, x = b.x0 - pad, y = b.y0 - pad;
  const width = widthOf(b) + pad * 2, height = heightOf(b) + pad * 2;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let oy = b.y0; oy <= b.y1; oy++) for (let ox = b.x0; ox <= b.x1; ox++) {
    const i = oy * image.width + ox;
    if (part.mask[i]) data.set(image.data.subarray(i * 4, i * 4 + 4), ((oy - y) * width + ox - x) * 4);
  }
  return { image: { width, height, data }, x, y };
}

function moveCollision(c: CollisionShape, dx: number, dy: number): void {
  const shift = (p: number[]) => { for (let i = 0; i < p.length; i += 3) { p[i] += dx; p[i + 1] += dy; } };
  if (c.kind === 'sphere') shift(c.center);
  else if (c.kind === 'capsule') { shift(c.a); shift(c.b); }
  else if (c.kind === 'convex-hull') shift(c.points);
}

function bounds(p: BuiltPart) { return p.result.properties!.bounds; }
function sizeY(p: BuiltPart) { const b = bounds(p); return b.max[1] - b.min[1]; }
function translate(p: BuiltPart, dx: number, dy: number) {
  for (const m of p.result.parts) for (let i = 0; i < m.positions.length; i += 3) { m.positions[i] += dx; m.positions[i + 1] += dy; }
  for (const c of p.result.collision ?? []) moveCollision(c, dx, dy);
  // Bounds are used for subsequent attachment placement; recompute after translation.
  const b = bounds(p); b.min[0] += dx; b.max[0] += dx; b.min[1] += dy; b.max[1] += dy;
}

/** Project a point from the source crop onto that part's fitted XY bounds. Z is the inferred centre plane. */
function localXY(p: BuiltPart, x: number, y: number): [number, number] {
  const a = p.plan.bounds, b = bounds(p);
  return [b.min[0] + (x - a.x0) / Math.max(1, a.x1 - a.x0) * (b.max[0] - b.min[0]),
    b.max[1] - (y - a.y0) / Math.max(1, a.y1 - a.y0) * (b.max[1] - b.min[1])];
}

function nearestPixel(part: PartPlan, width: number, x: number, y: number): [number, number] {
  const b = part.bounds; let best = Infinity, out: [number, number] = [centerX(b), b.y1];
  for (let py = b.y0; py <= b.y1; py++) for (let px = b.x0; px <= b.x1; px++) if (part.mask[py * width + px]) {
    const d = (px - x) ** 2 + (py - y) ** 2;
    if (d < best) { best = d; out = [px, py]; }
  }
  return out;
}

/** The highest actual projected mesh surface at x (including an uneven or indented top). */
function topAt(p: BuiltPart, x: number): number {
  let y = -Infinity;
  for (const m of p.result.parts) for (let i = 0; i < m.indices.length; i += 3) for (let e = 0; e < 3; e++) {
    const a = m.indices[i + e] * 3, b = m.indices[i + (e + 1) % 3] * 3;
    const ax = m.positions[a], bx = m.positions[b];
    if (x < Math.min(ax, bx) || x > Math.max(ax, bx)) continue;
    const ay = m.positions[a + 1], by = m.positions[b + 1];
    y = Math.max(y, ax === bx ? Math.max(ay, by) : ay + (by - ay) * (x - ax) / (bx - ax));
  }
  return Number.isFinite(y) ? y : bounds(p).max[1];
}

function assemble(parts: BuiltPart[], image: RasterImage, mpp: number, preserveDrawing: boolean): void {
  if (parts[0].plan.role === 'body') {
    const body = parts[0], top = bounds(body).max[1];
    const stem = parts.find(p => p.plan.role === 'stem');
    if (stem) {
      const b = stem.plan.bounds;
      const root = nearestPixel(stem.plan, image.width, preserveDrawing ? centerX(b) : centerX(body.plan.bounds), b.y1);
      const [rx] = localXY(stem, root[0], root[1]);
      const overlap = Math.min(sizeY(stem) * 0.12, sizeY(body) * 0.025);
      const [x] = preserveDrawing ? localXY(body, root[0], root[1]) : [0];
      const tx = Math.max(bounds(body).min[0] + mpp, Math.min(bounds(body).max[0] - mpp, x));
      const ty = preserveDrawing ? topAt(body, tx) : top;
      translate(stem, tx - rx, ty - bounds(stem).min[1] - overlap);
    }
    for (const leaf of parts.filter(p => p.plan.role === 'leaf')) {
      const target = stem ?? body, tb = target.plan.bounds, lb = leaf.plan.bounds;
      const root = nearestPixel(leaf.plan, image.width, centerX(tb), stem ? (tb.y0 + tb.y1) / 2 : tb.y0);
      const [lx, ly] = localXY(leaf, root[0], root[1]);
      const attach = stem || preserveDrawing ? nearestPixel(target.plan, image.width, root[0], root[1]) : [centerX(tb), tb.y0] as [number, number];
      const [tx, mappedY] = localXY(target, attach[0], attach[1]);
      const ty = preserveDrawing && !stem ? topAt(body, tx) : mappedY;
      translate(leaf, tx - lx, ty - ly - Math.min(sizeY(leaf) * 0.06, Math.max(1, heightOf(lb)) * mpp * 0.03));
    }
  } else {
    // Stack from the lowest part upwards, retaining drawn lateral offsets. The small overlap
    // prevents floating pieces when a hand-drawn joint or a fitted round tip leaves a gap.
    for (let i = parts.length - 2; i >= 0; i--) {
      const p = parts[i], below = parts[i + 1];
      const bx = (bounds(below).min[0] + bounds(below).max[0]) / 2;
      const dx = bx + (centerX(p.plan.bounds) - centerX(below.plan.bounds)) * mpp;
      const overlap = 0.035 * Math.min(sizeY(p), sizeY(below));
      translate(p, dx, bounds(below).max[1] - bounds(p).min[1] - overlap);
    }
  }
  const left = Math.min(...parts.map(p => bounds(p).min[0])), right = Math.max(...parts.map(p => bounds(p).max[0]));
  const bottom = Math.min(...parts.map(p => bounds(p).min[1]));
  for (const p of parts) translate(p, -(left + right) / 2, -bottom);
}

/** Per-part textures are packed with edge-repeated gutters. Orthographic sampling of a body can
 * never accidentally pick up the stem's pixels (even at the curved silhouette). */
function atlas(parts: BuiltPart[], maxPixels: number): RasterImage | null {
  const gap = 2, images = parts.map(p => p.result.texture!);
  const widths = images.map(im => im.width + gap * 2), heights = images.map(im => im.height + gap * 2);
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const horizontal = { w: sum(widths), h: Math.max(...heights), across: true };
  const vertical = { w: Math.max(...widths), h: sum(heights), across: false };
  const layout = [horizontal, vertical].filter(v => v.w <= 4096 && v.h <= 4096 && v.w * v.h <= maxPixels).sort((a, b) => a.w * a.h - b.w * b.h)[0];
  if (!layout) return null;
  const data = new Uint8ClampedArray(layout.w * layout.h * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  let cursor = 0;
  images.forEach((im, i) => {
    const x = (layout.across ? cursor : 0) + gap, y = (layout.across ? 0 : cursor) + gap;
    for (let dy = -gap; dy < im.height + gap; dy++) for (let dx = -gap; dx < im.width + gap; dx++) {
      const ix = Math.max(0, Math.min(im.width - 1, dx)), iy = Math.max(0, Math.min(im.height - 1, dy));
      const from = (iy * im.width + ix) * 4, to = ((y + dy) * layout.w + x + dx) * 4;
      data.set(im.data.subarray(from, from + 4), to);
    }
    for (const p of parts[i].result.parts) for (let j = 0; j < p.uvs.length; j += 2) {
      p.uvs[j] = (x + p.uvs[j] * im.width) / layout.w;
      p.uvs[j + 1] = (y + p.uvs[j + 1] * im.height) / layout.h;
    }
    cursor += layout.across ? widths[i] : heights[i];
  });
  return { width: layout.w, height: layout.h, data };
}

function debugStages(parts: BuiltPart[], image: RasterImage, settings: ConversionSettings): DebugStages {
  const scale = Math.max(1, Math.ceil(Math.max(image.width, image.height) / settings.extraction.analysisResolution));
  const width = Math.ceil(image.width / scale), height = Math.ceil(image.height / scale);
  const raw = new Uint8Array(width * height), repaired = raw.slice();
  const out: DebugStages = { rawMask: { width, height, data: raw }, repairedMask: { width, height, data: repaired }, maskScale: scale, rawContours: [], simplifiedContours: [], capTriangulations: [] };
  parts.forEach((p, index) => {
    const st = p.result.diagnostics.stages!;
    const shift = (pts: Float32Array) => { const a = pts.slice(); for (let i = 0; i < a.length; i += 2) { a[i] += p.x; a[i + 1] += p.y; } return a; };
    for (const key of ['rawContours', 'simplifiedContours'] as const) {
      const offset = out[key].length;
      for (const c of st[key]) out[key].push({ ...c, points: shift(c.points), componentIndex: index, parent: c.parent < 0 ? -1 : c.parent + offset });
    }
    out.capTriangulations.push(...st.capTriangulations.map(c => ({ ...c, componentIndex: index, positions: shift(c.positions) })));
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const xx = Math.floor((x * scale + scale / 2 - p.x) / st.maskScale), yy = Math.floor((y * scale + scale / 2 - p.y) / st.maskScale);
      if (xx < 0 || yy < 0 || xx >= st.rawMask.width || yy >= st.rawMask.height) continue;
      const i = yy * st.rawMask.width + xx; raw[y * width + x] |= st.rawMask.data[i]; repaired[y * width + x] |= st.repairedMask.data[i];
    }
  });
  return out;
}

/** Null means the planner must use its original family chain. Never return a half-built assembly. */
export function tryMultipart(req: ConvertRequest, category: CategoryDefinition, bodyChain: MethodStep[], settingsForPart: SettingsForPart, preserveDrawing = false): MultipartResult | null {
  if (!category.structure || req.settings.preset === 'faithful') return null;
  const start = performance.now();
  try {
    const s = req.settings, drawing = req.drawing;
    if (validateSettings(s).length || !drawing || !Number.isInteger(drawing.width) || !Number.isInteger(drawing.height) ||
      drawing.width < 1 || drawing.height < 1 || Math.max(drawing.width, drawing.height) > 1600 || drawing.width * drawing.height > s.limits.maxInputPixels) return null;
    const document = 'layers' in drawing ? drawing as DrawingDocument : null;
    if (document && missingAssets(document, req.assets).length) return null;
    const image = document ? renderDocument(document, req.assets) : drawing as RasterImage;
    if (image.data.length !== image.width * image.height * 4) return null;
    // Same transparency and background-key semantics as convert(); use document pixels for
    // segmentation, then each cropped part goes through the normal quality/repair pipeline.
    const field = buildField(image, { ...s.extraction, analysisResolution: Math.max(image.width, image.height) });
    const fg = Uint8Array.from(field.value, v => v >= field.iso ? 1 : 0);
    const plans = segmentParts(image, fg, category.structure, bodyChain.map(c => c.method));
    if (!plans) return null;
    const inputs = plans.map((plan) => crop(image, plan));
    // Over the triangle budget, every part is rebuilt with its own count scaled by the same ratio,
    // so each part coarsens itself rather than the whole falling back.
    let shares: number[] | null = null, built: BuiltPart[] = [], inferred: string[] = [];
    let vertices = 0, triangles = 0, contours = 0;
    for (let pass = 0; pass < 2; pass++) {
      built = []; inferred = []; vertices = 0; triangles = 0; contours = 0;
      for (const [n, plan] of plans.entries()) {
        const input = inputs[n];
        const share = shares ? shares[n] : Infinity;
        let part: BuiltPart | null = null;
        const methods = preserveDrawing && plan.role === 'stem' ? ['inflate' as const, ...plan.methods.filter(m => m !== 'inflate')] : plan.methods;
        for (const method of methods) {
          const step = plan.role === 'body' ? bodyChain.find(c => c.method === method) ?? { method } : {
            method, params: method === 'lathe' ? { axis: plan.role === 'stem' ? 'principal' : 'vertical', hollow: false } :
              method === 'inflate' && plan.role === 'leaf' ? { thickness: 0.18 } : method === 'inflate' && plan.role === 'stem' ? { thickness: 1 } :
              method === 'ellipsoid' ? { axis: 'vertical', profile: 'fitted' } : {},
          } as MethodStep;
          let settings = settingsForPart(step, plan.role === 'body' ? category : null);
          settings = { ...settings, material: { ...settings.material, densityKgPerM3: category.densityKgPerM3 ?? s.material.densityKgPerM3 },
            extraction: { ...settings.extraction, backgroundKey: null }, repairs: { ...settings.repairs, fillEnclosedRegions: true },
            limits: { ...settings.limits, maxTriangles: Math.min(settings.limits.maxTriangles, share) } };
          const r = convert({ drawing: input.image, settings, debug: req.debug }, preserveDrawing && method === 'inflate');
          if (r.ok && r.parts.length === 1 && r.texture && r.properties && r.parts[0].properties.volume.available) {
            part = { plan, result: r, settings, x: input.x, y: input.y }; break;
          }
          inferred.push(`${plan.role}: ${method} could not produce one valid solid; tried another method.`);
        }
        if (!part) return null;
        vertices += part.result.diagnostics.stats.vertices; triangles += part.result.diagnostics.stats.triangles;
        contours += part.result.diagnostics.stats.contourPointsSimplified;
        if (contours > s.limits.maxContourPoints) return null;
        built.push(part);
      }
      if (triangles <= s.limits.maxTriangles) break;
      if (shares) return null;
      const ratio = 0.95 * s.limits.maxTriangles / triangles;
      shares = built.map((p) => Math.max(1, Math.floor(p.result.diagnostics.stats.triangles * ratio)));
    }
    if (triangles > s.limits.maxTriangles) return null;
    assemble(built, image, s.metersPerPixel, preserveDrawing);
    const texture = atlas(built, s.limits.maxInputPixels);
    if (!texture) return null;
    const meshParts = built.map((p, i) => {
      const m = p.result.parts[0]; m.id = `part-${i}`; m.componentIndex = i;
      m.validation = validateMesh(m.positions, m.indices);
      const v = m.validation;
      m.properties = computeProperties(m.positions, m.indices, p.settings.material.densityKgPerM3, v.closed && v.manifold && v.consistentWinding && v.outwardOriented && !v.nonFiniteValues);
      return m;
    });
    if (meshParts.some(p => !p.properties.volume.available)) return null;
    const collision: CollisionShape[] = built.flatMap((p, i) => (p.result.collision ?? [{ kind: 'triangle-mesh', partId: `part-${i}`, convex: false } as const]).map(c => ({ ...c, partId: `part-${i}` })));
    const allPos = new Float32Array(vertices * 3), allIdx = new Uint32Array(triangles * 3);
    let po = 0, io = 0;
    for (const p of meshParts) { allPos.set(p.positions, po); for (const j of p.indices) allIdx[io++] = j + po / 3; po += p.positions.length; }
    // Each closed part has valid measurements, but overlapping joints are not a Boolean union.
    const properties = computeProperties(allPos, allIdx, built[0].settings.material.densityKgPerM3, false, 'Attached parts overlap. Combined volume, mass and inertia require a Boolean union.');
    const diagnostics: Diagnostics = {
      messages: [{ severity: 'info', code: 'MULTIPART_RECONSTRUCTION', message: `Reconstructed ${category.name} as ${built.map(p => p.plan.role).join(', ')}. Each part uses its own 3D shape and isolated texture.` },
        { severity: 'info', code: 'MULTIPART_PROPERTIES', message: 'Individual parts are measured; whole-object mass and volume are unavailable because the joints overlap.' }],
      repairs: [{ kind: 'semantic-assembly', origin: 'requested', description: 'Separated detected parts; inferred centre-plane depth and attached them in 3D.' }],
      fallbacks: [], timings: [], totalMs: 0,
      stats: { documentPixels: image.width * image.height, foregroundPixels: fg.reduce((a, b) => a + b, 0), components: meshParts.length, holes: 0,
        contourPointsRaw: 0, contourPointsSimplified: contours, vertices, triangles, textureWidth: texture.width, textureHeight: texture.height },
    };
    built.forEach((p, i) => {
      const d = p.result.diagnostics, role = p.plan.role;
      diagnostics.messages.push(...d.messages.map(m => ({ ...m, componentIndex: i, message: `${role}: ${m.message}` })));
      diagnostics.repairs.push(...d.repairs.map(r => ({ ...r, description: `${role}: ${r.description}` })));
      diagnostics.fallbacks.push(...d.fallbacks.map(f => `${role}: ${f}`));
      diagnostics.timings.push(...d.timings.map(t => ({ ...t, stage: `${role}/${t.stage}` })));
      diagnostics.stats.holes += d.stats.holes; diagnostics.stats.contourPointsRaw += d.stats.contourPointsRaw;
      inferred.push(`${meshParts[i].id}: ${role} reconstructed using ${p.settings.method.method}.`);
    });
    inferred.push('Part depths and attachment points are inferred from the category and drawing; no unseen appendages are synthesized.');
    if (preserveDrawing) inferred.push('Drawn front silhouettes and attachment positions are retained where practical; stems meet the actual body surface at inferred centre depth.');
    if (s.method.backFace === 'through') inferred.push(preserveDrawing ?
      'Unseen backs of inflated parts use a representative interior colour rather than copying the front.' :
      'Unseen surfaces use the isolated part drawing projected from the front/back, not invented detail.');
    if (req.debug) diagnostics.stages = debugStages(built, image, s);
    diagnostics.totalMs = performance.now() - start;
    return { result: { ...built[0].result, parts: meshParts, texture, collision, properties, diagnostics, spines: undefined }, settings: built[0].settings, inferred };
  } catch {
    // The original planner remains responsible for errors/diagnostics for malformed inputs.
    return null;
  }
}
