/**
 * draw-to-3d engine — public data contract (FROZEN for Phase 1).
 *
 * Rules:
 * - No DOM, no Three.js, no Rapier imports anywhere under src/engine/.
 * - Every type here is plain data (structured-clone / JSON safe after typed-array
 *   conversion), so it can cross a Web Worker boundary and be consumed by other
 *   engines (e.g. a future Godot adapter).
 * - Changing anything in this file is a design decision: record it in
 *   DESIGN_DECISIONS.md and bump ENGINE_FORMAT_VERSION / PROJECT_FORMAT_VERSION
 *   where the serialized shape changes.
 *
 * Coordinate conventions (glTF-compatible):
 * - Document space: pixels, origin top-left, +x right, +y DOWN.
 * - World space: meters, right-handed, +Y up, +Z toward the viewer.
 *   The drawing's front face points +Z. Depth is centered on z = 0.
 *   Placement: the whole conversion (all parts together) is centered on its
 *   foreground bounding box in X, and its lowest point sits on y = 0.
 *   Parts keep their relative positions; no part is moved independently.
 * - UVs: glTF convention, (0,0) = top-left of the source image, v grows downward.
 *   Adapters must set texture.flipY = false (Three.js) accordingly.
 */

/**
 * 2 (2026-12-09): collision primitives, spines, reconstruction info, new methods.
 * 3 (2026-12-19): anatomical multipart reconstruction (AnatomyInfo, MeshPart.anatomyId,
 *   articulated/rig readiness). Additive: v2 consumers keep working.
 * 4 (2026-12-19): anatomical animals are one continuous skinned body (MeshPart.skin) plus any
 *   inferred far legs, instead of one mesh per part. Additive.
 * 5 (2026-12-20): anatomical animals are independent closed volumes, one mesh per part, joined by
 *   local flare collars (DESIGN_DECISIONS 2026-12-20). Additive: AnatomyDebug.volumes/joints,
 *   AnatomyPart.blendRadius; every part mesh carries a skin (own bone, parent in its collar).
 * 6 (2026-12-20): anatomy controls (ConversionSettings.anatomy, optional) and their debug data
 *   (AnatomyDebug.ink, originalTexture, volumes[].zones/halfDepthM, missing). Additive.
 * 7 (2026-12-20): head attachment controls (AnatomyControls.headBlend/headForward/headOverlap,
 *   optional in saved settings) and AnatomyDebug.attachments. Additive.
 * 8 (2026-12-22): occlusion-based depth order, anatomical anchors and orientation
 *   (AnatomyInfo.orientation/depthOrder, AnatomyPart.depthRank/side/anchor/inferredRoot,
 *   AnatomyDebug.occlusion/anchors/silhouette), and the experimental Poisson inflation control
 *   (AnatomyControls.poissonInflation, optional). Additive.
 * 9 (2026-12-22): hand corrections (ConversionSettings.anatomyOverrides, optional; occlusion
 *   evidence 'override'; AnatomyDebug.overrides). Additive.
 * 10 (2026-12-23): reference-guided anatomy (DESIGN_DECISIONS 2026-12-23). AnatomyInfo.reference,
 *   AnatomyDebug.reference, AnatomyControls.referenceGuidance (optional), AnatomyOverrides.viewYawDeg
 *   and .pose (optional), override report kinds 'viewpoint' and 'pose'. Additive.
 */
export const ENGINE_FORMAT_VERSION = 10;
export const PROJECT_FORMAT_VERSION = 1;

// ─── Basic types ────────────────────────────────────────────────────────────

/** 8-bit RGBA, each 0–255. */
export type RGBA = [number, number, number, number];
export interface Point { x: number; y: number }
export type Vec3 = [number, number, number];

/** RGBA8, row-major, top-left origin, data.length === width * height * 4. Non-premultiplied. */
export interface RasterImage { width: number; height: number; data: Uint8ClampedArray }

// ─── Editable drawing document ──────────────────────────────────────────────
// A document is an ordered list of operations per layer. Ops are replayed by the
// engine's deterministic pure-TS rasterizer (src/engine/raster/), so the same
// document produces the same pixels in Node, in a Worker and in every browser.
// The lab displays exactly these pixels; it never rasterizes with Canvas2D for
// anything that feeds conversion.

export type DrawOp =
  | { id: string; kind: 'stroke'; points: Point[]; width: number; color: RGBA }
  | { id: string; kind: 'erase'; points: Point[]; width: number }
  | { id: string; kind: 'line'; a: Point; b: Point; width: number; color: RGBA }
  | { id: string; kind: 'rect'; x: number; y: number; w: number; h: number; rotation: number;
      fill: RGBA | null; stroke: RGBA | null; strokeWidth: number }
  | { id: string; kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; rotation: number;
      fill: RGBA | null; stroke: RGBA | null; strokeWidth: number }
  /** Closed polygon; fill uses the non-zero rule. */
  | { id: string; kind: 'polygon'; points: Point[]; fill: RGBA | null; stroke: RGBA | null; strokeWidth: number }
  /** Flood fill on the pixels of THIS layer as replayed so far (layer-local, 4-connected). */
  | { id: string; kind: 'fill'; x: number; y: number; color: RGBA; tolerance: number }
  /** Places a decoded asset, scaled (bilinear) into the given rect. */
  | { id: string; kind: 'image'; assetId: string; x: number; y: number; w: number; h: number };

