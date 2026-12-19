import { describe, expect, test } from 'vitest';
import { defaultSettings, reconstruct, toEngineData, type ConversionResult, type RasterImage } from '../../src/engine';
import { renderDocument } from '../../src/engine/raster/rasterize';
import { codes, item, sameBytes } from './helpers';

const run = (id: string, debug = false) => {
  const g = item(id);
  return reconstruct({ drawing: g.document, category: g.category, settings: defaultSettings('assisted'), debug });
};
function sampleUV(r: ConversionResult, part: number): number[][] {
  const im = r.texture!, uv = r.parts[part].uvs, out: number[][] = [];
  for (let i = 0; i < uv.length; i += 2) {
    const x = Math.min(im.width - 1, Math.floor(uv[i] * im.width));
    const y = Math.min(im.height - 1, Math.floor(uv[i + 1] * im.height));
    out.push(Array.from(im.data.subarray((y * im.width + x) * 4, (y * im.width + x) * 4 + 3)));
  }
  return out;
}
const brown = (p: number[]) => p[0] < 195 && p[0] > p[1] * 1.17 && p[1] > p[2] * 1.12;

describe('semantic multipart reconstruction', () => {
  test('apple stem is actual centred depth geometry, not a brown stripe in the body texture', () => {
    const r = run('apple-stem');
    expect(codes(r)).toContain('MULTIPART_RECONSTRUCTION');
    expect(r.parts).toHaveLength(2);
    const [body, stem] = r.parts.map(p => p.properties.bounds);
    expect(stem.min[1]).toBeLessThan(body.max[1]);
    // The drawn stem can enter a depression or overlap the body near its top.
    expect(stem.min[1]).toBeGreaterThan(body.max[1] - (body.max[1] - body.min[1]) * 0.1);
    expect(stem.max[1]).toBeGreaterThan(body.max[1]);
    expect(stem.max[2] - stem.min[2]).toBeGreaterThan(0.01);
    expect(stem.min[2] + stem.max[2]).toBeCloseTo(0, 5);
    expect(Math.abs((stem.max[0] + stem.min[0] - body.max[0] - body.min[0]) / 2)).toBeLessThan((body.max[0] - body.min[0]) * 0.1);
    expect(sampleUV(r, 0).filter(brown).length).toBe(0);
    expect(sampleUV(r, 1).filter(brown).length / sampleUV(r, 1).length).toBeGreaterThan(0.95);
    expect(r.collision!.every(c => r.parts.some(p => p.id === c.partId))).toBe(true);
    expect(r.reconstruction!.animationReadiness).toBe('static');
    expect(r.properties!.volume.available).toBe(false);
    expect(r.parts.every(p => p.properties.volume.available)).toBe(true);
  });

  test('stem and leaf stay separate, deterministic, and serializable; debug contours use source coordinates', () => {
    const a = run('apple-leaf', true), b = run('apple-leaf', true);
    expect(a.parts).toHaveLength(3);
    expect(a.reconstruction!.inferred.join(' ')).toContain('part-2: leaf');
    expect(a.diagnostics.stages!.simplifiedContours.map(c => c.componentIndex)).toEqual(expect.arrayContaining([0, 1, 2]));
    for (const c of a.diagnostics.stages!.simplifiedContours) for (let i = 0; i < c.points.length; i++) expect(c.points[i]).toBeCloseTo(b.diagnostics.stages!.simplifiedContours.find(x => x.componentIndex === c.componentIndex)!.points[i], 5);
    expect(sameBytes(a.texture!.data, b.texture!.data)).toBe(true);
    for (let i = 0; i < a.parts.length; i++) {
      expect(sameBytes(a.parts[i].positions, b.parts[i].positions)).toBe(true);
      expect(sameBytes(a.parts[i].uvs, b.parts[i].uvs)).toBe(true);
    }
    expect(toEngineData(a).parts).toHaveLength(3);
  });

  test('a coloured mark inside the apple remains paint, and a stemless apple has no fabricated stem', () => {
    const g = item('apple-stem');
    g.document.layers[0].ops.pop();
    g.document.layers[0].ops.push({ id: 'paint', kind: 'ellipse', cx: 300, cy: 250, rx: 12, ry: 22, rotation: 0, fill: [140, 90, 50, 255], stroke: null, strokeWidth: 0 });
    const r = reconstruct({ drawing: g.document, category: 'apple', settings: defaultSettings('assisted') });
    expect(r.ok).toBe(true); expect(r.parts).toHaveLength(1);
    expect(codes(r)).toContain('MULTIPART_FALLBACK');
    expect(sampleUV(r, 0).some(brown)).toBe(true);
  });

  test('same segmentation works on a flattened raster and respects the background key', () => {
    const doc = item('apple-stem').document, image: RasterImage = renderDocument(doc);
    for (let i = 0; i < image.data.length; i += 4) if (!image.data[i + 3]) image.data.set([255, 255, 255, 255], i);
    const settings = defaultSettings('assisted');
    settings.extraction.backgroundKey = { color: [255, 255, 255, 255], tolerance: 8, connectedToBorderOnly: true };
    expect(reconstruct({ drawing: image, settings, category: 'apple' }).parts).toHaveLength(2);
  });

  test('manual and faithful modes do not invoke semantic reconstruction', () => {
    const drawing = item('apple-stem').document;
    const manual = reconstruct({ drawing, selection: 'manual', category: 'apple', settings: defaultSettings('assisted') });
    const faithful = reconstruct({ drawing, category: 'apple', settings: defaultSettings('faithful') });
    expect(codes(manual)).not.toContain('MULTIPART_RECONSTRUCTION');
    expect(codes(faithful)).not.toContain('MULTIPART_RECONSTRUCTION');
    const low = reconstruct({ drawing, recognition: { ranked: [{ label: 'apple', p: 0.2 }], classifier: 'test' }, settings: defaultSettings('assisted') });
    expect(low.reconstruction!.needsConfirmation).toBe(true);
    expect(codes(low)).not.toContain('MULTIPART_RECONSTRUCTION');
  });

  test('a limited triangle budget never returns a partial multipart assembly', () => {
    const settings = defaultSettings('assisted'); settings.limits.maxTriangles = 100;
    const r = reconstruct({ drawing: item('apple-leaf').document, category: 'apple', settings });
    expect(r.diagnostics.stats.triangles).toBeLessThanOrEqual(100);
    expect(codes(r)).not.toContain('MULTIPART_RECONSTRUCTION');
  });

  test('mushroom has a narrow stalk below the broad cap; snowman has three stacked closed solids', () => {
    const m = run('mushroom-parts'), snow = run('snowman-parts');
    expect(m.parts).toHaveLength(2);
    expect(m.parts[0].properties.dimensions[0]).toBeGreaterThan(m.parts[1].properties.dimensions[0] * 2);
    expect(m.parts[0].properties.bounds.min[1]).toBeGreaterThan(m.parts[1].properties.bounds.min[1]);
    expect(snow.parts).toHaveLength(3);
    expect(snow.parts.map(p => p.properties.bounds.min[1])).toEqual([...snow.parts].map(p => p.properties.bounds.min[1]).sort((a, b) => b - a));
    expect(snow.parts.every(p => p.validation.closed && p.validation.manifold && p.validation.outwardOriented)).toBe(true);
  });
});

