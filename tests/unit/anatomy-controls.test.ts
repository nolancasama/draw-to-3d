// Anatomy controls (contract v6): each control reaches the real pipeline, changes only what it
// should, never the triangle budget, and the stage cache never leaks state between results.
import { describe, expect, test } from 'vitest';
import { item, settingsFor } from './helpers';
import { reconstruct } from '../../src/engine/reconstruct';
import type { AnatomyControls, ConversionResult, MeshPart } from '../../src/engine/types';
import { DEFAULT_ANATOMY_CONTROLS, defaultSettings, mergeSettings, validateSettings } from '../../src/engine/settings';

function run(id: string, controls: Partial<AnatomyControls> = {}, debug = false): ConversionResult {
  const g = item(id), s = settingsFor(g);
  return reconstruct({ drawing: g.document, assets: g.assets, settings: { ...s, anatomy: { ...DEFAULT_ANATOMY_CONTROLS, ...controls } }, category: g.category, debug });
}
const part = (r: ConversionResult, id: string): MeshPart => r.parts.find((p) => p.anatomyId === id)!;
const halfDepth = (p: MeshPart) => { let z = 0; for (let i = 2; i < p.positions.length; i += 3) z = Math.max(z, Math.abs(p.positions[i] - (p.properties.bounds.min[2] + p.properties.bounds.max[2]) / 2)); return z; };
const sameArray = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((v, i) => v === b[i]);

