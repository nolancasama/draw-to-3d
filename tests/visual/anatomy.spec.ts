// Evidence capture of anatomical reconstruction for controller review (not a pixel-diff test):
// each animal from several angles, the per-part, joint and exploded views, and the 2D segmentation overlay.
import { expect, test, type Page } from '@playwright/test';
import { lab, openLab } from '../e2e/lab';

const VIEWS = ['iso', 'front', 'left', 'top'] as const;

// The camera and display mode change synchronously. Capture after the viewport's next render.
async function viewportFrame(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test('capture anatomy screenshots', async ({ page }) => {
  test.setTimeout(300_000);
  await openLab(page);
  const host = page.locator('#viewport-host');
  const ids: string[] = await page.evaluate(() => (window as any).__lab.galleryIds());
  for (const id of ids.filter((id) => id.startsWith('anatomy-') || id === 'qd-horse-1')) {
    await lab.loadGallery(page, id);
    await expect(page.getByTestId('anatomy-depth-order'), `HARNESS_PRECONDITION_FAILED: ${id} depth order`).toHaveText(/\S/);
    const iou = page.getByTestId('anatomy-silhouette-iou');
    await expect(iou, `HARNESS_PRECONDITION_FAILED: ${id} silhouette comparison`).toHaveText(/\d/);
    await page.getByTestId('mode-texture').click();
    for (const v of VIEWS) {
      await page.getByTestId(`view-${v}`).click();
      await viewportFrame(page);
      await host.screenshot({ path: `test-results/evidence/anatomy-${id}-${v}.png` });
    }
    await page.getByTestId('view-iso').click();
    for (const m of ['parts', 'volumes', 'joints', 'exploded'] as const) {
      await page.getByTestId(`mode-${m}`).click();
      await viewportFrame(page);
      await host.screenshot({ path: `test-results/evidence/anatomy-${id}-${m}.png` });
    }
    await page.getByTestId('mode-texture').click();
    await page.getByTestId('tab-debug').click();
    for (const [overlay, tag] of [['anatomy', 'overlay'], ['volumes', 'hidden-contours'], ['depthOrder', 'depth'], ['silhouette', 'silhouette'], ['reference', 'reference']]) {
      const checkbox = page.getByTestId(`ov-${overlay}`);
      await checkbox.check();
      await viewportFrame(page);
      await page.screenshot({ path: `test-results/evidence/anatomy-${id}-${tag}.png` });
      await checkbox.uncheck();
    }
    // One frame of each pose (the preview animates; a frame shows the joints staying attached).
    for (const p of ['head', 'tail', 'legs', 'ears'] as const) {
      await page.getByTestId(`pose-${p}`).click();
      await page.waitForTimeout(400); // timed-mechanic: sample a posed frame of the continuous animation.
      await host.screenshot({ path: `test-results/evidence/anatomy-${id}-pose-${p}.png` });
    }
    await page.getByTestId('pose-rest').click();

    await page.getByRole('tab', { name: 'Settings' }).click();
    const inflation = page.getByTestId('setting-anatomy-poissonInflation');
    await expect(inflation, `HARNESS_PRECONDITION_FAILED: ${id} inflation slider`).toBeVisible();
    await inflation.press('End');
    await expect(inflation, `HARNESS_PRECONDITION_FAILED: ${id} full inflation selected`).toHaveValue('100');
    await lab.settle(page);
    await expect(iou, `HARNESS_PRECONDITION_FAILED: ${id} inflated anatomy`).toHaveText(/\d/);
    await page.getByTestId('mode-solid').click();
    for (const v of ['front', 'left', 'iso', 'back'] as const) {
      await page.getByTestId(`view-${v}`).click();
      await viewportFrame(page);
      await host.screenshot({ path: `test-results/evidence/anatomy-${id}-poisson-${v}.png` });
    }
  }
});

// Ink removal and head attachment across triangle budgets (DESIGN_DECISIONS "Resolution-independent ink
// removal and head attachment"): the same drawing at 5k/11k/30k/80k from front, side, rear and three-
// quarter, textured and solid, then the head control extremes and the attachment overlay.
const BUDGET_ITEMS = ['anatomy-lined-cat', 'anatomy-lined-dog', 'anatomy-front-cat', 'anatomy-overlap-dog', 'qd-horse-1'];
const BUDGETS = [5000, 11000, 30000, 80000];

test('capture triangle budget and head attachment evidence', async ({ page }) => {
  test.setTimeout(600_000);
  await openLab(page);
  const host = page.locator('#viewport-host');
  for (const id of BUDGET_ITEMS) {
    await lab.loadGallery(page, id);
    await lab.settle(page);
    for (const budget of BUDGETS) {
      await page.getByTestId('setting-maxTris').fill(String(budget));
      await lab.settle(page);
      for (const mode of ['texture', 'solid'] as const) {
        await page.getByTestId(`mode-${mode}`).click();
        for (const v of ['front', 'left', 'back', 'iso'] as const) {
          await page.getByTestId(`view-${v}`).click();
          await page.waitForTimeout(250);
          await host.screenshot({ path: `test-results/evidence/budget-${id}-${budget}-${mode}-${v}.png` });
        }
      }
    }
    await page.getByTestId('setting-maxTris').fill('11000');
    await lab.settle(page);
    await page.getByTestId('mode-solid').click();
    for (const [tag, values] of [['pressed', { headBlend: '0', headForward: '0' }], ['default', {}], ['max', { headBlend: '100', headForward: '100', headOverlap: '100' }]] as const) {
      await page.locator('[data-section=anatomy] .section-head button').click();
      for (const [k, v] of Object.entries(values)) await page.getByTestId(`setting-anatomy-${k}`).fill(v);
      await lab.settle(page);
      for (const v of ['left', 'iso', 'right'] as const) {
        await page.getByTestId(`view-${v}`).click();
        await page.waitForTimeout(250);
        await host.screenshot({ path: `test-results/evidence/head-${id}-${tag}-${v}.png` });
      }
    }
    await page.locator('[data-section=anatomy] .section-head button').click();
    await lab.settle(page);
    await page.getByTestId('pose-head').click();
    await page.waitForTimeout(450);
    await host.screenshot({ path: `test-results/evidence/head-${id}-pose-head.png` });
    await page.getByTestId('pose-rest').click();
    await page.getByTestId('mode-joints').click();
    await page.getByTestId('view-left').click();
    await page.waitForTimeout(250);
    await host.screenshot({ path: `test-results/evidence/head-${id}-joints.png` });
    await page.getByTestId('mode-texture').click();
    await page.evaluate(() => { const l = (window as any).__lab; Object.assign(l.state.overlays, { attachment: true, zones: true }); l.state.emit('overlays'); });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `test-results/evidence/head-${id}-attachment-overlay.png` });
    await page.evaluate(() => { const l = (window as any).__lab; Object.assign(l.state.overlays, { attachment: false, zones: false }); l.state.emit('overlays'); });
  }
});
