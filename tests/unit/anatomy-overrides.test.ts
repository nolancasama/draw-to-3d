import { serialize } from 'node:v8';
import { describe, expect, test } from 'vitest';
import {
  createDocument, defaultSettings, reconstruct, type AnatomyOverrides, type ConversionResult,
  type DrawOp, type ReconstructRequest, type RGBA,
} from '../../src/engine';
import { item, sameBytes, settingsFor } from './helpers';

function galleryRequest(id = 'anatomy-outline-dog'): ReconstructRequest {
  const g = item(id);
  return {
    drawing: g.document, assets: g.assets, category: g.category, settings: settingsFor(g),
    debug: true, inferHiddenLegs: false,
  };
}

function run(req: ReconstructRequest, overrides?: AnatomyOverrides) {
  const result = reconstruct({ ...req, settings: { ...req.settings, anatomyOverrides: overrides } });
  expect(result.reconstruction?.anatomy, result.diagnostics.messages.map(m => m.message).join(' ')).toBe('built');
  return { result, anatomy: result.anatomy!, debug: result.diagnostics.stages!.anatomy! };
}

type AnatomicalResult = ReturnType<typeof run>;
type Point = [number, number];

function partAt({ anatomy, debug, result }: AnatomicalResult, [x, y]: Point) {
  const scale = result.diagnostics.stages!.maskScale;
  const labels = debug.labels;
  const label = labels.data[Math.floor(y / scale) * labels.width + Math.floor(x / scale)];
  const part = anatomy.parts.find(p => p.id === debug.regions[label - 1]?.partId);
  expect(part, `part at document pixel (${x}, ${y})`).toBeDefined();
  return part!;
}

function relativeDepth(r: AnatomicalResult, at: Point): number {
  return partAt(r, at).pivot[2] - r.anatomy.parts.find(p => p.role === 'torso')!.pivot[2];
}

// The near legs cross the torso's lower outline. It cuts off the far legs behind it.
function crossedLegs(): ReconstructRequest {
  const fill: RGBA = [190, 132, 80, 255], stroke: RGBA = [25, 25, 25, 255];
  const polygon = (id: string, points: Point[]): DrawOp => ({
    id, kind: 'polygon', points: points.map(([x, y]) => ({ x, y })), fill, stroke, strokeWidth: 4,
  });
  const leg = (id: string, x: number, top: number, bottom: number) =>
    polygon(id, [[x - 12, top], [x + 12, top], [x + 12, bottom], [x - 12, bottom]]);
  const drawing = createDocument(320, 320);
  drawing.layers[0].ops = [
    leg('back-far', 101, 162, 226), leg('front-far', 197, 162, 226),
    polygon('torso', [[70, 110], [85, 90], [228, 90], [245, 110], [245, 158], [228, 176], [85, 176], [70, 158]]),
    { id: 'head', kind: 'ellipse', cx: 264, cy: 89, rx: 37, ry: 35, rotation: 0, fill, stroke, strokeWidth: 4 },
    leg('back-near', 121, 154, 246), leg('front-near', 217, 154, 246),
  ];
  const settings = defaultSettings();
  settings.repairs.fillEnclosedRegions = true;
  return { drawing, settings, category: 'dog', debug: true, inferHiddenLegs: false };
}

function stableBytes(result: ConversionResult): Buffer {
  return serialize({ ...result, diagnostics: { ...result.diagnostics, timings: [], totalMs: 0 } });
}