export interface Layer { id: string; name: string; visible: boolean; opacity: number; ops: DrawOp[] }

export interface AssetRef { id: string; mime: 'image/png' | 'image/jpeg'; dataUrl: string; width: number; height: number }

export interface DrawingDocument {
  width: number;
  height: number;
  /** Paper colour shown behind the drawing in the editor. NEVER part of the object. */
  paper: RGBA;
  layers: Layer[];
  /** Encoded assets, kept for saving. Decoding is the host's job (see ConvertRequest.assets). */
  assets: Record<string, AssetRef>;
}

// ─── Conversion settings ────────────────────────────────────────────────────

export type ProcessingPreset = 'assisted' | 'faithful' | 'custom';
export type QualityPreset = 'low' | 'medium' | 'high' | 'custom';

export interface ExtractionSettings {
  /** Pixels with alpha >= threshold are foreground. 1–255. */
  alphaThreshold: number;
  /** For imported photos/scans: treat colours near `color` as background. */
  backgroundKey: { color: RGBA; tolerance: number; connectedToBorderOnly: boolean } | null;
  /** Long side (px) of the analysis mask. The texture keeps full resolution. */
  analysisResolution: number;
  /** Douglas–Peucker tolerance, in document pixels. 0 = no simplification. */
  simplifyTolerance: number;
  /** Contour smoothing 0..1 (0 = none). */
  smoothing: number;
}

/** User-facing corrections. All are OFF in faithful mode. Each applied repair is logged. */
export interface RepairSettings {
  /** Morphological closing radius in document px (bridges small gaps). 0 = off. */
  closeGapsRadius: number;
  /** Remove foreground islands smaller than this many document px². 0 = off. */
  removeSpecksBelowArea: number;
  /** Fill holes smaller than this many document px². 0 = off. */
  fillHolesBelowArea: number;
  /** Fill background regions fully enclosed by foreground (turns outline drawings solid). */
  fillEnclosedRegions: boolean;
}

export type SideColoring = 'edge-sample' | 'solid';
export type BackFace = 'through' | 'solid';

export interface ExtrudeSettings {
  method: 'extrude';
  /** Total depth in meters. */
  depth: number;
  sideColoring: SideColoring;
  sideColor: RGBA;
  /** 'through': back shows the drawing as seen through the object (mirrored). */
  backFace: BackFace;
  backColor: RGBA;
}

/** Flat extrusion whose front and back edges are rounded (height field over the outline). */
export interface BevelSettings {
  method: 'bevel';
  /** Total depth in meters. */
  depth: number;
  /** Bevel radius in meters (at most half the depth). Narrow parts get a smaller bevel automatically. */
  bevelSize: number;
  /** Steps across the rounded edge (1 = chamfer). */
  bevelSegments: number;
  sideColoring: SideColoring;
  sideColor: RGBA;
  backFace: BackFace;
  backColor: RGBA;
}

/** A true sphere fitted to a round outline. */
export interface SphereSettings {
  method: 'sphere';
  /** Segments around the silhouette (latitude rings = segments / 4). */
  segments: number;
  backFace: BackFace;
  backColor: RGBA;
}

/** Axis used by rotational methods. 'principal' = the outline's long axis. */
export type RevolveAxis = 'vertical' | 'horizontal' | 'principal';

/** A rounded solid of revolution about the outline's long axis (egg, melon, potato). */
export interface EllipsoidSettings {
  method: 'ellipsoid';
  /** 'drawn' follows the drawn width along the axis (keeps an egg's narrow end); 'fitted' uses a perfect ellipse. */
  profile: 'drawn' | 'fitted';
  axis: RevolveAxis;
  /** Depth of the cross-section relative to its drawn width (1 = round). */
  depthRatio: number;
  /** Segments around the axis (also stations along it). */
  segments: number;
  backFace: BackFace;
  backColor: RGBA;
}

/** Rotational solid (bottle, vase) or hollow container (cup, bowl) from the drawn profile. */
export interface LatheSettings {
  method: 'lathe';
  axis: RevolveAxis;
  depthRatio: number;
  segments: number;
  /** Hollow container with an opening, interior cavity and bottom. */
  hollow: boolean;
  /** Wall thickness in meters (hollow only). */
  wallThickness: number;
  /** Which end of the axis is open (hollow only). 'top' = the end higher on the page. */
  openEnd: 'top' | 'bottom';
  backFace: BackFace;
  backColor: RGBA;
}

