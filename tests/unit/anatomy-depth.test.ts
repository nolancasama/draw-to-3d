import { describe, expect, test } from 'vitest';
import { analyzeAnatomy, prepareAnatomyInput } from '../../src/engine/anatomy/analyze';
import { buildAnatomy } from '../../src/engine/anatomy/build';
import { resolveDepthOrder, type DepthRelation } from '../../src/engine/anatomy/depth';
import { createDocument } from '../../src/engine/raster/rasterize';
import { reconstruct } from '../../src/engine/reconstruct';
import { defaultSettings } from '../../src/engine/settings';
import type { AnatomyPart, DrawingDocument, DrawOp, RGBA } from '../../src/engine/types';

const INK: RGBA = [25, 25, 25, 255];
const COAT: RGBA = [190, 132, 80, 255];
const baseSettings = defaultSettings();
const settings = { ...baseSettings, repairs: { ...baseSettings.repairs, fillEnclosedRegions: true } };

function polygon(id: string, points: [number, number][]): DrawOp {
  return { id, kind: 'polygon', points: points.map(([x, y]) => ({ x, y })), fill: COAT, stroke: INK, strokeWidth: 4 };
}

function ellipse(id: string, cx: number, cy: number, rx: number, ry: number): DrawOp {
  return { id, kind: 'ellipse', cx, cy, rx, ry, rotation: 0, fill: COAT, stroke: INK, strokeWidth: 4 };
}

function leg(id: string, x: number, top: number, bottom: number): DrawOp {
  return polygon(id, [[x - 12, top], [x + 12, top], [x + 12, bottom], [x - 12, bottom]]);
}

function drawing(ops: DrawOp[]): DrawingDocument {
  const doc = createDocument(320, 320);
  doc.layers[0].ops = ops;
  return doc;
}

function run(doc: DrawingDocument, category: 'cat' | 'dog', inferHiddenLegs = false) {
  const result = reconstruct({ drawing: doc, category, settings, debug: true, inferHiddenLegs });
  expect(result.reconstruction?.anatomy, result.reconstruction?.inferred.join(' ')).toBe('built');
  expect(result.diagnostics.stats.triangles).toBeLessThanOrEqual(settings.limits.maxTriangles);
  return { result, anatomy: result.anatomy!, debug: result.diagnostics.stages!.anatomy!, scale: result.diagnostics.stages!.maskScale };
}

function byId(parts: AnatomyPart[], id: string): AnatomyPart {
  const part = parts.find((p) => p.id === id);
  expect(part, id).toBeDefined();
  return part!;
}

const sideTorso = () => polygon('torso', [[70, 110], [85, 90], [228, 90], [245, 110], [245, 158], [228, 176], [85, 176], [70, 158]]);
const sideHead = () => ellipse('head', 264, 89, 37, 35);
const frontCat = () => drawing([
  polygon('tail', [[139, 176], [106, 173], [85, 164], [71, 149], [66, 130], [54, 134], [59, 157], [75, 178], [101, 191], [139, 195]]),
  polygon('torso', [[133, 135], [167, 135], [185, 157], [190, 190], [183, 215], [117, 215], [110, 190], [115, 157]]),
  polygon('head', [[133, 135], [113, 122], [105, 105], [110, 85], [125, 75], [175, 75], [190, 85], [195, 105], [187, 122], [167, 135]]),
  polygon('left-ear', [[110, 85], [107, 52], [125, 75]]),
  polygon('right-ear', [[175, 75], [193, 52], [190, 85]]),
  polygon('left-leg', [[122, 215], [137, 215], [137, 249], [122, 249]]),
  polygon('right-leg', [[163, 215], [178, 215], [178, 249], [163, 249]]),
]);

