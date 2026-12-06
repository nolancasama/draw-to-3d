import { describe, expect, test } from 'vitest';
import { convert, createDocument, defaultSettings, signedAreaForTest, validateMesh, computeProperties } from './geometryHelpers';
import { codes, convertItem, item } from './helpers';

const mpp = 1 / 800;

function docWith(op: any) {
  const d = createDocument(600, 600);
  d.layers[0].ops.push({ id: 'a', ...op });
  return d;
}

describe('measured properties', () => {
  test('square block: volume, centre of mass and inertia match a box', () => {
    const s = defaultSettings('faithful');
    const r = convert({ drawing: docWith({ kind: 'rect', x: 150, y: 150, w: 300, h: 300, rotation: 0, fill: [200, 0, 0, 255], stroke: null, strokeWidth: 0 }), settings: s });
    expect(r.ok).toBe(true);
    const a = 300 * mpp, c = s.method.depth;
    const V = a * a * c;
    const p = r.properties!;
    expect(p.volume.available && Math.abs(p.volume.value - V) / V).toBeLessThan(0.01);
    const m = V * s.material.densityKgPerM3;
    expect(p.mass.available && Math.abs(p.mass.value - m) / m).toBeLessThan(0.01);
    if (!p.centerOfMass.available) throw new Error('COM missing');
    expect(p.centerOfMass.value[0]).toBeCloseTo(0, 4);
    expect(p.centerOfMass.value[1]).toBeCloseTo(a / 2, 3);
    expect(p.centerOfMass.value[2]).toBeCloseTo(0, 5);
    if (!p.inertiaTensor.available) throw new Error('inertia missing');
    const I = p.inertiaTensor.value;
    const Ixx = (m * (a * a + c * c)) / 12, Izz = (m * (a * a + a * a)) / 12;
    expect(Math.abs(I[0] - Ixx) / Ixx).toBeLessThan(0.02);
    expect(Math.abs(I[4] - Ixx) / Ixx).toBeLessThan(0.02);
    expect(Math.abs(I[8] - Izz) / Izz).toBeLessThan(0.02);
    expect(Math.abs(I[1])).toBeLessThan(Ixx * 1e-3);
    // dimensions
    expect(p.dimensions[0]).toBeCloseTo(a, 3);
    expect(p.dimensions[2]).toBeCloseTo(c, 6);
  });

  test('disk: volume within 1% of pi r^2 d', () => {
    const s = defaultSettings('faithful');
    const r = convert({ drawing: docWith({ kind: 'ellipse', cx: 300, cy: 300, rx: 180, ry: 180, rotation: 0, fill: [0, 0, 200, 255], stroke: null, strokeWidth: 0 }), settings: s });
    const R = 180 * mpp;
    const V = Math.PI * R * R * s.method.depth;
    const p = r.properties!;
    expect(p.volume.available && Math.abs(p.volume.value - V) / V).toBeLessThan(0.01);
    if (!p.centerOfMass.available) throw new Error('COM missing');
    expect(p.centerOfMass.value[1]).toBeCloseTo(R, 3);
  });

  test('ring volume subtracts the hole', () => {
    const s = defaultSettings('faithful');
    const r = convertItem(item('ring'));
    // ellipse stroke centred on r=150, width 90 -> annulus 105..195
    const A = Math.PI * (195 * 195 - 105 * 105) * mpp * mpp;
    const p = r.properties!;
    expect(p.volume.available && Math.abs(p.volume.value - A * s.method.depth) / (A * s.method.depth)).toBeLessThan(0.02);
  });

  test('open mesh: measurements are unavailable, not faked', () => {
    // a single front cap triangle is not closed
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const idx = new Uint32Array([0, 1, 2]);
    const v = validateMesh(pos, idx);
    expect(v.closed).toBe(false);
    expect(v.boundaryEdges).toBe(3);
    const p = computeProperties(pos, idx, 1000, false);
    expect(p.volume.available).toBe(false);
    expect(p.mass.available).toBe(false);
    expect(p.surfaceArea).toBeCloseTo(0.5, 6);
  });
});

