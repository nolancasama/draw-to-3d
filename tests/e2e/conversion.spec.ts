import { expect, test } from '@playwright/test';
import { dragOnCanvas, expectNoErrors, lab, openLab } from './lab';

test.describe('Phase 1 demonstrations', () => {
  test('1. square -> solid block', async ({ page }) => {
    const errors = await openLab(page);
    const r = await lab.loadGallery(page, 'square');
    expect(r.ok).toBe(true);
    expect(r.parts).toBe(1);
    expect(r.closed).toBe(true);
    expect(r.mass).toBeGreaterThan(0);
    await expect(page.getByTestId('status')).toHaveClass(/ok/);
    await expectNoErrors(errors);
  });

  test('2. concave star extrudes correctly', async ({ page }) => {
    await openLab(page);
    const r = await lab.loadGallery(page, 'star');
    expect(r).toMatchObject({ ok: true, parts: 1, holes: 0, closed: true });
  });

  test('3. ring keeps its hole', async ({ page }) => {
    await openLab(page);
    expect(await lab.loadGallery(page, 'ring')).toMatchObject({ ok: true, parts: 1, holes: 1, closed: true });
  });

  test('4. letter B keeps both holes', async ({ page }) => {
    await openLab(page);
    expect(await lab.loadGallery(page, 'letter-b')).toMatchObject({ ok: true, parts: 1, holes: 2, closed: true });
  });

  test('5. disconnected shapes stay separate parts', async ({ page }) => {
    await openLab(page);
    expect(await lab.loadGallery(page, 'disconnected')).toMatchObject({ ok: true, parts: 3, closed: true });
  });

  test('6. multicolour object keeps painted details (front texture)', async ({ page }) => {
    await openLab(page);
    const r = await lab.loadGallery(page, 'multicolor');
    expect(r.ok).toBe(true);
    // the texture handed to the renderer contains the painted colours
    const colours = await page.evaluate(() => {
      const t = (window as any).__lab.state.result.texture;
      const at = (x: number, y: number) => Array.from(t.data.slice((y * t.width + x) * 4, (y * t.width + x) * 4 + 3));
      return [at(200, 230), at(200, 370), at(150, 300)];
    });
    expect(colours).toEqual([[253, 203, 110], [9, 132, 227], [214, 48, 49]]);
  });

  test('7. irregular wheel stays irregular (faithful)', async ({ page }) => {
    await openLab(page);
    const r = await lab.loadGallery(page, 'irregular-wheel');
    expect(r).toMatchObject({ ok: true, parts: 1, holes: 5, closed: true });
    expect(r.repairs.every((k) => k === 'drop-degenerate-ring')).toBe(true);
    expect(r.dims![0]).not.toBeCloseTo(r.dims![1], 2); // wider than tall: not forced round
  });

  test('8. empty and invalid drawings fail gracefully and keep the drawing', async ({ page }) => {
    const errors = await openLab(page);
    const r = await lab.loadGallery(page, 'empty');
    expect(r.ok).toBe(false);
    expect(r.codes).toContain('EMPTY_DRAWING');
    await expect(page.getByTestId('viewport-message')).toBeVisible();
    await expect(page.getByTestId('viewport-message')).toContainText('not been changed');
    await expect(page.getByTestId('status')).toHaveText('Failed');
    // outline-only drawing converts but warns with a suggestion
    const o = await lab.loadGallery(page, 'outline-only');
    expect(o.ok).toBe(true);
    expect(o.codes).toContain('OUTLINE_ONLY');
    await page.getByTestId('tab-results').click();
    await expect(page.locator('[data-code=OUTLINE_ONLY]')).toContainText('Fill');
    await expectNoErrors(errors);
  });
});

