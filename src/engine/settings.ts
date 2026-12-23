import type { AnatomyControls, ConversionMethod, ConversionSettings, Diagnostic, ExtrudeSettings, MethodSettings, QualityPreset } from './types';

/** Anatomy control defaults (DESIGN_DECISIONS "Anatomy controls"). Each 0..1. */
export const DEFAULT_ANATOMY_CONTROLS: Readonly<Required<AnatomyControls>> = Object.freeze({
  inkRemoval: 1, partOverlap: 0.25, jointBlend: 0, earInflation: 0.65, hiddenCompletion: 0.85, normalSmoothing: 0.15,
  headBlend: 0.1, headForward: 0.25, headOverlap: 0.5, poissonInflation: 0, referenceGuidance: 1,
});
export const ANATOMY_CONTROL_KEYS = Object.keys(DEFAULT_ANATOMY_CONTROLS) as (keyof AnatomyControls)[];

/** The settings' anatomy controls, each clamped to 0..1, defaults where missing. */
export function anatomyControls(s: ConversionSettings): Required<AnatomyControls> {
  const out = { ...DEFAULT_ANATOMY_CONTROLS };
  for (const k of ANATOMY_CONTROL_KEYS) {
    const v = s.anatomy?.[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.max(0, Math.min(1, v));
  }
  return out;
}

const BACK = { backFace: 'through' as const, backColor: [220, 220, 220, 255] as [number, number, number, number] };

/** Default settings for each conversion method. */
export function defaultMethodSettings(method: ConversionMethod): MethodSettings {
  switch (method) {
    case 'bevel': return { method, depth: 0.1, bevelSize: 0.02, bevelSegments: 4, sideColoring: 'edge-sample', sideColor: [200, 200, 200, 255], ...BACK };
    case 'sphere': return { method, segments: 64, ...BACK };
    case 'ellipsoid': return { method, profile: 'drawn', axis: 'principal', depthRatio: 1, segments: 56, ...BACK };
    case 'lathe': return { method, axis: 'vertical', depthRatio: 1, segments: 56, hollow: false, wallThickness: 0.012, openEnd: 'top', ...BACK };
    case 'inflate': return { method, thickness: 0.8, roundness: 1, resolution: 40, ...BACK };
    case 'tube': return { method, depthRatio: 1, segments: 24, ...BACK };
    case 'extrude':
    default:
      return { method: 'extrude', depth: 0.1, sideColoring: 'edge-sample', sideColor: [200, 200, 200, 255], ...BACK };
  }
}

/** Switches the method, keeping the back-face choice. */
export function withMethod(s: ConversionSettings, method: ConversionMethod): ConversionSettings {
  if (s.method.method === method) return s;
  const m = defaultMethodSettings(method);
  return { ...s, method: { ...m, backFace: s.method.backFace, backColor: s.method.backColor } as MethodSettings };
}

const QUALITY: Record<Exclude<QualityPreset, 'custom'>, {
  analysisResolution: number; maxContourPoints: number; maxTriangles: number; timeoutMs: number;
}> = {
  low: { analysisResolution: 256, maxContourPoints: 6000, maxTriangles: 30000, timeoutMs: 6000 },
  medium: { analysisResolution: 512, maxContourPoints: 20000, maxTriangles: 11000, timeoutMs: 10000 },
  high: { analysisResolution: 1024, maxContourPoints: 60000, maxTriangles: 250000, timeoutMs: 20000 },
};

/** Defaults for a processing preset. Document width 800 px maps to 1 m. */
export function defaultSettings(preset: 'assisted' | 'faithful' = 'assisted', quality: QualityPreset = 'medium'): ConversionSettings & { method: ExtrudeSettings } {
  const q = QUALITY[quality === 'custom' ? 'medium' : quality];
  const assisted = preset === 'assisted';
  return {
    preset,
    quality,
    metersPerPixel: 1 / 800,
    extraction: {
      alphaThreshold: 128,
      backgroundKey: null,
      analysisResolution: q.analysisResolution,
      simplifyTolerance: assisted ? 1.0 : 0.5,
      smoothing: assisted ? 0.3 : 0,
    },
    repairs: {
      closeGapsRadius: assisted ? 3 : 0,
      removeSpecksBelowArea: assisted ? 30 : 0,
      fillHolesBelowArea: assisted ? 20 : 0,
      fillEnclosedRegions: false,
    },
    method: defaultMethodSettings('extrude') as ExtrudeSettings,
    material: { densityKgPerM3: 700, roughness: 0.8, metalness: 0, opacity: 1 },
    limits: {
      maxInputPixels: 4096 * 4096,
      maxContourPoints: q.maxContourPoints,
      maxTriangles: q.maxTriangles,
      timeoutMs: q.timeoutMs,
    },
    anatomy: { ...DEFAULT_ANATOMY_CONTROLS },
  };
}

/** Applies a quality preset's resolution and limits to existing settings. */
export function applyQuality(s: ConversionSettings, quality: QualityPreset): ConversionSettings {
  if (quality === 'custom') return { ...s, quality };
  const q = QUALITY[quality];
  return {
    ...s,
    quality,
    extraction: { ...s.extraction, analysisResolution: q.analysisResolution },
    limits: { ...s.limits, maxContourPoints: q.maxContourPoints, maxTriangles: q.maxTriangles, timeoutMs: q.timeoutMs },
  };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Deep-merges a partial settings object onto defaults (used when loading older/partial files). */
export function mergeSettings(base: ConversionSettings, patch: unknown): ConversionSettings {
  const merge = (a: any, b: any): any => {
    if (!isObj(b)) return a;
    const out: any = Array.isArray(a) ? [...a] : { ...a };
    for (const k of Object.keys(b)) {
      if (!(k in a)) continue;
      const av = a[k], bv = b[k];
      if (isObj(av) && isObj(bv)) out[k] = merge(av, bv);
      else if (av === null && isObj(bv)) out[k] = bv;
      else if (bv !== undefined && (typeof bv === typeof av || av === null || bv === null)) out[k] = bv;
    }
    return out;
  };
  // The method section is a union: merge onto that method's own defaults.
  let b = base;
  const pm = isObj(patch) && isObj(patch.method) ? patch.method.method : undefined;
  if (typeof pm === 'string' && pm !== base.method.method && METHOD_IDS.includes(pm as ConversionMethod)) {
    b = { ...base, method: defaultMethodSettings(pm as ConversionMethod) };
  }
  return merge(b, patch);
}

const METHOD_IDS: ConversionMethod[] = ['extrude', 'bevel', 'inflate', 'sphere', 'ellipsoid', 'lathe', 'tube'];

const isColor = (c: unknown) =>
  Array.isArray(c) && c.length === 4 && c.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 255);

/** Range checks. Never throws; returns INVALID_SETTINGS errors. */
export function validateSettings(s: ConversionSettings): Diagnostic[] {
  const out: Diagnostic[] = [];
  const bad = (path: string, why: string) =>
    out.push({ severity: 'error', code: 'INVALID_SETTINGS', message: `Setting ${path} ${why}.`, suggestion: 'Reset settings to defaults.' });
  const num = (path: string, v: unknown, min: number, max: number, minExclusive = false) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return bad(path, 'is not a finite number');
    if (minExclusive ? v <= min : v < min) return bad(path, `must be ${minExclusive ? '>' : '>='} ${min}`);
    if (v > max) bad(path, `must be <= ${max}`);
  };
  if (!isObj(s)) { bad('(root)', 'is missing'); return out; }
  if (!isObj(s.extraction) || !isObj(s.repairs) || !isObj(s.method) || !isObj(s.material) || !isObj(s.limits)) {
    bad('(sections)', 'are incomplete'); return out;
  }
  num('metersPerPixel', s.metersPerPixel, 0, 10, true);
  const e = s.extraction;
  num('extraction.alphaThreshold', e.alphaThreshold, 1, 255);
  num('extraction.analysisResolution', e.analysisResolution, 16, 4096);
  num('extraction.simplifyTolerance', e.simplifyTolerance, 0, 50);
  num('extraction.smoothing', e.smoothing, 0, 1);
  if (e.backgroundKey !== null) {
    if (!isObj(e.backgroundKey) || !isColor(e.backgroundKey.color)) bad('extraction.backgroundKey.color', 'is invalid');
    else num('extraction.backgroundKey.tolerance', e.backgroundKey.tolerance, 0, 255);
  }
  const r = s.repairs;
  num('repairs.closeGapsRadius', r.closeGapsRadius, 0, 64);
  num('repairs.removeSpecksBelowArea', r.removeSpecksBelowArea, 0, 1e8);
  num('repairs.fillHolesBelowArea', r.fillHolesBelowArea, 0, 1e8);
  if (typeof r.fillEnclosedRegions !== 'boolean') bad('repairs.fillEnclosedRegions', 'must be true or false');
  const m = s.method;
  const oneOf = (path: string, v: unknown, opts: string[]) => { if (!opts.includes(v as string)) bad(path, 'is invalid'); };
  if (!METHOD_IDS.includes(m.method)) bad('method.method', `"${String((m as any).method)}" is not an available conversion method`);
  else {
    if (!isColor(m.backColor)) bad('method.backColor', 'is invalid');
    oneOf('method.backFace', m.backFace, ['through', 'solid']);
    const axes = ['vertical', 'horizontal', 'principal'];
    switch (m.method) {
      case 'extrude':
      case 'bevel':
        num('method.depth', m.depth, 0, 100, true);
        if (!isColor(m.sideColor)) bad('method.sideColor', 'is invalid');
        oneOf('method.sideColoring', m.sideColoring, ['edge-sample', 'solid']);
        if (m.method === 'bevel') {
          num('method.bevelSize', m.bevelSize, 0, 50, true);
          num('method.bevelSegments', m.bevelSegments, 1, 16);
        }
        break;
      case 'sphere': num('method.segments', m.segments, 8, 256); break;
      case 'ellipsoid':
        num('method.segments', m.segments, 8, 256); num('method.depthRatio', m.depthRatio, 0.05, 4);
        oneOf('method.profile', m.profile, ['drawn', 'fitted']); oneOf('method.axis', m.axis, axes);
        break;
      case 'lathe':
        num('method.segments', m.segments, 8, 256); num('method.depthRatio', m.depthRatio, 0.05, 4);
        num('method.wallThickness', m.wallThickness, 0, 50, true);
        oneOf('method.axis', m.axis, axes); oneOf('method.openEnd', m.openEnd, ['top', 'bottom']);
        if (typeof m.hollow !== 'boolean') bad('method.hollow', 'must be true or false');
        break;
      case 'inflate':
        num('method.thickness', m.thickness, 0.02, 4); num('method.roundness', m.roundness, 0, 1); num('method.resolution', m.resolution, 8, 160);
        break;
      case 'tube':
        num('method.segments', m.segments, 6, 128); num('method.depthRatio', m.depthRatio, 0.05, 4);
        break;
    }
  }
  const mat = s.material;
  num('material.densityKgPerM3', mat.densityKgPerM3, 0, 1e6, true);
  num('material.roughness', mat.roughness, 0, 1);
  num('material.metalness', mat.metalness, 0, 1);
  num('material.opacity', mat.opacity, 0, 1);
  const l = s.limits;
  num('limits.maxInputPixels', l.maxInputPixels, 1, 1e9);
  num('limits.maxContourPoints', l.maxContourPoints, 3, 1e8);
  num('limits.maxTriangles', l.maxTriangles, 1, 1e8);
  num('limits.timeoutMs', l.timeoutMs, 1, 600000);
  if (s.anatomy !== undefined) {
    if (!isObj(s.anatomy)) bad('anatomy', 'is invalid');
    // Settings saved before a control existed lack it: missing controls take their defaults.
    else for (const k of ANATOMY_CONTROL_KEYS) if (s.anatomy[k] !== undefined) num(`anatomy.${k}`, s.anatomy[k], 0, 1);
  }
  return out;
}
