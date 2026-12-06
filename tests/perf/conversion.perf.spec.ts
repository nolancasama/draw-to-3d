// Measures in-browser (worker) conversion time and viewport FPS. Reports; asserts only sanity.
import { expect, test } from '@playwright/test';
import { lab, openLab } from '../e2e/lab';
import { readFileSync } from 'node:fs';

test('conversion timings and viewport FPS', async ({ page }) => {
  test.setTimeout(240_000);
  await openLab(page);
  const ids: string[] = await page.evaluate(() => (window as any).__lab.galleryIds());
  const rows: string[] = [];
  for (const id of ids) {
    await lab.loadGallery(page, id); // warm
    const times: number[] = [];
    let tris = 0;
    for (let i = 0; i < 3; i++) {
      const t0 = await page.evaluate(() => performance.now());
      const r = await lab.settle(page);
      const t1 = await page.evaluate(() => performance.now());
      times.push(t1 - t0);
      tris = r.triangles;
    }
    times.sort((a, b) => a - b);
    rows.push(`${id.padEnd(18)} round-trip ${times[1].toFixed(0).padStart(4)} ms  tris ${tris}`);
  }
  await lab.loadGallery(page, 'irregular-wheel');
  await page.waitForTimeout(2500);
  const fps = await page.evaluate(() => (window as any).__lab.viewport.stats.fps);
  let renderer = 'unknown';
  try { renderer = readFileSync('.tmp/renderer.txt', 'utf8').trim(); } catch { /* setup didn't run */ }
  console.log(`\n[perf] renderer: ${renderer}\n[perf] viewport FPS (irregular wheel, 1366x768): ${fps}\n` + rows.map((r) => `[perf] ${r}`).join('\n'));
  expect(fps).toBeGreaterThan(0);
});
