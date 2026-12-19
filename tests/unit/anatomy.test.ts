import { hostname } from 'node:os';
import { describe, expect, test } from 'vitest';
import { analyzeAnatomy, prepareAnatomyInput, type AnatomyInput } from '../../src/engine/anatomy/analyze';
import type { AnatomyLayout, LayoutPart } from '../../src/engine/anatomy/layout';
import { buildGallery } from '../../src/engine/gallery';
import { defaultSettings } from '../../src/engine/settings';
import type { AnatomyRole, AnatomyView, ConvertRequest, DrawingDocument } from '../../src/engine/types';
import { settingsFor } from './helpers';

const gallery = buildGallery();
const fixtures: { id: string; view: AnatomyView; roles: Partial<Record<AnatomyRole, number>> }[] = [
  { id: 'anatomy-outline-dog', view: 'side-right', roles: { torso: 1, head: 1, leg: 2, tail: 1, ear: 1, muzzle: 1 } },
  { id: 'anatomy-filled-cat', view: 'side-left', roles: { torso: 1, head: 1, leg: 2, tail: 1, ear: 2 } },
  { id: 'anatomy-overlap-dog', view: 'side-right', roles: { torso: 1, head: 1, leg: 2, tail: 1, ear: 1 } },
  { id: 'anatomy-front-cat', view: 'front', roles: { torso: 1, head: 1, leg: 2, ear: 2 } },
  { id: 'anatomy-two-leg-dog', view: 'side-left', roles: { torso: 1, head: 1, leg: 2, tail: 1, ear: 1, muzzle: 1 } },
  { id: 'anatomy-decorated-dog', view: 'side-right', roles: { torso: 1, head: 1, leg: 2, tail: 1, ear: 1, muzzle: 1 } },
  { id: 'anatomy-oversized-head', view: 'side-right', roles: { torso: 1, head: 1, leg: 2, tail: 1, ear: 1 } },
  { id: 'anatomy-messy-gap', view: 'side-right', roles: { torso: 1, head: 1, leg: 2, tail: 1, ear: 1, muzzle: 1 } },
];

function requestFor(id: string): ConvertRequest {
  const item = gallery.find(g => g.id === id);
  if (!item) throw new Error(`Missing anatomy fixture: ${id}`);
  return { drawing: item.document, assets: item.assets, settings: settingsFor(item) };
}

function prepared(id: string): AnatomyInput {
  const input = prepareAnatomyInput(requestFor(id));
  expect(input, `prepare ${id}`).not.toBeNull();
  return input!;
}

function layoutFor(id: string): AnatomyLayout {
  const layout = analyzeAnatomy(prepared(id));
  expect(layout, `analyze ${id}`).not.toBeNull();
  return layout!;
}

function distanceToCuts(part: LayoutPart): number {
  let nearest = Infinity;
  const [x, y] = part.pivot;
  for (const cut of part.cuts) for (let i = 2; i < cut.length; i += 2) {
    const ax = cut[i - 2], ay = cut[i - 1], dx = cut[i] - ax, dy = cut[i + 1] - ay;
    const length2 = dx * dx + dy * dy;
    const t = length2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2)) : 0;
    nearest = Math.min(nearest, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return nearest;
}

function inkInBox(layout: AnatomyLayout, box: readonly number[]): number {
  const { width, height, scale, data } = layout.boundaryInk;
  const [x, y, w, h] = box;
  let count = 0;
  for (let iy = Math.max(0, Math.floor(y / scale)); iy < Math.min(height, Math.ceil((y + h) / scale)); iy++) {
    for (let ix = Math.max(0, Math.floor(x / scale)); ix < Math.min(width, Math.ceil((x + w) / scale)); ix++) {
      count += data[iy * width + ix] ? 1 : 0;
    }
  }
  return count;
}

