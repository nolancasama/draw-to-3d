// Fits the reference body plan to a segmented drawing: estimates the viewpoint (with its uncertainty),
// the pose and the drawing's own proportions, and projects the plan's anatomy (attachment anchors,
// hidden limbs, facing direction) back into the drawing. Deterministic and cheap: 13 candidate views,
// each a handful of projected points compared with the drawn parts. No raster rendering, no iteration.
//
// The drawing is the authority for shape: proportions are measured from it, never normalised. The plan
// only says where things are anatomically and what the drawing cannot show.
import type { AnatomyDebug, AnatomyPose, AnatomyReference, AnatomyView, Vec3 } from '../../types';
import type { LayoutPart } from '../layout';
import { sideOf } from '../depth';
import { projectSkeleton, REFERENCE_VIEWS, toCamera, viewClass, type ProjectedSkeleton, type ReferenceView, type Skeleton } from './plan';
import { QUADRUPED_PLAN, type QuadrupedParam } from './quadruped';
import { classifyPose, ringShape, type RingShape } from './pose';

/** Minimum probability of a three-quarter viewpoint before the build uses it. */
export const THREE_QUARTER_MIN_PROBABILITY = 0.5;
/**
 * Largest residual (summed squared normalised feature errors, without the prior) at which the fit is
 * good enough for the build to use a three-quarter viewpoint. Measured: 3.9 on the three-quarter dog
 * fixture, 13.8 on the sitting cat (whose best view explains it poorly).
 */
export const MAX_FIT_RESIDUAL = 8;
/** Marks smaller than this share of the head are specks (junction ink), not eyes. */
const MIN_EYE_SHARE = 0.04;
/** A viewpoint of another kind this close (probability ratio) makes the fit ambiguous. */
const AMBIGUITY_RATIO = 0.6;

export interface ReferenceFit {
  info: Omit<AnatomyReference, 'guidance' | 'applied'>;
  /** The build may use the three-quarter viewpoint (confident, unambiguous, agrees with the layout's facing). */
  threeQuarter: boolean;
  /** cos(yaw): +1 the animal faces the viewer, -1 it faces away, 0 side on. */
  facing: number;
  /**
   * Camera depth of each leg root, normalised to [-1, 1] over the four legs (1 = nearest), keyed by the
   * layout id the leg has or would have (leg-front-near, leg-back-left, ...).
   */
  legDepth: Record<string, number>;
  debug: NonNullable<AnatomyDebug['reference']>;
  skeleton: Skeleton;
  /** Cost terms of the best viewpoint (diagnostics for tools). */
  terms: Record<string, number>;
}

export interface FitOptions {
  viewYawDeg?: number;
  pose?: AnatomyPose;
  /** The view came from a hand correction (AnatomyOverrides.view). */
  viewOverride?: AnatomyView;
}

interface Observed {
  torso: RingShape; tW: number; tH: number;
  head: RingShape | null;
  eyes: [number, number][];
  ears: RingShape[];
  muzzle: boolean;
  legs: { root: [number, number]; tip: [number, number]; length: number }[];
  tail: { root: [number, number]; length: number } | null;
  neckLength: number;
}

/** A leg region long enough to count as evidence (at least MIN_LEG_SHARE of the torso height). */
export const MIN_LEG_SHARE = 0.2;
export function isSubstantialLeg(p: LayoutPart, torso: RingShape): boolean {
  const s = ringShape(p.rings[0]);
  return Math.max(s.maxX - s.minX, s.maxY - s.minY) >= MIN_LEG_SHARE * Math.max(1, torso.maxY - torso.minY);
}

const box = (s: RingShape) => ({ cx: (s.minX + s.maxX) / 2, cy: (s.minY + s.maxY) / 2, w: s.maxX - s.minX, h: s.maxY - s.minY });

function polylineLength(c: Float64Array | null): number {
  let length = 0;
  if (c) for (let i = 2; i < c.length; i += 2) length += Math.hypot(c[i] - c[i - 2], c[i + 1] - c[i - 1]);
  return length;
}

