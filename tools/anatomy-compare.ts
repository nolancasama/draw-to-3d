// Compare the two anatomy profiles with production reconstruction and an isolated volume measurement.
// npm run anatomy:compare [-- <fixture ids...>]
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, hostname, machine } from 'node:os';
import { analyzeAnatomyDetailed, prepareAnatomyInput } from '../src/engine/anatomy/analyze';
import type { AnatomyLayout, LayoutPart } from '../src/engine/anatomy/layout';
import { compareSilhouette, projectPartSilhouette } from '../src/engine/anatomy/validate';
import { buildPartVolume, type PartVolume } from '../src/engine/anatomy/volumes';
import { buildGallery, quickdrawDocument } from '../src/engine/gallery';
import { EdgeIndex } from '../src/engine/methods/shared';
import { createRegistry, reconstruct } from '../src/engine/reconstruct';
import { anatomyControls, defaultSettings } from '../src/engine/settings';
import type { AnatomyRole, ConversionResult, ConversionSettings, DrawingDocument, MeshPart } from '../src/engine/types';
import heldOut from '../tests/fixtures/quickdraw-animals.json';
import { fitRender, png, render, SIZE } from './probe-render';

const OUT = '.tmp/anatomy-compare';
const ROLES = ['head', 'torso', 'leg', 'tail', 'ear', 'muzzle', 'neck'] as const;
const ANGLES = [0, 90, 45, 180];
const AMOUNTS = [0, 1] as const;
const SAMPLES = 3;
const CIRCLE_RIM_RATIO = Math.sqrt(0.19);
type Amount = typeof AMOUNTS[number];

interface Fixture {
  id: string;
  set: 'anatomy-gallery' | 'other-gallery' | 'held-out';
  category: string;
  drawing: DrawingDocument;
  settings: ConversionSettings;
}

function fixtures(): Fixture[] {
  const registry = createRegistry();
  const items: Fixture[] = [];
  for (const g of buildGallery()) {
    if (!g.category || registry.categories.get(g.category)?.anatomy !== 'quadruped') continue;
    const base = defaultSettings(g.preset, 'medium');
    items.push({ id: g.id, set: g.id.startsWith('anatomy-') ? 'anatomy-gallery' : 'other-gallery', category: g.category,
      drawing: g.document, settings: g.configure ? g.configure(base) : base });
  }
  for (const [category, drawings] of Object.entries(heldOut as unknown as Record<string, [number[], number[]][][]>)) {
    drawings.forEach((strokes, n) => items.push({ id: `qdh-${category}-${n + 1}`, set: 'held-out', category,
      drawing: quickdrawDocument(strokes), settings: defaultSettings('assisted', 'medium') }));
  }
  return items;
}

const built = (r: ConversionResult) => r.reconstruction?.anatomy === 'built';
const mean = (values: number[]) => values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}
const max = (values: number[]) => values.length ? Math.max(...values) : null;

function medianBuilds(item: Fixture) {
  const build = (amount: Amount) => reconstruct({ category: item.category, drawing: item.drawing, debug: true,
    settings: { ...item.settings, anatomy: { ...anatomyControls(item.settings), poissonInflation: amount } } });
  const results = [build(0), build(1)];
  const samples: number[][] = [[], []];
  if (results.some(built)) {
    // Both options have already populated the shared analysis and texture stages. Alternating
    // the option invalidates the geometry cache for every timed run.
    for (let i = 0; i < SAMPLES; i++) for (const amount of AMOUNTS) {
      const t = performance.now();
      results[amount] = build(amount);
      samples[amount].push(performance.now() - t);
    }
  }
  return { results, samples };
}

