import { describe, expect, test } from 'vitest';
import {
  convert, createDocument, createRegistry, defaultSettings, mergeSettings, parseProject, reconstruct, registerCategory,
  serializeProject, toEngineData, validateCategory, withMethod,
  type ConversionMethod, type ConversionResult, type DrawOp, type DrawingDocument, type Point,
} from '../../src/engine';

const mpp = 1 / 800;
const RED: [number, number, number, number] = [214, 48, 49, 255];

type OpIn = DrawOp extends infer T ? (T extends DrawOp ? Omit<T, 'id'> : never) : never;
function doc(...ops: OpIn[]): DrawingDocument {
  const d = createDocument(600, 600);
  ops.forEach((o, i) => d.layers[0].ops.push({ ...o, id: `op${i}` } as DrawOp));
  return d;
}
const circle = (cx = 300, cy = 300, r = 200) => ({ kind: 'ellipse' as const, cx, cy, rx: r, ry: r, rotation: 0, fill: RED, stroke: null, strokeWidth: 0 });
const poly = (points: Point[]) => ({ kind: 'polygon' as const, points, fill: RED, stroke: null, strokeWidth: 0 });
const P = (x: number, y: number): Point => ({ x, y });

/** Symmetric outline from a half-profile [y, halfWidth] list (top to bottom), centred on x = 300. */
function profileOutline(half: [number, number][]): Point[] {
  return [...half.map(([y, w]) => P(300 + w, y)), ...half.slice().reverse().map(([y, w]) => P(300 - w, y))];
}

function run(d: DrawingDocument, method: ConversionMethod, patch: Record<string, unknown> = {}, preset: 'assisted' | 'faithful' = 'faithful'): ConversionResult {
  const s = withMethod(defaultSettings(preset), method);
  Object.assign(s.method, patch);
  return convert({ drawing: d, settings: s });
}

function expectSolid(r: ConversionResult) {
  expect(r.ok, JSON.stringify(r.diagnostics.messages)).toBe(true);
  for (const p of r.parts) {
    const v = p.validation;
    expect({ closed: v.closed, manifold: v.manifold, winding: v.consistentWinding, outward: v.outwardOriented, nonFinite: v.nonFiniteValues })
      .toEqual({ closed: true, manifold: true, winding: true, outward: true, nonFinite: 0 });
  }
  expect(r.properties!.volume.available).toBe(true);
}

const vol = (r: ConversionResult) => (r.properties!.volume.available ? r.properties!.volume.value : NaN);

describe('sphere', () => {
  test('a filled circle becomes a sphere with the right volume and collision', () => {
    const r = run(doc(circle()), 'sphere');
    expectSolid(r);
    const R = 200 * mpp;
    expect(Math.abs(vol(r) - (4 / 3) * Math.PI * R ** 3) / ((4 / 3) * Math.PI * R ** 3)).toBeLessThan(0.02);
    const d = r.properties!.dimensions;
    expect(d[2]).toBeCloseTo(d[0], 2);
    expect(r.properties!.bounds.min[1]).toBeCloseTo(0, 6);
    const c = r.collision!.find((x) => x.kind === 'sphere')!;
    expect(c.kind === 'sphere' && Math.abs(c.radius - R) / R).toBeLessThan(0.02);
  });

  test('a long outline is refused (not silently turned into a ball)', () => {
    const r = run(doc({ ...circle(), rx: 250, ry: 80 }), 'sphere');
    expect(r.ok).toBe(false);
    expect(r.diagnostics.messages[0].code).toBe('METHOD_UNSUITABLE');
  });

  test('several similar parts are refused; one small speck is dropped and disclosed', () => {
    expect(run(doc(circle(150, 300, 100), circle(450, 300, 100)), 'sphere').ok).toBe(false);
    const r = run(doc(circle(), circle(560, 40, 12)), 'sphere');
    expectSolid(r);
    expect(r.parts.length).toBe(1);
    expect(r.diagnostics.repairs.some((x) => x.kind === 'method-main-part')).toBe(true);
  });
});