describe('contours', () => {
  test('outer rings are CCW and holes CW in world (y-up) orientation', () => {
    const r = convertItem(item('letter-b'), { debug: true });
    const cs = r.diagnostics.stages!.simplifiedContours;
    expect(cs.filter((c) => c.isHole).length).toBe(2);
    for (const c of cs) {
      const a = -signedAreaForTest(c.points); // document y-down -> y-up
      if (c.isHole) expect(a).toBeLessThan(0); else expect(a).toBeGreaterThan(0);
    }
    for (const c of cs.filter((c) => c.isHole)) expect(cs[c.parent].isHole).toBe(false);
  });

  test('island inside a hole is its own component with depth 2', () => {
    const r = convertItem(item('nested'), { debug: true });
    const cs = r.diagnostics.stages!.simplifiedContours;
    const island = cs.find((c) => !c.isHole && c.parent >= 0);
    expect(island).toBeDefined();
    expect(island!.depth).toBe(2);
  });
});

describe('faithful vs assisted', () => {
  function radialCV(points: ArrayLike<number>) {
    let cx = 0, cy = 0;
    const n = points.length / 2;
    for (let i = 0; i < n; i++) { cx += points[2 * i]; cy += points[2 * i + 1]; }
    cx /= n; cy /= n;
    const rs: number[] = [];
    for (let i = 0; i < n; i++) rs.push(Math.hypot(points[2 * i] - cx, points[2 * i + 1] - cy));
    const mean = rs.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
    return { mean, sd, cv: sd / mean };
  }

  test('irregular wheel keeps its irregularity in faithful mode', () => {
    const g = item('irregular-wheel');
    const r = convertItem(g, { debug: true });
    const outer = r.diagnostics.stages!.simplifiedContours.find((c) => !c.isHole && c.parent < 0)!;
    // Along each drawn rim point's ray from (300,300), the outer contour must sit at the
    // drawn radius + half the stroke width (17 px), within a few px. A rounded wheel would
    // miss by 20+ px at the lumps.
    const rimOp = g.document.layers[0].ops[0] as any;
    const pts = outer.points;
    const n = pts.length / 2;
    const rayRadius = (ux: number, uy: number) => {
      let best = 0;
      for (let i = 0; i < n; i++) {
        const ax = pts[2 * i] - 300, ay = pts[2 * i + 1] - 300;
        const bx = pts[2 * ((i + 1) % n)] - 300, by = pts[2 * ((i + 1) % n) + 1] - 300;
        const den = ux * (by - ay) - uy * (bx - ax);
        if (Math.abs(den) < 1e-12) continue;
        const t = (ax * (by - ay) - ay * (bx - ax)) / den;
        const s = (ax * uy - ay * ux) / den;
        if (t > 0 && s >= 0 && s <= 1) best = Math.max(best, t);
      }
      return best;
    };
    let maxErr = 0;
    const measured: number[] = [];
    for (const p of rimOp.points) {
      const rr = Math.hypot(p.x - 300, p.y - 300);
      const got = rayRadius((p.x - 300) / rr, (p.y - 300) / rr);
      measured.push(got);
      maxErr = Math.max(maxErr, Math.abs(got - (rr + 17)));
    }
    expect(maxErr).toBeLessThan(5);
    const cv = radialCV(rimOp.points.flatMap((p: any) => [p.x, p.y]));
    expect(cv.cv).toBeGreaterThan(0.05); // the drawing itself is clearly not round
    const mean = measured.reduce((a, b) => a + b, 0) / measured.length;
    expect(Math.max(...measured) - Math.min(...measured)).toBeGreaterThan(40);
    expect(mean).toBeGreaterThan(200);
    // faithful mode only ever records numerical repairs
    expect(r.diagnostics.repairs.every((x) => x.origin === 'numerical')).toBe(true);
  });

  test('assisted repairs are disclosed with amounts', () => {
    const r = convertItem(item('gappy-outline'));
    const close = r.diagnostics.repairs.find((x) => x.kind === 'close-gaps');
    expect(close).toBeDefined();
    expect(close!.origin).toBe('requested');
    expect(close!.amount).toBeGreaterThan(0);
  });

  test('the same gappy outline in faithful mode is not closed up', () => {
    const g = item('gappy-outline');
    const r = convert({ drawing: g.document, settings: defaultSettings('faithful') });
    expect(r.ok).toBe(true);
    expect(r.diagnostics.stats.holes).toBe(0);
    expect(r.parts.length).toBe(2);
    expect(r.diagnostics.repairs.some((x) => x.origin === 'requested')).toBe(false);
  });

  test('noisy import keeps the specks in faithful mode and removes them in assisted', () => {
    const g = item('noisy-import');
    const assisted = convertItem(g);
    const faithful = convert({ drawing: g.document, assets: g.assets, settings: g.configure!(defaultSettings('faithful')) });
    expect(assisted.parts.length).toBe(1);
    expect(faithful.parts.length).toBeGreaterThan(5);
    expect(assisted.diagnostics.repairs.some((x) => x.kind === 'remove-specks')).toBe(true);
  });

  test('outline-only warns and suggests a fix', () => {
    const r = convertItem(item('outline-only'));
    const m = r.diagnostics.messages.find((x) => x.code === 'OUTLINE_ONLY');
    expect(m?.suggestion).toBeTruthy();
    expect(codes(convertItem(item('outline-filled')))).not.toContain('OUTLINE_ONLY');
  });
});

