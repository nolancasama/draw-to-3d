import { reconstruct } from '../src/engine/reconstruct';
import { defaultSettings } from '../src/engine/settings';
import { anatomyTruth, truthFixtures, type TruthPoint } from './anatomy-truth';

const metrics = ['build', 'role', 'side', 'parent', 'anchor', 'depth', 'view'] as const;
type Metric = typeof metrics[number];
type Outcome = 'correct' | 'wrong' | 'undetermined' | 'uncertain' | 'not-applicable';
/** undetermined: the engine stated no relation either way (counted in total, never correct). */
type Scores = Record<Metric, { correct: number; total: number; excluded: number; undetermined: number }>;

function emptyScores(): Scores {
  return Object.fromEntries(metrics.map((metric) => [metric, { correct: 0, total: 0, excluded: 0, undetermined: 0 }])) as Scores;
}

function outcome(correct: boolean, uncertain = false): Outcome {
  return uncertain ? 'uncertain' : correct ? 'correct' : 'wrong';
}

function count(scores: Scores, metric: Metric, item: Outcome) {
  if (item === 'uncertain') scores[metric].excluded++;
  if (item === 'undetermined') scores[metric].undetermined++;
  if (item === 'correct' || item === 'wrong' || item === 'undetermined') scores[metric].total++;
  if (item === 'correct') scores[metric].correct++;
}

