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

test('the Anatomy panel drives the rebuild: ear thickness, ink removal, reset, debug overlays', async ({ page }) => {
  const errors = await openLab(page);
  await lab.loadGallery(page, 'anatomy-lined-cat');
  await lab.settle(page);
  const defaults = { inkRemoval: '100 %', partOverlap: '25 %', jointBlend: '0 %', earInflation: '65 %', hiddenCompletion: '85 %', normalSmoothing: '15 %' };
  for (const [k, v] of Object.entries(defaults)) await expect(page.getByTestId(`value-anatomy-${k}`)).toHaveText(v);
  const probe = () => page.evaluate(() => {
    const r = (window as any).__lab.state.result;
    const ear = r.parts.find((p: any) => p.anatomyId === 'ear-near');
    let z0 = Infinity, z1 = -Infinity;
    for (let i = 2; i < ear.positions.length; i += 3) { z0 = Math.min(z0, ear.positions[i]); z1 = Math.max(z1, ear.positions[i]); }
    let sum = 0;
    for (let i = 0; i < r.texture.data.length; i += 97) sum += r.texture.data[i];
    return { earDepth: z1 - z0, triangles: r.diagnostics.stats.triangles, texture: sum, anatomy: r.reconstruction.anatomy };
  });
  const base = await probe();
  expect(base.anatomy).toBe('built');
  await page.getByTestId('setting-anatomy-earInflation').fill('0');
  await lab.settle(page);
  const thin = await probe();
  await page.getByTestId('setting-anatomy-earInflation').fill('100');
  await expect(page.getByTestId('value-anatomy-earInflation')).toHaveText('100 %');
  await lab.settle(page);
  const thick = await probe();
  expect(thick.earDepth).toBeGreaterThan(thin.earDepth * 1.8);
  expect(thick.earDepth).toBeGreaterThanOrEqual(base.earDepth);
  await page.getByTestId('setting-anatomy-inkRemoval').fill('0');
  await lab.settle(page);
  const inked = await probe();
  expect(inked.texture).not.toBe(thick.texture);
  expect(inked.triangles).toBe(thick.triangles);
  await page.locator('[data-section=anatomy] .section-head button').click();
  await expect(page.getByTestId('value-anatomy-earInflation')).toHaveText('65 %');
  await expect(page.getByTestId('value-anatomy-inkRemoval')).toHaveText('100 %');
  await lab.settle(page);
  expect((await probe()).earDepth).toBeCloseTo(base.earDepth, 6);
  const ink = await page.evaluate(() => {
    const l = (window as any).__lab;
    Object.assign(l.state.overlays, { inkClasses: true, zones: true, missing: true }); l.state.emit('overlays');
    const d = l.state.result.diagnostics.stages.anatomy;
    return { ink: d.ink?.data.length ?? 0, original: !!d.originalTexture };
  });
  expect(ink.ink).toBeGreaterThan(0);
  expect(ink.original).toBe(true);
  await page.evaluate(() => (window as any).__lab.viewport.setOriginalTexture(true));
  await page.waitForTimeout(100);
  await page.evaluate(() => (window as any).__lab.viewport.setOriginalTexture(false));
  await expectNoErrors(errors);
});

test('head attachment controls rebuild the head only; a small triangle budget keeps the parts and cleaned texture', async ({ page }) => {
  const errors = await openLab(page);
  await lab.loadGallery(page, 'anatomy-front-cat');
  await lab.settle(page);
  const probe = () => page.evaluate(() => {
    const r = (window as any).__lab.state.result;
    const head = r.parts.find((p: any) => p.anatomyId === 'head'), torso = r.parts.find((p: any) => p.anatomyId === 'torso');
    const mid = (p: any) => (p.properties.bounds.min[2] + p.properties.bounds.max[2]) / 2;
    let sum = 0;
    for (let i = 0; i < r.texture.data.length; i += 97) sum += r.texture.data[i];
    return { forward: mid(head) - mid(torso), headBack: head.properties.bounds.min[2], torsoFront: torso.properties.bounds.max[2],
      triangles: r.diagnostics.stats.triangles, texture: sum, anatomy: r.reconstruction.anatomy, attachments: r.diagnostics.stages?.anatomy?.attachments?.length ?? 0 };
  });
  for (const k of ['headBlend', 'headForward', 'headOverlap']) await expect(page.getByTestId(`setting-anatomy-${k}`)).toBeVisible();
  await expect(page.getByTestId('value-anatomy-headBlend')).toHaveText('10 %');
  await expect(page.getByTestId('value-anatomy-headForward')).toHaveText('25 %');
  await expect(page.getByTestId('value-anatomy-headOverlap')).toHaveText('50 %');
  const base = await probe();
  expect(base.anatomy).toBe('built');
  await page.getByTestId('setting-anatomy-headForward').fill('0');
  await lab.settle(page);
  const back = await probe();
  await page.getByTestId('setting-anatomy-headForward').fill('100');
  await lab.settle(page);
  const far = await probe();
  expect(far.forward).toBeGreaterThan(base.forward);
  expect(base.forward).toBeGreaterThan(back.forward);
  expect(far.headBack).toBeLessThan(far.torsoFront); // pressed in, never floating
  expect(far.texture).toBe(base.texture);
  // The overlay and the Joints view (displacement arrow) render without errors.
  await page.evaluate(() => { const l = (window as any).__lab; l.state.overlays.attachment = true; l.state.emit('overlays'); });
  await page.getByTestId('mode-joints').click();
  await page.waitForTimeout(150);
  await page.getByTestId('mode-texture').click();
  // A 5,000-triangle budget still builds the separate parts, with the same cleaned texture.
  await page.locator('[data-section=anatomy] .section-head button').click();
  await lab.settle(page);
  const reset = await probe();
  await page.getByTestId('setting-maxTris').fill('5000');
  await lab.settle(page);
  const small = await probe();
  expect(small.anatomy).toBe('built');
  expect(small.triangles).toBeLessThanOrEqual(5000);
  expect(small.texture).toBe(reset.texture);
  await expectNoErrors(errors);
});

