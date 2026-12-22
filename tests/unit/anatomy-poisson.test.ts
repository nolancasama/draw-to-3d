import { expect, test } from 'vitest';
import { solvePoisson } from '../../src/engine/anatomy/poisson';
import { compareSilhouette, projectPartSilhouette } from '../../src/engine/anatomy/validate';
import { squaredDistance } from '../../src/engine/pipeline/mask';
import { reconstruct, settingsFor as reconstructionSettings } from '../../src/engine/reconstruct';
import { DEFAULT_ANATOMY_CONTROLS } from '../../src/engine/settings';
import { item, settingsFor } from './helpers';

const bytes = (array: ArrayBufferView) => Buffer.from(array.buffer, array.byteOffset, array.byteLength);

function run(id: string, inflation?: number, debug = true) {
  const g = item(id), defaults = settingsFor(g);
  const { poissonInflation: _poisson, ...oldControls } = DEFAULT_ANATOMY_CONTROLS;
  const settings = { ...defaults, anatomy: inflation === undefined ? oldControls : { ...oldControls, poissonInflation: inflation } };
  return { result: reconstruct({ drawing: g.document, assets: g.assets, category: g.category, settings, debug }), settings, g };
}

test('CG converges to the analytic disc profile within two percent', () => {
  const radius = 64, width = 2 * radius + 3, centre = (width - 1) / 2;
  const radiusAt = (i: number) => Math.hypot(i % width - centre, Math.floor(i / width) - centre);
  const mask = Uint8Array.from({ length: width * width }, (_, i) => Number(radiusAt(i) < radius));
  const dist = Float32Array.from(squaredDistance(mask.map((v) => 1 - v), width, width), Math.sqrt);
  const f = solvePoisson(mask, width, width, dist, new Float32Array(mask.length).fill(radius));
  const peak = radius ** 2 / 4;
  let maxError = 0, residual2 = 0, count = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) {
    maxError = Math.max(maxError, Math.abs(f[i] - (radius ** 2 - radiusAt(i) ** 2) / 4) / peak);
    residual2 += (4 * f[i] - f[i - 1] - f[i + 1] - f[i - width] - f[i + width] - 1) ** 2;
    count++;
  }
  expect(maxError).toBeLessThan(0.02);
  expect(Math.sqrt(residual2 / count)).toBeLessThan(0.0011);
  expect(Math.abs(2 * Math.sqrt(f[centre * width + centre]) - radius) / radius).toBeLessThan(0.02);
});

test('a buried cut has zero flux, while a wholly buried island keeps its warm start', () => {
  const width = 12, height = 103, mask = new Uint8Array(width * height), open = new Uint8Array(mask.length);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x <= 8; x++) mask[y * width + x] = 1;
    open[y * width + 9] = 1;
  }
  const middle = Math.floor(height / 2) * width, island = middle + 10;
  mask[island] = open[island - width] = open[island + width] = open[island + 1] = 1;
  const dist = new Float32Array(mask.length).fill(1);
  const f = solvePoisson(mask, width, height, dist, dist, open);
  // On a long strip with x=0 fixed and a reflecting edge past x=8, f(x) = x(17-x)/2.
  expect(f[middle + 8]).toBeCloseTo(36, 1);
  expect(f[island]).toBe(0.25);
});

test('explicit zero matches the previous settings byte for byte', () => {
  const omitted = run('anatomy-lined-cat').result;
  const zero = run('anatomy-lined-cat', 0).result;
  expect(omitted.reconstruction?.anatomy).toBe('built');
  expect(zero.parts.map((p) => p.id)).toEqual(omitted.parts.map((p) => p.id));
  for (const [i, a] of omitted.parts.entries()) {
    const b = zero.parts[i];
    for (const key of ['positions', 'indices', 'normals', 'uvs'] as const) expect(bytes(a[key]).equals(bytes(b[key]))).toBe(true);
    expect(bytes(a.skin!.joints).equals(bytes(b.skin!.joints))).toBe(true);
    expect(bytes(a.skin!.weights).equals(bytes(b.skin!.weights))).toBe(true);
  }
  expect(zero.anatomy).toEqual(omitted.anatomy);
  expect(bytes(zero.texture!.data).equals(bytes(omitted.texture!.data))).toBe(true);
});

test.each(['anatomy-lined-cat', 'anatomy-lined-dog'])('full Poisson retains valid geometry, budget, texture and IoU on %s', (id) => {
  const base = run(id, 0).result;
  const { result, settings } = run(id, 1);
  expect(base.reconstruction?.anatomy).toBe('built');
  expect(result.reconstruction?.anatomy).toBe('built');
  expect(result.parts.every((p) => p.validation.closed && p.validation.manifold && p.validation.outwardOriented)).toBe(true);
  expect(result.diagnostics.stats.triangles).toBeLessThanOrEqual(settings.limits.maxTriangles);
  expect(result.diagnostics.stats.triangles).toBe(base.diagnostics.stats.triangles);
  expect(bytes(result.texture!.data).equals(bytes(base.texture!.data))).toBe(true);
  const debug = result.diagnostics.stages!.anatomy!, reference = base.diagnostics.stages!.anatomy!;
  expect(bytes(debug.ink!.data).equals(bytes(reference.ink!.data))).toBe(true);
  expect(debug.silhouette!.iou).toBeGreaterThanOrEqual(reference.silhouette!.iou - 0.02);
  expect(bytes(result.parts[0].positions).equals(bytes(base.parts[0].positions))).toBe(false);
});

test('the drawing-plane check distinguishes a faithful build from one shifted out of frame', () => {
  const { result, settings, g } = run('anatomy-lined-cat', 0);
  const { anatomy: debug, maskScale } = result.diagnostics.stages!;
  const root = result.anatomy!.parts[0], anchor = debug!.anchors!.find((a) => a.partId === root.id)!;
  const mpp = reconstructionSettings(settings, 'inflate', g.category!).metersPerPixel;
  const projection = {
    originX: (anchor.pivot[0] - root.pivot[0] / mpp) / maskScale,
    originY: (anchor.pivot[1] + root.pivot[1] / mpp) / maskScale,
    pixelsPerMeter: 1 / (mpp * maskScale),
  };
  const { labels, silhouette } = debug!;
  expect(silhouette!.iou).toBeGreaterThan(0.9);
  const good = compareSilhouette(projectPartSilhouette(result.parts, labels, projection), labels);
  expect(good.iou).toBeCloseTo(silhouette!.iou, 3);
  const shifted = result.parts.map((p) => ({ ...p, positions: p.positions.map((v, i) => i % 3 === 0 ? v + 0.25 : v) }));
  const bad = compareSilhouette(projectPartSilhouette(shifted, labels, projection), labels);
  expect(bad.iou).toBeLessThan(0.7);
  expect(bad.data.filter((v) => v === 1)).toHaveLength(bad.missingPx);
  expect(bad.data.filter((v) => v === 2)).toHaveLength(bad.extraPx);
  expect(bad.missingPx).toBeGreaterThan(good.missingPx);
  expect(bad.extraPx).toBeGreaterThan(good.extraPx);
  expect(run('anatomy-lined-cat', 0, false).result.diagnostics.stages?.anatomy?.silhouette).toBeUndefined();
});