/** Organic inflation: thicker toward the inside of the outline, thin at its edge. */
export interface InflateSettings {
  method: 'inflate';
  /** Thickness at the widest point, relative to the outline's widest inscribed diameter (1 = as thick as wide). */
  thickness: number;
  /** 1 = round (circular cross-section near the edge), 0 = cone. */
  roundness: number;
  /** Interior sample points across the long side of the drawing. */
  resolution: number;
  backFace: BackFace;
  backColor: RGBA;
}

/** Curved tube along the drawing's centre line (snake, worm, rope). */
export interface TubeSettings {
  method: 'tube';
  /** Cross-section depth relative to its drawn width (1 = round). */
  depthRatio: number;
  /** Segments around the tube. */
  segments: number;
  backFace: BackFace;
  backColor: RGBA;
}

/** Union of every working method. */
export type MethodSettings = ExtrudeSettings | BevelSettings | SphereSettings | EllipsoidSettings | LatheSettings | InflateSettings | TubeSettings;
export type ConversionMethod = MethodSettings['method'];

/** Appearance and physics are separate: painting something silver changes neither density nor metalness. */
export interface MaterialSettings { densityKgPerM3: number; roughness: number; metalness: number; opacity: number }

export interface LimitSettings {
  maxInputPixels: number;
  maxContourPoints: number;
  maxTriangles: number;
  /** Worker-side wall clock budget; the client terminates the job past this. */
  timeoutMs: number;
}

export interface ConversionSettings {
  preset: ProcessingPreset;
  quality: QualityPreset;
  /** World size of one document pixel. */
  metersPerPixel: number;
  extraction: ExtractionSettings;
  repairs: RepairSettings;
  method: MethodSettings;
  material: MaterialSettings;
  limits: LimitSettings;
  /** v6: anatomical reconstruction controls. Absent = DEFAULT_ANATOMY_CONTROLS. */
  anatomy?: AnatomyControls;
  /** v9: hand corrections to the anatomical interpretation of this drawing. Absent = none. */
  anatomyOverrides?: AnatomyOverrides;
}

/**
 * v9: hand corrections, applied to the 2D analysis before building, so the semantic reconstruction is
 * regenerated (not polygons moved). Parts are named by a point inside them (document px), because region
 * numbering may change when the drawing changes; an override whose point no longer lies inside a labelled
 * region is ignored and reported. Every override that is applied, or ignored, is listed in
 * AnatomyInfo.inferred and AnatomyDebug.overrides.
 */
export interface AnatomyOverrides {
  /**
   * Re-label the region containing `at`. role 'none' merges it back into its neighbour (not a part).
   * side picks near/far (side views) or left/right (front views) for legs and ears.
   */
  parts?: { at: [number, number]; role: AnatomyRole | 'none'; side?: 'near' | 'far' | 'left' | 'right' }[];
  /** Force a depth relation: the part containing `front` is nearer the viewer than the one containing `back`. */
  depth?: { front: [number, number]; back: [number, number] }[];
  /** Re-attach the part containing `at` to the part containing `parent` (never creates a cycle; ignored if it would). */
  attach?: { at: [number, number]; parent: [number, number] }[];
  /** Move the anatomical root (pivot) of the part containing `at` to `pivot`, document px. */
  pivots?: { at: [number, number]; pivot: [number, number] }[];
  /** Override the detected view. */
  view?: AnatomyView;
  /**
   * v10: the drawing's viewpoint for the reference body plan, degrees: 0 = the animal faces the viewer,
   * +90 = it faces image right, ±45 three-quarter front, 180 from behind. Overrides the fitted viewpoint.
   */
  viewYawDeg?: number;
  /** v10: the pose shown in the drawing, overriding the classified pose. */
  pose?: AnatomyPose;
}

/**
 * v6: anatomical reconstruction controls, each 0..1. None changes the 2D analysis, and none changes
 * the triangle budget. inkRemoval changes only the texture; normalSmoothing only the normals.
 */