function verifyGeometry(layout: AnatomyLayout, input: AnatomyInput): void {
  const ids = new Set(layout.parts.map(p => p.id));
  expect(ids.size).toBe(layout.parts.length);
  expect(layout.confidence).toBeGreaterThanOrEqual(0);
  expect(layout.confidence).toBeLessThanOrEqual(1);
  for (const part of layout.parts) {
    expect(part.confidence).toBeGreaterThanOrEqual(0);
    expect(part.confidence).toBeLessThanOrEqual(1);
    expect(part.rings.length, `${part.id} outline`).toBeGreaterThan(0);
    for (const ring of part.rings) {
      expect(ring.length).toBeGreaterThanOrEqual(6);
      expect(ring.length % 2).toBe(0);
      expect(ring.every(Number.isFinite)).toBe(true);
    }
    expect(part.pivot.every(Number.isFinite)).toBe(true);
    expect(Math.hypot(...part.axis), `${part.id} unit axis`).toBeCloseTo(1, 8);
    if (part.role === 'torso') {
      expect(part.id).toBe('torso');
      expect(part.parent).toBeNull();
    } else {
      expect(ids.has(part.parent!), `${part.id} parent exists`).toBe(true);
      expect(part.parent).toBe(part.role === 'ear' || part.role === 'muzzle' ? 'head' : 'torso');
      expect(distanceToCuts(part), `${part.id} pivot lies on cut`).toBeLessThan(1e-7);
    }
    if (part.role === 'ear') {
      expect(part.id).toMatch(layout.view === 'front' ? /^ear-(left|right)$/ : /^ear-(near|far)$/);
    } else if (part.role === 'leg') {
      expect(part.id).toMatch(layout.view === 'front'
        ? /^leg-(front|back)-(left|right)$/ : /^leg-(front|back)-(near|far)$/);
    } else expect(part.id).toBe(part.role);
    if (part.role === 'leg' || part.role === 'tail') {
      expect(part.centerline, `${part.id} centerline`).not.toBeNull();
      expect(part.widths, `${part.id} widths`).not.toBeNull();
      expect(part.centerline!.length).toBeGreaterThanOrEqual(4);
      expect(part.centerline!.length % 2).toBe(0);
      expect(part.centerline!.every(Number.isFinite)).toBe(true);
      expect(part.centerline![0]).toBe(part.pivot[0]);
      expect(part.centerline![1]).toBe(part.pivot[1]);
      expect(part.widths!.length).toBe(part.centerline!.length / 2);
      expect(part.widths!.every(w => Number.isFinite(w) && w > 0)).toBe(true);
    }
  }

  const { labels, regions } = layout.debug;
  expect([labels.width, labels.height]).toEqual([input.mask.width, input.mask.height]);
  expect(labels.data.length).toBe(input.mask.data.length);
  const counts = new Uint32Array(regions.length);
  let invalid = 0;
  for (const label of labels.data) {
    if (label > regions.length) invalid++;
    else if (label) counts[label - 1]++;
  }
  expect(invalid).toBe(0);
  regions.forEach((region, i) => {
    expect(region.outline.length).toBeGreaterThanOrEqual(6);
    expect(region.outline.every(Number.isFinite)).toBe(true);
    expect(region.areaPx).toBe(counts[i] * input.maskScale ** 2);
    expect(['ink-enclosed', 'constriction', 'whole', 'remainder']).toContain(region.cue);
    if (region.partId !== null) expect(ids.has(region.partId)).toBe(true);
  });
  expect([layout.boundaryInk.width, layout.boundaryInk.height, layout.boundaryInk.scale])
    .toEqual([input.mask.width, input.mask.height, input.maskScale]);
  expect(layout.boundaryInk.data.length).toBe(input.mask.data.length);
  expect(layout.boundaryInk.data.every(v => v === 0 || v === 1)).toBe(true);
  expect(layout.debug.boundaryInkPx).toBe(layout.boundaryInk.data.reduce((n, v) => n + v, 0));
}