function rimRatio(volume: PartVolume): { ratio: number | null; samples: number } {
  const { crop, rings } = volume;
  // Of the deepest drawn analysis cells, use the one nearest the drawn centroid as the centre.
  let n = 0, sx = 0, sy = 0;
  for (let i = 0; i < crop.drawn.length; i++) if (crop.drawn[i]) {
    n++; sx += i % crop.width; sy += Math.floor(i / crop.width);
  }
  let center = 0, deepest = -1, tie = Infinity;
  for (let i = 0; i < crop.drawn.length; i++) if (crop.drawn[i]) {
    const d = crop.dist[i];
    const fromCentroid = (i % crop.width - sx / n) ** 2 + (Math.floor(i / crop.width) - sy / n) ** 2;
    if (d > deepest || (d === deepest && fromCentroid < tie)) {
      center = i; deepest = d; tie = fromCentroid;
    }
  }
  const x = (crop.x + center % crop.width + 0.5) * crop.scale;
  const y = (crop.y + Math.floor(center / crop.width) + 0.5) * crop.scale;
  const edges = new EdgeIndex(rings);
  const inradius = edges.distance(x, y);
  const centerHeight = volume.heightAt(x, y, inradius);
  if (centerHeight <= 0 || inradius <= 0) return { ratio: null, samples: 0 };

  // Walk outward on 32 rays until the exact distance to the traced outline crosses 10% of
  // the centre's inradius. Interpolate that level by bisection. Hidden completion samples
  // land outside the drawn region and do not measure the visible rim.
  const ratios: number[] = [];
  const target = 0.1 * inradius;
  const reach = Math.hypot(crop.width, crop.height) * crop.scale;
  for (let i = 0; i < 32; i++) {
    const theta = i * 2 * Math.PI / 32;
    const dx = Math.cos(theta), dy = Math.sin(theta);
    const distance = (r: number) => edges.distance(x + r * dx, y + r * dy);
    let lo = 0, hi = inradius - target, d = distance(hi);
    while (d > target && hi < reach) {
      lo = hi;
      hi += Math.max(d - target, target * 0.25);
      d = distance(hi);
    }
    if (d > target) continue;
    for (let k = 0; k < 12; k++) {
      const mid = (lo + hi) / 2;
      if (distance(mid) > target) lo = mid;
      else hi = mid;
    }
    const px = x + dx * lo, py = y + dy * lo;
    if (volume.isDrawnAt(px, py)) ratios.push(volume.heightAt(px, py, target) / centerHeight);
  }
  return { ratio: mean(ratios), samples: ratios.length };
}

function measureVolume(volume: PartVolume) {
  const c = volume.crop;
  let sum = 0, n = 0, maxHalfDepthM = 0;
  for (let i = 0; i < c.mask.length; i++) if (c.mask[i]) {
    const x = (c.x + i % c.width + 0.5) * c.scale;
    const y = (c.y + Math.floor(i / c.width) + 0.5) * c.scale;
    const half = volume.heightAt(x, y, c.dist[i] * c.scale);
    sum += half; n++;
    maxHalfDepthM = Math.max(maxHalfDepthM, half);
  }
  const rim = rimRatio(volume);
  return { meanHalfDepthM: sum / n, maxHalfDepthM, rimRatio: rim.ratio, rimSamples: rim.samples };
}

function volumePair(layout: AnatomyLayout, part: LayoutPart, settings: ConversionSettings) {
  const controls = AMOUNTS.map((amount) => ({ ...anatomyControls(settings), poissonInflation: amount }));
  const volumes: (PartVolume | string)[] = [];
  const times: number[][] = [[], []];
  for (const amount of AMOUNTS) buildPartVolume(layout, part, settings.metersPerPixel, controls[amount]);
  for (let i = 0; i < SAMPLES; i++) for (const amount of AMOUNTS) {
    const t = performance.now();
    volumes[amount] = buildPartVolume(layout, part, settings.metersPerPixel, controls[amount]);
    times[amount].push(performance.now() - t);
  }
  return volumes.map((volume, i) => ({ id: part.id, role: part.role, volumeBuildMs: median(times[i])!,
    failure: typeof volume === 'string' ? volume : null, shape: typeof volume === 'string' ? null : measureVolume(volume) }));
}