export interface AnatomyControls {
  /** Construction (and outline) ink removed from the texture: 0 = kept, 1 = fully replaced. Never marks. */
  inkRemoval: number;
  /** How deeply limbs, ears and the tail sink into their parent volume. */
  partOverlap: number;
  /** Geometric fillet at contacts (not skin weights): 0 = pressed volumes with a crease, 1 = smooth. */
  jointBlend: number;
  /** Ear depth: 0 = thin, 1 = thick, always tapered towards the tip. */
  earInflation: number;
  /** How much of a head, torso or neck is completed behind its neighbour: 0 = drawn region only. */
  hiddenCompletion: number;
  /** Shading continuity across contacts (normals only, geometry unchanged). */
  normalSmoothing: number;
  /**
   * v7, head joints only (head to torso or neck), in place of jointBlend: geometric fillet strength.
   * 0 = two independent rounded volumes pressed together with a crease; 1 = a stronger local fillet.
   */
  headBlend: number;
  /**
   * v7: head depth offset towards the viewer, as a share of its safe range (the offset that still leaves
   * the head pressed into its parent). Front views only: in a side view the animal's forward direction
   * lies in the drawing plane, and moving the head there would change the drawn silhouette.
   */
  headForward: number;
  /**
   * v7: how far the head and its parent interpenetrate: scales the hidden contour completion between
   * them, and the minimum depth by which the head stays pressed into its parent (front views).
   */
  headOverlap: number;
  /**
   * v8, experimental (DESIGN_DECISIONS 2026-12-22): blends each part's cross-section height from the
   * existing local-radius round profile (0) towards a Monster Mash-style Poisson inflation profile
   * (1: solve Δf = -c inside the part, f = 0 on its outline, height ∝ √f). Optional in saved settings;
   * absent = 0, the existing profile. Changes geometry only, never the 2D analysis or the texture.
   */
  poissonInflation?: number;
  /**
   * v10 (DESIGN_DECISIONS 2026-12-23): how far the fitted reference body plan places what the drawing
   * cannot show: hidden hind legs in front views, and head, leg and rump depth in confident
   * three-quarter views. 0 = drawing-only placement as in v9 (the tail-root fix of 2026-12-23 applies at
   * every setting); 1 = full guidance.
   * Never changes the 2D analysis, the drawn silhouette or the texture. Optional; absent = 1.
   */
  referenceGuidance?: number;
}

// ─── Conversion request / result ────────────────────────────────────────────

export interface ConvertRequest {
  drawing: DrawingDocument | RasterImage;
  /** Decoded pixels for every assetId used by 'image' ops. */
  assets?: Record<string, RasterImage>;
  settings: ConversionSettings;
  /** Include intermediate stages (masks, contours, 2D triangulation). Costs memory. */
  debug?: boolean;
}

export type FaceGroup = 'front' | 'back' | 'side';

export interface MeshValidation {
  /** No boundary edges (every edge used by exactly two triangles). */
  closed: boolean;
  manifold: boolean;
  consistentWinding: boolean;
  /** Signed volume > 0 with CCW-outward triangles. */
  outwardOriented: boolean;
  boundaryEdges: number;
  nonManifoldEdges: number;
  degenerateTriangles: number;
  nonFiniteValues: number;
}

/** A measurement that may be unavailable (e.g. volume of a non-closed mesh). Never fake a value. */
export type Measured<T> = { available: true; value: T } | { available: false; reason: string };

export interface Bounds { min: Vec3; max: Vec3 }

export interface PhysicalProperties {
  bounds: Bounds;
  /** max - min, meters. */
  dimensions: Vec3;
  surfaceArea: number;
  volume: Measured<number>;
  mass: Measured<number>;
  centerOfMass: Measured<Vec3>;
  /** Row-major 3x3 inertia tensor about the centre of mass, kg·m². Uniform density. */
  inertiaTensor: Measured<number[]>;
}

export interface MeshPart {
  /** Stable for identical input: `part-<componentIndex>`. */
  id: string;
  /** Index of the disconnected foreground component, or of a detected semantic part in multipart reconstruction. */
  componentIndex: number;
  positions: Float32Array;   // xyz, meters, world space
  normals: Float32Array;     // xyz, unit length
  uvs: Float32Array;         // uv into ConversionResult.texture
  indices: Uint32Array;      // CCW = outward
  /** Contiguous index ranges per face group (start/count in indices). */
  groups: { group: FaceGroup; start: number; count: number }[];
  validation: MeshValidation;
  properties: PhysicalProperties;
  /** Hollow containers only: volume of the open interior cavity, m³. */
  capacity?: number;
  /** Anatomical reconstruction only: the AnatomyPart.id this mesh belongs to (for a skinned body, its root). */
  anatomyId?: string;
  /**
   * Anatomical reconstruction only: per-vertex skinning, 4 influences per vertex. `joints` index
   * ConversionResult.anatomy.parts; `weights` sum to 1. v5: present on every anatomical part mesh;
   * a vertex is weighted 1 to its own part except in the joint collar, where it blends to the parent.
   */
  skin?: { joints: Uint16Array; weights: Float32Array };
}

/**
 * Collision primitives in world space (meters). Hosts build their own physics shapes from these.
 * 'triangle-mesh' means "use the part's render mesh"; `convex` says whether it is convex.
 */
export type CollisionShape =
  | { kind: 'sphere'; partId: string; center: Vec3; radius: number }
  | { kind: 'capsule'; partId: string; a: Vec3; b: Vec3; radius: number }
  /** Convex hull of the given points (xyz triples). */
  | { kind: 'convex-hull'; partId: string; points: number[] }
  | { kind: 'triangle-mesh'; partId: string; convex: boolean };

/** Centre line of an elongated body (tube method): animation-ready segment chain. */
export interface SpineData {
  partId: string;
  /** xyz triples, world meters, head (first) to tail (last). */
  points: number[];
  /** Body radius at each point, meters. */
  radii: number[];
}

export type Severity = 'info' | 'warning' | 'error';