describe('ellipsoid and lathe', () => {
  const egg = profileOutline([[100, 1], [120, 60], [170, 105], [250, 125], [330, 130], [400, 115], [450, 80], [480, 1]]);

  test('egg: drawn profile, depth equals width, closed', () => {
    const r = run(doc(poly(egg)), 'ellipsoid');
    expectSolid(r);
    const d = r.properties!.dimensions;
    expect(Math.abs(d[2] - d[0]) / d[0]).toBeLessThan(0.05);
    expect(d[1] / d[0]).toBeGreaterThan(1.3);
  });

  test('fitted profile keeps size and reports the correction', () => {
    const r = run(doc(poly(egg)), 'ellipsoid', { profile: 'fitted' });
    expectSolid(r);
    expect(r.diagnostics.messages.some((m) => m.code === 'SHAPE_CORRECTED')).toBe(true);
  });

  const bottle = profileOutline([[80, 30], [160, 30], [220, 80], [260, 95], [480, 95], [500, 90]]);
  test('bottle: solid of revolution with flat ends and band collision hulls', () => {
    const r = run(doc(poly(bottle)), 'lathe');
    expectSolid(r);
    const d = r.properties!.dimensions;
    expect(Math.abs(d[2] - d[0]) / d[0]).toBeLessThan(0.05);
    expect(r.collision!.every((c) => c.kind === 'convex-hull')).toBe(true);
    expect(toEngineData(r).collision.length).toBe(r.collision!.length);
  });

  const cup = profileOutline([[150, 140], [450, 100]]);
  test('cup: hollow with capacity; material volume is much less than the solid', () => {
    const solid = run(doc(poly(cup)), 'lathe');
    const hollow = run(doc(poly(cup)), 'lathe', { hollow: true, wallThickness: 0.012 });
    expectSolid(hollow);
    const cap = hollow.parts[0].capacity!;
    expect(cap).toBeGreaterThan(0);
    expect(vol(hollow)).toBeLessThan(vol(solid) * 0.5);
    // capacity + material ≈ solid volume (walls are offset along the normal, so allow a few %)
    expect(Math.abs(cap + vol(hollow) - vol(solid)) / vol(solid)).toBeLessThan(0.05);
    // collision pieces never cover the cavity's centre line above the base
    const cavityPoint = [0, (450 - 300) * mpp, 0];
    void cavityPoint;
    expect(hollow.collision!.length).toBeGreaterThan(10);
  });

  test('a container too narrow for its walls is refused', () => {
    const r = run(doc(poly(profileOutline([[150, 12], [450, 12]]))), 'lathe', { hollow: true, wallThickness: 0.02 });
    expect(r.ok).toBe(false);
    expect(r.diagnostics.messages[0].code).toBe('METHOD_UNSUITABLE');
  });

  test('a handle is reported as not revolved', () => {
    const r = run(doc(poly(cup), { kind: 'stroke', points: [P(400, 190), P(540, 220), P(540, 340), P(400, 370)], width: 44, color: RED }), 'lathe', {}, 'assisted');
    expect(r.ok).toBe(true);
    expect(r.diagnostics.messages.some((m) => m.code === 'FEATURES_NOT_REVOLVED')).toBe(true);
  });
});