type VolumeRow = ReturnType<typeof volumePair>[number];
function measureRoles(result: ConversionResult, metersPerPixel: number, volumes: VolumeRow[]) {
  const stages = result.diagnostics.stages, debug = stages?.anatomy;
  if (!result.anatomy || !debug || !stages) return [];
  const root = result.anatomy.parts.find((p) => p.parent === null);
  const anchor = debug.anchors?.find((a) => a.partId === root?.id);
  if (!root || !anchor) return [];
  const pixelsPerMeter = 1 / (metersPerPixel * stages.maskScale);
  const projection = { pixelsPerMeter, originX: anchor.pivot[0] / stages.maskScale - root.pivot[0] * pixelsPerMeter,
    originY: anchor.pivot[1] / stages.maskScale + root.pivot[1] * pixelsPerMeter };
  const meshById = new Map(result.parts.map((p) => [p.id, p]));
  const labels = debug.labels;
  return ROLES.flatMap((role) => {
    const rig = result.anatomy!.parts.filter((p) => p.role === role);
    if (!rig.length) return [];
    const meshes = rig.map((p) => meshById.get(p.meshPartId)!);
    const drawn = rig.flatMap((p, i) => p.source === 'drawn' ? [meshes[i]] : []);
    const drawnIds = new Set(rig.filter((p) => p.source === 'drawn').map((p) => p.id));
    const roleLabel = debug.regions.map((r) => r.partId !== null && drawnIds.has(r.partId));
    const target = new Uint8Array(labels.data.length);
    for (let i = 0; i < target.length; i++) target[i] = roleLabel[labels.data[i] - 1] ? 1 : 0;
    const projectionResult = drawn.length ? compareSilhouette(projectPartSilhouette(drawn, labels, projection), { ...labels, data: target }) : null;
    const measured = volumes.filter((v) => v.role === role);
    return [{ role, silhouetteIoU: projectionResult?.iou ?? null, missingPx: projectionResult?.missingPx ?? null,
      extraPx: projectionResult?.extraPx ?? null, parts: rig.map((p, i) => ({ id: p.id, source: p.source, ...meshStats(meshes[i]) })), volumes: measured }];
  });
}

function meshStats(part: MeshPart) {
  return { triangles: part.indices.length / 3, closed: part.validation.closed, manifold: part.validation.manifold };
}

function writeSheet(id: string, results: ConversionResult[]) {
  const examples = results.filter(built);
  if (!examples.length) return null;
  const width = SIZE * ANGLES.length, height = SIZE * results.length;
  const sheet = new Uint8Array(width * height * 3).fill(235);
  ANGLES.forEach((yaw, x) => {
    const fit = fitRender(examples, yaw);
    results.forEach((result, y) => {
      if (!built(result)) return;
      const { rgb } = render(result, yaw, true, fit);
      for (let row = 0; row < SIZE; row++) {
        sheet.set(rgb.subarray(row * SIZE * 3, (row + 1) * SIZE * 3), ((y * SIZE + row) * width + x * SIZE) * 3);
      }
    });
  });
  const file = `${id}.png`;
  writeFileSync(`${OUT}/${file}`, png(width, height, sheet));
  return file;
}

function bytesEqual(a?: Uint8Array | Uint8ClampedArray, b?: Uint8Array | Uint8ClampedArray) {
  if (!a || !b) return null;
  return a.byteLength === b.byteLength && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength),
    Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
}