function measure(fixture: ReturnType<typeof truthFixtures>[number]) {
  const { id, set, document, category, assets, configure } = fixture;
  const truth = anatomyTruth[id];
  if (!truth) throw new Error(`Missing anatomy truth for ${id}`);
  const points = new Set(truth.parts.map(({ point }) => point.join(',')));
  if (points.size !== truth.parts.length || truth.parts.some(({ point: [x, y] }) =>
    !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= document.width || y >= document.height)) {
    throw new Error(`Duplicate or out-of-bounds anatomy truth point in ${id}`);
  }
  for (const { front, back } of truth.depth) {
    if (!points.has(front.join(',')) || !points.has(back.join(',')) || front.join(',') === back.join(',')) {
      throw new Error(`Depth pair must cite two distinct truth points in ${id}`);
    }
  }

  const base = defaultSettings('assisted', 'medium');
  const result = reconstruct({ drawing: document, category, assets, settings: configure ? configure(base) : base, debug: true });
  const anatomy = result.ok ? result.anatomy : undefined;
  const stages = result.diagnostics.stages;
  const debug = stages?.anatomy;
  const built = !!anatomy;
  if (built && !debug) throw new Error(`Missing debug anatomy labels for ${id}`);
  const byId = new Map(anatomy?.parts.map((part) => [part.id, part]));
  const ranks = new Map(anatomy?.depthOrder?.map((partId, index) => [partId, index]));
  // Depth is scored from the engine's stated relations (transitively), not from ranks: parts with no
  // relation are ordered arbitrarily (by id) in depthOrder, which would score them by the alphabet.
  const relations = debug?.occlusion?.relations ?? [];
  const asserts = (front: string, back: string) => {
    const seen = new Set([front]);
    for (const id of seen) for (const r of relations) if (r.front === id) { if (r.back === back) return true; seen.add(r.back); }
    return false;
  };
  const truthAt = (p: TruthPoint) => truth.parts.find(({ point }) => point[0] === p[0] && point[1] === p[1]);
  // A parent and its own near-side leg or ear (side views) have no single order: the parent's surface
  // hides the joint, while the part as a whole is on the viewer's side. Such pairs are not scored.
  const jointAmbiguous = (a?: { role: string; side: string; parent: string | null }, b?: { role: string; side: string; parent: string | null }) =>
    !!a && !!b && (truth.view === 'side-left' || truth.view === 'side-right') &&
    [[a, b], [b, a]].some(([p, c]) => (c.role === 'leg' || c.role === 'ear') && c.side === 'near' && c.parent === p.role);
  function partAt([x, y]: TruthPoint) {
    if (!debug || !stages) return undefined;
    const { labels, regions } = debug;
    const col = Math.floor(x / stages.maskScale);
    const row = Math.floor(y / stages.maskScale);
    if (col < 0 || col >= labels.width || row < 0 || row >= labels.height) return undefined;
    const partId = regions[labels.data[row * labels.width + col] - 1]?.partId;
    return partId ? byId.get(partId) : undefined;
  }

  const scores = emptyScores();
  count(scores, 'build', outcome(built));
  const view = { truth: truth.view, actual: anatomy?.view ?? null,
    outcome: outcome(anatomy?.view === truth.view, truth.uncertain || truth.view === 'unknown') };
  count(scores, 'view', view.outcome);
  const parts = truth.parts.map((expected) => {
    const part = partAt(expected.point);
    const parent = part?.parent === null ? null : part?.parent ? byId.get(part.parent)?.role : undefined;
    const attachmentUncertain = expected.uncertain || expected.attachmentUncertain;
    const outcomes = {
      role: outcome(part?.role === expected.role, expected.uncertain),
      side: expected.side === 'center' ? 'not-applicable' as const
        : outcome(part?.side === expected.side, expected.uncertain || expected.sideUncertain),
      parent: outcome(parent === expected.parent, attachmentUncertain),
      anchor: outcome(part?.anchor === expected.anchor, attachmentUncertain),
    };
    for (const metric of ['role', 'side', 'parent', 'anchor'] as const) count(scores, metric, outcomes[metric]);
    const actual = part ? { id: part.id, role: part.role, side: part.side ?? null,
      parentId: part.parent, parent: parent ?? null, anchor: part.anchor ?? null } : null;
    return { truth: expected, actual, outcomes };
  });
  const depth = truth.depth.map((pair) => {
    const front = partAt(pair.front)?.id;
    const back = partAt(pair.back)?.id;
    const frontRank = front === undefined ? undefined : ranks.get(front);
    const backRank = back === undefined ? undefined : ranks.get(back);
    const ambiguous = jointAmbiguous(truthAt(pair.front), truthAt(pair.back));
    const status: Outcome = pair.uncertain || ambiguous ? 'uncertain' : !front || !back || front === back ? 'wrong'
      : asserts(front, back) ? 'correct' : asserts(back, front) ? 'wrong' : 'undetermined';
    count(scores, 'depth', status);
    return { truth: pair, actual: { front: front ?? null, back: back ?? null,
      frontRank: frontRank ?? null, backRank: backRank ?? null }, outcome: status };
  });

  return { id, set, built, scores, view, parts, depth, notes: truth.notes,
    fallback: result.diagnostics.messages.find(({ code }) => code === 'ANATOMY_FALLBACK')?.message };
}

export function measureAnatomy(set?: 'gallery' | 'held-out') {
  const fixtures = truthFixtures();
  const ids = new Set(fixtures.map(({ id }) => id));
  const extra = Object.keys(anatomyTruth).filter((id) => !ids.has(id));
  if (extra.length) throw new Error(`Unrecognised anatomy truth IDs: ${extra.join(', ')}`);
  return fixtures.filter((item) => set === undefined || item.set === set).map(measure);
}

export function sumAccuracy(drawings: ReturnType<typeof measureAnatomy>) {
  const totals = emptyScores();
  for (const { scores } of drawings) for (const metric of metrics) {
    totals[metric].correct += scores[metric].correct;
    totals[metric].total += scores[metric].total;
    totals[metric].excluded += scores[metric].excluded;
    totals[metric].undetermined += scores[metric].undetermined;
  }
  return Object.fromEntries(metrics.map((metric) => {
    const score = totals[metric];
    return [metric, { ...score, accuracy: score.total ? score.correct / score.total : null }];
  })) as Record<Metric, Scores[Metric] & { accuracy: number | null }>;
}