function observe(parts: readonly LayoutPart[], decorations: AnatomyDebug['decorations']): Observed | null {
  const torsoPart = parts.find((p) => p.role === 'torso');
  if (!torsoPart) return null;
  const torso = ringShape(torsoPart.rings[0]);
  const headPart = parts.find((p) => p.role === 'head');
  const head = headPart ? ringShape(headPart.rings[0]) : null;
  const eyes: [number, number][] = [];
  if (head) for (const d of decorations) {
    if (d.kind !== 'eye' || Math.max(d.box[2], d.box[3]) < MIN_EYE_SHARE * Math.max(head.maxX - head.minX, head.maxY - head.minY)) continue;
    const x = d.box[0] + d.box[2] / 2, y = d.box[1] + d.box[3] / 2;
    if (x >= head.minX && x <= head.maxX && y >= head.minY && y <= head.maxY) eyes.push([x, y]);
  }
  const tailPart = parts.find((p) => p.role === 'tail');
  const neck = parts.find((p) => p.role === 'neck');
  return {
    torso, tW: Math.max(1, torso.maxX - torso.minX), tH: Math.max(1, torso.maxY - torso.minY), head, eyes,
    ears: parts.filter((p) => p.role === 'ear').map((p) => ringShape(p.rings[0])),
    muzzle: parts.some((p) => p.role === 'muzzle'),
    // Slivers labelled as legs (a few pixels long) are segmentation noise, not evidence of a viewpoint.
    legs: parts.filter((p) => p.role === 'leg' && isSubstantialLeg(p, torso)).map((p) => {
      const c = p.centerline;
      const tip: [number, number] = c && c.length >= 4 ? [c[c.length - 2], c[c.length - 1]] : [ringShape(p.rings[0]).cx, ringShape(p.rings[0]).maxY];
      return { root: [p.pivot[0], p.pivot[1]], tip, length: c ? polylineLength(c) : Math.hypot(tip[0] - p.pivot[0], tip[1] - p.pivot[1]) };
    }),
    tail: tailPart ? { root: [tailPart.pivot[0], tailPart.pivot[1]], length: tailPart.centerline ? polylineLength(tailPart.centerline) : 0 } : null,
    neckLength: neck ? Math.max(box(ringShape(neck.rings[0])).w, box(ringShape(neck.rings[0])).h) : 0,
  };
}

/** Proportions measured from the drawing for one candidate viewpoint (torso heights). */
function proportions(o: Observed, view: ReferenceView, pose: AnatomyPose): Partial<Record<QuadrupedParam, number>> {
  const tH = o.tH, y = view.yawDeg * Math.PI / 180, s = Math.abs(Math.sin(y)), c = Math.abs(Math.cos(y));
  const halfW = o.tW / tH / 2, defaultW = QUADRUPED_PLAN.params.torsoWidth.value;
  const out: Partial<Record<QuadrupedParam, number>> = {};
  if (pose === 'sitting') out.torsoLength = Math.max(0.8, o.torso.elongation);
  else if (s > 0.3) out.torsoLength = 2 * Math.sqrt(Math.max(0.04, halfW * halfW - (defaultW / 2 * c) ** 2)) / s;
  if (s <= 0.3) out.torsoWidth = 2 * halfW;
  if (o.head) out.headSize = Math.max(box(o.head).w, box(o.head).h) / tH;
  out.neckLength = o.neckLength / tH;
  if (o.legs.length) out.legLength = Math.max(0.05, o.legs.reduce((sum, l) => sum + l.length, 0) / o.legs.length / tH - 0.15);
  if (o.tail) out.tailLength = o.tail.length / tH;
  if (o.ears.length) out.earSize = Math.max(...o.ears.map((e) => box(e).h)) / tH;
  return out;
}

interface Candidate { view: ReferenceView; cost: number; terms: Record<string, number>; skeleton: Skeleton; projected: ProjectedSkeleton; s: number; tx: number; ty: number; params: Partial<Record<QuadrupedParam, number>> }

