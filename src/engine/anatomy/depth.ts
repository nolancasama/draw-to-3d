// T-junction depth inference adapted from Monster Mash's depthInfAlgs.cpp
// (Copyright 2020-2021 Google LLC, Apache-2.0), after Palou and Salembier (2013).
// See NOTICE.md for attribution.
import type { AnatomyDebug, AnatomyView } from '../types';
import type { LayoutPart } from './layout';

type Occlusion = NonNullable<AnatomyDebug['occlusion']>;
export type DepthRelation = Occlusion['relations'][number];
type DepthPart = Pick<LayoutPart, 'id' | 'role' | 'parent' | 'side'>;

export const ANATOMY_DEPTH_CONFIDENCE = 0.35;
export const CONTOUR_CONFIDENCE_THRESHOLD = 0.65;
export const SIDE_EVIDENCE_THRESHOLD = 0.65;
const SIDE_EVIDENCE_MARGIN = 0.15;
/**
 * In a drawing the reference fit reads as turned (three-quarter), a leg pair without contour evidence
 * is ordered by its feet: a foot drawn this much lower (share of the torso's height) is the nearer leg,
 * since a drawer depicting depth sees the ground from slightly above. Not used for plain side views:
 * real sketches stagger their feet without meaning depth (held-out cat 12 draws its far feet lower).
 */
export const FOOT_DEPTH_MARGIN = 0.08;
const MIN_ARM_DISTANCE = 3;
const MAX_ARM_DISTANCE = 12;
const MIN_STRAIGHT_ANGLE = 150 * Math.PI / 180;
const MIN_ANGLE_MARGIN = 20 * Math.PI / 180;
// A straight outline can turn by about ten degrees on the sampled pixel grid.
const ANGLE_SIGMA = 37 * Math.PI / 180;
const JUNCTION_RADIUS = 4;
const DIRECTIONS = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;

/** Analysis labels already grow through outline ink within the silhouette (regions.ts). */
export function findContourEvidence(
  { width, height, data }: AnatomyDebug['labels'], regions: AnatomyDebug['regions'], scale: number,
): DepthRelation[] {
  const labelAt = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height ? data[y * width + x] : 0;
  const corners = (x: number, y: number) => [labelAt(x - 1, y - 1), labelAt(x, y - 1), labelAt(x, y), labelAt(x - 1, y)];
  const boundaries = (q: number[]) => DIRECTIONS.map((_, i) => i).filter(i => q[i] !== q[(i + 1) % 4]);

  // Fit the ray along one boundary arm. Stop at the next junction and downweight
  // the stair-stepped steps close to the current junction, as in Monster Mash.
  const ray = (x: number, y: number, direction: number): [number, number] | null => {
    let px = x, py = y, sx = 0, sy = 0;
    for (let step = 0; step < 2 * MAX_ARM_DISTANCE; step++) {
      px += DIRECTIONS[direction][0]; py += DIRECTIONS[direction][1];
      const dx = px - x, dy = py - y, distance = Math.hypot(dx, dy);
      if (distance > MAX_ARM_DISTANCE) break;
      const arms = boundaries(corners(px, py));
      if (arms.length !== 2) break;
      if (distance >= MIN_ARM_DISTANCE) {
        sx += dx * distance ** 2; sy += dy * distance ** 2;
      }
      const reverse = (direction + 2) % 4;
      direction = arms[0] === reverse ? arms[1] : arms[0];
    }
    const length = Math.hypot(sx, sy);
    return length ? [sx / length, sy / length] : null;
  };

  const spots = new Map<string, DepthRelation[]>();
  const add = (front: string, back: string, confidence: number, at: [number, number]) => {
    if (front === back) return;
    const key = pairKey(front, back), list = spots.get(key) ?? [];
    const same = list.findIndex(r => Math.hypot(r.at![0] - at[0], r.at![1] - at[1]) <= JUNCTION_RADIUS * scale);
    const relation: DepthRelation = { front, back, confidence, evidence: 'contour', at };
    if (same < 0) list.push(relation);
    else if (list[same].confidence < confidence) list[same] = relation;
    spots.set(key, list);
  };

  for (let y = 1; y < height; y++) for (let x = 1; x < width; x++) {
    const i = y * width + x;
    const nw = data[i - width - 1], ne = data[i - width], se = data[i], sw = data[i - 1];
    const n = Number(nw !== ne) + Number(ne !== se) + Number(se !== sw) + Number(sw !== nw);
    if (n !== 3) continue;
    const q = [nw, ne, se, sw];
    const arms = boundaries(q).map(direction => ({ labels: [q[direction], q[(direction + 1) % 4]], direction }));
    const rays = arms.map(a => ray(x, y, a.direction));
    const [a, b, c] = rays;
    if (!a || !b || !c) continue;
    const angle = (u: [number, number], v: [number, number]) => Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1])));
    const pairs = [[0, 1, angle(a, b)], [1, 2, angle(b, c)], [2, 0, angle(c, a)]].sort((p, q) => q[2] - p[2]);
    const [left, right, straight] = pairs[0];
    if (straight < MIN_STRAIGHT_ANGLE || straight - pairs[1][2] < MIN_ANGLE_MARGIN) continue;
    const foreground = arms[left].labels.find(label => arms[right].labels.includes(label));
    if (!foreground) continue;
    const front = regions[foreground - 1]?.partId;
    if (!front) continue;
    const confidence = Math.exp(-(Math.PI - straight) / (ANGLE_SIGMA * ANGLE_SIGMA));
    for (const label of new Set(q)) {
      if (!label || label === foreground) continue;
      const back = regions[label - 1]?.partId;
      if (back) add(front, back, confidence, [x * scale, y * scale]);
    }
  }
  return [...spots.values()].flat().sort((a, b) => b.confidence - a.confidence);
}

