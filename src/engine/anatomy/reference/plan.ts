// Reference body plans: small parameterised 3D skeletons that carry anatomical knowledge (where parts
// attach, which way the animal faces, which limbs are on which side) without any detailed geometry.
// A plan never becomes the mesh. The drawing supplies every shape and proportion; the plan is projected
// into candidate views only to interpret the drawing (viewpoint, attachment anchors, hidden parts).
//
// Animal frame: +x forward (towards the head), +y up, +z the animal's left. Units: torso height = 1.
// Camera frame: +x image right, +y up, +z towards the viewer (image y = -camera y).
import type { AnatomyAnchor, AnatomyFamily, AnatomyPose, AnatomyRole, JointConstraint, Vec3 } from '../../types';

/** One proportion parameter: the default and the range a fit may use (wide: children exaggerate). */
export interface PlanParam { value: number; min: number; max: number; note: string }

/** One reference part: a bone between two joints with a round cross-section. */
export interface SkeletonPart {
  /** Plan part id: 'torso', 'head', 'leg-front-left', 'ear-right', 'tail', ... */
  id: string;
  role: AnatomyRole;
  parent: string | null;
  /** Anatomical side of the animal (not the viewer's): left, right or on the midplane. */
  side: 'left' | 'right' | 'center';
  /** Front or back limb pair; null for unpaired parts. */
  pair: 'front' | 'back' | null;
  anchor: AnatomyAnchor;
  /** Joint id the part grows from (its pivot) and the joint at its far end. */
  from: string;
  to: string;
  /** Half thickness, torso heights. */
  radius: number;
  /** Default depth / width of the cross-section (1 = round). */
  crossSection: number;
}

export interface Ellipsoid { center: Vec3; axes: [Vec3, Vec3, Vec3] }

export interface Skeleton {
  family: AnatomyFamily;
  pose: AnatomyPose;
  joints: Map<string, Vec3>;
  parts: SkeletonPart[];
  /** Named attachment anchors on parent surfaces (shoulder-left, hip-right, rump, neck-base, ...). */
  anchors: Map<string, Vec3>;
  /** Eye positions and outward surface normals (used to predict how many eyes a view shows). */
  eyes: { at: Vec3; normal: Vec3 }[];
  torso: Ellipsoid;
  head: Ellipsoid;
}

export interface BodyPlan<P extends string = string> {
  family: AnatomyFamily;
  name: string;
  params: Record<P, PlanParam>;
  /** Joint limits per role, in the rig's local part frame (see AnatomyPart.rotation). */
  joint(role: AnatomyRole, frontView: boolean): JointConstraint;
  /** Instantiates the skeleton for these proportions (missing keys take defaults) and pose. */
  build(params: Partial<Record<P, number>>, pose: AnatomyPose): Skeleton;
}

/** A viewpoint. yaw: 0 = the animal faces the viewer, +90 = it faces image right, 180 = from behind. */
export interface ReferenceView { label: string; yawDeg: number; pitchDeg: number; prior: number }

export type ViewClass = 'front' | 'three-quarter-front' | 'side' | 'three-quarter-rear' | 'rear';

export function viewClass(yawDeg: number): ViewClass {
  // Angle away from facing the viewer: 0 = faces the viewer, 180 = faces away.
  const away = Math.abs(((yawDeg % 360) + 540) % 360 - 180);
  if (away < 22.5) return 'front';
  if (away < 67.5) return 'three-quarter-front';
  if (away <= 112.5) return 'side';
  if (away <= 157.5) return 'three-quarter-rear';
  return 'rear';
}

/**
 * Candidate viewpoints. Priors reflect children's drawings: side views and front views dominate,
 * three-quarter views are rarer, views from behind rarer still, slightly elevated views occasional.
 */
