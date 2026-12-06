import { describe, expect, test } from 'vitest';
import { convert, createDocument, defaultSettings, renderDocument, type ConvertRequest } from '../../src/engine';
import { codes, sameBytes } from './helpers';

const rectDoc = () => {
  const d = createDocument(400, 400);
  d.layers[0].ops.push({ id: 'r', kind: 'rect', x: 100, y: 100, w: 200, h: 200, rotation: 0, fill: [0, 0, 0, 255], stroke: null, strokeWidth: 0 });
  return d;
};

describe('invalid input never throws and returns structured errors', () => {
  const cases: [string, () => ConvertRequest, string][] = [
    ['null request', () => null as unknown as ConvertRequest, 'INVALID_SETTINGS'],
    ['missing settings', () => ({ drawing: rectDoc() } as ConvertRequest), 'INVALID_SETTINGS'],
    ['NaN depth', () => { const s = defaultSettings(); s.method.depth = NaN; return { drawing: rectDoc(), settings: s }; }, 'INVALID_SETTINGS'],
    ['negative density', () => { const s = defaultSettings(); s.material.densityKgPerM3 = -1; return { drawing: rectDoc(), settings: s }; }, 'INVALID_SETTINGS'],
    ['unknown method', () => { const s = defaultSettings(); (s.method as any).method = 'inflate'; return { drawing: rectDoc(), settings: s }; }, 'INVALID_SETTINGS'],
    ['empty document', () => ({ drawing: createDocument(300, 300), settings: defaultSettings() }), 'EMPTY_DRAWING'],
    ['zero-size raster', () => ({ drawing: { width: 0, height: 0, data: new Uint8ClampedArray(0) }, settings: defaultSettings() }), 'EMPTY_DRAWING'],
    ['raster data mismatch', () => ({ drawing: { width: 10, height: 10, data: new Uint8ClampedArray(5) }, settings: defaultSettings() }), 'EMPTY_DRAWING'],
    ['null drawing', () => ({ drawing: null as any, settings: defaultSettings() }), 'EMPTY_DRAWING'],
    ['oversized input', () => { const s = defaultSettings(); s.limits.maxInputPixels = 1000; return { drawing: rectDoc(), settings: s }; }, 'LIMIT_INPUT_PIXELS'],
    ['triangle limit', () => { const s = defaultSettings(); s.limits.maxTriangles = 5; return { drawing: rectDoc(), settings: s }; }, 'LIMIT_TRIANGLES'],
    ['contour point limit', () => { const s = defaultSettings(); s.limits.maxContourPoints = 3; return { drawing: rectDoc(), settings: s }; }, 'LIMIT_CONTOUR_POINTS'],
    ['tiny speck', () => { const d = createDocument(300, 300); d.layers[0].ops.push({ id: 'd', kind: 'stroke', points: [{ x: 150.5, y: 150.5 }], width: 1.6, color: [0, 0, 0, 255] }); return { drawing: d, settings: defaultSettings('faithful') }; }, 'TOO_SMALL'],
    ['dab below the alpha threshold', () => { const d = createDocument(300, 300); d.layers[0].ops.push({ id: 'd', kind: 'stroke', points: [{ x: 150, y: 150 }], width: 0.6, color: [0, 0, 0, 255] }); return { drawing: d, settings: defaultSettings('faithful') }; }, 'EMPTY_DRAWING'],
    ['only specks in assisted mode', () => { const d = createDocument(300, 300); d.layers[0].ops.push({ id: 'd', kind: 'stroke', points: [{ x: 150, y: 150 }], width: 4, color: [0, 0, 0, 255] }); return { drawing: d, settings: defaultSettings('assisted') }; }, 'EMPTY_DRAWING'],
  ];
  for (const [name, make, code] of cases) {
    test(name, () => {
      let r;
      expect(() => { r = convert(make()); }).not.toThrow();
      expect(r!.ok).toBe(false);
      expect(codes(r!)).toContain(code);
      const err = r!.diagnostics.messages.find((m: { code: string }) => m.code === code)!;
      expect(err.message.length).toBeGreaterThan(5);
    });
  }

  test('missing image asset is a warning, the rest still converts', () => {
    const d = rectDoc();
    d.layers[0].ops.push({ id: 'i', kind: 'image', assetId: 'gone', x: 0, y: 0, w: 50, h: 50 });
    const r = convert({ drawing: d, settings: defaultSettings() });
    expect(r.ok).toBe(true);
    expect(codes(r)).toContain('MISSING_ASSET');
  });

  test('thousands of freehand points', () => {
    const d = createDocument(800, 800);
    const pts = [];
    for (let i = 0; i < 5000; i++) {
      const t = i / 5000 * Math.PI * 14;
      pts.push({ x: 400 + Math.cos(t) * (100 + i / 20), y: 400 + Math.sin(t * 1.01) * (100 + i / 25) });
    }
    d.layers[0].ops.push({ id: 's', kind: 'stroke', points: pts, width: 9, color: [20, 20, 20, 255] });
    const r = convert({ drawing: d, settings: defaultSettings('faithful') });
    expect(r.ok).toBe(true);
    for (const p of r.parts) expect(p.validation.closed).toBe(true);
  });

  test('raster input works the same as a document', () => {
    const d = rectDoc();
    const img = renderDocument(d);
    const a = convert({ drawing: d, settings: defaultSettings() });
    const b = convert({ drawing: img, settings: defaultSettings() });
    expect(sameBytes(a.parts[0].positions, b.parts[0].positions)).toBe(true);
  });
});