test.describe('drawing and editing', () => {
  test('draw a rectangle with the mouse, then undo and redo', async ({ page }) => {
    const errors = await openLab(page);
    await page.getByTestId('tool-rect').click();
    await dragOnCanvas(page, [{ x: 200, y: 200 }, { x: 600, y: 500 }]);
    let r = await lab.settle(page);
    expect(r).toMatchObject({ ok: true, parts: 1, holes: 0, closed: true });
    // 400 x 300 px at 800 px = 1 m -> 0.5 m x 0.375 m
    expect(r.dims![0]).toBeCloseTo(0.5, 1);
    expect(r.dims![1]).toBeCloseTo(0.375, 1);

    await page.getByTestId('tool-brush').click();
    await dragOnCanvas(page, [{ x: 100, y: 650 }, { x: 300, y: 700 }, { x: 500, y: 650 }]);
    r = await lab.settle(page);
    expect(r.parts).toBe(2);

    await page.keyboard.press('Control+z');
    expect((await lab.settle(page)).parts).toBe(1);
    await page.keyboard.press('Control+y');
    expect((await lab.settle(page)).parts).toBe(2);
    await expectNoErrors(errors);
  });

  test('mirror symmetry duplicates strokes across the centre', async ({ page }) => {
    await openLab(page);
    await page.getByTestId('symmetry').check();
    await page.getByTestId('tool-ellipse').click();
    await dragOnCanvas(page, [{ x: 100, y: 300 }, { x: 250, y: 450 }]);
    const r = await lab.settle(page);
    expect(r.parts).toBe(2);
  });

  test('polygon tool closes with Enter; fill tool fills an outline', async ({ page }) => {
    await openLab(page);
    await page.getByTestId('tool-polygon').click();
    const box = (await page.getByTestId('draw-overlay').boundingBox())!;
    const s = box.width / 800;
    for (const [x, y] of [[200, 200], [600, 220], [500, 600], [250, 550]]) await page.mouse.click(box.x + x * s, box.y + y * s);
    await page.keyboard.press('Enter');
    expect(await lab.settle(page)).toMatchObject({ ok: true, parts: 1 });

    // outline ellipse then fill inside -> solid with no hole
    await page.getByTestId('tool-ellipse').click();
    await page.getByTestId('shape-filled').uncheck();
    await page.getByTestId('action-undo').click(); // remove the polygon
    await dragOnCanvas(page, [{ x: 200, y: 200 }, { x: 600, y: 600 }]);
    expect((await lab.settle(page)).holes).toBe(1);
    await page.getByTestId('tool-fill').click();
    await page.mouse.click(box.x + 400 * s, box.y + 400 * s);
    expect(await lab.settle(page)).toMatchObject({ ok: true, holes: 0 });
  });

  test('changing thickness updates the model depth', async ({ page }) => {
    await openLab(page);
    await lab.loadGallery(page, 'square');
    const slider = page.getByTestId('setting-depth');
    await slider.fill('0.3');
    const r = await lab.settle(page);
    expect(r.dims![2]).toBeCloseTo(0.3, 3);
  });

  test('faithful vs assisted on a gappy outline', async ({ page }) => {
    await openLab(page);
    const a = await lab.loadGallery(page, 'gappy-outline');
    expect(a).toMatchObject({ ok: true, parts: 1, holes: 1 });
    expect(a.repairs).toContain('close-gaps');
    await page.getByTestId('preset-faithful').click();
    const f = await lab.settle(page);
    expect(f.parts).toBe(2);
    expect(f.holes).toBe(0);
    await page.getByTestId('tab-results').click();
    await expect(page.getByTestId('no-repairs')).toBeVisible();
  });
});

test.describe('files, exports and robustness', () => {
  test('save and reopen a project reproduces the same mesh', async ({ page }) => {
    await openLab(page);
    const a = await lab.loadGallery(page, 'letter-b');
    const json = await page.evaluate(() => (window as any).__lab.saveProject());
    await page.evaluate(() => (window as any).__lab.loadGallery('square'));
    const ok = await page.evaluate((j) => (window as any).__lab.openProject(j), json);
    expect(ok).toBe(true);
    const b = await lab.settle(page);
    expect(b.triangles).toBe(a.triangles);
    expect(b.holes).toBe(2);
  });

  test('GLB and engine-data export', async ({ page }) => {
    await openLab(page);
    await lab.loadGallery(page, 'disconnected');
    const glbBytes = await page.evaluate(() => (window as any).__lab.exportGLB());
    expect(glbBytes).toBeGreaterThan(1000);
    const engineLen = await page.evaluate(() => (window as any).__lab.exportEngine());
    expect(engineLen).toBeGreaterThan(1000);
  });

  test('repeated conversions do not leak GPU resources', async ({ page }) => {
    await openLab(page);
    await lab.loadGallery(page, 'circle');
    const mem = () => page.evaluate(() => ({ ...(window as any).__lab.viewport.renderer.info.memory }));
    await page.waitForTimeout(300);
    const before = await mem();
    for (let i = 0; i < 12; i++) await lab.loadGallery(page, i % 2 ? 'letter-b' : 'circle');
    await page.waitForTimeout(300);
    const after = await mem();
    expect(after.geometries).toBeLessThanOrEqual(before.geometries + 2);
    expect(after.textures).toBeLessThanOrEqual(before.textures);
  });

  test('rapid requests: latest wins, no errors', async ({ page }) => {
    const errors = await openLab(page);
    await lab.loadGallery(page, 'cat');
    const result = await page.evaluate(async () => {
      const l = (window as any).__lab;
      const p: Promise<unknown>[] = [];
      for (let i = 0; i < 6; i++) { l.state.settings.method.depth = 0.05 + i * 0.05; p.push(l.convertNow()); }
      await Promise.all(p);
      return l.state.result.properties.dimensions[2];
    });
    expect(result).toBeCloseTo(0.3, 3);
    await expectNoErrors(errors);
  });

  test('the in-browser gallery run passes', async ({ page }) => {
    await openLab(page);
    const rows = await page.evaluate(() => (window as any).__lab.runGallery());
    const failed = rows.filter((r: any) => !r.pass).map((r: any) => r.id);
    expect(failed).toEqual([]);
    await page.getByTestId('tab-debug').click();
    await expect(page.getByTestId('gallery-results')).toContainText('passed');
  });

  test('view controls and display modes work without errors', async ({ page }) => {
    const errors = await openLab(page);
    await lab.loadGallery(page, 'fish');
    for (const v of ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso']) await page.getByTestId(`view-${v}`).click();
    for (const m of ['solid', 'wireframe', 'collision', 'texture']) await page.getByTestId(`mode-${m}`).click();
    await page.locator('[data-proj=orthographic]').click();
    await page.locator('[data-proj=perspective]').click();
    await page.getByTestId('tab-debug').click();
    await page.getByTestId('ov-simplified').check();
    await expect(page.getByTestId('timings')).toContainText('total');
    await expectNoErrors(errors);
  });
});