function run(item: Fixture) {
  const { results, samples } = medianBuilds(item);
  const input = results.some(built) ? prepareAnatomyInput({ drawing: item.drawing, settings: item.settings }) : null;
  const layout = input && analyzeAnatomyDetailed(input).layout;
  const roles = layout ? layout.parts.map((part) => volumePair(layout, part, item.settings)) : [];
  const settings = results.map((result, i) => {
    const debug = result.diagnostics.stages?.anatomy;
    const silhouette = debug?.silhouette;
    const volumes = roles.map((r) => r[i]);
    const roleStats = measureRoles(result, item.settings.metersPerPixel, volumes);
    const status = result.reconstruction?.anatomy ?? null;
    return { status, buildMs: median(samples[i]), buildSamplesMs: samples[i],
      volumeBuildMs: volumes.length ? volumes.reduce((sum, v) => sum + v.volumeBuildMs, 0) : null,
      silhouetteIoU: silhouette?.iou ?? null, missingPx: silhouette?.missingPx ?? null, extraPx: silhouette?.extraPx ?? null,
      triangles: result.diagnostics.stats.triangles,
      failures: [...result.diagnostics.messages.filter((m) => m.code === 'ANATOMY_FALLBACK' || m.code === 'ANATOMY_NOT_AVAILABLE' || m.severity === 'error').map((m) => m.message),
        ...volumes.flatMap((v) => v.failure ? [`${v.id}: ${v.failure}`] : []),
        ...result.parts.filter((p) => !p.validation.closed || !p.validation.manifold).map((p) => `${p.id}: open or non-manifold mesh`),
        ...(built(result) && !layout ? ['Could not reproduce the analysis layout for the part measurements.'] : []),
        ...(built(result) && !silhouette ? ['The silhouette diagnostic was unavailable.'] : []),
        ...(built(result) && !roleStats.length ? ['The role projections were unavailable.'] : []),
        ...(result.diagnostics.stats.triangles > item.settings.limits.maxTriangles ? ['Triangle budget exceeded.'] : [])],
      roles: roleStats };
  });
  const a = settings[0], b = settings[1];
  return { id: item.id, set: item.set, triangleBudget: item.settings.limits.maxTriangles, sheet: writeSheet(item.id, results), settings,
    buildDeltaMs: a.buildMs !== null && b.buildMs !== null ? b.buildMs - a.buildMs : null,
    volumeBuildDeltaMs: a.volumeBuildMs !== null && b.volumeBuildMs !== null ? b.volumeBuildMs - a.volumeBuildMs : null,
    textureEqual: bytesEqual(results[0].texture?.data, results[1].texture?.data),
    inkEqual: bytesEqual(results[0].diagnostics.stages?.anatomy?.ink?.data, results[1].diagnostics.stages?.anatomy?.ink?.data) };
}

function summarizeRoles(drawings: ReturnType<typeof run>[]) {
  return ROLES.map((role) => {
    const settings = AMOUNTS.map((amount) => {
      const rows = drawings.flatMap((d) => d.settings[amount].roles.filter((r) => r.role === role));
      const parts = rows.flatMap((r) => r.parts);
      const volumes = rows.flatMap((r) => r.volumes);
      const shapes = volumes.flatMap((v) => v.shape ? [v.shape] : []);
      const ratios = shapes.flatMap((v) => v.rimRatio === null ? [] : [v.rimRatio]);
      return { drawings: rows.length, drawnParts: volumes.length, meshes: parts.length,
        silhouetteIoU: mean(rows.flatMap((r) => r.silhouetteIoU === null ? [] : [r.silhouetteIoU])),
        meanHalfDepthM: mean(shapes.map((v) => v.meanHalfDepthM)), maxHalfDepthM: max(shapes.map((v) => v.maxHalfDepthM)),
        rimRatio: mean(ratios), meanAbsoluteRimError: mean(ratios.map((v) => Math.abs(v - CIRCLE_RIM_RATIO))),
        triangles: mean(parts.map((p) => p.triangles)),
        partBuildMs: median(volumes.map((v) => v.volumeBuildMs)), closedManifoldMeshes: parts.filter((p) => p.closed && p.manifold).length,
        volumeFailures: volumes.filter((v) => v.failure).length };
    });
    const deltas = drawings.flatMap((d) => {
      const baseline = new Map(d.settings[0].roles.find((r) => r.role === role)?.volumes.map((v) => [v.id, v.volumeBuildMs]));
      return d.settings[1].roles.find((r) => r.role === role)?.volumes.flatMap((v) => baseline.has(v.id) ? [v.volumeBuildMs - baseline.get(v.id)!] : []) ?? [];
    });
    return { role, addedPartBuildMs: median(deltas), settings };
  });
}