export interface Diagnostic {
  severity: Severity;
  /** Stable machine-readable code, e.g. 'EMPTY_DRAWING', 'OUTLINE_ONLY', 'LIMIT_TRIANGLES'. */
  code: string;
  message: string;
  suggestion?: string;
  componentIndex?: number;
}

export interface RepairRecord {
  /** e.g. 'close-gaps', 'remove-specks', 'fill-holes', 'fill-enclosed', 'smooth', 'drop-degenerate-ring'. */
  kind: string;
  /** 'requested' = user/preset correction; 'numerical' = minimal fix needed for valid geometry. */
  origin: 'requested' | 'numerical';
  description: string;
  /** Document px² or points affected, when meaningful. */
  amount?: number;
}

export interface StageTiming { stage: string; ms: number }

export interface Contour {
  /** Closed ring, xy pairs in document pixels, no repeated end point. */
  points: Float32Array;
  isHole: boolean;
  /** Index of the enclosing contour, -1 for top-level. */
  parent: number;
  depth: number;
  componentIndex: number;
}

export interface DebugStages {
  /** 0/1 foreground mask at analysis resolution, before repairs. */
  rawMask: { width: number; height: number; data: Uint8Array };
  /** Mask after repairs (identical to rawMask if none). */
  repairedMask: { width: number; height: number; data: Uint8Array };
  /** Analysis px -> document px scale. */
  maskScale: number;
  rawContours: Contour[];
  simplifiedContours: Contour[];
  /** 2D triangulation of each component's cap, document px. */
  capTriangulations: { componentIndex: number; positions: Float32Array; indices: Uint32Array }[];
  /** Anatomical reconstruction only (reconstruct() with debug): the 2D segmentation. */
  anatomy?: AnatomyDebug;
}

