// Evidence capture of the reconstruction families for controller review. Not a pixel-diff test.
import { test } from '@playwright/test';
import { lab, openLab } from '../e2e/lab';

const ITEMS = [
  'basketball', 'baseball', 'egg', 'watermelon', 'bottle-3d', 'vase', 'cup', 'mug-handle', 'bowl',
  'apple-stem', 'apple-leaf', 'apple-asymmetric', 'mushroom-parts', 'snowman-parts',
  'cloud', 'teddy', 'fish-3d', 'irregular-fruit', 'snake-curved', 'snake-coiled', 'worm',
  'qd-cup-1', 'qd-teddy-bear-1', 'qd-snake-1', 'qd-light-bulb-1',
];

test('capture reconstruction screenshots', async ({ page }) => {
  test.setTimeout(240_000);
  await openLab(page);
  const host = page.locator('#viewport-host');
  for (const id of ITEMS) {
    const ids: string[] = await page.evaluate(() => (window as any).__lab.galleryIds());
    if (!ids.includes(id)) continue;
    await lab.loadGallery(page, id);
    await page.getByTestId('view-iso').click();
    await page.waitForTimeout(600);
    await (id.startsWith('qd-') ? page : host).screenshot({ path: `test-results/evidence/recon-${id}.png` });
  }
  await lab.loadGallery(page, 'apple-asymmetric');
  for (const view of ['front', 'right', 'back', 'top']) {
    await page.getByTestId(`view-${view}`).click();
    await page.waitForTimeout(300);
    await host.screenshot({ path: `test-results/evidence/recon-apple-asymmetric-${view}.png` });
  }
  await lab.loadGallery(page, 'cup');
  await page.getByTestId('mode-collision').click();
  await page.waitForTimeout(500);
  await host.screenshot({ path: 'test-results/evidence/recon-cup-collision.png' });
  await page.getByTestId('mode-wireframe').click();
  await lab.loadGallery(page, 'cloud');
  await page.waitForTimeout(500);
  await host.screenshot({ path: 'test-results/evidence/recon-cloud-wire.png' });
  await page.getByTestId('mode-texture').click();
  await page.evaluate(() => (window as any).__lab.compareMethods());
  await page.waitForTimeout(700);
  await page.screenshot({ path: 'test-results/evidence/recon-compare.png' });
});
