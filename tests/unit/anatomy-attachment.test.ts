// Contract v7: texture cleanup independent of the triangle budget, open-outline interiors, and the head
// attachment controls (headBlend, headForward, headOverlap). DESIGN_DECISIONS "Resolution-independent
// ink removal and head attachment".
import { describe, expect, test } from 'vitest';
import { item, sameBytes, settingsFor } from './helpers';
import { reconstruct } from '../../src/engine/reconstruct';
import { quickdrawDocument } from '../../src/engine/gallery';
import { DEFAULT_ANATOMY_CONTROLS, defaultSettings } from '../../src/engine/settings';
import type { AnatomyControls, ConversionResult, ConversionSettings, DrawingDocument, MeshPart } from '../../src/engine/types';
import drawings from '../fixtures/quickdraw-animals.json';

const BUDGETS = [5000, 11000, 30000, 80000];

function run(drawing: DrawingDocument, category: string, s: ConversionSettings, budget: number, controls: Partial<AnatomyControls> = {}): ConversionResult {
  return reconstruct({ drawing, category, debug: true,
    settings: { ...s, limits: { ...s.limits, maxTriangles: budget }, anatomy: { ...DEFAULT_ANATOMY_CONTROLS, ...controls } } });
}
const gallery = (id: string, budget = 11000, controls: Partial<AnatomyControls> = {}) => {
  const g = item(id);
  return run(g.document, g.category!, settingsFor(g), budget, controls);
};
const part = (r: ConversionResult, id: string): MeshPart => r.parts.find((p) => p.anatomyId === id)!;

/** Orthographic front render (largest z wins) of the texture through the UVs: share of dark pixels. */
function visibleDark(r: ConversionResult, size = 160): number {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of r.parts) for (let i = 0; i < p.positions.length; i += 3) {
    x0 = Math.min(x0, p.positions[i]); x1 = Math.max(x1, p.positions[i]); y0 = Math.min(y0, p.positions[i + 1]); y1 = Math.max(y1, p.positions[i + 1]);
  }
  const span = Math.max(x1 - x0, y1 - y0) * 1.02, z = new Float32Array(size * size).fill(-Infinity), lum = new Float32Array(size * size).fill(-1);
  const tex = r.texture!;
  for (const p of r.parts) {
    const P = p.positions, U = p.uvs, sx = (i: number) => (P[3 * i] - x0) / span * size, sy = (i: number) => (y1 - P[3 * i + 1]) / span * size;
    for (let t = 0; t < p.indices.length; t += 3) {
      const [a, b, c] = [p.indices[t], p.indices[t + 1], p.indices[t + 2]];
      const ax = sx(a), ay = sy(a), bx = sx(b), by = sy(b), cx = sx(c), cy = sy(c), area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(area) < 1e-12) continue;
      for (let py = Math.max(0, Math.floor(Math.min(ay, by, cy))); py <= Math.min(size - 1, Math.ceil(Math.max(ay, by, cy))); py++)
        for (let px = Math.max(0, Math.floor(Math.min(ax, bx, cx))); px <= Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx))); px++) {
          const fx = px + 0.5, fy = py + 0.5;
          const wa = ((bx - fx) * (cy - fy) - (cx - fx) * (by - fy)) / area, wb = ((cx - fx) * (ay - fy) - (ax - fx) * (cy - fy)) / area, wc = 1 - wa - wb;
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const d = wa * P[3 * a + 2] + wb * P[3 * b + 2] + wc * P[3 * c + 2], o = py * size + px;
          if (d <= z[o]) continue;
          z[o] = d;
          const u = wa * U[2 * a] + wb * U[2 * b] + wc * U[2 * c], v = wa * U[2 * a + 1] + wb * U[2 * b + 1] + wc * U[2 * c + 1];
          const k = (Math.min(tex.height - 1, Math.max(0, Math.floor(v * tex.height))) * tex.width + Math.min(tex.width - 1, Math.max(0, Math.floor(u * tex.width)))) * 4;
          lum[o] = 0.299 * tex.data[k] + 0.587 * tex.data[k + 1] + 0.114 * tex.data[k + 2];
        }
    }
  }
  let covered = 0, dark = 0;
  for (const l of lum) if (l >= 0) { covered++; if (l < 85) dark++; }
  return dark / covered;
}

describe('texture cleanup is independent of the triangle budget', () => {
  for (const id of ['anatomy-lined-cat', 'anatomy-lined-dog']) test(`${id} at ${BUDGETS.join(', ')} triangles`, () => {
    const results = BUDGETS.map((b) => gallery(id, b));
    const first = results[0];
    results.forEach((r, i) => {
      // Every budget keeps the separate parts: none falls back to the one-body build that keeps all lines.
      expect(r.reconstruction?.anatomy, `${BUDGETS[i]}`).toBe('built');
      expect(r.diagnostics.stats.triangles).toBeLessThanOrEqual(BUDGETS[i]);
      expect(r.parts.every((p) => p.validation.closed && p.validation.manifold && p.validation.outwardOriented)).toBe(true);
      // Same cleaned texture and the same ink classes at every budget.
      expect(sameBytes(r.texture!.data, first.texture!.data), `texture at ${BUDGETS[i]}`).toBe(true);
      expect(sameBytes(r.diagnostics.stages!.anatomy!.ink!.data, first.diagnostics.stages!.anatomy!.ink!.data)).toBe(true);
    });
    // A larger budget gives finer parts (it is used), and the visible ink does not depend on it.
    expect(results[2].diagnostics.stats.triangles).toBeGreaterThan(2 * results[0].diagnostics.stats.triangles);
    const dark = results.map((r) => visibleDark(r));
    for (const d of dark) expect(Math.abs(d - dark[1])).toBeLessThan(0.004);
  });

  test('a recovered front-view tail uses its torso seam for ink cleanup', () => {
    const r = gallery('anatomy-front-tail-cat');
    expect(r.reconstruction?.anatomy).toBe('built');
    expect(r.anatomy?.parts.find((p) => p.role === 'tail')?.inferredRoot).toBe(true);
    expect(visibleDark(r)).toBe(0);
  });
});