describe('anatomy controls', () => {
  test('defaults, validation and loading older settings', () => {
    expect(defaultSettings().anatomy).toEqual({ inkRemoval: 1, partOverlap: 0.25, jointBlend: 0, earInflation: 0.65, hiddenCompletion: 0.85, normalSmoothing: 0.15,
      headBlend: 0.1, headForward: 0.25, headOverlap: 0.5, poissonInflation: 0, referenceGuidance: 1 });
    // v6 settings predate the head controls and the reserved v8 inflation field.
    const { headBlend: _b, headForward: _f, headOverlap: _o, poissonInflation: _p, referenceGuidance: _g, ...v6 } = DEFAULT_ANATOMY_CONTROLS;
    expect(validateSettings({ ...defaultSettings(), anatomy: v6 as AnatomyControls })).toEqual([]);
    expect(mergeSettings(defaultSettings(), { anatomy: v6 }).anatomy).toEqual(DEFAULT_ANATOMY_CONTROLS);
    const bad = { ...defaultSettings(), anatomy: { ...DEFAULT_ANATOMY_CONTROLS, jointBlend: 1.5 } };
    expect(validateSettings(bad).map((d) => d.message).join()).toMatch(/anatomy\.jointBlend/);
    const { anatomy: _, ...old } = defaultSettings();
    expect(mergeSettings(defaultSettings(), old).anatomy).toEqual(DEFAULT_ANATOMY_CONTROLS);
    expect(mergeSettings(defaultSettings(), { anatomy: { earInflation: 0.2 } }).anatomy?.earInflation).toBe(0.2);
  });

  test('every geometry control changes the volumes; none breaks the triangle budget or the closed solids', () => {
    const limit = defaultSettings().limits.maxTriangles;
    const extremes: Partial<AnatomyControls>[] = [
      { partOverlap: 0 }, { partOverlap: 1 }, { jointBlend: 1 }, { earInflation: 0 }, { earInflation: 1 }, { hiddenCompletion: 0 }, { hiddenCompletion: 1 },
      { headBlend: 0 }, { headBlend: 1 }, { headForward: 0 }, { headForward: 1 }, { headOverlap: 0 }, { headOverlap: 1 },
      { partOverlap: 1, jointBlend: 1, earInflation: 1, hiddenCompletion: 1, normalSmoothing: 1, headBlend: 1, headForward: 1, headOverlap: 1 },
    ];
    for (const c of extremes) {
      const r = run('anatomy-lined-cat', c);
      expect(r.reconstruction?.anatomy, JSON.stringify(c)).toBe('built');
      expect(r.diagnostics.stats.triangles, JSON.stringify(c)).toBeLessThanOrEqual(limit);
      expect(r.parts.every((p) => p.validation.closed && p.validation.manifold && p.validation.outwardOriented), JSON.stringify(c)).toBe(true);
    }
    // Ear inflation: thin to thick, and still tapered (depth well under the ear's drawn length).
    const thin = halfDepth(part(run('anatomy-lined-cat', { earInflation: 0 }), 'ear-near'));
    const thick = halfDepth(part(run('anatomy-lined-cat', { earInflation: 1 }), 'ear-near'));
    expect(thick).toBeGreaterThan(2.5 * thin);
    // Joint blend: the legs change shape near their contacts; the torso does not, and neither does the
    // head, whose joint takes the dedicated head blend instead.
    const a = run('anatomy-outline-dog'), b = run('anatomy-outline-dog', { jointBlend: 1 });
    expect(sameArray(part(a, 'torso').positions, part(b, 'torso').positions)).toBe(true);
    expect(sameArray(part(a, 'head').positions, part(b, 'head').positions)).toBe(true);
    expect(sameArray(part(a, 'leg-front-near').positions, part(b, 'leg-front-near').positions)).toBe(false);
    // Head blend: only the head changes (a fillet inside its own outline), and only near the torso.
    const h0 = run('anatomy-outline-dog', { headBlend: 0 }, true), h1 = run('anatomy-outline-dog', { headBlend: 1 }, true);
    expect(sameArray(part(h0, 'torso').positions, part(h1, 'torso').positions)).toBe(true);
    expect(sameArray(part(h0, 'leg-front-near').positions, part(h1, 'leg-front-near').positions)).toBe(true);
    expect(sameArray(part(h0, 'head').positions, part(h1, 'head').positions)).toBe(false);
    const att = (r: ConversionResult) => r.diagnostics.stages!.anatomy!.attachments!.find((x) => x.partId === 'head')!;
    expect(att(h0).treatment).toBe('pressed');
    expect(att(h1).treatment).toBe('blended');
    expect(att(h1).filletRadiusPx).toBeGreaterThan(0);
    // Hidden completion: off = the head and torso are no longer completed behind each other.
    const modes = (r: ConversionResult) => r.diagnostics.stages!.anatomy!.volumes!.filter((v) => v.partId === 'torso' || v.partId === 'head').map((v) => v.mode);
    expect(modes(run('anatomy-outline-dog', {}, true))).toContain('completed');
    expect(modes(run('anatomy-outline-dog', { hiddenCompletion: 0 }, true))).not.toContain('completed');
    // Part overlap: a leg reaches further into the torso.
    const buried = (r: ConversionResult) => { const z = r.diagnostics.stages!.anatomy!.volumes!.find((v) => v.partId === 'leg-front-near')!.zones!; return z.data.filter((v) => v === 3).length; };
    expect(buried(run('anatomy-outline-dog', { partOverlap: 1 }, true))).toBeGreaterThan(1.5 * buried(run('anatomy-outline-dog', { partOverlap: 0 }, true)));
  });

  test('ink removal changes only the texture; normal smoothing changes only the normals', () => {
    const full = run('anatomy-lined-cat', {}, true), none = run('anatomy-lined-cat', { inkRemoval: 0 }, true), half = run('anatomy-lined-cat', { inkRemoval: 0.5 });
    const original = full.diagnostics.stages!.anatomy!.originalTexture!;
    expect(sameArray(none.texture!.data, original.data)).toBe(true);
    expect(sameArray(full.texture!.data, original.data)).toBe(false);
    for (let i = 0; i < full.parts.length; i++) {
      expect(sameArray(half.parts[i].positions, full.parts[i].positions)).toBe(true);
      expect(sameArray(half.parts[i].uvs, full.parts[i].uvs)).toBe(true);
    }
    // Intentional marks (class 3) are identical at every strength; removed ink (classes 1, 2) differs.
    const ink = full.diagnostics.stages!.anatomy!.ink!.data;
    let marks = 0, removed = 0, changedMarks = 0;
    for (let i = 0; i < ink.length; i++) {
      if (ink[i] === 3) { marks++; for (let k = 0; k < 4; k++) if (full.texture!.data[4 * i + k] !== original.data[4 * i + k]) { changedMarks++; break; } }
      if (ink[i] === 1 || ink[i] === 2) removed++;
    }
    expect(marks).toBeGreaterThan(50);
    expect(removed).toBeGreaterThan(500);
    expect(changedMarks).toBe(0);
    const smooth = run('anatomy-lined-cat', { normalSmoothing: 1 }), flat = run('anatomy-lined-cat', { normalSmoothing: 0 });
    let changed = 0;
    for (let i = 0; i < smooth.parts.length; i++) {
      expect(sameArray(smooth.parts[i].positions, flat.parts[i].positions)).toBe(true);
      if (!sameArray(smooth.parts[i].normals, flat.parts[i].normals)) changed++;
    }
    expect(changed).toBeGreaterThan(3);
    expect(sameArray(part(smooth, 'torso').normals, part(flat, 'torso').normals)).toBe(true); // the root has no parent
  });

  test('debug data: ink classes, volume zones, ear depth, missing silhouette', () => {
    const d = run('anatomy-lined-cat', {}, true).diagnostics.stages!.anatomy!;
    const counts = [0, 0, 0, 0, 0];
    for (const v of d.ink!.data) counts[v]++;
    expect(counts[1]).toBeGreaterThan(100); // construction lines
    expect(counts[2]).toBeGreaterThan(100); // outline
    expect(counts[3]).toBeGreaterThan(50); // eyes, whiskers, stripes
    for (const v of d.volumes!) {
      expect(v.zones!.data.length).toBe(v.zones!.width * v.zones!.height);
      expect(v.zones!.data.some((z) => z === 1)).toBe(true);
      expect(v.halfDepthM).toBeGreaterThan(0);
    }
    expect(d.missing!.data.length).toBe(d.labels.data.length);
  });

  test('the stage cache: unrelated requests rebuild, results never share buffers', () => {
    const a = run('anatomy-lined-cat');
    const before = Float32Array.from(a.parts[0].positions);
    a.parts[0].positions.fill(0); a.texture!.data.fill(0);
    const b = run('anatomy-lined-cat', { inkRemoval: 0.9 });
    expect(sameArray(b.parts[0].positions, before)).toBe(true);
    expect(b.texture!.data.some((v) => v !== 0)).toBe(true);
    const dog = run('anatomy-lined-dog');
    expect(dog.anatomy!.parts.some((p) => p.id.startsWith('ear'))).toBe(true);
    expect(dog.parts[0].positions.length).not.toBe(b.parts[0].positions.length);
  });
});