function pairKey(front: string, back: string): string {
  return JSON.stringify([front, back]);
}

function probabilisticOr(a: number, b: number): number {
  return a + b * (1 - a);
}

function mergeRelations(relations: readonly DepthRelation[]): Map<string, DepthRelation> {
  const merged = new Map<string, DepthRelation>();
  for (const relation of relations) {
    const key = pairKey(relation.front, relation.back), previous = merged.get(key);
    if (!previous) merged.set(key, { ...relation });
    else merged.set(key, {
      ...(previous.evidence === 'contour' ? previous : relation),
      confidence: probabilisticOr(previous.confidence, relation.confidence),
    });
  }
  return merged;
}

/** Assign near/far from evidence within an existing anatomical pair, keeping its attachment. */
export function applyDepthSides(view: AnatomyView, parts: LayoutPart[], evidence: DepthRelation[], explicit?: ReadonlySet<string | undefined>, turned = false): Map<string, string> {
  const renamed = new Map<string, string>();
  if (view === 'side-left' || view === 'side-right') {
    // Hand depth corrections (confidence 1) decide a pair like confident contour evidence.
    const contour = mergeRelations(evidence.filter(r => r.evidence === 'contour' || r.evidence === 'override'));
    const wins = (front: string, back: string) => {
      const p = contour.get(pairKey(front, back))?.confidence ?? 0;
      const against = contour.get(pairKey(back, front))?.confidence ?? 0;
      return p >= SIDE_EVIDENCE_THRESHOLD && p - against >= SIDE_EVIDENCE_MARGIN;
    };
    const torso = parts.find(p => p.role === 'torso');
    let torsoHeight = 0;
    if (torso) {
      const ring = torso.rings[0];
      let y0 = Infinity, y1 = -Infinity;
      for (let i = 1; i < ring.length; i += 2) { y0 = Math.min(y0, ring[i]); y1 = Math.max(y1, ring[i]); }
      torsoHeight = y1 - y0;
    }
    const footY = (p: LayoutPart) => p.centerline && p.centerline.length >= 2 ? p.centerline[p.centerline.length - 1] : null;
    for (const near of parts) {
      if (sideOf(near) !== 'near' || !near.parent) continue;
      const far = parts.find(p => p.id === near.id.replace(/-near$/, '-far') && p.parent === near.parent);
      if (!far || far === near) continue;
      // A hand-set side is never swapped by evidence.
      if (explicit?.has(near.id) || explicit?.has(far.id)) continue;
      const parent = near.parent;
      const farWins = wins(far.id, near.id);
      const nearWins = wins(near.id, far.id);
      const farCrosses = wins(far.id, parent) && wins(parent, near.id);
      // No contour evidence either way: the lower foot is the nearer leg.
      const nearFoot = near.role === 'leg' ? footY(near) : null, farFoot = far.role === 'leg' ? footY(far) : null;
      const lowerFar = turned && !farWins && !nearWins && !farCrosses && torsoHeight > 0 && nearFoot !== null && farFoot !== null
        && !wins(near.id, parent) && !wins(parent, far.id) && farFoot - nearFoot > FOOT_DEPTH_MARGIN * torsoHeight;
      if (farWins || (!nearWins && farCrosses) || lowerFar) {
        renamed.set(near.id, far.id);
        renamed.set(far.id, near.id);
      }
    }
  }
  for (const part of parts) {
    part.id = renamed.get(part.id) ?? part.id;
    if (part.parent) part.parent = renamed.get(part.parent) ?? part.parent;
    part.side = sideFromId(part);
  }
  for (const relation of evidence) {
    relation.front = renamed.get(relation.front) ?? relation.front;
    relation.back = renamed.get(relation.back) ?? relation.back;
  }
  return renamed;
}

