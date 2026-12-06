import type { ConversionSettings, Diagnostic, QualityPreset } from './types';

const QUALITY: Record<Exclude<QualityPreset, 'custom'>, {
  analysisResolution: number; maxContourPoints: number; maxTriangles: number; timeoutMs: number;
}> = {
  low: { analysisResolution: 256, maxContourPoints: 6000, maxTriangles: 30000, timeoutMs: 6000 },
  medium: { analysisResolution: 512, maxContourPoints: 20000, maxTriangles: 80000, timeoutMs: 10000 },
  high: { analysisResolution: 1024, maxContourPoints: 60000, maxTriangles: 250000, timeoutMs: 20000 },
};

/** Defaults for a processing preset. Document width 800 px maps to 1 m. */
export function defaultSettings(preset: 'assisted' | 'faithful' = 'assisted', quality: QualityPreset = 'medium'): ConversionSettings {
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
    method: {
      method: 'extrude',
      depth: 0.1,
      sideColoring: 'edge-sample',
      sideColor: [200, 200, 200, 255],
      backFace: 'through',
      backColor: [220, 220, 220, 255],
    },
    material: { densityKgPerM3: 700, roughness: 0.8, metalness: 0, opacity: 1 },
    limits: {
      maxInputPixels: 4096 * 4096,
      maxContourPoints: q.maxContourPoints,
      maxTriangles: q.maxTriangles,
      timeoutMs: q.timeoutMs,
    },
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
  return merge(base, patch);
}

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
  if (m.method !== 'extrude') bad('method.method', `"${String((m as any).method)}" is not an available conversion method`);
  else {
    num('method.depth', m.depth, 0, 100, true);
    if (!isColor(m.sideColor)) bad('method.sideColor', 'is invalid');
    if (!isColor(m.backColor)) bad('method.backColor', 'is invalid');
    if (m.sideColoring !== 'edge-sample' && m.sideColoring !== 'solid') bad('method.sideColoring', 'is invalid');
    if (m.backFace !== 'through' && m.backFace !== 'solid') bad('method.backFace', 'is invalid');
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
  return out;
}