describe('anatomy hand corrections', () => {
  test('re-labels a tail into a rear leg on the requested side before building its rig and mesh', () => {
    const req = galleryRequest(), at: Point = [127, 258];
    const original = run(req);
    expect(original.result.diagnostics.stages!.maskScale).toBeGreaterThan(1);
    expect(partAt(original, at).role).toBe('tail');
    const corrected = run(req, { parts: [{ at, role: 'leg', side: 'far' }] });
    const leg = partAt(corrected, at);
    expect(leg).toMatchObject({ role: 'leg', id: 'leg-back-far', side: 'far', parent: 'torso', joint: { kind: 'hinge' } });
    expect(corrected.result.parts.some(p => p.anatomyId === leg.id && p.skin)).toBe(true);
    expect(corrected.anatomy.parts.some(p => p.role === 'tail')).toBe(false);
    expect(corrected.debug.overrides).toEqual([
      expect.objectContaining({ kind: 'part', index: 0, applied: true, partIds: expect.arrayContaining([leg.id]), reason: expect.any(String) }),
    ]);
    expect(corrected.anatomy.inferred).toContainEqual(expect.stringMatching(/(?:override|correction).*applied|applied.*(?:override|correction)/i));
  });

  test('not a part absorbs the marked region into its neighbour', () => {
    const req = galleryRequest('anatomy-front-cat'), at: Point = [226, 137];
    const original = run(req);
    expect(partAt(original, at).id).toBe('ear-left');
    const corrected = run(req, { parts: [{ at, role: 'none' }] });
    expect(partAt(corrected, at).id).toBe('head');
    expect(corrected.result.parts.some(p => p.anatomyId === 'ear-left')).toBe(false);
    const area = (r: AnatomicalResult, id: string) => r.debug.regions.find(p => p.partId === id)!.areaPx;
    expect(area(corrected, 'head')).toBe(area(original, 'head') + area(original, 'ear-left'));
    expect(corrected.debug.overrides?.[0]).toMatchObject({ kind: 'part', index: 0, applied: true });
  });

  test('a manual torso can recover a whole-body fallback', () => {
    const drawing = createDocument(190, 160), at: Point = [95, 80];
    drawing.layers[0].ops = [{
      id: 'body', kind: 'ellipse', cx: 95, cy: 80, rx: 70, ry: 40, rotation: 0, fill: [180, 130, 80, 255], stroke: null, strokeWidth: 0,
    }];
    const req: ReconstructRequest = { drawing, category: 'dog', settings: defaultSettings(), debug: true };
    const original = reconstruct(req);
    expect(original.ok).toBe(true);
    expect(original.reconstruction?.anatomy).toBe('fallback');
    expect(original.anatomy).toBeUndefined();
    const corrected = run(req, { parts: [{ at, role: 'torso' }] });
    expect(partAt(corrected, at)).toMatchObject({ id: 'torso', role: 'torso', parent: null });
  });

  test('a side correction changes placement and invalidates cached analysis and volumes', () => {
    const req = galleryRequest(), at: Point = [359, 412];
    const original = run(req);
    expect(partAt(original, at).id).toBe('leg-front-near');
    expect(relativeDepth(original, at)).toBeGreaterThan(0);
    const overrides: AnatomyOverrides = { parts: [{ at, role: 'leg', side: 'far' }] };
    const far = run(req, overrides);
    expect(partAt(far, at)).toMatchObject({ id: 'leg-front-far', side: 'far' });
    expect(relativeDepth(far, at)).toBeLessThan(0);

    const lowerBudget = run({ ...req, settings: { ...req.settings, limits: { ...req.settings.limits, maxTriangles: 5500 } } }, overrides);
    expect(lowerBudget.result.diagnostics.stats.triangles).toBeLessThan(far.result.diagnostics.stats.triangles);
    expect(sameBytes(lowerBudget.result.texture!.data, far.result.texture!.data)).toBe(true);
    expect(sameBytes(lowerBudget.debug.ink!.data, far.debug.ink!.data)).toBe(true);

    overrides.parts![0].side = 'near';
    const near = run(req, overrides);
    expect(partAt(near, at)).toMatchObject({ id: 'leg-front-near', side: 'near' });
    expect(relativeDepth(near, at)).toBeGreaterThan(0);
    expect(stableBytes(run(req).result).equals(stableBytes(original.result))).toBe(true);
  });

  test('a depth correction beats a contradicting contour and swaps the pair without reparenting', () => {
    const req = crossedLegs(), nearAt: Point = [217, 209], farAt: Point = [197, 209];
    const original = run(req);
    const near = partAt(original, nearAt), far = partAt(original, farAt);
    expect(near.id).toBe('leg-front-near');
    expect(far.id).toBe('leg-front-far');
    expect(original.debug.occlusion!.relations).toContainEqual(
      expect.objectContaining({ front: near.id, back: far.id, evidence: 'contour' }),
    );
    const corrected = run(req, { depth: [{ front: farAt, back: nearAt }] });
    expect(partAt(corrected, farAt)).toMatchObject({ id: near.id, side: 'near', parent: far.parent });
    expect(partAt(corrected, nearAt)).toMatchObject({ id: far.id, side: 'far', parent: near.parent });
    expect(relativeDepth(corrected, farAt)).toBeGreaterThan(0);
    expect(relativeDepth(corrected, nearAt)).toBeLessThan(0);
    expect(corrected.debug.occlusion!.relations).toContainEqual(
      expect.objectContaining({ front: near.id, back: far.id, confidence: 1, evidence: 'override' }),
    );
    expect(corrected.debug.occlusion!.removed).toContainEqual(
      expect.objectContaining({ front: far.id, back: near.id }),
    );
    expect(corrected.debug.overrides?.[0]).toMatchObject({ kind: 'depth', index: 0, applied: true });
  });

  test('reattaching a touching part regenerates its parent and rig', () => {
    const req = crossedLegs(), at: Point = [197, 209], parent: Point = [217, 209];
    expect(partAt(run(req), at).parent).toBe('torso');
    const corrected = run(req, { attach: [{ at, parent }] });
    const childPart = partAt(corrected, at), parentPart = partAt(corrected, parent);
    expect(childPart.parent).toBe(parentPart.id);
    const skin = corrected.result.parts.find(p => p.anatomyId === childPart.id)!.skin!;
    const parentBone = corrected.anatomy.parts.indexOf(parentPart);
    expect(skin.joints.some((joint, i) => joint === parentBone && skin.weights[i] > 0)).toBe(true);
    expect(corrected.debug.overrides?.[0]).toMatchObject({ kind: 'attach', index: 0, applied: true });
  });

  test('refuses changes that cycle or detach the root', () => {
    const { anatomy, debug } = run(galleryRequest(), { attach: [
      { at: [469, 234], parent: [460, 158] }, // Head → its own ear.
      { at: [293, 294], parent: [469, 234] }, // Torso → its own head.
    ] });
    expect(anatomy.parts.find(p => p.id === 'head')?.parent).toBe('torso');
    expect(anatomy.parts.find(p => p.id === 'torso')?.parent).toBeNull();
    expect(debug.overrides).toEqual([
      expect.objectContaining({ kind: 'attach', index: 0, applied: false, reason: expect.stringMatching(/cycl/i) }),
      expect.objectContaining({ kind: 'attach', index: 1, applied: false, reason: expect.stringMatching(/root|cycl/i) }),
    ]);
  });

  test('a hand pivot moves the rig pivot in the drawing frame', () => {
    const req = galleryRequest(), at: Point = [359, 412];
    const original = run(req);
    const before = partAt(original, at);
    const drawnPivot = original.debug.anchors!.find(a => a.partId === before.id)!.drawnPivot;
    const pivot: Point = [drawnPivot[0] + 2, drawnPivot[1] + 2];
    const corrected = run(req, { pivots: [{ at, pivot }] });
    const after = partAt(corrected, at);
    expect(after.id).toBe(before.id);
    expect(before.pivot[0]).toBeLessThan(after.pivot[0]);
    expect(before.pivot[1]).toBeGreaterThan(after.pivot[1]);
    expect(corrected.debug.anchors!.find(a => a.partId === after.id)).toMatchObject({ drawnPivot, pivot });
    expect(corrected.debug.overrides?.[0]).toMatchObject({ kind: 'pivot', index: 0, applied: true });
  });

  test('a hand view changes labelling and orientation before building', () => {
    const req = galleryRequest('anatomy-front-cat'), at: Point = [226, 137];
    const original = run(req);
    expect(original.anatomy.view).toBe('front');
    expect(partAt(original, at).side).toBe('left');
    const corrected = run(req, { view: 'side-left' });
    expect(corrected.anatomy.view).toBe('side-left');
    expect(corrected.anatomy.orientation?.viewYawDeg).toBe(-90);
    expect(partAt(corrected, at)).toMatchObject({ id: 'ear-near', side: 'near' });
    expect(corrected.debug.overrides?.[0]).toMatchObject({ kind: 'view', index: 0, applied: true });
  });

  test('unlabelled points are ignored and each correction is reported', () => {
    const req = galleryRequest(), outside: Point = [3, 3], inside: Point = [359, 412];
    const original = run(req);
    const ignored = run(req, {
      parts: [{ at: outside, role: 'head' }],
      depth: [{ front: inside, back: outside }],
      attach: [{ at: inside, parent: outside }],
      pivots: [{ at: outside, pivot: inside }, { at: inside, pivot: outside }],
    });
    expect(ignored.anatomy.parts).toEqual(original.anatomy.parts);
    expect(ignored.debug.overrides).toHaveLength(5);
    for (const kind of ['part', 'depth', 'attach', 'pivot']) {
      expect(ignored.debug.overrides).toContainEqual(
        expect.objectContaining({ kind, index: 0, applied: false, reason: expect.any(String) }),
      );
    }
    expect(ignored.debug.overrides).toContainEqual(
      expect.objectContaining({ kind: 'pivot', index: 1, applied: false, reason: expect.any(String) }),
    );
    expect(ignored.anatomy.inferred.filter(line => /ignor/i.test(line))).toHaveLength(5);
  });

  test('empty corrections give byte-identical geometry, rig, texture and debug output', () => {
    const req = galleryRequest('anatomy-front-tail-cat');
    const original = stableBytes(run(req).result);
    for (const empty of [{}, { parts: [], depth: [], attach: [], pivots: [] }]) {
      expect(stableBytes(run(req, empty).result).equals(original)).toBe(true);
    }
  });
});
