import { describe, expect, test } from 'vitest';
import { PROJECT_FORMAT_VERSION, convert, defaultSettings, parseProject, serializeProject, toEngineData } from '../../src/engine';
import { item, sameBytes } from './helpers';

describe('project files', () => {
  test('round trip preserves document and settings, and reconverts identically', () => {
    const g = item('letter-b');
    const s = defaultSettings('faithful', 'high');
    s.method.depth = 0.25;
    const json = serializeProject(g.document, s, '2026-12-06T00:00:00.000Z');
    const p = parseProject(json);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.project.document).toEqual(g.document);
    expect(p.project.settings).toEqual(s);
    const a = convert({ drawing: g.document, settings: s });
    const b = convert({ drawing: p.project.document, settings: p.project.settings });
    expect(sameBytes(a.parts[0].positions, b.parts[0].positions)).toBe(true);
  });

  test('rejects malformed, foreign and newer files with a clear error', () => {
    const bad = [
      'not json',
      '{}',
      JSON.stringify({ format: 'something-else', formatVersion: 1 }),
      JSON.stringify({ format: 'draw-to-3d-project', formatVersion: PROJECT_FORMAT_VERSION + 1, document: {}, settings: {} }),
      JSON.stringify({ format: 'draw-to-3d-project', formatVersion: 1, document: { width: 10, height: 10, layers: [{ id: 'l', ops: [{ kind: 'nuke' }] }] } }),
      JSON.stringify({ format: 'draw-to-3d-project', formatVersion: 1, document: { width: -5, height: 10, layers: [] } }),
    ];
    for (const b of bad) {
      const r = parseProject(b);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(10);
    }
    const newer = parseProject(bad[3]);
    expect(!newer.ok && newer.error).toMatch(/newer/);
  });

  test('missing settings fields fall back to defaults', () => {
    const g = item('square');
    const json = JSON.stringify({ format: 'draw-to-3d-project', formatVersion: 1, savedAt: 'x', document: g.document, settings: { preset: 'faithful', method: { depth: 0.3 } } });
    const p = parseProject(json);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect((p.project.settings.method as { depth: number }).depth).toBe(0.3);
    expect(p.project.settings.method.method).toBe('extrude');
    expect(p.project.settings.extraction.alphaThreshold).toBe(128);
  });
});

describe('engine data export', () => {
  test('shape, plain arrays and JSON-serializable', () => {
    const g = item('disconnected');
    const r = convert({ drawing: g.document, settings: defaultSettings('faithful') });
    const e = toEngineData(r);
    expect(e.units).toBe('meters');
    expect(e.upAxis).toBe('+Y');
    expect(e.parts.length).toBe(3);
    expect(Array.isArray(e.parts[0].positions)).toBe(true);
    expect(e.parts[0].positions.length).toBe(r.parts[0].positions.length);
    expect(e.collision.length).toBe(3);
    expect((e.diagnostics as any).stages).toBeUndefined();
    const back = JSON.parse(JSON.stringify(e));
    expect(back.parts[1].indices).toEqual(Array.from(r.parts[1].indices));
  });

  test('convexity flag: square block is convex, star is not', () => {
    const sq = toEngineData(convert({ drawing: item('square').document, settings: defaultSettings('faithful') }));
    const st = toEngineData(convert({ drawing: item('star').document, settings: defaultSettings('faithful') }));
    expect(sq.collision[0]).toMatchObject({ kind: 'triangle-mesh', convex: true });
    expect(st.collision[0]).toMatchObject({ kind: 'triangle-mesh', convex: false });
  });
});