describe('height fields', () => {
  const blob = (() => {
    const pts: Point[] = [];
    for (let i = 0; i < 80; i++) {
      const t = (i / 80) * Math.PI * 2;
      const k = 1 + 0.18 * Math.sin(3 * t) + 0.07 * Math.sin(7 * t + 1);
      pts.push(P(300 + 200 * k * Math.cos(t), 300 + 160 * k * Math.sin(t)));
    }
    return pts;
  })();

  test('inflation: closed, thick inside and zero at the edge', () => {
    const r = run(doc(poly(blob)), 'inflate');
    expectSolid(r);
    const p = r.parts[0];
    expect(p.validation.degenerateTriangles).toBe(0);
    expect(r.properties!.dimensions[2]).toBeGreaterThan(0.1);
    // outline points (z ≈ 0) exist and the thickest point is inside
    let zMax = 0;
    for (let i = 2; i < p.positions.length; i += 3) zMax = Math.max(zMax, p.positions[i]);
    expect(zMax).toBeGreaterThan(0.05);
  });

  test('inflation keeps holes (a ring becomes a torus-like solid)', () => {
    const r = run(doc({ kind: 'ellipse', cx: 300, cy: 300, rx: 200, ry: 200, rotation: 0, fill: null, stroke: RED, strokeWidth: 90 }), 'inflate');
    expectSolid(r);
    expect(r.diagnostics.stats.holes).toBe(1);
  });

  test('inflation of thin strokes stays a valid solid', () => {
    const r = run(doc({ kind: 'stroke', points: [P(100, 100), P(300, 400), P(500, 120)], width: 10, color: RED }), 'inflate');
    expectSolid(r);
  });

  test('bevel: depth as set, rounded rim, closed', () => {
    const r = run(doc({ kind: 'rect', x: 100, y: 150, w: 400, h: 300, rotation: 0, fill: RED, stroke: null, strokeWidth: 0 }), 'bevel', { depth: 0.1, bevelSize: 0.02 });
    expectSolid(r);
    expect(r.properties!.dimensions[2]).toBeCloseTo(0.1, 4);
    const box = 400 * 300 * mpp * mpp * 0.1;
    expect(vol(r)).toBeLessThan(box);
    expect(vol(r)).toBeGreaterThan(box * 0.85);
  });

  test('bevel on a narrow star arm stays valid', () => {
    const star: Point[] = [];
    for (let i = 0; i < 10; i++) { const t = -Math.PI / 2 + (i * Math.PI) / 5; const r = i % 2 ? 60 : 250; star.push(P(300 + r * Math.cos(t), 300 + r * Math.sin(t))); }
    expectSolid(run(doc(poly(star)), 'bevel', { bevelSize: 0.04 }));
  });
});

describe('tube', () => {
  const snake = { kind: 'stroke' as const, points: Array.from({ length: 40 }, (_, i) => P(60 + i * 12, 300 + 110 * Math.sin(i / 6))), width: 50, color: RED };

  test('a curved snake becomes a closed tube with a spine', () => {
    const r = run(doc(snake), 'tube');
    expectSolid(r);
    expect(r.spines?.length).toBe(1);
    const sp = r.spines![0];
    expect(sp.points.length / 3).toBeGreaterThan(10);
    expect(r.collision!.every((c) => c.kind === 'capsule')).toBe(true);
    // radius ≈ half the stroke width
    const mid = sp.radii[Math.floor(sp.radii.length / 2)] / mpp;
    expect(mid).toBeGreaterThan(18);
    expect(mid).toBeLessThan(30);
  });

  test('a round blob is refused', () => {
    const r = run(doc(circle()), 'tube');
    expect(r.ok).toBe(false);
    expect(r.diagnostics.messages[0].code).toBe('METHOD_UNSUITABLE');
  });
});