test('a hand correction from the Corrections panel regenerates the reconstruction', async ({ page }) => {
  const errors = await openLab(page);
  await lab.loadGallery(page, 'anatomy-outline-dog');
  await lab.settle(page);
  const legs = () => page.evaluate(() => (window as any).__lab.state.result.anatomy.parts
    .filter((p: any) => p.role === 'leg').map((p: any) => `${p.id}:${p.side}:${p.source}`).sort());
  const before = await legs();
  // A point well inside the drawn front-near leg, read from the debug labels (document px).
  const point = await page.evaluate(() => {
    const st = (window as any).__lab.state.result.diagnostics.stages, { width, height, data } = st.anatomy.labels;
    const label = st.anatomy.regions.findIndex((r: any) => r.partId === 'leg-front-near') + 1;
    let sx = 0, sy = 0, n = 0;
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (data[i] === label && data[i - 1] === label && data[i + 1] === label && data[i - width] === label && data[i + width] === label) { sx += x; sy += y; n++; }
    }
    return { x: (sx / n + 0.5) * st.maskScale, y: (sy / n + 0.5) * st.maskScale };
  });
  await page.locator('.tabs [data-tab=debug]').click();
  await page.evaluate(() => { const l = (window as any).__lab; l.state.overlays.depthOrder = true; l.state.emit('overlays'); });
  const box = (await page.getByTestId('draw-overlay').boundingBox())!;
  const s = box.width / await page.evaluate(() => (window as any).__lab.state.doc.width);
  await page.mouse.click(box.x + point.x * s, box.y + point.y * s);
  await expect(page.getByTestId('correction-side')).toBeVisible();
  await page.getByTestId('correction-side').selectOption('far');
  await expect.poll(async () => { await lab.settle(page); return (await legs()).join(' '); }).not.toBe(before.join(' '));
  const after = await page.evaluate(() => {
    const r = (window as any).__lab.state.result;
    return { overrides: r.diagnostics.stages.anatomy.overrides, settings: (window as any).__lab.state.settings.anatomyOverrides,
      far: r.anatomy.parts.find((p: any) => p.id === 'leg-front-far' && p.source === 'drawn') };
  });
  expect(after.settings.parts).toHaveLength(1);
  expect(after.overrides[0]).toMatchObject({ kind: 'part', applied: true });
  expect(after.far).toBeTruthy();
  await page.getByTestId('correction-clear').click();
  await expect.poll(async () => { await lab.settle(page); return (await legs()).join(' '); }).toBe(before.join(' '));
  await expectNoErrors(errors);
});

test('the Reference anatomy overlay, viewpoint correction and guidance slider drive the reconstruction', async ({ page }) => {
  const errors = await openLab(page);
  await lab.loadGallery(page, 'anatomy-front-cat');
  await lab.settle(page);
  const state = () => page.evaluate(() => {
    const r = (window as any).__lab.state.result;
    return { hidden: r.anatomy.parts.filter((p: any) => p.source === 'inferred').map((p: any) => p.id).sort(),
      view: r.anatomy.reference?.view.yawDeg, source: r.anatomy.reference?.source, bones: r.diagnostics.stages.anatomy.reference?.bones.length ?? 0 };
  });
  const front = await state();
  expect(front.hidden).toEqual(['leg-back-left', 'leg-back-right']);
  expect(front.bones).toBeGreaterThan(8);
  await expect(page.getByTestId('reference-plan')).toHaveText('quadruped');
  await expect(page.getByTestId('reference-view')).toContainText('front');
  // The overlay draws on the drawing canvas.
  await page.locator('.tabs [data-tab=debug]').click();
  const blank = await page.getByTestId('draw-overlay').screenshot();
  await page.getByTestId('ov-reference').check();
  await page.waitForTimeout(150);
  expect((await page.getByTestId('draw-overlay').screenshot()).equals(blank)).toBe(false);
  // Guidance 0: no hidden hind legs; back to 100: they return.
  await page.locator('.tabs [data-tab=settings]').click();
  await page.getByTestId('setting-anatomy-referenceGuidance').fill('0');
  await expect.poll(async () => { await lab.settle(page); return (await state()).hidden.length; }).toBe(0);
  await page.getByTestId('setting-anatomy-referenceGuidance').fill('100');
  await expect.poll(async () => { await lab.settle(page); return (await state()).hidden.length; }).toBe(2);
  // A viewpoint correction regenerates the semantic reconstruction (reported as a hand setting).
  await page.locator('.tabs [data-tab=debug]').click();
  await page.getByTestId('correction-viewpoint').selectOption('45');
  await expect.poll(async () => { await lab.settle(page); return (await state()).source; }).toBe('override');
  expect((await state()).view).toBe(45);
  await expect(page.getByTestId('reference-view')).toContainText('set by hand');
  await page.getByTestId('correction-clear').click();
  await expect.poll(async () => { await lab.settle(page); return (await state()).source; }).toBe('fitted');
  await expectNoErrors(errors);
});
