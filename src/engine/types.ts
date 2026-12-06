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

export const ENGINE_FORMAT_VERSION = 1;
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

/** Union grows as methods are added (bevel, inflate, lathe, ...). Phase 1: extrude only. */
export type MethodSettings = ExtrudeSettings;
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
  /** Index of the disconnected foreground component this part came from. */
  componentIndex: number;
  positions: Float32Array;   // xyz, meters, world space
  normals: Float32Array;     // xyz, unit length
  uvs: Float32Array;         // uv into ConversionResult.texture
  indices: Uint32Array;      // CCW = outward
  /** Contiguous index ranges per face group (start/count in indices). */
  groups: { group: FaceGroup; start: number; count: number }[];
  validation: MeshValidation;
  properties: PhysicalProperties;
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
  /** Full-resolution drawing with colours bled into transparent pixels (alpha forced to 255)
   *  so edges never sample black/transparent. null when ok === false. */
  texture: RasterImage | null;
  materials: MaterialDescription[];
  /** Over all parts. Volume/mass/COM/inertia available only if every part is closed. */
  properties: PhysicalProperties | null;
  diagnostics: Diagnostics;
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
  }[];
  materials: MaterialDescription[];
  properties: PhysicalProperties | null;
  /** Phase 1: per-part triangle mesh, flagged convex or not. Richer colliders come in Phase 5. */
  collision: { partId: string; kind: 'triangle-mesh'; convex: boolean }[];
  diagnostics: Omit<Diagnostics, 'stages'>;
}
