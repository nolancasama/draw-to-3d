// Calibrates the auto-reconstruction confidence threshold on real, held-out Quick, Draw! drawings.
//
//   npx vite-node tools/calibrate-recognition.ts <cacheDir> [perLabel=120] [--fixtures]
//
// The model was trained on the first ~3.5 MB of each category file; this reads a byte range far past
// that (held out). Data is cached in <cacheDir> (keep it outside the repository). With --fixtures it
// writes a few drawings per category to src/engine/gallery/quickdraw-fixtures.json for the gallery.
import fs from 'node:fs';
import path from 'node:path';
import { createRegistry, scoreCategories } from '../src/engine/reconstruct';
import { SketchRecognizer, type Stroke } from '../src/recognition';

const [cacheDir, perArg, flag] = process.argv.slice(2);
if (!cacheDir) { console.error('usage: calibrate-recognition.ts <cacheDir> [perLabel] [--fixtures]'); process.exit(1); }
const PER = Number(perArg) || 120;
const OFFSET = 12_000_000;
const RANGE = 1_200_000;
fs.mkdirSync(cacheDir, { recursive: true });

const buf = fs.readFileSync(path.resolve('public/models/sketch-model.bin'));
const rec = SketchRecognizer.fromBytes(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const reg = createRegistry();
const labels = [...reg.labels.keys()].filter((l) => rec.labels.includes(l)).sort();
const missing = [...reg.labels.keys()].filter((l) => !rec.labels.includes(l));
if (missing.length) console.log('registry labels the model does not know:', missing.join(', '));

interface Drawing { word: string; recognized: boolean; drawing: [number[], number[]][] }

async function load(label: string): Promise<Drawing[]> {
  const file = path.join(cacheDir, `${label}.ndjson`);
  if (!fs.existsSync(file)) {
    const url = `https://storage.googleapis.com/quickdraw_dataset/full/simplified/${encodeURIComponent(label)}.ndjson`;
    let text = '';
    for (const off of [OFFSET, OFFSET / 3]) {
      const res = await fetch(url, { headers: { Range: `bytes=${off}-${off + RANGE}` } });
      if (res.ok) { text = await res.text(); break; }
    }
    if (!text) throw new Error(`could not download ${label}`);
    const lines = text.split('\n').slice(1, -1); // first and last lines are cut by the range
    fs.writeFileSync(file, lines.join('\n'));
  }
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Drawing);
}

const toStrokes = (d: Drawing): Stroke[] => d.drawing.map(([xs, ys]) => xs.map((x, i) => [x, ys[i]] as [number, number]));

interface Row { truth: string; top: string | null; p: number; recognized: boolean }
const rows: Row[] = [];
const fixtures: Record<string, [number[], number[]][][]> = {};
for (const label of labels) {
  const truth = reg.labels.get(label)!;
  const ds = (await load(label)).slice(0, PER);
  for (const d of ds) {
    // Quick, Draw! drawings are in a 0–255 box; scale to a 600 px page like the lab's.
    const r = rec.recognize(toStrokes(d).map((s) => s.map(([x, y]) => [60 + x * 1.9, 60 + y * 1.9] as [number, number])));
    const sc = scoreCategories(r, reg);
    rows.push({ truth, top: sc[0]?.category.id ?? null, p: sc[0]?.p ?? 0, recognized: d.recognized });
  }
  if (flag === '--fixtures') fixtures[label] = ds.filter((d) => d.recognized).slice(0, 3).map((d) => d.drawing);
  process.stdout.write('.');
}
console.log(`\n${rows.length} held-out drawings, ${labels.length} labels`);

const fam = (id: string | null) => (id ? reg.categories.get(id)!.family : null);
const table: string[] = ['threshold | auto-accepted | correct among accepted | wrong category (share of all) | wrong family (share of all)'];
for (const t of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8]) {
  const acc = rows.filter((r) => r.p >= t);
  const ok = acc.filter((r) => r.top === r.truth).length;
  const famWrong = acc.filter((r) => fam(r.top) !== fam(r.truth)).length;
  table.push(`${t.toFixed(2)} | ${((acc.length / rows.length) * 100).toFixed(1)}% | ${((ok / Math.max(1, acc.length)) * 100).toFixed(1)}% | ${(((acc.length - ok) / rows.length) * 100).toFixed(1)}% | ${((famWrong / rows.length) * 100).toFixed(1)}%`);
}
const top1 = rows.filter((r) => r.top === r.truth).length / rows.length;
console.log(table.join('\n'));
console.log(`top-1 category accuracy (no threshold): ${(top1 * 100).toFixed(1)}%`);
const recOnly = rows.filter((r) => r.recognized);
console.log(`drawings the Quick, Draw! game itself recognised: ${recOnly.length}; top-1 ${(recOnly.filter((r) => r.top === r.truth).length / recOnly.length * 100).toFixed(1)}%`);
if (flag === '--fixtures') {
  fs.writeFileSync(path.resolve('src/engine/gallery/quickdraw-fixtures.json'), JSON.stringify(fixtures));
  console.log('wrote src/engine/gallery/quickdraw-fixtures.json');
}