const requestedIds = process.argv.slice(2);
const items = fixtures().filter((item) => !requestedIds.length || requestedIds.includes(item.id));
const unknown = requestedIds.filter((id) => !items.some((item) => item.id === id));
if (unknown.length) throw new Error(`Unknown anatomy fixture IDs: ${unknown.join(', ')}`);
mkdirSync(OUT, { recursive: true });
const drawings = items.map(run);
const paired = drawings.filter((d) => d.settings.every((s) => s.status === 'built'));
const roles = summarizeRoles(paired);
const summary = {
  machine: { hostname: hostname(), architecture: machine(), cpu: cpus()[0]?.model, node: process.version },
  methods: {
    settings: 'Array order is 0 (local-radius lens), 1 (Poisson). Role aggregates include only paired successful drawings.',
    silhouette: 'Whole drawing uses the anatomy debug IoU. Role IoU compares the union of projected drawn meshes of a role with the analysis labels of that role. Hidden extensions outside those labels count as extra. Inferred meshes count toward topology and triangles.',
    thickness: 'Sampled on the final cropped mask before depth placement and contact fillets. The rim ratio samples the visible outline on 32 rays, at 10% of the distance from the deepest drawn cell to the outline, divided by the half-depth at that cell. A circular lens gives 0.436.',
    timing: 'MacBook wall-clock medians of three warm geometry rebuilds per setting, with debug enabled and cached analysis/texture, and of three isolated buildPartVolume calls per drawn part. Per-drawing volume time is the sum of the individual part medians. Timed runs exclude metric computation and PNG encoding.',
    sheets: 'Rows: lens, Poisson. Columns: drawing view, side, three-quarter and rear. Each column shares camera framing and fixed Lambert lighting.',
  },
  inspectedDrawings: drawings.length, pairedBuilds: paired.length,
  builds: AMOUNTS.map((i) => drawings.filter((d) => d.settings[i].status === 'built').length),
  addedBuildMs: median(paired.map((d) => d.buildDeltaMs!)), maxAddedBuildMs: max(paired.map((d) => d.buildDeltaMs!)),
  addedVolumeBuildMs: median(paired.map((d) => d.volumeBuildDeltaMs!)), maxAddedVolumeBuildMs: max(paired.map((d) => d.volumeBuildDeltaMs!)),
  silhouetteIoU: AMOUNTS.map((i) => mean(paired.flatMap((d) => d.settings[i].silhouetteIoU === null ? [] : [d.settings[i].silhouetteIoU!]))),
  roles, drawings,
};
const fmt = (value: number | null, decimals = 3) => value === null ? '—' : value.toFixed(decimals);
const table = [
  `# Anatomy inflation comparison`, '',
  `${summary.machine.hostname} · ${summary.machine.cpu} · Node ${summary.machine.node}`,
  `${summary.pairedBuilds}/${summary.inspectedDrawings} paired builds. Successful builds per setting: ${summary.builds.join(' → ')}.`,
  `Drawing silhouette IoU: ${summary.silhouetteIoU.map((v) => fmt(v, 4)).join(' → ')}.`,
  `Added wall-clock time per drawing: median ${fmt(summary.addedBuildMs, 1)} ms, max ${fmt(summary.maxAddedBuildMs, 1)} ms.`,
  `Added isolated volume time per drawing: median ${fmt(summary.addedVolumeBuildMs, 1)} ms, max ${fmt(summary.maxAddedVolumeBuildMs, 1)} ms.`, '',
  'Role cells show baseline → Poisson. Depths are metres, times are milliseconds.', '',
  '| Role | Drawn parts | IoU | Mean / max half-depth | Rim / centre | Triangles / mesh | Volume ms / part | Added ms / part | Closed & manifold |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ...roles.map(({ role, settings: s, addedPartBuildMs }) => `| ${role} | ${s[0].drawnParts} | ${s.map((v) => fmt(v.silhouetteIoU, 4)).join(' → ')} | ${s.map((v) => `${fmt(v.meanHalfDepthM)} / ${fmt(v.maxHalfDepthM)}`).join(' → ')} | ${s.map((v) => fmt(v.rimRatio)).join(' → ')} | ${s.map((v) => fmt(v.triangles, 0)).join(' → ')} | ${s.map((v) => fmt(v.partBuildMs)).join(' → ')} | ${fmt(addedPartBuildMs)} | ${s.map((v) => `${v.closedManifoldMeshes}/${v.meshes}`).join(' → ')} |`),
  '', 'Full per-drawing and per-part data, including fallback reasons, are in `summary.json`. Contact sheet rows are lens and Poisson. Columns are front, side, three-quarter and rear.', '',
].join('\n');
writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 2) + '\n');
writeFileSync(`${OUT}/table.md`, table);
console.log(table);