/** 2D segmentation behind an AnatomyInfo, for the lab's debug views. */
export interface AnatomyDebug {
  /**
   * Region label per analysis pixel (same grid and maskScale as repairedMask):
   * 0 = not part of any region, i = AnatomyDebug.regions[i - 1].
   */
  labels: { width: number; height: number; data: Uint16Array };
  regions: {
    /** AnatomyPart.id this region became, or null if it was absorbed or treated as decoration. */
    partId: string | null;
    /** Outer ring of the region, xy pairs, document px. */
    outline: Float32Array;
    areaPx: number;
    /** How the region was found. */
    cue: 'ink-enclosed' | 'constriction' | 'whole' | 'remainder';
  }[];
  /** Marks kept as surface detail (eyes, stripes, spots), document px boxes [x, y, w, h]. */
  decorations: { kind: 'eye' | 'marking'; box: [number, number, number, number] }[];
  /** Ink pixels removed from the texture because they were reconstructed as part boundaries. */
  boundaryInkPx: number;
  /**
   * v5, filled by the 3D build: the closed outline each part's volume was built from, document px.
   * completed = hidden contour inferred across the cut (head, torso, neck); extended = drawn region
   * buried into its parent (legs, tail, ears, muzzle); drawn = unchanged region.
   * `inferred` has one flag per ring point: 1 where that point lies on an inferred (hidden) contour.
   */
  volumes?: {
    partId: string; mode: 'completed' | 'extended' | 'drawn'; ring: Float32Array; inferred: Uint8Array;
    /**
     * v6: where the volume's outline came from, on an analysis-pixel crop (document px = (x + crop.x) * scale):
     * 0 outside, 1 drawn region, 2 hidden contour completion, 3 buried overlap into a neighbour,
     * 4 geometric joint fillet (jointBlend).
     */
    zones?: { x: number; y: number; width: number; height: number; scale: number; data: Uint8Array };
    /** v6: largest half-depth of this volume, metres (ear thickness and the like). */
    halfDepthM?: number;
  }[];
  /** v5, filled by the 3D build: each joint's pivot and the radius of its local blend, document px. */
  joints?: { partId: string; parentId: string; pivot: [number, number]; blendRadiusPx: number }[];
  /**
   * v7, filled by the 3D build for each head joint: how the head meets its parent. pivot in document px;
   * forwardM = depth offset applied (metres, along forwardDir, world space; 0 in side views);
   * filletRadiusPx = geometric blend radius (0 = pressed, no fillet); overlapPx = analysis pixels where
   * the two volumes' outlines overlap; minPenetrationM = the depth by which the head stays pressed in.
   */
  attachments?: {
    partId: string; parentId: string; treatment: 'pressed' | 'blended'; pivot: [number, number];
    forwardM: number; forwardDir: [number, number, number]; filletRadiusPx: number; overlapPx: number; minPenetrationM: number;
  }[];
  /**
   * v6: ink classes per texture pixel (texture grid): 0 none, 1 construction line between parts
   * (removed), 2 outer outline (removed), 3 intentional detail (eyes, whiskers, stripes: kept),
   * 4 ambiguous (ink-coloured near a join, kept).
   */
  ink?: { width: number; height: number; data: Uint8Array };
  /** v6: the texture before any ink was removed. */
  originalTexture?: RasterImage;
  /**
   * v6: analysis pixels of the animal silhouette (labels grid) that no part's volume covers:
   * 1 = missing. Absorbed regions and lost slivers show up here.
   */
  missing?: { width: number; height: number; data: Uint8Array };
  /**
   * v8: foreground/background relations between parts, inferred from contour evidence (T-junctions:
   * the occluder's outline runs on through the junction, the occluded part's outline stops there) and
   * anatomical priors for the view, merged per pair and made acyclic by cutting the weakest evidence
   * (after Monster Mash's depthInfAlgs / Palou 2013). `order` lists part ids nearest the viewer first.
   * at = document px of the junction for contour evidence. Inferred (hidden) parts are included.
   */
  occlusion?: {
    relations: { front: string; back: string; confidence: number; evidence: 'contour' | 'anatomy' | 'override'; at?: [number, number] }[];
    order: string[];
    /** Relations dropped to break contradictions, with the reason. */
    removed: { front: string; back: string; confidence: number; reason: string }[];
  };
  /**
   * v8: where each part attaches anatomically, document px. drawnPivot is the visible join (the cut);
   * pivot is the anatomical root actually used (different when the visible root is hidden, e.g. a tail
   * emerging from behind the rump).
   */
  anchors?: { partId: string; anchor: AnatomyAnchor; drawnPivot: [number, number]; pivot: [number, number] }[];
  /**
   * v8, render-and-compare: the built mesh projected back in the drawing's view (orthographic, the
   * document plane), compared with the drawn silhouette on the labels grid. iou in 0..1; missing = drawn
   * but not covered; extra = covered but not drawn (analysis px). Diagnostic only: corrections are not applied.
   */
  silhouette?: { iou: number; missingPx: number; extraPx: number; width: number; height: number; data: Uint8Array };
  /** v9: each hand correction from ConversionSettings.anatomyOverrides and what became of it. */
  overrides?: { kind: 'part' | 'depth' | 'attach' | 'pivot' | 'view' | 'viewpoint' | 'pose'; index: number; applied: boolean; partIds: string[]; reason: string }[];
  /**
   * v10: the fitted reference body plan projected into the drawing (document px). jointIds and joints
   * (x, y, depth per joint): the reference skeleton; bones join two joint indices; part = plan part;
   * status: observed (a drawn part matched it), inferred (the build adds it) or hidden (not drawn, not
   * built). anchors (x, y, depth per anchor in anchorPoints): attachment anchors and the drawn joins they
   * correspond to. forward: rump to neck base (x0, y0, x1, y1). depth: camera depth in torso heights
   * (positive = towards the viewer). Coordinates are typed arrays so results serialise byte-stably.
   */
  reference?: {
    jointIds: string[];
    joints: Float32Array;
    bones: { part: string; partId: string | null; from: number; to: number; side: 'near' | 'far' | 'left' | 'right' | 'center'; status: 'observed' | 'inferred' | 'hidden' }[];
    anchors: { name: string; partId: string | null; drawnAt: Float32Array | null }[];
    anchorPoints: Float32Array;
    forward: Float32Array;
  };
}

/**
 * v8: anatomical attachment region on the parent. shoulder/hip: front/rear legs; rump: tail; neck-base:
 * neck or head on the torso's front; head-top: ears; face: muzzle, eyes; root: the torso.
 */
export type AnatomyAnchor = 'root' | 'shoulder' | 'hip' | 'rump' | 'neck-base' | 'head-top' | 'face' | 'other';

// ─── Anatomical reconstruction ──────────────────────────────────────────────

/** Body plans. Only those listed in ANATOMY_FAMILIES_IMPLEMENTED (anatomy/) build parts. */
export type AnatomyFamily = 'quadruped' | 'bird' | 'fish' | 'serpentine' | 'upright' | 'elephant' | 'insect';

export type AnatomyRole =
  | 'torso' | 'head' | 'neck' | 'leg' | 'arm' | 'ear' | 'muzzle' | 'beak' | 'tail'
  | 'wing' | 'fin' | 'trunk' | 'segment' | 'body';

/** Which way the drawn animal faces the viewer. */
export type AnatomyView = 'side-left' | 'side-right' | 'front' | 'unknown';

/** v10: the pose a drawing shows, separate from the animal's body plan. */
export type AnatomyPose = 'standing' | 'sitting' | 'walking' | 'lying' | 'jumping';

/**
 * v10: the reference body plan fitted to the drawing. The plan supplies anatomy (where parts attach,
 * the facing direction, which limbs are hidden); the drawing supplies every shape and proportion.
 */
