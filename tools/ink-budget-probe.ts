// Ink/budget probe: builds anatomy items at several triangle budgets and software-renders each result
// orthographically from several yaw angles, sampling the result texture through the mesh UVs. Prints the
// visible dark-ink fraction per budget and writes PNGs to .tmp/ink-probe/ for inspection.
//   npm run ink:probe [-- <id...> --shade]
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildGallery, quickdrawDocument } from '../src/engine/gallery';
import { reconstruct } from '../src/engine/reconstruct';
import { defaultSettings } from '../src/engine/settings';
import type { ConversionSettings, DrawingDocument } from '../src/engine/types';
import heldOut from '../tests/fixtures/quickdraw-animals.json';
import { png, render, SIZE } from './probe-render';

const BUDGETS = [5000, 11000, 30000, 80000];
const YAWS = [0, 35, 90];
const SHADE = process.argv.includes('--shade');
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const budgetArg = process.argv.find((a) => a.startsWith('--budgets='));
if (budgetArg) BUDGETS.splice(0, BUDGETS.length, ...budgetArg.slice(10).split(',').map(Number));
const anatomyArg = process.argv.find((a) => a.startsWith('--anatomy='));
const anatomy: Record<string, number> = anatomyArg ? Object.fromEntries(anatomyArg.slice(10).split(',').map((kv) => { const [k, v] = kv.split(':'); return [k, +v]; })) : {};
const tag = process.argv.find((a) => a.startsWith('--tag='))?.slice(6) ?? '';
const yawArg = process.argv.find((a) => a.startsWith('--yaws='));
if (yawArg) YAWS.splice(0, YAWS.length, ...yawArg.slice(7).split(',').map(Number));
const OUT = '.tmp/ink-probe';
mkdirSync(OUT, { recursive: true });

const items: { id: string; category: string; document: DrawingDocument; settings: ConversionSettings }[] = [];
for (const g of buildGallery()) {
  if (!g.id.startsWith('anatomy-')) continue;
  const s = defaultSettings(g.preset, 'medium');
  items.push({ id: g.id, category: g.category!, document: g.document, settings: g.configure ? g.configure(s) : s });
}
for (const [label, drawings] of Object.entries(heldOut as unknown as Record<string, [number[], number[]][][]>)) {
  drawings.forEach((d, n) => items.push({ id: `qdh-${label}-${n + 1}`, category: label, document: quickdrawDocument(d), settings: defaultSettings('assisted', 'medium') }));
}

const report: Record<string, unknown> = {};
for (const it of items.filter((x) => !only.length || only.includes(x.id))) {
  const row: Record<string, string> = {};
  const sheet = new Uint8Array(SIZE * YAWS.length * SIZE * BUDGETS.length * 3).fill(255);
  BUDGETS.forEach((budget, bi) => {
    const settings = { ...it.settings, limits: { ...it.settings.limits, maxTriangles: budget }, anatomy: { ...it.settings.anatomy!, ...anatomy } };
    const r = reconstruct({ drawing: it.document, settings, category: it.category });
    if (r.reconstruction?.anatomy !== 'built' || !r.texture) { row[budget] = `not built (${r.reconstruction?.anatomy})`; return; }
    const cells: string[] = [];
    YAWS.forEach((yaw, yi) => {
      const { rgb, dark } = render(r, yaw, SHADE);
      for (let y = 0; y < SIZE; y++) sheet.set(rgb.subarray(y * SIZE * 3, (y + 1) * SIZE * 3), ((bi * SIZE + y) * SIZE * YAWS.length + yi * SIZE) * 3);
      writeFileSync(`${OUT}/${it.id}-${budget}-y${yaw}${SHADE ? '-shade' : ''}.png`, png(SIZE, SIZE, rgb));
      cells.push(`y${yaw}:${(dark * 100).toFixed(2)}%`);
    });
    row[budget] = `${r.diagnostics.stats.triangles} tris  ${cells.join(' ')}`;
  });
  writeFileSync(`${OUT}/${it.id}-sheet${SHADE ? '-shade' : ''}${tag}.png`, png(SIZE * YAWS.length, SIZE * BUDGETS.length, sheet));
  report[it.id] = row;
}
console.log(JSON.stringify(report, null, 1));
