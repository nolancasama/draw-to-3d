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
  // Independent volumes: one skinned mesh per anatomical part (drawn and hidden), plus any loose marks.
  expect(a.skinned).toBe(a.parts.length);
  expect(a.meshes).toBeGreaterThanOrEqual(a.parts.length);
  for (const m of ['parts', 'volumes', 'joints', 'exploded', 'texture']) await page.getByTestId(`mode-${m}`).click();
  await page.evaluate(() => { const l = (window as any).__lab; l.state.overlays.anatomy = true; l.state.overlays.volumes = true; l.state.emit('overlays'); });
  await page.waitForTimeout(200);
  const debug = await page.evaluate(() => {
    const st = (window as any).__lab.state.result.diagnostics.stages.anatomy;
    return { volumes: st.volumes?.length ?? 0, completed: (st.volumes ?? []).filter((v: any) => v.mode === 'completed').length, joints: st.joints?.length ?? 0 };
  });
  expect(debug.volumes).toBe(a.parts.length);
  expect(debug.joints).toBe(a.parts.length - 1);
  await expectNoErrors(errors);
});

test('the pose preview moves each joint and Rest restores the model', async ({ page }) => {
  const errors = await openLab(page);
  await lab.loadGallery(page, 'anatomy-filled-cat');
  await lab.settle(page);
  await expect(page.getByTestId('pose-controls')).toBeVisible();
  // Snapshot of the rest pose, then the sum of |vertex - rest| over the meshes of the posed role (or all).
  await page.evaluate(() => {
    const l = (window as any).__lab, snap: Record<string, Float32Array> = {};
    l.viewport.object.traverse((m: any) => { if (m.isMesh) snap[m.name] = m.geometry.getAttribute('position').array.slice(); });
    (window as any).__restSnap = snap;
  });
  const moved = (role: string | null) => page.evaluate((r) => {
    const l = (window as any).__lab, res = l.state.result, snap = (window as any).__restSnap;
    const ids = new Set(res.anatomy.parts.filter((p: any) => r === null || p.role === r).map((p: any) => p.meshPartId));
    let d = 0;
    l.viewport.object.traverse((m: any) => {
      if (!m.isMesh || !ids.has(m.name) || !snap[m.name]) return;
      const rest = snap[m.name], pos = m.geometry.getAttribute('position').array;
      for (let i = 0; i < pos.length; i++) d += Math.abs(pos[i] - rest[i]);
    });
    return d;
  }, role);
  for (const [pose, role] of [['head', 'head'], ['tail', 'tail'], ['legs', 'leg'], ['ears', 'ear']] as const) {
    await page.getByTestId(`pose-${pose}`).click();
    await page.waitForTimeout(450);
    expect(await moved(role), `${pose} pose moves the ${role}`).toBeGreaterThan(0);
  }
  await page.getByTestId('pose-play').click();
  await page.waitForTimeout(300);
  await page.getByTestId('pose-rest').click();
  await page.waitForTimeout(100);
  expect(await moved(null), 'Rest restores every mesh').toBeLessThan(1e-6);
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