export interface AnatomyReference {
  plan: AnatomyFamily;
  /** Fitted viewpoint (see AnatomyOverrides.viewYawDeg); pitch > 0 = seen from above. */
  view: { label: string; yawDeg: number; pitchDeg: number };
  /** Probability of the fitted viewpoint among the candidates, 0..1. */
  confidence: number;
  /** True when a viewpoint of a different kind (e.g. side against three-quarter) is nearly as likely. */
  ambiguous: boolean;
  /**
   * How badly the best viewpoint explains the drawn parts: summed squared normalised feature errors
   * (0 = perfect). Above 8 the fit is poor and the build does not turn the animal for it.
   */
  fitError: number;
  /** The most likely viewpoints, best first, with probabilities. */
  alternatives: { label: string; yawDeg: number; pitchDeg: number; probability: number }[];
  pose: { kind: AnatomyPose; confidence: number; evidence: string[] };
  /** Proportions measured from the drawing, in torso heights (the plan never normalises them). */
  proportions: Record<string, number>;
  /** 'fitted' | 'override' | 'view-override': where the viewpoint came from. */
  source: 'fitted' | 'override' | 'view-override';
  /** referenceGuidance used by the build, and what the reference changed in it (plain English). */
  guidance: number;
  applied: string[];
}

/**
 * Joint limits in the part's local frame (see AnatomyPart.rotation).
 * hinge: rotation about `axis` within [minDeg, maxDeg]. ball: swing cone + twist about local +Y.
 */
export type JointConstraint =
  | { kind: 'fixed' }
  | { kind: 'hinge'; axis: Vec3; minDeg: number; maxDeg: number }
  | { kind: 'ball'; swingDeg: number; twistDeg: number };

/** One anatomical part: a mesh plus the rig data a procedural animator needs. */
export interface AnatomyPart {
  /** Stable, readable: 'torso', 'head', 'leg-front-near', 'leg-back-far', 'ear-left', 'tail', ... */
  id: string;
  role: AnatomyRole;
  /** MeshPart.id of this part's geometry. */
  meshPartId: string;
  /** AnatomyPart.id of the parent, null for the root (the torso). */
  parent: string | null;
  /** Joint position in the rest pose, world metres. The part rotates about this point. */
  pivot: Vec3;
  /** Point on the parent's surface the part attaches to, world metres (null for the root). */
  attach: Vec3 | null;
  /**
   * Rest orientation of the part's local frame as a unit quaternion [x, y, z, w].
   * Local +Y runs from the pivot along the part, away from the parent; local +Z is the
   * world +Z (toward the viewer) made orthogonal.
   */
  rotation: [number, number, number, number];
  /** Length along local +Y from the pivot to the far end, metres. */
  length: number;
  joint: JointConstraint;
  /** 'drawn' = segmented from the drawing; 'inferred' = hidden anatomy added (e.g. far legs). */
  source: 'drawn' | 'inferred';
  /** Method used for this part's geometry. */
  method: ConversionMethod;
  /** 0..1, how sure the segmentation and labelling are about this part. */
  confidence: number;
  /** v5: radius of the joint's local blend (flare collar) around the pivot, metres; 0 for the root. */
  blendRadius?: number;
  /** v8: position in AnatomyInfo.depthOrder (0 = nearest the viewer). */
  depthRank?: number;
  /**
   * v8: near = the viewer's side of the animal's midplane, far = the other side, center = on the midplane
   * (torso, head, tail); left/right in front views. For legs and ears, decided from occlusion evidence
   * when it is confident, else from the drawing order as before.
   */
  side?: 'near' | 'far' | 'left' | 'right' | 'center';
  /** v8: anatomical attachment region on the parent. */
  anchor?: AnatomyAnchor;
  /** v8: true when the pivot is an inferred anatomical root rather than the visible join (see AnatomyDebug.anchors). */
  inferredRoot?: boolean;
}

export interface AnatomyInfo {
  family: AnatomyFamily;
  view: AnatomyView;
  /** full = template matched; partial = some parts labelled, the rest kept in the torso; */
  status: 'full' | 'partial';
  /** 0..1 overall. Below the planner's threshold the result falls back to organic inflation. */
  confidence: number;
  parts: AnatomyPart[];
  /**
   * v8: which way the animal faces. forward = unit world vector from rump to head; viewYawDeg = estimated
   * yaw of the drawing's camera relative to the animal (0 = facing the viewer, ±90 = side views, 180 = from
   * behind); confidence 0..1.
   */
  orientation?: { forward: Vec3; viewYawDeg: number; confidence: number };
  /** v8: part ids nearest the viewer first (AnatomyDebug.occlusion.order, in the build). */
  depthOrder?: string[];
  /** v10: the reference body plan fitted to the drawing. */
  reference?: AnatomyReference;
  /** Plain statements of what was inferred (hidden legs, depth placement, ...). */
  inferred: string[];
}

export interface Diagnostics {
  messages: Diagnostic[];
  repairs: RepairRecord[];
  /** Human-readable record of every fallback taken (e.g. simplification reduced for a ring). */
  fallbacks: string[];
  timings: StageTiming[];
  totalMs: number;
  stats: {
    documentPixels: number;
    foregroundPixels: number;
    components: number;
    holes: number;
    contourPointsRaw: number;
    contourPointsSimplified: number;
    vertices: number;
    triangles: number;
    textureWidth: number;
    textureHeight: number;
  };
  stages?: DebugStages;
}

