// Anatomy build probe: runs reconstruct() on the animal gallery items and the held-out real drawings and
// prints, per item: ok, anatomy status or fallback reason, parts (closed or not), triangles, engine ms.
// Same esbuild-free runner as anatomy-probe.   npm run anatomy:build-probe [-- <id...>]
import { hostname } from 'node:os';
import { buildGallery, quickdrawDocument } from '../src/engine/gallery';
import { reconstruct } from '../src/engine/reconstruct';
import { defaultSettings } from '../src/engine/settings';
import type { ConversionSettings, DrawingDocument } from '../src/engine/types';
import heldOut from '../tests/fixtures/quickdraw-animals.json';

const QUADRUPEDS = new Set(['dog', 'cat', 'horse']);
const only = process.argv.slice(2);
const items: { id: string; category: string; document: DrawingDocument; settings: ConversionSettings }[] = [];
for (const g of buildGallery()) {
  if (!(g.id.startsWith('anatomy-') || (g.category && QUADRUPEDS.has(g.category)))) continue;
  const s = defaultSettings(g.preset, 'medium');
  items.push({ id: g.id, category: g.category!, document: g.document, settings: g.configure ? g.configure(s) : s });
}
for (const [label, drawings] of Object.entries(heldOut as unknown as Record<string, [number[], number[]][][]>)) {
  drawings.forEach((d, n) => items.push({ id: `qdh-${label}-${n + 1}`, category: label, document: quickdrawDocument(d), settings: defaultSettings('assisted', 'medium') }));
}
const out: Record<string, unknown> = {};
let built = 0, n = 0, openParts = 0;
const times: number[] = [];
for (const it of items.filter((x) => !only.length || only.includes(x.id))) {
  n++;
  const t = performance.now();
  const r = reconstruct({ drawing: it.document, settings: it.settings, category: it.category });
  const ms = performance.now() - t;
  times.push(ms);
  const status = r.reconstruction?.anatomy;
  if (status === 'built') built++;
  const open = r.parts.filter((p) => !p.validation.closed).map((p) => p.anatomyId ?? p.id);
  openParts += open.length;
  out[it.id] = {
    ok: r.ok, anatomy: status, ms: +ms.toFixed(0), triangles: r.diagnostics.stats.triangles,
    parts: r.anatomy?.parts.map((p) => `${p.id}${p.source === 'inferred' ? '*' : ''}`),
    open: open.length ? open : undefined,
    reason: r.diagnostics.messages.find((m) => m.code === 'ANATOMY_FALLBACK')?.message,
    errors: r.diagnostics.messages.filter((m) => m.severity !== 'info').map((m) => m.code),
  };
}
times.sort((a, b) => a - b);
console.log(JSON.stringify({ machine: hostname(), built: `${built}/${n}`, openParts, medianMs: +times[times.length >> 1].toFixed(0), maxMs: +times[times.length - 1].toFixed(0), items: out }, null, 1));
