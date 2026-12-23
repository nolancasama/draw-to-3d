// The quadruped reference body plan: one deformable skeleton shared by dogs, cats, horses, dachshunds
// and the other four-legged animals. Proportions are parameters, so a horse (long legs, long neck),
// a cat and a dachshund (long torso, short legs) are the same plan with different values.
import type { AnatomyPose, AnatomyRole, JointConstraint, Vec3 } from '../../types';
import { add3, pitchAbout, type BodyPlan, type Skeleton, type SkeletonPart } from './plan';

export type QuadrupedParam = 'torsoLength' | 'torsoWidth' | 'headSize' | 'neckLength' | 'legLength'
  | 'tailLength' | 'tailLift' | 'earSize' | 'muzzleLength';

/**
 * Tail root height on the rump, as a share of the torso's drawn height measured from its top
 * (0.37: a little above the middle of the rear end, where the tail emerges from the pelvis).
 */
export const RUMP_HEIGHT_SHARE = 0.37;
/** Rump depth behind the torso's midplane as a share of its half-depth: front views (the rump is the far end). */
export const FRONT_RUMP_DEPTH_SHARE = 0.55;
/** ... and side views (the tail emerges on the midplane, slightly behind the near flank's curve). */
export const SIDE_RUMP_DEPTH_SHARE = 0.2;
/** Limb roots sit this far in from each end of the torso, as a share of its length. */
const LIMB_INSET = 0.17;
/** Limb roots sit this far out from the midplane, as a share of the torso's half-width. */
const LIMB_SPREAD = 0.6;

/** Joint limits per role. The rig (build.ts) reads them from here. */
export function quadrupedJoint(role: AnatomyRole, frontView: boolean): JointConstraint {
  switch (role) {
    case 'head': return { kind: 'ball', swingDeg: 40, twistDeg: 30 };
    case 'neck': return { kind: 'ball', swingDeg: 30, twistDeg: 20 };
    case 'leg': return frontView ? { kind: 'hinge', axis: [1, 0, 0], minDeg: -30, maxDeg: 30 } : { kind: 'hinge', axis: [0, 0, 1], minDeg: -60, maxDeg: 60 };
    case 'tail': return { kind: 'ball', swingDeg: 70, twistDeg: 20 };
    case 'ear': return { kind: 'hinge', axis: [0, 0, 1], minDeg: -20, maxDeg: 20 };
    default: return { kind: 'fixed' };
  }
}

export const QUADRUPED_PLAN: BodyPlan<QuadrupedParam> = {
  family: 'quadruped',
  name: 'Quadruped',
  params: {
    torsoLength: { value: 1.8, min: 0.5, max: 4.5, note: 'Torso length, front to rear, in torso heights.' },
    torsoWidth: { value: 0.8, min: 0.35, max: 1.6, note: 'Torso width, left to right.' },
    headSize: { value: 0.75, min: 0.25, max: 3, note: 'Head diameter.' },
    neckLength: { value: 0.2, min: 0, max: 2, note: 'Visible neck length (0 = the head sits on the torso).' },
    legLength: { value: 0.9, min: 0.05, max: 3, note: 'Leg length below the torso.' },
    tailLength: { value: 0.8, min: 0, max: 3.5, note: 'Tail length.' },
    tailLift: { value: 35, min: -80, max: 90, note: 'Tail angle above horizontal, degrees.' },
    earSize: { value: 0.3, min: 0, max: 1.5, note: 'Ear height.' },
    muzzleLength: { value: 0.3, min: 0, max: 1.2, note: 'Muzzle length beyond the head.' },
  },
  joint: quadrupedJoint,
  build(params, pose) { return buildQuadruped(params, pose); },
};

function value(params: Partial<Record<QuadrupedParam, number>>, key: QuadrupedParam): number {
  const p = QUADRUPED_PLAN.params[key], v = params[key];
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(p.min, Math.min(p.max, v)) : p.value;
}

