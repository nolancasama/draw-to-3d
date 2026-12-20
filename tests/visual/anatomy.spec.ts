// Evidence capture of anatomical reconstruction for controller review (not a pixel-diff test):
// each animal from several angles, the per-part, joint and exploded views, and the 2D segmentation overlay.
import { test } from '@playwright/test';
import { lab, openLab } from '../e2e/lab';

const ITEMS = ['anatomy-outline-dog', 'anatomy-filled-cat', 'anatomy-front-cat', 'anatomy-decorated-dog', 'anatomy-oversized-head', 'anatomy-lined-cat', 'anatomy-lined-dog', 'qd-horse-1'];
const VIEWS = ['iso', 'front', 'left', 'top'] as const;

test('capture anatomy screenshots', async ({ page }) => {
  test.setTimeout(300_000);
  await openLab(page);
  const host = page.locator('#viewport-host');
  for (const id of ITEMS) {
    await lab.loadGallery(page, id);
    await lab.settle(page);
    await page.getByTestId('mode-texture').click();
    for (const v of VIEWS) {
      await page.getByTestId(`view-${v}`).click();
      await page.waitForTimeout(350);
      await host.screenshot({ path: `test-results/evidence/anatomy-${id}-${v}.png` });
    }
    await page.getByTestId('view-iso').click();
    for (const m of ['parts', 'volumes', 'joints', 'exploded'] as const) {
      await page.getByTestId(`mode-${m}`).click();
      await page.waitForTimeout(350);
      await host.screenshot({ path: `test-results/evidence/anatomy-${id}-${m}.png` });
    }
    await page.getByTestId('mode-texture').click();
    await page.evaluate(() => { const l = (window as any).__lab; l.state.overlays.anatomy = true; l.state.emit('overlays'); });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `test-results/evidence/anatomy-${id}-overlay.png` });
    await page.evaluate(() => { const l = (window as any).__lab; l.state.overlays.anatomy = false; l.state.overlays.volumes = true; l.state.emit('overlays'); });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `test-results/evidence/anatomy-${id}-hidden-contours.png` });
    await page.evaluate(() => { const l = (window as any).__lab; l.state.overlays.volumes = false; l.state.emit('overlays'); });
    // One frame of each pose (the preview animates; a frame shows the joints staying attached).
    for (const p of ['head', 'tail', 'legs', 'ears'] as const) {
      await page.getByTestId(`pose-${p}`).click();
      await page.waitForTimeout(400);
      await host.screenshot({ path: `test-results/evidence/anatomy-${id}-pose-${p}.png` });
    }
    await page.getByTestId('pose-rest').click();
  }
});