/** Orthographic front rasterization at the drawing's scale (no rescaling to hide loss).
 * Compare foreground occupancy; triangles are rasterized in the original source plane. */
function frontIoU(r: ConversionResult, im: RasterImage, mpp: number): number {
  let left = im.width, right = 0, bottom = 0;
  for (let y = 0; y < im.height; y++) for (let x = 0; x < im.width; x++) if (im.data[(y * im.width + x) * 4 + 3] >= 128) {
    left = Math.min(left, x); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  const center = (left + right + 1) / 2;
  const mask = new Uint8Array(im.width * im.height);
  const cross = (ax: number, ay: number, bx: number, by: number, x: number, y: number) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  for (const p of r.parts) {
    const x = (i: number) => p.positions[i * 3] / mpp + center;
    const y = (i: number) => bottom + 1 - p.positions[i * 3 + 1] / mpp;
    const g = p.groups.find(g => g.group === 'front')!;
    for (let k = g.start; k < g.start + g.count; k += 3) {
      const a = p.indices[k], b = p.indices[k + 1], c = p.indices[k + 2];
      const ax = x(a), ay = y(a), bx = x(b), by = y(b), cx = x(c), cy = y(c);
      const sign = Math.sign(cross(ax, ay, bx, by, cx, cy));
      if (!sign) continue;
      for (let py = Math.max(0, Math.floor(Math.min(ay, by, cy))); py <= Math.min(im.height - 1, Math.ceil(Math.max(ay, by, cy))); py++)
        for (let px = Math.max(0, Math.floor(Math.min(ax, bx, cx))); px <= Math.min(im.width - 1, Math.ceil(Math.max(ax, bx, cx))); px++) {
          if (sign * cross(ax, ay, bx, by, px + 0.5, py + 0.5) >= 0 &&
              sign * cross(bx, by, cx, cy, px + 0.5, py + 0.5) >= 0 &&
              sign * cross(cx, cy, ax, ay, px + 0.5, py + 0.5) >= 0) mask[py * im.width + px] = 1;
        }
    }
  }
  let both = 0, either = 0;
  for (let i = 0; i < mask.length; i++) {
    const a = im.data[i * 4 + 3] >= 128, b = !!mask[i];
    if (a && b) both++;
    if (a || b) either++;
  }
  return both / either;
}

describe('drawing-preserving reconstruction', () => {
  test('asymmetric apple keeps its outline, off-centre stem, depth and painted highlight', () => {
    const g = item('apple-asymmetric'), settings = defaultSettings('assisted');
    const req = { drawing: g.document, category: 'apple', settings } as const;
    const r = reconstruct(req), fitted = reconstruct({ ...req, style: 'standardized' });
    expect(r.ok && fitted.ok).toBe(true);
    expect(r.reconstruction!.usedMethod).toBe('inflate');
    expect(fitted.reconstruction!.usedMethod).toBe('ellipsoid');
    const input = renderDocument(g.document);
    const faithfulIoU = frontIoU(r, input, settings.metersPerPixel), fittedIoU = frontIoU(fitted, input, settings.metersPerPixel);
    expect(faithfulIoU).toBeGreaterThan(0.94);
    expect(faithfulIoU - fittedIoU).toBeGreaterThan(0.06);
    const [body, stem] = r.parts.map(p => p.properties.bounds);
    expect((stem.max[0] + stem.min[0] - body.max[0] - body.min[0]) / 2).toBeGreaterThan(0.025);
    expect(stem.min[2] + stem.max[2]).toBeCloseTo(0, 5);
    expect(body.max[2] - body.min[2]).toBeGreaterThan((body.max[0] - body.min[0]) * 0.65);
    expect(r.parts.every(p => p.validation.closed && p.validation.manifold && p.validation.outwardOriented)).toBe(true);
    const colors = sampleUV(r, 0), p = r.parts[0], back = p.groups.find(g => g.group === 'back')!;
    const front = p.groups.find(g => g.group === 'front')!;
    const vertices = (g: typeof back) => [...new Set(p.indices.slice(g.start, g.start + g.count))];
    expect(vertices(front).some(i => colors[i].every(v => v > 220))).toBe(true);
    // Dark outline ink must not stretch into a belt around the curved rim.
    const frontVertices = vertices(front);
    expect(frontVertices.filter(i => Math.max(...colors[i]) < 70).length / frontVertices.length).toBeLessThan(0.02);
    const backside = vertices(back).map(i => colors[i].join(','));
    expect(new Set(backside).size).toBe(1);
    expect(backside[0].split(',').map(Number)[0]).toBeGreaterThan(160);
  });
  test('fish and leaves are thinner than fruit while balls and cups retain their methods', () => {
    const fish = run('fish-3d'), apple = run('apple-leaf');
    const d = (r: ConversionResult, i: number) => r.parts[i].properties.dimensions;
    expect(d(fish, 0)[2] / d(fish, 0)[1]).toBeLessThan(d(apple, 0)[2] / d(apple, 0)[1]);
    expect(d(apple, 2)[2]).toBeLessThan(d(apple, 1)[2]);
    expect(run('basketball').method).toBe('sphere');
    expect(run('cup').reconstruction!.capabilities.hollow).toBe(true);
  });
});
