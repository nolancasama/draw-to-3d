import { describe, expect, test } from 'vitest';
import { sameBytes } from './helpers';
import { applyOp, buildGallery, createRaster, renderDocument, type DrawOp, type RasterImage } from '../../src/engine';

const alphaSum = (img: RasterImage) => { let s = 0; for (let i = 3; i < img.data.length; i += 4) s += img.data[i]; return s / 255; };
const op = (o: any): DrawOp => ({ id: 'x', ...o });

describe('rasterizer', () => {
  test('rect coverage equals its area', () => {
    const img = createRaster(200, 200);
    applyOp(img, op({ kind: 'rect', x: 20.5, y: 30.25, w: 100, h: 50, rotation: 0, fill: [0, 0, 0, 255], stroke: null, strokeWidth: 0 }));
    expect(Math.abs(alphaSum(img) - 5000) / 5000).toBeLessThan(0.002);
  });

  test('rotated rect keeps its area', () => {
    const img = createRaster(200, 200);
    applyOp(img, op({ kind: 'rect', x: 50, y: 50, w: 100, h: 60, rotation: 0.7, fill: [0, 0, 0, 255], stroke: null, strokeWidth: 0 }));
    expect(Math.abs(alphaSum(img) - 6000) / 6000).toBeLessThan(0.005);
  });

  test('ellipse coverage equals pi*a*b', () => {
    const img = createRaster(300, 300);
    applyOp(img, op({ kind: 'ellipse', cx: 150, cy: 150, rx: 100, ry: 60, rotation: 0, fill: [0, 0, 0, 255], stroke: null, strokeWidth: 0 }));
    const A = Math.PI * 100 * 60;
    expect(Math.abs(alphaSum(img) - A) / A).toBeLessThan(0.003);
  });

  test('polygon uses the non-zero rule (bow-tie fills both lobes)', () => {
    const img = createRaster(100, 100);
    applyOp(img, op({ kind: 'polygon', points: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }], fill: [0, 0, 0, 255], stroke: null, strokeWidth: 0 }));
    expect(Math.abs(alphaSum(img) - 5000) / 5000).toBeLessThan(0.01);
  });

  test('stroke and dirty rect', () => {
    const img = createRaster(100, 100);
    const d = applyOp(img, op({ kind: 'stroke', points: [{ x: 10, y: 50 }, { x: 90, y: 50 }], width: 10, color: [255, 0, 0, 255] }));
    expect(d).not.toBeNull();
    expect(d!.x).toBeLessThanOrEqual(4);
    expect(d!.x + d!.w).toBeGreaterThanOrEqual(96);
    const A = 80 * 10 + Math.PI * 25;
    expect(Math.abs(alphaSum(img) - A) / A).toBeLessThan(0.02);
  });

  test('erase removes alpha', () => {
    const img = createRaster(100, 100);
    applyOp(img, op({ kind: 'rect', x: 0, y: 0, w: 100, h: 100, rotation: 0, fill: [0, 0, 0, 255], stroke: null, strokeWidth: 0 }));
    applyOp(img, op({ kind: 'erase', points: [{ x: 50, y: 50 }], width: 20 }));
    expect(img.data[(50 * 100 + 50) * 4 + 3]).toBe(0);
    expect(img.data[3]).toBe(255);
  });

  test('flood fill inside an outline leaves no translucent crack', () => {
    const img = createRaster(200, 200);
    applyOp(img, op({ kind: 'ellipse', cx: 100, cy: 100, rx: 70, ry: 70, rotation: 0, fill: null, stroke: [0, 0, 0, 255], strokeWidth: 5 }));
    applyOp(img, op({ kind: 'fill', x: 100, y: 100, color: [255, 0, 0, 255], tolerance: 32 }));
    // no pixel inside the outline stays translucent enough to read as background
    for (let y = 40; y < 160; y++) for (let x = 40; x < 160; x++) {
      if (Math.hypot(x + 0.5 - 100, y + 0.5 - 100) < 70) expect(img.data[(y * 200 + x) * 4 + 3]).toBeGreaterThanOrEqual(240);
    }
    expect(img.data[(100 * 200 + 100) * 4]).toBe(255);
  });

  test('out-of-range and garbage ops never throw', () => {
    const img = createRaster(50, 50);
    const bad: any[] = [
      { kind: 'stroke', points: [], width: 5, color: [0, 0, 0, 255] },
      { kind: 'stroke', points: [{ x: NaN, y: 1 }], width: NaN, color: [0, 0, 0, 255] },
      { kind: 'rect', x: -1000, y: -1000, w: 10, h: 10, rotation: 0, fill: [0, 0, 0, 255], stroke: null, strokeWidth: 0 },
      { kind: 'fill', x: 999, y: 999, color: [0, 0, 0, 255], tolerance: 0 },
      { kind: 'image', assetId: 'nope', x: 0, y: 0, w: 10, h: 10 },
      { kind: 'mystery' },
      null,
    ];
    for (const b of bad) expect(() => applyOp(img, b)).not.toThrow();
  });

  test('rendering is deterministic', () => {
    for (const g of buildGallery()) {
      const a = renderDocument(g.document, g.assets), b = renderDocument(g.document, g.assets);
      expect(sameBytes(a.data, b.data)).toBe(true);
    }
  });

  test('hidden layers are skipped and paper is never rendered', () => {
    const g = buildGallery().find((x) => x.id === 'square')!;
    const doc = structuredClone(g.document);
    expect(renderDocument(doc).data[3]).toBe(0); // corner pixel is transparent, not paper
    doc.layers[0].visible = false;
    expect(alphaSum(renderDocument(doc))).toBe(0);
  });
});
