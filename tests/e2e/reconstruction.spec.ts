import { expect, test } from '@playwright/test';
import { expectNoErrors, lab, openLab } from './lab';

const recon = (page: import('@playwright/test').Page) => page.evaluate(() => (window as any).__lab.settle());

test.describe('Category-aware reconstruction', () => {
  test('default organic style preserves the drawing; standardized is still selectable', async ({ page }) => {
    await openLab(page);
    const r: any = await lab.loadGallery(page, 'apple-asymmetric');
    expect(r).toMatchObject({ ok: true, method: 'inflate', parts: 2, closed: true });
    expect(r.codes).toContain('DRAWING_FIDELITY');
    await page.getByTestId('view-front').click();
    await expect(page.locator('[data-proj=orthographic]')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('setting-reconstruction-style').selectOption('standardized');
    await expect.poll(async () => ((await recon(page)) as any).method).toBe('ellipsoid');
    await page.getByTestId('setting-reconstruction-style').selectOption('drawing');
    await expect.poll(async () => ((await recon(page)) as any).method).toBe('inflate');
  });
  test('apple stem is a separate solid and the lab labels multipart reconstruction', async ({ page }) => {
    const errors = await openLab(page);
    const r: any = await lab.loadGallery(page, 'apple-stem');
    expect(r).toMatchObject({ ok: true, parts: 2, closed: true });
    expect(r.codes).toContain('MULTIPART_RECONSTRUCTION');
    expect(r.reconstruction.animationReadiness).toBe('static');
    await expect(page.getByTestId('reconstruction')).toContainText('Multipart reconstruction');
    await page.getByTestId('view-iso').click();
    await page.getByTestId('mode-collision').click();
    expect(await page.evaluate(() => (window as any).__lab.viewport.helpers.children.length)).toBeGreaterThan(0);
    await expectNoErrors(errors);
  });
  test('basketball becomes a sphere with sphere collision', async ({ page }) => {
    const errors = await openLab(page);
    const r: any = await lab.loadGallery(page, 'basketball');
    expect(r).toMatchObject({ ok: true, closed: true, method: 'sphere', collision: ['sphere'] });
    expect(r.reconstruction.family).toBe('sphere');
    await expect(page.getByTestId('reconstruction')).toContainText(/Sphere/i);
    await page.getByTestId('mode-collision').click();
    expect(await page.evaluate(() => (window as any).__lab.viewport.helpers.children.length)).toBeGreaterThan(0);
    await expectNoErrors(errors);
  });

  test('cup is a hollow container with capacity; mug handle is disclosed', async ({ page }) => {
    await openLab(page);
    const cup: any = await lab.loadGallery(page, 'cup');
    expect(cup).toMatchObject({ ok: true, closed: true, method: 'lathe' });
    expect(cup.reconstruction.capabilities.hollow).toBe(true);
    expect(cup.reconstruction.capabilities.capacityM3).toBeGreaterThan(0);
    const mug: any = await lab.loadGallery(page, 'mug-handle');
    expect(mug.ok).toBe(true);
    expect(mug.codes).toContain('FEATURES_NOT_REVOLVED');
  });

  test('snake becomes a tube with a spine', async ({ page }) => {
    await openLab(page);
    const r: any = await lab.loadGallery(page, 'snake-curved');
    expect(r).toMatchObject({ ok: true, closed: true, method: 'tube', spines: 1 });
    expect(r.reconstruction.animationReadiness).toBe('spine');
  });

  test('picking a category changes the method; fallback is reported, not hidden', async ({ page }) => {
    await openLab(page);
    await lab.loadGallery(page, 'basketball');
    // A circle declared a snake cannot be a tube: the planner falls back and says so.
    const r: any = await page.evaluate(() => (window as any).__lab.pickCategory('snake'));
    expect(r.ok).toBe(true);
    expect(r.method).not.toBe('tube');
    expect(r.codes).toContain('METHOD_FALLBACK');
    expect(r.reconstruction.fallbacks.length).toBeGreaterThan(0);
    await page.getByTestId('category-select').selectOption('basketball');
    await expect.poll(async () => ((await recon(page)) as any).method).toBe('sphere');
  });

  test('recognition proposes categories from real Quick Draw drawings', async ({ page }) => {
    await openLab(page);
    await page.waitForFunction(() => (window as any).__lab.recognizerReady() === 'ready', null, { timeout: 15000 });
    await lab.loadGallery(page, 'qd-basketball-1');
    // Drop the given category so the classifier decides.
    const r: any = await page.evaluate(() => (window as any).__lab.pickCategory(null));
    expect(r.ok).toBe(true);
    const rec = await page.evaluate(() => (window as any).__lab.recognition());
    expect(rec.ranked.length).toBeGreaterThan(0);
    expect(['recognized', 'unrecognized']).toContain(r.reconstruction.source);
    if (r.reconstruction.source === 'unrecognized') expect(r.reconstruction.needsConfirmation).toBe(true);
    await expect(page.getByTestId('recognition')).toBeVisible();
  });

  test('manual mode and compare', async ({ page }) => {
    const errors = await openLab(page);
    await lab.loadGallery(page, 'cloud');
    const m: any = await page.evaluate(() => (window as any).__lab.setSelection('manual', 'bevel'));
    expect(m).toMatchObject({ ok: true, method: 'bevel', closed: true });
    const cmp: any[] = await page.evaluate(() => (window as any).__lab.compareMethods());
    expect(cmp.map((x) => x.method)).toEqual(expect.arrayContaining(['extrude', 'bevel', 'inflate']));
    expect(cmp.every((x) => x.ok)).toBe(true);
    expect(await page.evaluate(() => (window as any).__lab.viewport.comparing)).toBe(true);
    await expectNoErrors(errors);
  });
});