function score(o: Observed, view: ReferenceView, pose: AnatomyPose): Candidate {
  const params = proportions(o, view, pose);
  const skeleton = QUADRUPED_PLAN.build(params, pose);
  const projected = projectSkeleton(skeleton, view);
  // Similarity transform: projected units -> document px, torso box onto the drawn torso box.
  const s = o.tH / Math.max(1e-6, 2 * projected.torso.hh);
  const T = box(o.torso), tx = T.cx - s * projected.torso.cx, ty = T.cy - s * projected.torso.cy;
  const X = (x: number) => tx + s * x, Y = (y: number) => ty + s * y;
  const terms: Record<string, number> = {};
  const sq = (d: number, sigma: number) => (d / sigma) ** 2;
  // Proportions far from the plan's typical animal are possible (children exaggerate) but less likely.
  const L = params.torsoLength ?? QUADRUPED_PLAN.params.torsoLength.value;
  const W = params.torsoWidth ?? QUADRUPED_PLAN.params.torsoWidth.value;
  terms.proportion = sq(Math.log(L / QUADRUPED_PLAN.params.torsoLength.value), 0.55) + sq(Math.log(W / QUADRUPED_PLAN.params.torsoWidth.value), 0.45);
  const head = projected.head;
  if (o.head) {
    const H = box(o.head);
    terms.headX = sq((H.cx - X(head.cx)) / o.tW, 0.15);
    terms.headY = sq((H.cy - Y(head.cy)) / o.tH, 0.45);
    // How much of the head's width lies over the torso's: overlapping heads suggest a turned animal.
    const inside = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)) / Math.max(1e-6, a1 - a0);
    const obsIn = inside(o.head.minX, o.head.maxX, o.torso.minX, o.torso.maxX);
    const predIn = inside(X(head.cx - head.hw), X(head.cx + head.hw), X(projected.torso.cx - projected.torso.hw), X(projected.torso.cx + projected.torso.hw));
    terms.headOverlap = sq(obsIn - predIn, 0.3);
    const hw = Math.max(1, H.w), predHw = Math.max(1e-6, 2 * head.hw * s);
    if (o.eyes.length >= 2) {
      if (projected.eyes.length < 2) terms.eyes = 4;
      else {
        // The two topmost marks: a nose or mouth below the eyes is often detected as a third dot.
        const [a, b] = o.eyes.slice().sort((p, q) => p[1] - q[1] || p[0] - q[0]).slice(0, 2).sort((p, q) => p[0] - q[0]);
        const [pa, pb] = projected.eyes.slice().sort((p, q) => p.x - q.x);
        terms.eyes = sq(((a[0] + b[0]) / 2 - H.cx) / hw - (X((pa.x + pb.x) / 2) - X(head.cx)) / predHw, 0.2)
          + sq((b[0] - a[0]) / hw - (pb.x - pa.x) * s / predHw, 0.2);
      }
    } else if (o.eyes.length === 1) terms.eyes = projected.eyes.length === 1 ? 0 : projected.eyes.length === 0 ? 3 : 2;
    const earL = projected.joints.get('ear-left')!, earR = projected.joints.get('ear-right')!;
    const predEar = Math.abs(earL.x - earR.x) * s / predHw;
    // Children draw two separate ears in side views too, so the ear spacing is only a weak cue.
    if (o.ears.length >= 2) terms.ears = sq(Math.abs(box(o.ears[0]).cx - box(o.ears[1]).cx) / hw - predEar, 0.6);
    else if (o.ears.length === 1 && predEar > 0.4) terms.ears = 0.6;
    const tip = projected.joints.get('muzzle-tip')!;
    const protrude = Math.max(0, Math.abs(tip.x - head.cx) - head.hw) / Math.max(1e-6, 2 * head.hw);
    if (o.muzzle && protrude < 0.1) terms.muzzle = 3;
  }
  if (o.legs.length >= 2) {
    const feet = (['front-left', 'front-right', 'back-left', 'back-right'] as const).map((k) => projected.joints.get(`foot-${k}`)!);
    const pSpread = (Math.max(...feet.map((f) => f.x)) - Math.min(...feet.map((f) => f.x))) * s / o.tW;
    const oSpread = (Math.max(...o.legs.map((l) => l.tip[0])) - Math.min(...o.legs.map((l) => l.tip[0]))) / o.tW;
    terms.legSpread = sq(oSpread - pSpread, 0.3);
    if (o.legs.length >= 3) {
      const pStagger = (Math.max(...feet.map((f) => f.y)) - Math.min(...feet.map((f) => f.y))) * s / o.tH;
      const oStagger = (Math.max(...o.legs.map((l) => l.tip[1])) - Math.min(...o.legs.map((l) => l.tip[1]))) / o.tH;
      terms.footStagger = sq(oStagger - pStagger, 0.15);
    }
  }
  // A tail root seen from the side or turned sits at the rear; in front and rear views the drawn root is
  // only where the tail comes into sight, so it says nothing there.
  if (o.tail && Math.abs(Math.cos(view.yawDeg * Math.PI / 180)) < 0.9) {
    const rump = projected.anchors.get('rump')!;
    terms.tail = sq((o.tail.root[0] - X(rump.x)) / o.tW, 0.45);
  }
  const cost = Object.values(terms).reduce((a, b) => a + b, 0) - 2 * Math.log(view.prior);
  return { view, cost, terms, skeleton, projected, s, tx, ty, params };
}