describe('open outlines: an unpainted inside is paper, not bled ink', () => {
  const held = drawings as unknown as Record<string, [number[], number[]][][]>;
  for (const [label, n] of [['dog', 10], ['horse', 1], ['horse', 13]] as const) test(`${label} ${n}`, () => {
    const r = run(quickdrawDocument(held[label][n - 1]), label, defaultSettings('assisted', 'medium'), 11000);
    expect(r.reconstruction?.anatomy).toBe('built');
    // Before: the torso took the ink colour bled into its unpainted inside (whole parts black).
    expect(visibleDark(r)).toBeLessThan(0.05);
  });
});

describe('head attachment', () => {
  const zRange = (p: MeshPart) => [p.properties.bounds.min[2], p.properties.bounds.max[2]];

  test('front view: head forward is a clamped depth offset; the head never floats and the outline is unchanged', () => {
    const back = gallery('anatomy-front-cat', 11000, { headForward: 0 }), def = gallery('anatomy-front-cat'), far = gallery('anatomy-front-cat', 11000, { headForward: 1, headOverlap: 0 });
    const centre = (r: ConversionResult) => { const [a, b] = zRange(part(r, 'head')); return (a + b) / 2; };
    const torsoCentre = (r: ConversionResult) => { const [a, b] = zRange(part(r, 'torso')); return (a + b) / 2; };
    const offset = (r: ConversionResult) => centre(r) - torsoCentre(r);
    expect(offset(def)).toBeGreaterThan(offset(back) + 1e-4);
    expect(offset(far)).toBeGreaterThan(offset(def));
    const att = def.diagnostics.stages!.anatomy!.attachments!.find((a) => a.partId === 'head')!;
    expect(att.forwardDir).toEqual([0, 0, 1]);
    expect(att.forwardM).toBeGreaterThan(0);
    // The head's back stays behind the torso's front: pressed in, not floating in front of it.
    for (const r of [back, def, far]) expect(zRange(part(r, 'head'))[0]).toBeLessThan(zRange(part(r, 'torso'))[1]);
    // Depth only: at the same overlap the drawing-plane outline (x, y) of the head is the same.
    const near = gallery('anatomy-front-cat', 11000, { headForward: 0, headOverlap: 0 });
    for (const [r, s] of [[back, def], [near, far]]) {
      const hb = part(r, 'head').properties.bounds, hd = part(s, 'head').properties.bounds;
      for (const k of [0, 1]) { expect(hb.min[k]).toBeCloseTo(hd.min[k], 6); expect(hb.max[k]).toBeCloseTo(hd.max[k], 6); }
    }
  });

  test('side view: forward lies in the drawing plane, so head forward does not move the head', () => {
    const a = gallery('anatomy-overlap-dog', 11000, { headForward: 0 }), b = gallery('anatomy-overlap-dog', 11000, { headForward: 1 });
    expect(sameBytes(part(a, 'head').positions, part(b, 'head').positions)).toBe(true);
    expect(b.diagnostics.stages!.anatomy!.attachments!.find((x) => x.partId === 'head')!.forwardM).toBe(0);
  });

  test('head overlap changes how far head and torso are completed into each other', () => {
    const hidden = (r: ConversionResult, id: string) => r.diagnostics.stages!.anatomy!.volumes!.find((v) => v.partId === id)!.zones!.data.filter((z) => z === 2).length;
    const lo = gallery('anatomy-overlap-dog', 11000, { headOverlap: 0 }), hi = gallery('anatomy-overlap-dog', 11000, { headOverlap: 1 });
    expect(hidden(hi, 'torso') + hidden(hi, 'head')).toBeGreaterThan(hidden(lo, 'torso') + hidden(lo, 'head'));
    for (const r of [lo, hi]) for (const id of ['head', 'torso'])
      expect(r.diagnostics.stages!.anatomy!.volumes!.find((v) => v.partId === id)!.mode, id).toBe('completed');
    // Front view: more overlap keeps the head pressed in deeper at full forward.
    const f0 = gallery('anatomy-front-cat', 11000, { headForward: 1, headOverlap: 0 }), f1 = gallery('anatomy-front-cat', 11000, { headForward: 1, headOverlap: 1 });
    const pen = (r: ConversionResult) => r.diagnostics.stages!.anatomy!.attachments!.find((x) => x.partId === 'head')!.minPenetrationM;
    expect(pen(f1)).toBeGreaterThan(pen(f0));
  });

  test('head blend and forward reach only the head and what hangs from it, never the torso, legs or tail', () => {
    const a = gallery('anatomy-outline-dog'), b = gallery('anatomy-outline-dog', 11000, { headBlend: 1, headForward: 1 });
    const onHead = new Set(a.anatomy!.parts.filter((p) => p.role === 'head' || a.anatomy!.parts.find((q) => q.id === p.parent)?.role === 'head').map((p) => p.id));
    for (const p of a.parts) if (!onHead.has(p.anatomyId!))
      expect(sameBytes(p.positions, part(b, p.anatomyId!).positions), p.anatomyId).toBe(true);
  });
});
