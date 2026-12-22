import { mkdirSync, writeFileSync } from 'node:fs';
import { measureAnatomy, sumAccuracy } from './anatomy-measurement';

const OUT = '.tmp/anatomy-accuracy';
const drawings = measureAnatomy();
const gallery = drawings.filter(({ set }) => set === 'gallery');
const heldOut = drawings.filter(({ set }) => set === 'held-out');
const totals = sumAccuracy(drawings);
const groups = {
  gallery: sumAccuracy(gallery),
  heldOut: sumAccuracy(heldOut),
  builtOnly: sumAccuracy(drawings.filter(({ built }) => built)),
  heldOutBuiltOnly: sumAccuracy(heldOut.filter(({ built }) => built)),
};
const method = 'Reconstruct with assisted/medium defaults and gallery repair settings. Match each document point to its analysis label and built part. Score each field separately, with missing results counted as wrong. Side scores cover near/far and left/right. Unknown views and uncertain labels are excluded. Depth is scored from the engine’s stated occlusion relations followed transitively: correct, wrong (opposite stated, or a part missing), or undetermined (no relation either way; counted, never correct). A side-view parent and its own near leg or ear are not scored (the joint has no single order).';
function row(id: string, scores: typeof drawings[number]['scores'], percentages = false) {
  const cells = Object.values(scores).map(({ correct, total }) => {
    if (!total) return '—';
    return `${correct}/${total}${percentages ? ` (${(100 * correct / total).toFixed(1)}%)` : ''}`;
  });
  return `| ${id} | ${cells.join(' | ')} |`;
}
const header = [
  '| Drawing or group | Build | Role | Side | Parent | Anchor | Depth | View |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
];
const summary = [
  ...header,
  row('All drawings', totals, true),
  row('Gallery', groups.gallery, true),
  row('Held-out bodies', groups.heldOut, true),
  row('All successful builds', groups.builtOnly, true),
  row('Held-out successful builds', groups.heldOutBuiltOnly, true),
].join('\n');
const markdown = [
  '# Anatomy accuracy', '', method, '', summary, '',
  ...header, ...drawings.map(({ id, scores }) => row(id, scores)), '',
  'The JSON report contains the excluded counts and the expected and actual result for each label.',
  '',
].join('\n');

mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/report.json`, JSON.stringify({ method, totals, groups, drawings }, null, 2) + '\n');
writeFileSync(`${OUT}/report.md`, markdown);
console.log(summary);
console.log(`Wrote ${OUT}/report.json and report.md`);