describe('colours', () => {
  test('texture keeps painted interior colours and bleeds into transparent pixels', () => {
    const g = item('multicolor');
    const r = convertItem(g);
    const t = r.texture!;
    const px = (x: number, y: number) => Array.from(t.data.slice((y * t.width + x) * 4, (y * t.width + x) * 4 + 4));
    expect(px(200, 230)).toEqual([253, 203, 110, 255]); // yellow stripe
    expect(px(200, 370)).toEqual([9, 132, 227, 255]);   // blue stripe
    expect(px(150, 300)).toEqual([214, 48, 49, 255]);   // red body
    // outside the object: opaque, bled from the nearest colour (never black/transparent)
    const out = px(10, 10);
    expect(out[3]).toBe(255);
    expect(out.slice(0, 3)).not.toEqual([0, 0, 0]);
  });

  test('side edge-sample UVs land inside the drawing', () => {
    const r = convertItem(item('circle'));
    const p = r.parts[0];
    const side = p.groups.find((x) => x.group === 'side')!;
    const t = r.texture!;
    for (let i = side.start; i < side.start + side.count; i += 30) {
      const v = p.indices[i];
      const x = Math.floor(p.uvs[2 * v] * t.width), y = Math.floor(p.uvs[2 * v + 1] * t.height);
      expect(Array.from(t.data.slice((y * t.width + x) * 4, (y * t.width + x) * 4 + 3))).toEqual([9, 132, 227]);
    }
  });

  test('background-keyed paper never shows on edge-sampled sides', () => {
    const r = convertItem(item('noisy-import'));
    const p = r.parts[0];
    const side = p.groups.find((x) => x.group === 'side')!;
    const t = r.texture!;
    for (let i = side.start; i < side.start + side.count; i += 3) {
      const v = p.indices[i];
      const x = Math.min(t.width - 1, Math.floor(p.uvs[2 * v] * t.width)), y = Math.min(t.height - 1, Math.floor(p.uvs[2 * v + 1] * t.height));
      const q = (y * t.width + x) * 4;
      expect(t.data[q + 2] - t.data[q]).toBeGreaterThan(60); // blue blob, not grey paper
    }
  });

  test('solid side and back colours are reported as flat materials', () => {
    const s = defaultSettings('faithful');
    s.method = { ...s.method, sideColoring: 'solid', backFace: 'solid' };
    const r = convert({ drawing: item('square').document, settings: s });
    expect(r.materials.find((m) => m.group === 'side')!.source).toBe('color');
    expect(r.materials.find((m) => m.group === 'back')!.source).toBe('color');
    expect(r.materials.find((m) => m.group === 'front')!.source).toBe('texture');
  });
});