function buildQuadruped(params: Partial<Record<QuadrupedParam, number>>, pose: AnatomyPose): Skeleton {
  const L = value(params, 'torsoLength'), W = value(params, 'torsoWidth'), Hs = value(params, 'headSize');
  const N = value(params, 'neckLength'), Ll = value(params, 'legLength'), T = value(params, 'tailLength');
  const lift = value(params, 'tailLift') * Math.PI / 180, E = value(params, 'earSize'), M = value(params, 'muzzleLength');
  // Standing rest pose: torso centred above the feet at y = Ll + 0.5.
  const legTop = 0.15, cy = Ll + 0.5;
  const joints = new Map<string, Vec3>();
  const torsoCenter: Vec3 = [0, cy, 0];
  const lateral = LIMB_SPREAD * W / 2, fx = L / 2 - LIMB_INSET * L;
  joints.set('torso', torsoCenter);
  for (const side of ['left', 'right'] as const) {
    const z = side === 'left' ? lateral : -lateral;
    joints.set(`shoulder-${side}`, [fx, cy - 0.5 + legTop, z]);
    joints.set(`hip-${side}`, [-fx, cy - 0.5 + legTop, z]);
  }
  joints.set('rump', [-L / 2, cy + 0.5 - RUMP_HEIGHT_SHARE, 0]);
  joints.set('neck-base', [L / 2 - 0.08 * L, cy + 0.3, 0]);
  const neckTop = add3(joints.get('neck-base')!, [N * 0.5, N * 0.87, 0]);
  joints.set('neck-top', neckTop);
  let head: Vec3 = add3(neckTop, [Hs * 0.3, Hs * 0.25, 0]);
  // Torso pitch about the hips (sitting raises the front end).
  let torsoPitch = 0;
  if (pose === 'sitting') torsoPitch = 45;
  else if (pose === 'jumping') torsoPitch = 10;
  const pivot = joints.get('hip-left')!;
  const pitch = (v: Vec3) => torsoPitch ? pitchAbout(v, [pivot[0], pivot[1], 0], torsoPitch) : v;
  for (const id of ['torso', 'shoulder-left', 'shoulder-right', 'rump', 'neck-base', 'neck-top']) joints.set(id, pitch(joints.get(id)!));
  head = pitch(head);
  joints.set('head', head);
  // Lying: the torso rests on the ground.
  const drop = pose === 'lying' ? Ll : 0;
  if (drop) for (const [id, v] of joints) joints.set(id, [v[0], v[1] - drop, v[2]]);
  if (drop) head = joints.get('head')!;

  // Feet per pose. The leg bones end at the foot joints.
  const swing = (deg: number, root: Vec3, length: number): Vec3 => {
    const r = deg * Math.PI / 180;
    return [root[0] + Math.sin(r) * length, root[1] - Math.cos(r) * length, root[2]];
  };
  for (const side of ['left', 'right'] as const) {
    const shoulder = joints.get(`shoulder-${side}`)!, hip = joints.get(`hip-${side}`)!;
    const legLen = Ll + legTop;
    const alt = side === 'left' ? 1 : -1;
    let front: Vec3, back: Vec3;
    switch (pose) {
      case 'sitting': front = [shoulder[0], 0, shoulder[2]]; back = [hip[0] + legLen * 0.6, hip[1] - 0.2, hip[2]]; break;
      case 'lying': front = swing(80, shoulder, legLen); back = swing(80, hip, legLen * 0.8); break;
      case 'walking': front = swing(20 * alt, shoulder, legLen); back = swing(-20 * alt, hip, legLen); break;
      case 'jumping': front = swing(60, shoulder, legLen); back = swing(-60, hip, legLen); break;
      default: front = swing(0, shoulder, legLen); back = swing(0, hip, legLen);
    }
    joints.set(`foot-front-${side}`, front);
    joints.set(`foot-back-${side}`, back);
  }
  const rump = joints.get('rump')!;
  // A direction, so it turns with the torso about the origin, not about the hips.
  const tailDir = pitchAbout([-Math.cos(lift), Math.sin(lift), 0], [0, 0, 0], torsoPitch);
  joints.set('tail-tip', [rump[0] + tailDir[0] * T, rump[1] + tailDir[1] * T, 0]);
  joints.set('muzzle-tip', add3(head, [Hs / 2 + M, -0.15 * Hs, 0]));
  for (const side of ['left', 'right'] as const) {
    const z = (side === 'left' ? 1 : -1) * 0.28 * Hs;
    joints.set(`ear-${side}`, add3(head, [-0.05 * Hs, 0.42 * Hs, z]));
    joints.set(`ear-tip-${side}`, add3(head, [-0.08 * Hs, 0.42 * Hs + E, z * 1.2]));
  }
  const anchors = new Map<string, Vec3>([
    ['shoulder-left', joints.get('shoulder-left')!], ['shoulder-right', joints.get('shoulder-right')!],
    ['hip-left', joints.get('hip-left')!], ['hip-right', joints.get('hip-right')!],
    ['rump', rump], ['neck-base', joints.get('neck-base')!],
    ['head-top-left', joints.get('ear-left')!], ['head-top-right', joints.get('ear-right')!],
    ['face', add3(head, [Hs / 2, -0.05 * Hs, 0])],
  ]);
  const eyes = (['left', 'right'] as const).map((side) => {
    const s = side === 'left' ? 1 : -1;
    // Eyes face mostly forward (children place them near the middle of a turned face).
    const normal: Vec3 = [0.8, 0.2, 0.565 * s];
    return { at: add3(head, [normal[0] * Hs / 2, normal[1] * Hs / 2, normal[2] * Hs / 2]), normal };
  });

  const neck = N > 0.05;
  const parts: SkeletonPart[] = [
    { id: 'torso', role: 'torso', parent: null, side: 'center', pair: null, anchor: 'root', from: 'rump', to: 'neck-base', radius: 0.5, crossSection: W },
    ...(neck ? [{ id: 'neck', role: 'neck' as const, parent: 'torso', side: 'center' as const, pair: null, anchor: 'neck-base' as const, from: 'neck-base', to: 'neck-top', radius: 0.18, crossSection: 1 }] : []),
    { id: 'head', role: 'head', parent: neck ? 'neck' : 'torso', side: 'center', pair: null, anchor: 'neck-base', from: neck ? 'neck-top' : 'neck-base', to: 'head', radius: Hs / 2, crossSection: 0.9 },
    { id: 'muzzle', role: 'muzzle', parent: 'head', side: 'center', pair: null, anchor: 'face', from: 'head', to: 'muzzle-tip', radius: 0.12 * Hs, crossSection: 1 },
    { id: 'tail', role: 'tail', parent: 'torso', side: 'center', pair: null, anchor: 'rump', from: 'rump', to: 'tail-tip', radius: 0.07, crossSection: 1 },
  ];
  for (const side of ['left', 'right'] as const) {
    parts.push(
      { id: `leg-front-${side}`, role: 'leg', parent: 'torso', side, pair: 'front', anchor: 'shoulder', from: `shoulder-${side}`, to: `foot-front-${side}`, radius: 0.12, crossSection: 1 },
      { id: `leg-back-${side}`, role: 'leg', parent: 'torso', side, pair: 'back', anchor: 'hip', from: `hip-${side}`, to: `foot-back-${side}`, radius: 0.13, crossSection: 1 },
      { id: `ear-${side}`, role: 'ear', parent: 'head', side, pair: null, anchor: 'head-top', from: `ear-${side}`, to: `ear-tip-${side}`, radius: 0.08, crossSection: 0.35 },
    );
  }
  // Torso ellipsoid: half-length along the (pitched) body axis, half-height, half-width.
  const r = torsoPitch * Math.PI / 180;
  const torsoC = joints.get('torso')!;
  return {
    family: 'quadruped', pose, joints, parts, anchors, eyes,
    torso: { center: torsoC, axes: [[Math.cos(r) * L / 2, Math.sin(r) * L / 2, 0], [-Math.sin(r) * 0.5, Math.cos(r) * 0.5, 0], [0, 0, W / 2]] },
    head: { center: head, axes: [[Hs / 2, 0, 0], [0, Hs / 2, 0], [0, 0, 0.45 * Hs]] },
  };
}
