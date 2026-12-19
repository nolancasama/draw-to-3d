import { describe, expect, test } from 'vitest';
import { toEngineData } from '../../src/engine/io/project';
import { codes, item, settingsFor } from './helpers';
import { reconstruct } from '../../src/engine/reconstruct';
import type { ConversionResult, DrawingDocument } from '../../src/engine/types';
import { createDocument } from '../../src/engine/raster/rasterize';

const SYNTHETIC = ['anatomy-outline-dog', 'anatomy-filled-cat', 'anatomy-overlap-dog', 'anatomy-front-cat',
  'anatomy-two-leg-dog', 'anatomy-decorated-dog', 'anatomy-oversized-head', 'anatomy-messy-gap'];

function run(id: string, extra: Record<string, unknown> = {}): ConversionResult {
  const g = item(id);
  return reconstruct({ drawing: g.document, assets: g.assets, settings: settingsFor(g), category: g.category, ...extra });
}

describe('anatomical build', () => {
  for (const id of SYNTHETIC) {
    test(`${id}: closed parts and a valid rig`, () => {
      const r = run(id);
      expect(r.ok).toBe(true);
      expect(r.reconstruction?.anatomy).toBe('built');
      expect(r.reconstruction?.animationReadiness).toBe('rig');
      expect(r.reconstruction?.capabilities.articulated).toBe(true);
      const a = r.anatomy!;
      // One continuous skinned body, plus one mesh per inferred (hidden) leg.
      const bodies = r.parts.filter((p) => p.skin);
      expect(bodies.length).toBe(1);
      expect(r.parts.length).toBe(1 + a.parts.filter((p) => p.source === 'inferred').length);
      for (const p of r.parts) {
        expect(p.validation.closed && p.validation.manifold && p.validation.outwardOriented, p.anatomyId).toBe(true);
        expect(p.properties.volume.available).toBe(true);
      }
      // The lab's worker transfers every array; a buffer shared between parts makes postMessage throw.
      const bufs = r.parts.flatMap((p) => [p.positions.buffer, p.normals.buffer, p.uvs.buffer, p.indices.buffer, ...(p.skin ? [p.skin.joints.buffer, p.skin.weights.buffer] : [])]);
      expect(new Set(bufs).size).toBe(bufs.length);
      // Skin: 4 influences per vertex summing to 1, valid joints, and every drawn part owns some vertices.
      const skin = bodies[0].skin!, nV = bodies[0].positions.length / 3;
      expect(skin.joints.length).toBe(nV * 4);
      const owns = new Set<number>();
      for (let v = 0; v < nV; v++) {
        let s = 0;
        for (let k = 0; k < 4; k++) { s += skin.weights[v * 4 + k]; expect(skin.joints[v * 4 + k]).toBeLessThan(a.parts.length); if (skin.weights[v * 4 + k] > 0.5) owns.add(skin.joints[v * 4 + k]); }
        expect(s).toBeCloseTo(1, 4);
      }
      a.parts.forEach((p, i) => { if (p.source === 'drawn') expect(owns.has(i), `${p.id} owns vertices`).toBe(true); });
      const ids = new Set(a.parts.map((p) => p.id));
      expect(a.parts.filter((p) => p.parent === null).length).toBe(1);
      const b = r.properties!.bounds;
      const slack = 0.02;
      for (const p of a.parts) {
        if (p.parent) expect(ids.has(p.parent), `${p.id} parent`).toBe(true);
        expect(r.parts.some((m) => m.id === p.meshPartId)).toBe(true);
        expect(Math.hypot(...p.rotation)).toBeCloseTo(1, 6);
        for (let k = 0; k < 3; k++) {
          expect(p.pivot[k]).toBeGreaterThanOrEqual(b.min[k] - slack);
          expect(p.pivot[k]).toBeLessThanOrEqual(b.max[k] + slack);
        }
        expect(p.length).toBeGreaterThan(0);
      }
      // Every child mesh reaches its parent's mesh: their bounding boxes overlap.
      for (const p of a.parts) if (p.parent) {
        const c = r.parts.find((m) => m.id === p.meshPartId)!.properties.bounds;
        const q = r.parts.find((m) => m.id === a.parts.find((x) => x.id === p.parent)!.meshPartId)!.properties.bounds;
        for (let k = 0; k < 3; k++) expect(c.min[k] <= q.max[k] && q.min[k] <= c.max[k], `${p.id} touches ${p.parent}`).toBe(true);
      }
    }, 60_000);
  }

  test('hidden far legs: side views with two drawn legs only, never front views', () => {
    for (const id of SYNTHETIC) {
      const a = run(id).anatomy!;
      const inferred = a.parts.filter((p) => p.source === 'inferred');
      if (a.view === 'front') expect(inferred, id).toEqual([]);
      for (const p of inferred) {
        expect(p.role).toBe('leg');
        expect(p.id).toMatch(/-far$/);
      }
      if (inferred.length) expect(a.inferred.some((s) => /far-side legs/.test(s))).toBe(true);
    }
    const off = run('anatomy-two-leg-dog', { inferHiddenLegs: false }).anatomy!;
    expect(off.parts.some((p) => p.source === 'inferred')).toBe(false);
  }, 120_000);

  test('the side view is the drawing: the body has the single-body silhouette', () => {
    for (const id of ['anatomy-outline-dog', 'anatomy-filled-cat', 'anatomy-decorated-dog']) {
      const plain = run(id, { anatomy: 'off' }), r = run(id);
      const body = r.parts.find((p) => p.skin)!, ref = plain.parts[0];
      const ext = (p: typeof body) => { let x0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let i = 0; i < p.positions.length; i += 3) { x0 = Math.min(x0, p.positions[i]); x1 = Math.max(x1, p.positions[i]); y1 = Math.max(y1, p.positions[i + 1]); } return [x0, x1, y1]; };
      const [a0, a1, ay] = ext(body), [b0, b1, by] = ext(ref);
      const tol = 0.01 * (b1 - b0);
      expect(Math.abs(a0 - b0), id).toBeLessThan(tol);
      expect(Math.abs(a1 - b1), id).toBeLessThan(tol);
      expect(Math.abs(ay - by), id).toBeLessThan(tol);
    }
  }, 120_000);

  test('legs keep their drawn thickness down to the foot (no pinched ends)', () => {
    for (const id of ['anatomy-outline-dog', 'anatomy-filled-cat']) {
      const r = run(id), a = r.anatomy!, body = r.parts.find((p) => p.skin)!, skin = body.skin!;
      a.parts.forEach((leg, j) => {
        if (leg.role !== 'leg' || leg.source !== 'drawn') return;
        const verts: number[] = [];
        for (let v = 0; v < body.positions.length / 3; v++) if (skin.joints[v * 4] === j && skin.weights[v * 4] > 0.95) verts.push(v);
        let y0 = Infinity, y1 = -Infinity;
        for (const v of verts) { y0 = Math.min(y0, body.positions[3 * v + 1]); y1 = Math.max(y1, body.positions[3 * v + 1]); }
        // Front-to-back depth in a horizontal slice of the leg.
        const depth = (lo: number, hi: number) => { let z0 = Infinity, z1 = -Infinity; for (const v of verts) { const y = (body.positions[3 * v + 1] - y0) / (y1 - y0); if (y >= lo && y <= hi) { z0 = Math.min(z0, body.positions[3 * v + 2]); z1 = Math.max(z1, body.positions[3 * v + 2]); } } return z1 - z0; };
        expect(depth(0.05, 0.25) / depth(0.4, 0.6), `${id} ${leg.id}`).toBeGreaterThan(0.75);
      });
    }
  }, 120_000);

  test('outline and join lines leave the texture; eyes and markings stay', () => {
    // anatomy-decorated-dog: black outlines on coloured parts, an eye at (478, 212), a red spot at (345, 275).
    const r = run('anatomy-decorated-dog'), t = r.texture!;
    const px = (x: number, y: number) => { const p = 4 * (y * t.width + x); return [t.data[p], t.data[p + 1], t.data[p + 2]]; };
    const dark = (c: number[]) => c[0] + c[1] + c[2] < 240;
    expect(dark(px(478, 212)), 'eye').toBe(true);
    const spot = px(345, 275);
    expect(spot[0] > 150 && spot[1] < 110, 'red spot').toBe(true);
    // The line the child drew across the top of a leg, where it joins the body.
    expect(dark(px(230, 365)), 'leg join line').toBe(false);
    // No black outline left anywhere on the silhouette band: count dark pixels outside the marks.
    const plain = run('anatomy-decorated-dog', { anatomy: 'off' }).texture!;
    let before = 0, after = 0;
    for (let i = 0; i < t.data.length; i += 4) {
      if (plain.data[i] + plain.data[i + 1] + plain.data[i + 2] < 120) before++;
      if (t.data[i] + t.data[i + 1] + t.data[i + 2] < 120) after++;
    }
    expect(after).toBeLessThan(before * 0.25);
  }, 60_000);

  test("anatomy 'off' and non-animal categories keep the single-body result", () => {
    const off = run('anatomy-outline-dog', { anatomy: 'off' });
    expect(off.reconstruction?.anatomy).toBe('off');
    expect(off.anatomy).toBeUndefined();
    expect(off.parts.length).toBe(1);
    const ball = run('basketball');
    expect(ball.reconstruction?.anatomy).toBeNull();
    expect(ball.anatomy).toBeUndefined();
  }, 60_000);

  test('an unsegmentable dog falls back with ANATOMY_FALLBACK and a reason', () => {
    const doc: DrawingDocument = createDocument(600, 600);
    doc.layers[0].ops.push({ id: 'blob', kind: 'ellipse', cx: 300, cy: 300, rx: 200, ry: 150, rotation: 0, fill: [150, 110, 70, 255], stroke: null, strokeWidth: 0 });
    const g = item('anatomy-outline-dog');
    const r = reconstruct({ drawing: doc, settings: settingsFor(g), category: 'dog' });
    expect(r.ok).toBe(true);
    expect(r.reconstruction?.anatomy).toBe('fallback');
    expect(codes(r)).toContain('ANATOMY_FALLBACK');
    expect(r.parts.length).toBe(1);
    expect(r.reconstruction?.animationReadiness).toBe('static');
  }, 60_000);

  test('families without a template report ANATOMY_NOT_AVAILABLE', () => {
    const r = run('qd-bird-1');
    expect(r.reconstruction?.anatomy).toBe('unsupported');
    expect(codes(r)).toContain('ANATOMY_NOT_AVAILABLE');
  }, 60_000);

  test('engine data carries the rig and part ids; output is deterministic', () => {
    const a = run('anatomy-front-cat'), b = run('anatomy-front-cat');
    const e = toEngineData(a);
    expect(e.anatomy?.parts.length).toBe(a.anatomy!.parts.length);
    expect(e.parts.every((p) => typeof p.anatomyId === 'string')).toBe(true);
    // Timings differ run to run; everything else must be identical.
    const stable = (x: ReturnType<typeof toEngineData>) => JSON.stringify({ ...x, diagnostics: { ...x.diagnostics, timings: [], totalMs: 0 } });
    expect(stable(toEngineData(b))).toBe(stable(e));
  }, 60_000);
});