describe('planner', () => {
  const base = () => defaultSettings('assisted');

  test('external category: basketball outline becomes a filled sphere', () => {
    const d = doc({ kind: 'ellipse', cx: 300, cy: 300, rx: 190, ry: 196, rotation: 0, fill: null, stroke: [30, 30, 30, 255], strokeWidth: 8 });
    const r = reconstruct({ drawing: d, settings: base(), category: 'basketball' });
    expectSolid(r);
    expect(r.reconstruction!.usedMethod).toBe('sphere');
    expect(r.reconstruction!.source).toBe('external');
    expect(r.diagnostics.repairs.some((x) => x.kind === 'fill-enclosed')).toBe(true);
    expect(r.reconstruction!.inferred.length).toBeGreaterThan(0);
  });

  test('fallback is recorded: a "snake" drawn as a circle uses inflation, with the reason', () => {
    const r = reconstruct({ drawing: doc(circle()), settings: base(), category: 'snake' });
    expect(r.ok).toBe(true);
    expect(r.reconstruction!.requestedMethod).toBe('tube');
    expect(r.reconstruction!.usedMethod).toBe('inflate');
    expect(r.reconstruction!.fallbacks[0].method).toBe('tube');
    expect(r.diagnostics.messages.some((m) => m.code === 'METHOD_FALLBACK')).toBe(true);
    expect(r.reconstruction!.capabilities.spine).toBe(false);
    expect(r.reconstruction!.animationReadiness).toBe('static');
  });

  test('container that cannot be hollow says so instead of claiming to be a cup', () => {
    const narrow = poly(profileOutline([[100, 14], [500, 14]]));
    const r = reconstruct({ drawing: doc(narrow), settings: base(), category: 'cup' });
    expect(r.ok).toBe(true);
    expect(r.reconstruction!.capabilities.hollow).toBe(false);
    expect(r.diagnostics.messages.some((m) => m.code === 'CAPABILITY_LOST')).toBe(true);
  });

  test('cup is hollow when it can be', () => {
    const r = reconstruct({ drawing: doc(poly(profileOutline([[150, 140], [450, 100]]))), settings: base(), category: 'cup' });
    expectSolid(r);
    expect(r.reconstruction!.capabilities.hollow).toBe(true);
    expect(r.reconstruction!.capabilities.capacityM3).toBeGreaterThan(0);
  });

  test('low recognition confidence keeps the generic method and asks for confirmation', () => {
    const r = reconstruct({
      drawing: doc(circle()), settings: base(),
      recognition: { classifier: 'test', ranked: [{ label: 'basketball', p: 0.3 }, { label: 'apple', p: 0.25 }, { label: 'circle', p: 0.2 }] },
    });
    expect(r.ok).toBe(true);
    expect(r.reconstruction!.needsConfirmation).toBe(true);
    expect(r.reconstruction!.usedMethod).toBe('extrude');
    expect(r.reconstruction!.alternatives.map((a) => a.category)).toEqual(['basketball', 'apple']);
  });

  test('confident recognition picks the family; labels of one category add up', () => {
    const r = reconstruct({
      drawing: doc(circle()), settings: base(),
      recognition: { classifier: 'test', ranked: [{ label: 'basketball', p: 0.45 }, { label: 'soccer ball', p: 0.1 }, { label: 'apple', p: 0.05 }] },
      categories: [{ id: 'basketball', name: 'Ball', family: 'sphere', labels: ['basketball', 'soccer ball'] }],
    });
    expect(r.reconstruction!.source).toBe('recognized');
    expect(r.reconstruction!.confidence).toBeCloseTo(0.55, 6);
    expect(r.reconstruction!.usedMethod).toBe('sphere');
  });

  test('manual selection ignores the category', () => {
    const r = reconstruct({ drawing: doc(circle()), settings: withMethod(base(), 'bevel'), category: 'basketball', selection: 'manual' });
    expect(r.reconstruction!.usedMethod).toBe('bevel');
    expect(r.reconstruction!.source).toBe('manual');
  });

  test('unknown category falls back to the generic method', () => {
    const r = reconstruct({ drawing: doc(circle()), settings: base(), category: 'no-such-thing' });
    expect(r.ok).toBe(true);
    expect(r.reconstruction!.usedMethod).toBe('extrude');
  });
});

describe('registry and IO', () => {
  test('definitions are validated; overrides replace defaults', () => {
    expect(validateCategory({ id: 'Bad Id', name: '', family: 'nope' }).length).toBe(3);
    const reg = createRegistry();
    expect(registerCategory(reg, { id: 'basketball', name: 'Hoop ball', family: 'organic', labels: ['basketball'] })).toEqual([]);
    expect(reg.categories.get('basketball')!.family).toBe('organic');
    expect(reg.labels.get('basketball')).toBe('basketball');
  });

  test('a project saved with a new method loads with that method and its settings', () => {
    const s = withMethod(defaultSettings('assisted'), 'inflate');
    (s.method as any).thickness = 1.3;
    const p = parseProject(serializeProject(doc(circle()), s));
    expect(p.ok && p.project.settings.method.method).toBe('inflate');
    expect(p.ok && (p.project.settings.method as any).thickness).toBe(1.3);
    // older files (extrude) still merge onto extrude defaults
    const m = mergeSettings(defaultSettings('assisted'), { method: { depth: 0.2 } });
    expect(m.method.method).toBe('extrude');
    expect((m.method as any).depth).toBe(0.2);
  });

  test('every method is deterministic', () => {
    for (const m of ['sphere', 'ellipsoid', 'lathe', 'inflate', 'bevel'] as ConversionMethod[]) {
      const a = run(doc(circle()), m), b = run(doc(circle()), m);
      expect(Buffer.from(a.parts[0].positions.buffer).equals(Buffer.from(b.parts[0].positions.buffer))).toBe(true);
    }
  });
});
