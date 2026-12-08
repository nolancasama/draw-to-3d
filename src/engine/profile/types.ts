/**
 * Profile solids — vector-input contract (additive, versioned separately from the
 * raster `convert()` contract in ../types.ts, which is unchanged).
 *
 * A profile is a closed 2D outline (plus optional holes) in metres on the XY plane,
 * +Y up. It is extruded along Z, centred on z = 0. Coordinates are kept exactly as
 * given: there is no recentring, so a host can place several profiles in one frame.
 *
 * Every array is plain JSON data so the same request/result can be produced by the
 * GDScript port in godot/addons/draw_to_3d and compared with conformance fixtures.
 */
import type { Diagnostic, Vec3 } from '../types';

export const PROFILE_FORMAT_VERSION = 1;

export type Pt = [number, number];

/**
 * solid  — material fills the whole extruded profile.
 * shell  — closed hollow body: walls along every outline edge plus two side plates.
 * open   — like shell, but outer-outline edges whose outward normal points within
 *          `openAngleDeg` of +Y have no wall, so the cavity is open at the top.
 * panel  — a solid whose depth is its thickness (thin plate in the XY plane).
 */
export type ConstructionKind = 'solid' | 'shell' | 'open' | 'panel';

export interface ProfileConstruction {
  kind: ConstructionKind;
  /** Wall and plate thickness in metres (shell/open). */
  wall?: number;
  /** Open-edge cone half-angle around +Y in degrees (open). Default 45. */
  openAngleDeg?: number;
}

export interface ProfileLimits {
  /** Total points over all rings after cleaning. Default 512. */
  maxPoints?: number;
  /** Convex collision pieces. Default 256. */
  maxPieces?: number;
}

export interface ProfileRequest {
  outer: Pt[];
  holes?: Pt[][];
  /** Extent along Z in metres, centred on z = 0. */
  depth: number;
  construction?: ProfileConstruction;
  densityKgPerM3: number;
  /** Closed-ring Douglas–Peucker tolerance in metres. 0 / absent = none. */
  simplifyTolerance?: number;
  /** Side normals are smoothed across corners flatter than this. Default 30. */
  smoothAngleDeg?: number;
  limits?: ProfileLimits;
}

export interface ProfileMesh {
  positions: number[];
  normals: number[];
  /** CCW = outward. */
  indices: number[];
}

/** A convex collision piece: its points' convex hull is the collider. */
export interface ConvexPiece {
  /** xyz triples. */
  points: number[];
  volume: number;
  role: 'body' | 'wall' | 'plate';
}

export interface ProfileProperties {
  bounds: { min: Vec3; max: Vec3 };
  dimensions: Vec3;
  /** Outline area minus holes, m². */
  profileArea: number;
  /** profileArea × depth. */
  enclosedVolume: number;
  /** Volume actually occupied by material (sum of convex pieces), m³. */
  materialVolume: number;
  /** Hollow capacity for shell/open (enclosed − material), 0 for solid/panel. */
  interiorVolume: number;
  mass: number;
  centerOfMass: Vec3;
  /** Row-major 3×3 inertia tensor about the centre of mass, kg·m². */
  inertiaTensor: number[];
  /** Outer envelope: two profile faces plus every ring's perimeter × depth. */
  surfaceArea: number;
  /** Projection along X: (maxY − minY) × depth. */
  frontalArea: number;
  /** Projection along Y: (maxX − minX) × depth. */
  topArea: number;
}

export interface ProfileResult {
  ok: boolean;
  formatVersion: number;
  /** The construction actually built (a shell may fall back to solid; see diagnostics). */
  construction: ConstructionKind;
  /** Cleaned rings: outer CCW, holes CW. */
  outer: Pt[];
  holes: Pt[][];
  mesh: ProfileMesh;
  collision: ConvexPiece[];
  properties: ProfileProperties | null;
  /** Bounding-box face centres and centre, keyed '+x' '-x' '+y' '-y' '+z' '-z' 'center'. */
  anchors: Record<string, Vec3>;
  diagnostics: Diagnostic[];
}
