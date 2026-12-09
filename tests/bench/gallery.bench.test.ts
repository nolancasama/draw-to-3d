// Timing report over the gallery. Asserts correctness only; timings are printed, never asserted.
// Run: npm run bench   (Node, single thread; not a browser or Chromebook figure)
import { expect, test } from 'vitest';
import { buildGallery, convert, defaultSettings, type ConversionSettings } from '../../src/engine';
import os from 'node:os';

test('gallery conversion timings', () => {
  const items = buildGallery();
  const rows: string[] = [];
  // warm-up so JIT compilation isn't counted
  for (const g of items.slice(0, 4)) convert({ drawing: g.document, assets: g.assets, settings: defaultSettings(g.preset) });
  const stages = new Map<string, number>();
  for (const quality of ['low', 'medium', 'high'] as const) {
    for (const g of items) {
      let s: ConversionSettings = defaultSettings(g.preset, quality);
      if (g.configure) s = g.configure(s);
      const runs: number[] = [];
      let r = convert({ drawing: g.document, assets: g.assets, settings: s });
      for (let i = 0; i < 3; i++) {
        r = convert({ drawing: g.document, assets: g.assets, settings: s });
        runs.push(r.diagnostics.totalMs);
      }
      expect(r.ok).toBe(g.expect.ok);
      runs.sort((a, b) => a - b);
      if (quality === 'medium') for (const t of r.diagnostics.timings) stages.set(t.stage, (stages.get(t.stage) ?? 0) + t.ms);
      rows.push(`${quality.padEnd(6)} ${g.id.padEnd(18)} ${runs[1].toFixed(1).padStart(7)} ms  tris ${String(r.diagnostics.stats.triangles).padStart(6)}  verts ${String(r.diagnostics.stats.vertices).padStart(6)}`);
    }
  }
  const cpu = os.cpus()[0]?.model ?? 'unknown CPU';
  console.log(`\nGallery timings (median of 3, Node ${process.version}, ${cpu})\n` + rows.join('\n'));
  console.log('\nMedium-quality time per stage, summed over the gallery:\n' +
    [...stages].map(([k, v]) => `  ${k.padEnd(12)} ${v.toFixed(1)} ms`).join('\n'));
});
