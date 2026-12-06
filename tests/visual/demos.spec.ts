// Evidence capture for human/controller review. Not a pixel-diff test.
import { test } from '@playwright/test';
import { lab, openLab } from '../e2e/lab';

const DEMOS = ['square', 'star', 'ring', 'letter-b', 'disconnected', 'multicolor', 'irregular-wheel', 'empty', 'cat', 'fish', 'outline-only', 'noisy-import'];

test('capture demo screenshots', async ({ page }) => {
  test.setTimeout(180_000);
  await openLab(page);
  for (const id of DEMOS) {
    await lab.loadGallery(page, id);
    await page.getByTestId('view-iso').click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `test-results/evidence/${id}.png` });
  }
  // multicolour: front and back views; debug overlays on the letter B
  await lab.loadGallery(page, 'multicolor');
  for (const v of ['front', 'back', 'left']) {
    await page.getByTestId(`view-${v}`).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `test-results/evidence/multicolor-${v}.png` });
  }
  await lab.loadGallery(page, 'letter-b');
  await page.getByTestId('tab-debug').click();
  await page.getByTestId('ov-simplified').check();
  await page.getByTestId('mode-wireframe').click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test-results/evidence/letter-b-debug.png' });
});