describe('anatomy depth ordering', () => {
  test.each([-1, 1])('crossing leg stays near with pair offset %i', (direction) => {
    const slots = [{ name: 'back', x: 111 }, { name: 'front', x: 207 }];
    const nearX = (x: number) => x + 10 * direction;
    const farX = (x: number) => x - 10 * direction;
    // The torso's unbroken belly cuts the far legs off. Near legs cross it and cover part of each far leg.
    const doc = drawing([
      ...slots.map(({ name, x }) => leg(`${name}-far`, farX(x), 162, 226)),
      sideTorso(), sideHead(),
      ...slots.map(({ name, x }) => leg(`${name}-near`, nearX(x), 154, 246)),
    ]);
    const { anatomy, debug, scale } = run(doc, 'dog');
    expect(anatomy.view).toBe('side-right');
    expect(anatomy.orientation?.viewYawDeg).toBe(90);
    expect(anatomy.parts.filter((p) => p.role === 'leg')).toHaveLength(4);
    const partAt = (x: number, y: number) => debug.regions[debug.labels.data[Math.floor(y / scale) * debug.labels.width + Math.floor(x / scale)] - 1]?.partId;
    for (const { name, x } of slots) {
      const near = byId(anatomy.parts, `leg-${name}-near`), far = byId(anatomy.parts, `leg-${name}-far`);
      expect(partAt(nearX(x), 209), `${name} leg junctions: ${JSON.stringify(debug.occlusion)}`).toBe(near.id);
      expect(partAt(farX(x), 209)).toBe(far.id);
      expect(near.side).toBe('near');
      expect(far.side).toBe('far');
      expect(near.depthRank!).toBeLessThan(far.depthRank!);
      expect(near.pivot[2]).toBeGreaterThan(far.pivot[2]);
      expect(near.parent).toBe('torso');
      expect(far.parent).toBe('torso');
    }
    expect(debug.occlusion!.relations.some((edge) => edge.evidence === 'contour' && edge.at)).toBe(true);
  });

  test('a closed body oval leaves its two drawn legs near and adds inferred legs behind it', () => {
    const doc = drawing([
      leg('rear', 111, 148, 229), leg('front', 205, 148, 229),
      ellipse('torso', 158, 133, 91, 47), sideHead(),
    ]);
    const { anatomy, debug } = run(doc, 'dog', true);
    const legs = anatomy.parts.filter((p) => p.role === 'leg');
    expect(legs.filter((p) => p.source === 'drawn').map((p) => p.side)).toEqual(['near', 'near']);
    const hidden = legs.filter((p) => p.source === 'inferred');
    expect(hidden).toHaveLength(2);
    for (const leg of hidden) {
      expect(leg.side).toBe('far');
      expect(leg.depthRank!).toBeGreaterThan(byId(anatomy.parts, 'torso').depthRank!);
      expect(debug.anchors!.some((a) => a.partId === leg.id && a.anchor === leg.anchor)).toBe(true);
    }
  });

  test('probabilistic merge and the weakest cut resolve contradictory ordering', () => {
    const edge = (front: string, back: string, confidence: number, evidence: DepthRelation['evidence'] = 'contour'): DepthRelation =>
      ({ front, back, confidence, evidence });
    const depth = resolveDepthOrder(['torso', 'tail', 'head', 'ear-left'], [
      edge('head', 'torso', 0.6), edge('head', 'torso', 0.6), edge('torso', 'tail', 0.9), edge('tail', 'head', 0.5, 'anatomy'),
    ]);
    expect(depth.order).toEqual(['ear-left', 'head', 'torso', 'tail']);
    expect(depth.relations.find((e) => e.front === 'head' && e.back === 'torso')?.confidence).toBeCloseTo(0.84);
    expect(depth.removed).toEqual([expect.objectContaining({ front: 'tail', back: 'head', reason: expect.any(String) })]);
    for (const relation of depth.relations) expect(depth.order.indexOf(relation.front)).toBeLessThan(depth.order.indexOf(relation.back));
  });
});

