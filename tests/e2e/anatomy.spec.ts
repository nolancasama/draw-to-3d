import { expect, test } from '@playwright/test';
import { expectNoErrors, lab, openLab } from './lab';

test('an outlined dog is built as body parts with a rig, and every anatomy view renders', async ({ page }) => {
  const errors = await openLab(page);
  await lab.loadGallery(page, 'anatomy-outline-dog');
  const settled = await lab.settle(page);
  expect(settled.codes).toContain('ANATOMY_BUILT');
  await expect(page.getByTestId('anatomy-status')).toHaveText(/^built/);
  const a = await page.evaluate(() => {
    const r = (window as any).__lab.state.result;
    return { parts: r.anatomy?.parts.map((p: any) => p.id), readiness: r.reconstruction.animationReadiness, meshes: r.parts.length,
      inferred: r.anatomy?.parts.filter((p: any) => p.source === 'inferred').length, skinned: r.parts.filter((p: any) => p.skin).length };
  });
  expect(a.parts).toEqual(expect.arrayContaining(['torso', 'head', 'tail']));
  expect(a.readiness).toBe('rig');
  // One continuous skinned body, plus a mesh per hidden leg.
  expect(a.skinned).toBe(1);
  expect(a.meshes).toBe(1 + a.inferred);
  for (const m of ['parts', 'joints', 'exploded', 'texture']) await page.getByTestId(`mode-${m}`).click();
  await page.evaluate(() => { const l = (window as any).__lab; l.state.overlays.anatomy = true; l.state.emit('overlays'); });
  await page.waitForTimeout(200);
  await expectNoErrors(errors);
});

test('a dog drawn as one blob falls back to one rounded body and says why', async ({ page }) => {
  const errors = await openLab(page);
  await lab.loadGallery(page, 'anatomy-outline-dog');
  const status = await page.evaluate(async () => {
    const l = (window as any).__lab;
    l.state.doc.layers[0].ops = [{ id: 'blob', kind: 'ellipse', cx: 300, cy: 300, rx: 200, ry: 150, rotation: 0, fill: [150, 110, 70, 255], stroke: null, strokeWidth: 0 }];
    l.state.emit('doc');
    const s = await l.settle();
    return { codes: s.codes, parts: s.parts };
  });
  expect(status.codes).toContain('ANATOMY_FALLBACK');
  expect(status.parts).toBe(1);
  await expect(page.getByTestId('anatomy-status')).toHaveText(/not used/);
  await expectNoErrors(errors);
});