describe('quadruped anatomy', () => {
  for (const fixture of fixtures) {
    test(`${fixture.id}: drawn roles, view, geometry and determinism`, () => {
      const input = prepared(fixture.id);
      const layout = analyzeAnatomy(input);
      expect(layout).not.toBeNull();
      const roles: Partial<Record<AnatomyRole, number>> = {};
      for (const part of layout!.parts) roles[part.role] = (roles[part.role] ?? 0) + 1;
      expect(roles).toEqual(fixture.roles);
      expect(layout!.family).toBe('quadruped');
      expect(layout!.view).toBe(fixture.view);
      expect(layout!.hiddenLegsLikely).toBe(fixture.view !== 'front');
      verifyGeometry(layout!, input);
      expect(analyzeAnatomy(input)).toEqual(layout);
      expect(analyzeAnatomy(prepared(fixture.id))).toEqual(layout);
    });
  }

  test('head/body boundary ink excludes interior stripes, spots and facial marks', () => {
    const plain = layoutFor('anatomy-outline-dog');
    expect(inkInBox(plain, [415, 250, 10, 40])).toBeGreaterThan(5);
    const decorated = layoutFor('anatomy-decorated-dog');
    expect(inkInBox(decorated, [415, 250, 10, 40])).toBeGreaterThan(5);
    expect(decorated.debug.decorations.length).toBeGreaterThanOrEqual(4);
    for (const box of [[238, 244, 24, 80], [283, 240, 24, 87], [331, 264, 28, 22], [320, 326, 20, 18]]) {
      expect(inkInBox(decorated, box), `decoration ${box}`).toBe(0);
      expect(decorated.debug.decorations.some(({ box: b }) =>
        b[0] < box[0] + box[2] && b[0] + b[2] > box[0] && b[1] < box[1] + box[3] && b[1] + b[3] > box[1])).toBe(true);
    }
    expect(decorated.parts.map(p => [p.id, p.role])).toEqual(plain.parts.map(p => [p.id, p.role]));
  });

  test('preserves an oversized head and drawn stubby leg lengths', () => {
    const layout = layoutFor('anatomy-oversized-head');
    const head = layout.parts.find(p => p.id === 'head')!;
    const torso = layout.parts.find(p => p.id === 'torso')!;
    const bounds = (part: LayoutPart) => {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const ring of part.rings) for (let i = 0; i < ring.length; i += 2) {
        minX = Math.min(minX, ring[i]); maxX = Math.max(maxX, ring[i]);
        minY = Math.min(minY, ring[i + 1]); maxY = Math.max(maxY, ring[i + 1]);
      }
      return [minX, minY, maxX - minX, maxY - minY];
    };
    expect(bounds(head)[2] * bounds(head)[3]).toBeGreaterThan(bounds(torso)[2] * bounds(torso)[3]);
    for (const leg of layout.parts.filter(p => p.role === 'leg')) expect(bounds(leg)[3]).toBeLessThan(55);
  });

  const realDrawings = gallery.filter(g => g.group === 'quickdraw' && ['dog', 'cat', 'horse'].includes(g.category ?? ''));
  test('includes exactly two real Quick, Draw! fixtures per quadruped category', () => {
    expect(realDrawings).toHaveLength(6);
    for (const category of ['dog', 'cat', 'horse']) expect(realDrawings.filter(g => g.category === category)).toHaveLength(2);
  });
  for (const fixture of realDrawings) {
    test(`${fixture.id}: honest fallback or a torso, never throws`, () => {
      let layout: AnatomyLayout | null = null;
      expect(() => { layout = analyzeAnatomy(prepared(fixture.id)); }).not.toThrow();
      const result = layout as AnatomyLayout | null;
      if (result && result.confidence >= 0.5) expect(result.parts.some(p => p.role === 'torso')).toBe(true);
    });
  }

  test('records warmed analysis timings and real-drawing outcomes', () => {
    const measurements: Record<string, { ms: number; view: AnatomyView | null; confidence: number | null; parts: string[] }> = {};
    for (const id of [...fixtures.map(f => f.id), ...realDrawings.map(f => f.id)]) {
      const input = prepared(id);
      for (let warm = 0; warm < 2; warm++) analyzeAnatomy(input);
      const timings: number[] = [];
      let result: AnatomyLayout | null = null;
      for (let sample = 0; sample < 3; sample++) {
        const start = performance.now();
        result = analyzeAnatomy(input);
        timings.push(performance.now() - start);
      }
      timings.sort((a, b) => a - b);
      measurements[id] = { ms: Number(timings[1].toFixed(2)), view: result?.view ?? null,
        confidence: result?.confidence ?? null, parts: result?.parts.map(p => p.id) ?? [] };
    }
    console.info(`Anatomy warmed analysis-only medians on ${hostname()}: ${JSON.stringify(measurements)}`);
  });

  test('null, unsupported, empty and malformed inputs never throw', () => {
    expect(analyzeAnatomy(null)).toBeNull();
    const valid = prepared('anatomy-outline-dog');
    expect(analyzeAnatomy({ ...valid, family: 'bird' })).toBeNull();
    expect(() => analyzeAnatomy({ ...valid, mask: { ...valid.mask, data: new Uint8Array(0) } })).not.toThrow();
    expect(() => analyzeAnatomy({} as AnatomyInput)).not.toThrow();
    expect(prepareAnatomyInput({} as ConvertRequest)).toBeNull();
    const empty: DrawingDocument = { width: 64, height: 64, paper: [255, 255, 255, 255], assets: {}, layers: [] };
    expect(analyzeAnatomy(prepareAnatomyInput({ drawing: empty, settings: defaultSettings('assisted') }))).toBeNull();
  });

  test('a smooth continuous blob stays one low-confidence partial body', () => {
    const blob: DrawingDocument = {
      width: 600, height: 600, paper: [255, 255, 255, 255], assets: {},
      layers: [{ id: 'blob-layer', name: 'Blob', visible: true, opacity: 1, ops: [{ id: 'blob', kind: 'ellipse',
        cx: 300, cy: 300, rx: 160, ry: 110, rotation: 0, fill: [90, 100, 110, 255], stroke: null, strokeWidth: 0 }] }],
    };
    const layout = analyzeAnatomy(prepareAnatomyInput({ drawing: blob, settings: defaultSettings('assisted') }));
    expect(layout).not.toBeNull();
    expect(layout!.parts.map(p => [p.id, p.role, p.parent])).toEqual([['body', 'body', null]]);
    expect(layout!.status).toBe('partial');
    expect(layout!.view).toBe('unknown');
    expect(layout!.confidence).toBeLessThan(0.5);
    expect(layout!.hiddenLegsLikely).toBe(false);
    expect(layout!.notes.length).toBeGreaterThan(0);
    expect(layout!.boundaryInk.data.some(Boolean)).toBe(false);
  });
});
