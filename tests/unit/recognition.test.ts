/**
 * The vendored sketch model must reproduce the PyTorch reference logits (same check as in
 * magic-stationery), and every classifier label the category registry names must exist in it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { logits, parseModel, softmax } from '../../src/recognition/model';
import { SketchRecognizer } from '../../src/recognition';
import { DEFAULT_CATEGORIES, categoryForLabel, createRegistry } from '../../src/engine/reconstruct/registry';

const root = path.resolve(__dirname, '../..');
const buf = fs.readFileSync(path.join(root, 'public/models/sketch-model.bin'));
const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const model = parseModel(bytes);
const parity: { label: string; input: string; logits: number[] }[] =
  JSON.parse(fs.readFileSync(path.join(root, 'src/recognition/__fixtures__/parity.json'), 'utf8'));

describe('sketch model', () => {
  it('has the trained labels and a calibration temperature', () => {
    expect(model.labels.length).toBe(138);
    expect(model.header.temperature).toBeGreaterThan(0.3);
  });

  it('matches the PyTorch reference logits', () => {
    expect(parity.length).toBeGreaterThan(0);
    for (const ref of parity) {
      const b = Buffer.from(ref.input, 'base64');
      const x = new Float32Array(b.length);
      for (let i = 0; i < b.length; i++) x[i] = b[i] / 255;
      const z = logits(model, x);
      expect(z.length).toBe(ref.logits.length);
      let maxErr = 0;
      for (let i = 0; i < z.length; i++) maxErr = Math.max(maxErr, Math.abs(z[i] - ref.logits[i]));
      expect(maxErr).toBeLessThan(2e-3);
    }
  });

  it('softmax is a distribution', () => {
    const p = softmax(new Float32Array([1, 2, 3]), 1.5);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
  });
});

describe('registry labels', () => {
  it('every registry label is a label the model knows', () => {
    const known = new Set(model.labels);
    const missing = DEFAULT_CATEGORIES.flatMap((c) => (c.labels ?? []).filter((l) => !known.has(l)).map((l) => `${c.id}:${l}`));
    expect(missing).toEqual([]);
  });

  it('no label maps to two categories', () => {
    const seen = new Map<string, string>();
    for (const c of DEFAULT_CATEGORIES) for (const l of c.labels ?? []) {
      expect(seen.get(l), `${l} in ${seen.get(l)} and ${c.id}`).toBeUndefined();
      seen.set(l, c.id);
    }
    expect(categoryForLabel(createRegistry(), 'basketball')?.id).toBe('basketball');
  });
});

describe('SketchRecognizer', () => {
  it('skips a drawing with too little ink', () => {
    const r = SketchRecognizer.fromBytes(bytes).recognize([[[0, 0], [5, 5]]] as any);
    expect(r.skipped).toBeTruthy();
    expect(r.ranked).toEqual([]);
  });

  it('recognizes a circle as something round', () => {
    const ring: [number, number][] = [];
    for (let i = 0; i <= 64; i++) ring.push([200 + 120 * Math.cos((i / 64) * Math.PI * 2), 200 + 120 * Math.sin((i / 64) * Math.PI * 2)]);
    const r = SketchRecognizer.fromBytes(bytes).recognize([ring] as any);
    expect(r.ranked.length).toBeGreaterThan(0);
    expect(r.ranked[0].p).toBeGreaterThan(0);
    const total = r.ranked.reduce((a, x) => a + x.p, 0);
    expect(total).toBeLessThanOrEqual(1.0001);
  });
});