export const REFERENCE_VIEWS: readonly ReferenceView[] = [
  { label: 'front', yawDeg: 0, pitchDeg: 0, prior: 0.2 },
  { label: 'side, facing right', yawDeg: 90, pitchDeg: 0, prior: 0.2 },
  { label: 'side, facing left', yawDeg: -90, pitchDeg: 0, prior: 0.2 },
  { label: 'three-quarter front, facing right', yawDeg: 45, pitchDeg: 0, prior: 0.07 },
  { label: 'three-quarter front, facing left', yawDeg: -45, pitchDeg: 0, prior: 0.07 },
  { label: 'three-quarter rear, facing right', yawDeg: 135, pitchDeg: 0, prior: 0.02 },
  { label: 'three-quarter rear, facing left', yawDeg: -135, pitchDeg: 0, prior: 0.02 },
  { label: 'rear', yawDeg: 180, pitchDeg: 0, prior: 0.02 },
  { label: 'front, from above', yawDeg: 0, pitchDeg: 25, prior: 0.04 },
  { label: 'side, facing right, from above', yawDeg: 90, pitchDeg: 25, prior: 0.04 },
  { label: 'side, facing left, from above', yawDeg: -90, pitchDeg: 25, prior: 0.04 },
  { label: 'three-quarter front, facing right, from above', yawDeg: 45, pitchDeg: 25, prior: 0.04 },
  { label: 'three-quarter front, facing left, from above', yawDeg: -45, pitchDeg: 25, prior: 0.04 },
];

/** Animal-frame vector to camera frame for a viewpoint (orthographic; see the file header). */
export function toCamera(v: Vec3, yawDeg: number, pitchDeg: number): Vec3 {
  const y = yawDeg * Math.PI / 180, p = pitchDeg * Math.PI / 180;
  const s = Math.sin(y), c = Math.cos(y);
  // forward (1,0,0) -> (sin y, 0, cos y); left (0,0,1) -> (cos y, 0, -sin y); up stays up.
  const x = v[0] * s + v[2] * c, yy = v[1], z = v[0] * c - v[2] * s;
  // Elevated camera: the animal's up tilts towards the viewer.
  return [x, yy * Math.cos(p) - z * Math.sin(p), yy * Math.sin(p) + z * Math.cos(p)];
}

export interface ProjectedPoint { x: number; y: number; depth: number }
export interface ProjectedBox { cx: number; cy: number; hw: number; hh: number; depth: number }

/** A skeleton seen from one viewpoint: image px-like units (y down), torso height = 1. */
export interface ProjectedSkeleton {
  view: ReferenceView;
  joints: Map<string, ProjectedPoint>;
  anchors: Map<string, ProjectedPoint>;
  torso: ProjectedBox;
  head: ProjectedBox;
  /** Eyes whose surface faces the viewer. */
  eyes: ProjectedPoint[];
}

/** Eyes whose surface normal faces the camera by at least this (cosine) are visible. */
export const EYE_VISIBLE = 0.05;

export function projectPoint(v: Vec3, view: ReferenceView): ProjectedPoint {
  const [x, y, z] = toCamera(v, view.yawDeg, view.pitchDeg);
  return { x, y: -y, depth: z };
}

function projectEllipsoid(e: Ellipsoid, view: ReferenceView): ProjectedBox {
  const c = projectPoint(e.center, view);
  let hw = 0, hh = 0;
  for (const a of e.axes) {
    const q = toCamera(a, view.yawDeg, view.pitchDeg);
    hw += q[0] * q[0]; hh += q[1] * q[1];
  }
  return { cx: c.x, cy: c.y, hw: Math.sqrt(hw), hh: Math.sqrt(hh), depth: c.depth };
}

export function projectSkeleton(s: Skeleton, view: ReferenceView): ProjectedSkeleton {
  const joints = new Map<string, ProjectedPoint>(), anchors = new Map<string, ProjectedPoint>();
  for (const [id, v] of s.joints) joints.set(id, projectPoint(v, view));
  for (const [id, v] of s.anchors) anchors.set(id, projectPoint(v, view));
  const eyes = s.eyes.filter((e) => toCamera(e.normal, view.yawDeg, view.pitchDeg)[2] > EYE_VISIBLE).map((e) => projectPoint(e.at, view));
  return { view, joints, anchors, torso: projectEllipsoid(s.torso, view), head: projectEllipsoid(s.head, view), eyes };
}

// Small vector helpers shared by the plans.
export const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
/** Rotation about the animal's lateral (z) axis, positive raises the front (+x) end. */
export function pitchAbout(v: Vec3, origin: Vec3, deg: number): Vec3 {
  const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  const x = v[0] - origin[0], y = v[1] - origin[1];
  return [origin[0] + x * c - y * s, origin[1] + x * s + y * c, v[2]];
}