/** The established id suffix also gives legacy or hand-built layouts their fallback side. */
export function sideOf(part: DepthPart): NonNullable<LayoutPart['side']> {
  return part.side ?? sideFromId(part);
}

function sideFromId(part: DepthPart): NonNullable<LayoutPart['side']> {
  const suffix = part.id.slice(part.id.lastIndexOf('-') + 1);
  if ((part.role === 'leg' || part.role === 'ear') && (suffix === 'near' || suffix === 'far' || suffix === 'left' || suffix === 'right')) return suffix;
  return 'center';
}

export function anatomyDepthPriors(view: AnatomyView, parts: readonly DepthPart[]): DepthRelation[] {
  const relations: DepthRelation[] = [];
  const add = (front: string, back: string) => { relations.push({ front, back, confidence: ANATOMY_DEPTH_CONFIDENCE, evidence: 'anatomy' }); };
  if (view === 'front') {
    const torso = parts.find(p => p.role === 'torso');
    if (torso) for (const part of parts) {
      if (part.role === 'head') add(part.id, torso.id);
      if (part.role === 'tail') add(torso.id, part.id);
    }
  } else if (view === 'side-left' || view === 'side-right') {
    for (const part of parts) {
      if (!part.parent || (part.role !== 'leg' && part.role !== 'ear')) continue;
      const side = sideOf(part);
      if (side === 'near') add(part.id, part.parent);
      if (side === 'far') add(part.parent, part.id);
    }
  }
  return relations;
}

/** Merge evidence, remove the weakest contradictory edge, and sort nearest first. */
export function resolveDepthOrder(ids: readonly string[], evidence: readonly DepthRelation[]): Occlusion {
  const vertices = [...new Set(ids)].sort();
  const index = new Map(vertices.map((id, i) => [id, i]));
  const relations = [...mergeRelations(evidence.filter(r => r.front !== r.back && r.confidence > 0 && index.has(r.front) && index.has(r.back))).values()];
  relations.sort((a, b) => index.get(a.front)! - index.get(b.front)! || index.get(a.back)! - index.get(b.back)!);
  const n = vertices.length, removed: Occlusion['removed'] = [];
  for (;;) {
    const closure = new Float64Array(n * n);
    for (const edge of relations) closure[index.get(edge.front)! * n + index.get(edge.back)!] = edge.confidence;
    // Probabilistic Floyd–Warshall. Paths through a common intermediate are
    // combined with probabilistic OR; only reciprocal reachability signals a cycle.
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (i === j || i === k || j === k) continue;
      const path = closure[i * n + k] * closure[k * n + j];
      closure[i * n + j] = probabilisticOr(closure[i * n + j], path);
    }
    let weakest = -1;
    for (let i = 0; i < relations.length; i++) {
      const edge = relations[i];
      if (closure[index.get(edge.back)! * n + index.get(edge.front)!] > 0 && (weakest < 0 || edge.confidence < relations[weakest].confidence)) weakest = i;
    }
    if (weakest < 0) break;
    const [{ front, back, confidence, evidence }] = relations.splice(weakest, 1);
    removed.push({ front, back, confidence, reason: `Removed the weakest ${evidence} relation in a contradictory depth cycle.` });
  }

  const order: string[] = [];
  const pending = new Set(vertices);
  while (pending.size) {
    const next = vertices.find(id => pending.has(id) && !relations.some(r => r.back === id && pending.has(r.front)));
    if (next === undefined) break;
    order.push(next); pending.delete(next);
  }
  return { relations, order, removed };
}
