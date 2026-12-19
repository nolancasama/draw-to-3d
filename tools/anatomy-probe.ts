// Anatomy probe: runs the 2D anatomy analysis on every animal gallery item and on the held-out real
// Quick, Draw! animals in tests/fixtures/quickdraw-animals.json, and prints a JSON summary (view,
// confidence, parts, notes, warmed median time). Compiled by tsc to CommonJS and run by plain Node, so
// it works where vitest/esbuild cannot start (sandboxed workers).
//   npm run anatomy:probe            all items, full detail
//   npm run anatomy:probe -- <id...> only these ids (gallery ids or held-out ids like qdh-dog-3)
import { hostname } from 'node:os';
import { analyzeAnatomyDetailed, prepareAnatomyInput } from '../src/engine/anatomy/analyze';
import { buildGallery, quickdrawDocument } from '../src/engine/gallery';
import { defaultSettings } from '../src/engine/settings';
import type { ConversionSettings, DrawingDocument } from '../src/engine/types';
import heldOut from '../tests/fixtures/quickdraw-animals.json';
import truth from '../tests/fixtures/quickdraw-animals-labels.json';

const QUADRUPEDS = new Set(['dog', 'cat', 'horse', 'cow', 'pig', 'sheep', 'lion', 'tiger', 'bear', 'rabbit', 'mouse', 'giraffe', 'zebra']);
const only = process.argv.slice(2);

interface ProbeItem { id: string; set: 'synthetic' | 'gallery-qd' | 'held-out'; document: DrawingDocument; settings: ConversionSettings }
const items: ProbeItem[] = [];
for (const g of buildGallery()) {
  if (!(g.id.startsWith('anatomy-') || (g.category && QUADRUPEDS.has(g.category)))) continue;
  const s = defaultSettings(g.preset, 'medium');
  items.push({ id: g.id, set: g.id.startsWith('anatomy-') ? 'synthetic' : 'gallery-qd', document: g.document, settings: g.configure ? g.configure(s) : s });
}
for (const [label, drawings] of Object.entries(heldOut as unknown as Record<string, [number[], number[]][][]>)) {
  drawings.forEach((d, n) => items.push({ id: `qdh-${label}-${n + 1}`, set: 'held-out', document: quickdrawDocument(d), settings: defaultSettings('assisted', 'medium') }));
}

const out: Record<string, unknown> = {};
const summary: Record<string, { n: number; nullLayouts: number; aboveThreshold: number; withHeadAnd2Legs: number; medianMs: number[] }> = {};
for (const it of items.filter((x) => !only.length || only.includes(x.id))) {
  const sum = (summary[it.set] ??= { n: 0, nullLayouts: 0, aboveThreshold: 0, withHeadAnd2Legs: 0, medianMs: [] });
  sum.n++;
  const input = prepareAnatomyInput({ drawing: it.document, settings: it.settings });
  if (!input) { out[it.id] = { input: null }; sum.nullLayouts++; continue; }
  let res = analyzeAnatomyDetailed(input);
  const times: number[] = [];
  for (let i = 0; i < 5; i++) { const t = performance.now(); res = analyzeAnatomyDetailed(input); times.push(performance.now() - t); }
  times.sort((a, b) => a - b);
  sum.medianMs.push(times[2]);
  const layout = res.layout;
  if (!layout) { out[it.id] = { ms: +times[2].toFixed(1), layout: null, reason: res.reason }; sum.nullLayouts++; continue; }
  if (layout.confidence >= 0.5) sum.aboveThreshold++;
  if (layout.parts.some((p) => p.role === 'head') && layout.parts.filter((p) => p.role === 'leg').length >= 2) sum.withHeadAnd2Legs++;
  out[it.id] = {
    ms: +times[2].toFixed(1), view: layout.view, status: layout.status, confidence: +layout.confidence.toFixed(2),
    parts: layout.parts.map((p) => `${p.id}:${p.cue}:${p.confidence.toFixed(2)}`), hiddenLegsLikely: layout.hiddenLegsLikely,
    decorations: layout.debug.decorations.length, boundaryInkPx: layout.debug.boundaryInkPx, notes: layout.notes,
  };
}
const sets = Object.fromEntries(Object.entries(summary).map(([k, v]) => {
  const ms = v.medianMs.sort((a, b) => a - b);
  return [k, { n: v.n, nullLayouts: v.nullLayouts, confidenceAtLeast0_5: v.aboveThreshold, headAndTwoLegs: v.withHeadAnd2Legs,
    medianMs: ms.length ? +ms[ms.length >> 1].toFixed(1) : null, maxMs: ms.length ? +ms[ms.length - 1].toFixed(1) : null }];
}));
// Score held-out drawings against the hand labels: a body should build (confidence >= 0.5 with a head
// and two legs); a face must not get legs (null, confidence < 0.5, or no legs).
type Row = { confidence?: number; parts?: string[] } | undefined;
const accepted = (r: Row) => !!r?.parts && (r.confidence ?? 0) >= 0.5;
const built = (id: string) => { const r = out[id] as Row; return accepted(r) && r!.parts!.some((p) => p.startsWith('head:')) && r!.parts!.filter((p) => p.startsWith('leg-')).length >= 2; };
const legsInvented = (id: string) => { const r = out[id] as Row; return accepted(r) && r!.parts!.some((p) => p.startsWith('leg-')); };
const body = truth.body.filter((id) => id in out), face = truth.face.filter((id) => id in out);
const score = { bodyBuilt: `${body.filter(built).length}/${body.length}`, bodyMissed: body.filter((id) => !built(id)), faceWithLegs: face.filter(legsInvented) };
console.log(JSON.stringify({ machine: hostname(), score, summary: sets, items: out }, null, 1));