describe('anatomical anchors', () => {
  test('a front cat tail roots behind the torso while preserving the drawing projection', () => {
    const doc = frontCat();
    const { anatomy, debug } = run(doc, 'cat');
    expect(anatomy.view).toBe('front');
    const tail = byId(anatomy.parts, 'tail');
    expect(tail.anchor).toBe('rump');
    expect(tail.inferredRoot).toBe(true);
    expect(tail.pivot[2]).toBeLessThan(byId(anatomy.parts, 'torso').pivot[2]);
    const anchor = debug.anchors!.find((a) => a.partId === tail.id)!;
    expect(anchor.pivot[0]).toBeGreaterThan(anchor.drawnPivot[0] + 20);

    const layout = analyzeAnatomy(prepareAnatomyInput({ drawing: doc, settings }, 'quadruped'))!;
    expect(layout.view).toBe('front');
    const drawnRoot = layout.parts.find((p) => p.id === 'tail')!.pivot;
    const mpp = 0.005;
    const opts = { inferHiddenLegs: false, frame: { metersPerPixel: mpp, originX: 0, originY: 0, docWidth: doc.width, docHeight: doc.height }, dx: 0, dy: 0, texture: null };
    const sheared = buildAnatomy(layout, settings, opts);
    const plain = buildAnatomy(layout, settings, { ...opts, inferTailRoot: false });
    if (typeof sheared === 'string') throw new Error(sheared);
    if (typeof plain === 'string') throw new Error(plain);
    const a = sheared.parts.find((p) => p.anatomyId === 'tail')!, b = plain.parts.find((p) => p.anatomyId === 'tail')!;
    expect(a.indices).toEqual(b.indices);
    expect(a.uvs).toEqual(b.uvs);
    expect(a.positions.length).toBe(b.positions.length);
    const rootZ: number[] = [];
    for (let i = 0; i < a.positions.length; i += 3) {
      expect(a.positions[i]).toBe(b.positions[i]);
      expect(a.positions[i + 1]).toBe(b.positions[i + 1]);
      if (Math.hypot(a.positions[i] / mpp - drawnRoot[0], -a.positions[i + 1] / mpp - drawnRoot[1]) < 4) rootZ.push(a.positions[i + 2]);
    }
    expect(rootZ.length).toBeGreaterThan(0);
    expect(Math.max(...rootZ)).toBeLessThan(byId(sheared.anatomy.parts, 'torso').pivot[2]);
  });

  test('a side tail cut off by the rear contour has a rump anchor and the same parent', () => {
    const doc = drawing([
      polygon('tail', [[96, 128], [67, 126], [46, 110], [33, 84], [23, 90], [37, 124], [61, 144], [96, 146]]),
      leg('rear', 111, 165, 244), leg('front', 207, 165, 244), sideTorso(), sideHead(),
    ]);
    const { anatomy, debug } = run(doc, 'dog');
    const tail = byId(anatomy.parts, 'tail');
    expect(anatomy.view).toBe('side-right');
    expect(anatomy.orientation?.viewYawDeg).toBe(90);
    expect(tail.parent).toBe('torso');
    expect(tail.anchor).toBe('rump');
    expect(tail.depthRank!).toBeGreaterThan(byId(anatomy.parts, 'torso').depthRank!);
    expect(debug.anchors!.find((a) => a.partId === 'tail')?.anchor).toBe('rump');
  });

  test('built anatomy and debug metadata agree on ranks, anchors and front orientation', () => {
    const { anatomy, debug } = run(frontCat(), 'cat');
    expect(anatomy.depthOrder).toEqual(debug.occlusion!.order);
    expect(new Set(anatomy.depthOrder)).toEqual(new Set(anatomy.parts.map((p) => p.id)));
    expect(debug.anchors).toHaveLength(anatomy.parts.length);
    for (const part of anatomy.parts) {
      expect(anatomy.depthOrder![part.depthRank!]).toBe(part.id);
      const anchor = debug.anchors!.find((a) => a.partId === part.id);
      expect(anchor?.anchor).toBe(part.anchor);
      expect(anchor?.pivot.every(Number.isFinite)).toBe(true);
    }
    expect(byId(anatomy.parts, 'torso').anchor).toBe('root');
    expect(byId(anatomy.parts, 'head').anchor).toBe('neck-base');
    expect(byId(anatomy.parts, 'ear-left').anchor).toBe('head-top');
    expect(byId(anatomy.parts, 'leg-front-left').anchor).toBe('shoulder');
    expect(anatomy.orientation?.viewYawDeg).toBe(0);
    expect(Math.hypot(...anatomy.orientation!.forward)).toBeCloseTo(1);
    expect(anatomy.orientation!.forward[2]).toBeGreaterThan(0);
    expect(debug.silhouette?.iou).toBeGreaterThan(0.9);
  });
});
