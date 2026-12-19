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
      expect(r.parts.length).toBe(a.parts.length);
      for (const p of r.parts) {
        expect(p.validation.closed && p.validation.manifold && p.validation.outwardOriented, p.anatomyId).toBe(true);
        expect(p.properties.volume.available).toBe(true);
      }
      // The lab's worker transfers every array; a buffer shared between parts makes postMessage throw.
      const bufs = r.parts.flatMap((p) => [p.positions.buffer, p.normals.buffer, p.uvs.buffer, p.indices.buffer]);
      expect(new Set(bufs).size).toBe(bufs.length);
      // A child is grown only a little into its parent: it must never take in the parent itself
      // (that bug gave a head containing the torso and ears wrapped round the head).
      const box = (p: (typeof r.parts)[number]) => { const b = [Infinity, Infinity, -Infinity, -Infinity]; for (let i = 0; i < p.positions.length; i += 3) { b[0] = Math.min(b[0], p.positions[i]); b[1] = Math.min(b[1], p.positions[i + 1]); b[2] = Math.max(b[2], p.positions[i]); b[3] = Math.max(b[3], p.positions[i + 1]); } return b; };
      const byId = new Map(r.parts.map((p) => [p.anatomyId, box(p)]));
      for (const ap of a.parts) {
        if (!ap.parent) continue;
        const c = byId.get(ap.id)!, q = byId.get(ap.parent)!;
        const ov = Math.max(0, Math.min(c[2], q[2]) - Math.max(c[0], q[0])) * Math.max(0, Math.min(c[3], q[3]) - Math.max(c[1], q[1]));
        expect(ov / ((q[2] - q[0]) * (q[3] - q[1])), `${ap.id} covers its parent`).toBeLessThan(0.6);
      }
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

  test('the head/body line is removed from the texture; the drawing elsewhere is kept', () => {
    const g = item('anatomy-outline-dog');
    const plain = reconstruct({ drawing: g.document, settings: settingsFor(g), category: g.category, anatomy: 'off' });
    const r = run('anatomy-outline-dog');
    let changed = 0;
    for (let i = 0; i < r.texture!.data.length; i++) if (r.texture!.data[i] !== plain.texture!.data[i]) changed++;
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThan(r.texture!.data.length * 0.05);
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