export interface MaterialDescription {
  group: FaceGroup;
  /** 'texture' = sample ConversionResult.texture via uvs; 'color' = flat colour. */
  source: 'texture' | 'color';
  color: RGBA;
  roughness: number;
  metalness: number;
  opacity: number;
}

export interface ConversionResult {
  /** false when no geometry could be produced; diagnostics then contain at least one error. */
  ok: boolean;
  formatVersion: number;
  method: ConversionMethod;
  parts: MeshPart[];
  /** Drawing with colours bled into transparent pixels (alpha forced to 255), or a padded
   *  atlas of isolated part textures for multipart reconstruction. UVs address this image.
   *  null when ok === false. */
  texture: RasterImage | null;
  materials: MaterialDescription[];
  /** Over all parts. Volume/mass/COM/inertia available only if every part is closed. */
  properties: PhysicalProperties | null;
  diagnostics: Diagnostics;
  /** Collision primitives chosen by the method. Absent = use each part's triangle mesh. */
  collision?: CollisionShape[];
  /** Elongated bodies only (tube). */
  spines?: SpineData[];
  /** Filled by reconstruct() (category-aware planner); absent for plain convert(). */
  reconstruction?: ReconstructionInfo;
  /** Anatomical multipart reconstruction; absent when it was not attempted or fell back. */
  anatomy?: AnatomyInfo;
}

// ─── Category-aware reconstruction ──────────────────────────────────────────

/** A classifier's answer, as given to reconstruct(). Any classifier may produce it. */
export interface RecognitionResult {
  /** Best guesses first. `label` is the classifier's own label (e.g. a Quick, Draw! category). */
  ranked: { label: string; p: number }[];
  classifier: string;
  /** Inference time, when known. */
  ms?: number;
}

export interface ReconstructionInfo {
  /** How the method was chosen. */
  source: 'manual' | 'external' | 'recognized' | 'unrecognized';
  category: string | null;
  categoryName: string | null;
  /** Probability of the chosen category (recognized) or 1 (external); null otherwise. */
  confidence: number | null;
  /** Likely categories to offer the player, best first. */
  alternatives: { category: string; name: string; p: number }[];
  /** Recognition was not confident: the generic method was used and the player should confirm a category. */
  needsConfirmation: boolean;
  family: string | null;
  requestedMethod: ConversionMethod;
  usedMethod: ConversionMethod;
  /** Every method that was tried and failed before usedMethod, with the reason. */
  fallbacks: { method: ConversionMethod; reason: string }[];
  /** Plain statements of what was inferred rather than drawn. */
  inferred: string[];
  capabilities: { hollow: boolean; capacityM3: number | null; spine: boolean; articulated: boolean };
  /**
   * What a downstream animation system can rely on. 'spine' = a SpineData chain is present;
   * 'rig' = ConversionResult.anatomy holds a part hierarchy with pivots and joint limits.
   */
  animationReadiness: 'static' | 'spine' | 'rig';
  /**
   * Anatomy attempt: 'built' = result.anatomy is present; 'fallback' = segmentation was unreliable and
   * the single-body chain was used (reason in diagnostics, code ANATOMY_FALLBACK); 'unsupported' = the
   * category's family has no template yet (ANATOMY_NOT_AVAILABLE); 'off' = disabled by the request;
   * null = category has no anatomy.
   */
  anatomy: 'built' | 'fallback' | 'unsupported' | 'off' | null;
  registryVersion: number;
  classifier: string | null;
}

// ─── Persistence ────────────────────────────────────────────────────────────

export interface ProjectFile {
  format: 'draw-to-3d-project';
  formatVersion: number;
  savedAt: string;
  document: DrawingDocument;
  settings: ConversionSettings;
}

/** Engine-data export: everything another engine needs, typed arrays as plain number arrays. */
export interface EngineDataFile {
  format: 'draw-to-3d-engine-data';
  formatVersion: number;
  units: 'meters';
  upAxis: '+Y';
  frontAxis: '+Z';
  method: ConversionMethod;
  parts: {
    id: string; componentIndex: number;
    positions: number[]; normals: number[]; uvs: number[]; indices: number[];
    groups: MeshPart['groups']; validation: MeshValidation; properties: PhysicalProperties;
    anatomyId?: string;
    skin?: { joints: number[]; weights: number[] };
  }[];
  materials: MaterialDescription[];
  properties: PhysicalProperties | null;
  /** Method-specific primitives, or a per-part triangle mesh flagged convex or not. */
  collision: CollisionShape[];
  spines?: SpineData[];
  reconstruction?: ReconstructionInfo;
  anatomy?: AnatomyInfo;
  diagnostics: Omit<Diagnostics, 'stages'>;
}
