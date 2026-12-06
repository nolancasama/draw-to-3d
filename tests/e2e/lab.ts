import { expect, type Page } from '@playwright/test';

export interface Summary {
  ok: boolean; parts: number; holes: number; triangles: number; codes: string[]; ms: number;
  timings: { stage: string; ms: number }[]; repairs: string[]; closed: boolean; dims: number[] | null; mass: number | null;
}

/** Opens the lab and collects console errors. */
export async function openLab(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await page.waitForFunction(() => !!(window as any).__lab);
  return errors;
}

export const lab = {
  loadGallery: (page: Page, id: string) => page.evaluate((i) => (window as any).__lab.loadGallery(i), id) as Promise<Summary>,
  settle: (page: Page) => page.evaluate(() => (window as any).__lab.settle()) as Promise<Summary>,
  summary: (page: Page) => page.evaluate(() => (window as any).__lab.settle()) as Promise<Summary>,
};

/** Drags on the drawing canvas between document coordinates. */
export async function dragOnCanvas(page: Page, points: { x: number; y: number }[]): Promise<void> {
  const box = (await page.getByTestId('draw-overlay').boundingBox())!;
  const docW = await page.evaluate(() => (window as any).__lab.state.doc.width);
  const s = box.width / docW;
  const at = (p: { x: number; y: number }) => [box.x + p.x * s, box.y + p.y * s] as const;
  await page.mouse.move(...at(points[0]));
  await page.mouse.down();
  for (const p of points.slice(1)) await page.mouse.move(...at(p), { steps: 6 });
  await page.mouse.up();
}

export async function expectNoErrors(errors: string[]): Promise<void> {
  expect(errors.filter((e) => !/favicon/i.test(e))).toEqual([]);
}