/** Plan part id -> the layout id the part has, or would have, in this layout's naming. */
function layoutIdFor(planId: string, view: AnatomyView, best: ReferenceView): string | null {
  const m = /^(leg-(?:front|back)|ear)-(left|right)$/.exec(planId);
  if (!m) return ['torso', 'head', 'neck', 'muzzle', 'tail'].includes(planId) ? planId : null;
  const lateral = toCamera(m[2] === 'left' ? [0, 0, 1] : [0, 0, -1], best.yawDeg, best.pitchDeg);
  if (view === 'front') return `${m[1]}-${lateral[0] < 0 ? 'left' : 'right'}`;
  return `${m[1]}-${lateral[2] >= 0 ? 'near' : 'far'}`;
}

export function fitReference(parts: readonly LayoutPart[], view: AnatomyView, decorations: AnatomyDebug['decorations'], options: FitOptions = {}): ReferenceFit | null {
  const o = observe(parts, decorations);
  if (!o) return null;
  const pose = options.pose ? { kind: options.pose, confidence: 1, evidence: ['Set by hand.'] } : classifyPose(parts, view);
  let candidates: readonly ReferenceView[] = REFERENCE_VIEWS, source: AnatomyReference['source'] = 'fitted';
  if (options.viewYawDeg !== undefined && Number.isFinite(options.viewYawDeg)) {
    const yaw = ((options.viewYawDeg % 360) + 540) % 360 - 180;
    candidates = [{ label: `${viewClass(yaw).replace(/-/g, ' ')}${yaw > 0 && yaw < 180 ? ', facing right' : yaw < 0 ? ', facing left' : ''} (set by hand)`, yawDeg: yaw, pitchDeg: 0, prior: 1 }];
    source = 'override';
  } else if (options.viewOverride && options.viewOverride !== 'unknown') {
    const yaw = options.viewOverride === 'front' ? 0 : options.viewOverride === 'side-right' ? 90 : -90;
    candidates = REFERENCE_VIEWS.filter((v) => v.yawDeg === yaw);
    source = 'view-override';
  }
  const scored = candidates.map((v) => score(o, v, pose.kind)).sort((a, b) => a.cost - b.cost);
  const weights = scored.map((c) => Math.exp(-(c.cost - scored[0].cost) / 2));
  const total = weights.reduce((a, b) => a + b, 0);
  const probability = weights.map((w) => w / total);
  const best = scored[0], bestClass = viewClass(best.view.yawDeg);
  const rival = scored.findIndex((c) => viewClass(c.view.yawDeg) !== bestClass);
  const ambiguous = rival > 0 && probability[rival] >= AMBIGUITY_RATIO * probability[0];
  const forwardX = view === 'side-right' ? 1 : view === 'side-left' ? -1 : 0;
  const yawRad = best.view.yawDeg * Math.PI / 180;
  const turned = bestClass === 'three-quarter-front' || bestClass === 'three-quarter-rear';
  const residual = best.cost + 2 * Math.log(best.view.prior);
  const threeQuarter = turned && forwardX !== 0 && Math.sign(Math.sin(yawRad)) === forwardX
    && (source === 'override' || (probability[0] >= THREE_QUARTER_MIN_PROBABILITY && !ambiguous && residual <= MAX_FIT_RESIDUAL));

  // Leg root depths in the best view, normalised over the four legs.
  const legDepth: Record<string, number> = {};
  const legs = best.skeleton.parts.filter((p) => p.role === 'leg');
  const depths = legs.map((p) => best.projected.joints.get(p.from)!.depth - best.projected.torso.depth);
  const maxDepth = Math.max(1e-6, ...depths.map(Math.abs));
  legs.forEach((p, i) => {
    const id = layoutIdFor(p.id, view, best.view);
    if (id) legDepth[id] = depths[i] / maxDepth;
  });

  // Debug: the plan in document px, with each bone matched to the drawn part it explains.
  const X = (x: number) => best.tx + best.s * x, Y = (y: number) => best.ty + best.s * y;
  const jointIds = [...best.projected.joints.keys()];
  const jointIndex = new Map(jointIds.map((id, i) => [id, i]));
  const drawn = new Map(parts.map((p) => [p.id, p]));
  const sideFor = (layoutId: string | null): 'near' | 'far' | 'left' | 'right' | 'center' => {
    const m = layoutId ? /-(near|far|left|right)$/.exec(layoutId) : null;
    return m ? m[1] as 'near' | 'far' | 'left' | 'right' : 'center';
  };
  const anchorEntries = [...best.projected.anchors.entries()];
  const rumpAt = best.projected.anchors.get('rump')!, neckAt = best.projected.anchors.get('neck-base')!;
  const debug: ReferenceFit['debug'] = {
    jointIds,
    joints: Float32Array.from(jointIds.flatMap((id) => { const p = best.projected.joints.get(id)!; return [X(p.x), Y(p.y), p.depth]; })),
    bones: best.skeleton.parts.map((p) => {
      const layoutId = layoutIdFor(p.id, view, best.view);
      const part = layoutId ? drawn.get(layoutId) : undefined;
      return { part: p.id, partId: part ? part.id : layoutId, from: jointIndex.get(p.from)!, to: jointIndex.get(p.to)!, side: part ? sideOf(part) === 'center' ? sideFor(layoutId) : sideOf(part) : sideFor(layoutId), status: part ? 'observed' as const : 'hidden' as const };
    }),
    anchors: anchorEntries.map(([name]) => {
      const owner = best.skeleton.parts.find((q) => q.parent && (q.from === name || (name.startsWith('head-top-') && q.from === name.replace('head-top-', 'ear-'))
        || (name === 'neck-base' && (q.role === 'head' || q.role === 'neck') && q.parent === 'torso')
        || (name === 'face' && q.role === 'muzzle')));
      const layoutId = owner ? layoutIdFor(owner.id, view, best.view) : null;
      const part = layoutId ? drawn.get(layoutId) : undefined;
      return { name, partId: part?.id ?? null, drawnAt: part ? Float32Array.from(part.pivot) : null };
    }),
    anchorPoints: Float32Array.from(anchorEntries.flatMap(([, p]) => [X(p.x), Y(p.y), p.depth])),
    forward: Float32Array.from([X(rumpAt.x), Y(rumpAt.y), X(neckAt.x), Y(neckAt.y)]),
  };
  const proportionsOut: Record<string, number> = {};
  for (const [k, v] of Object.entries(best.params)) if (typeof v === 'number' && Number.isFinite(v)) proportionsOut[k] = Math.round(v * 100) / 100;
  return {
    info: {
      plan: 'quadruped', view: { label: best.view.label, yawDeg: best.view.yawDeg, pitchDeg: best.view.pitchDeg },
      confidence: Math.round(probability[0] * 1000) / 1000, ambiguous, fitError: Math.round(residual * 100) / 100,
      alternatives: scored.slice(0, 4).map((c, i) => ({ label: c.view.label, yawDeg: c.view.yawDeg, pitchDeg: c.view.pitchDeg, probability: Math.round(probability[i] * 1000) / 1000 })),
      pose, proportions: proportionsOut, source,
    },
    threeQuarter, facing: Math.cos(yawRad) * Math.cos(best.view.pitchDeg * Math.PI / 180), legDepth, debug, skeleton: best.skeleton, terms: best.terms,
  };
}

/** Every candidate viewpoint's cost terms, best first (diagnostics for tools and tests). */
export function scoreViews(parts: readonly LayoutPart[], view: AnatomyView, decorations: AnatomyDebug['decorations']): { label: string; cost: number; terms: Record<string, number> }[] {
  const o = observe(parts, decorations);
  if (!o) return [];
  const pose = classifyPose(parts, view).kind;
  return REFERENCE_VIEWS.map((v) => score(o, v, pose)).sort((a, b) => a.cost - b.cost)
    .map((c) => ({ label: c.view.label, cost: c.cost, terms: c.terms }));
}

/** Normalised camera depth of a direction in the fitted view (for tests and tools). */
export function cameraDepth(fit: ReferenceFit, v: Vec3): number {
  return toCamera(v, fit.info.view.yawDeg, fit.info.view.pitchDeg)[2];
}
