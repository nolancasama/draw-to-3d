import type {
  CollisionShape, ConversionMethod, Diagnostic, FaceGroup, MaterialDescription, ConversionSettings, MethodSettings, SpineData, RasterImage,
} from '../types';

/** One foreground component after contour processing, in document px. */
export interface ComponentShape {
  componentIndex: number;
  /** rings[0] = outer (CCW in y-up), rest = holes (CW in y-up). Document px, y down. */
  rings: Float64Array[];
  /** Cap triangulation (indices into the concatenated ring points). */
  capIndices: Uint32Array;
  /**
   * Width of the drawn outline stroke along the outer ring (document px, 0 = the edge is not a
   * separate outline colour). Volumetric methods sample their texture inside it, so a thin outline
   * does not stretch over the surface where it turns away from the viewer.
   */
  outlineInk?: number;
}

/** Maps document px to world meters (see types.ts header). */
export interface WorldFrame {
  metersPerPixel: number;
  /** document x that maps to world x = 0 */
  originX: number;
  /** document y that maps to world y = 0 (the lowest point) */
  originY: number;
  docWidth: number;
  docHeight: number;
}

/** Omit that distributes over a union. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export interface PartGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  groups: { group: FaceGroup; start: number; count: number }[];
  /** Method-specific collision primitives (partId is filled in by convert). */
  collision?: DistributiveOmit<CollisionShape, 'partId'>[];
  /** Hollow containers: interior capacity, m³. */
  capacity?: number;
  spine?: Omit<SpineData, 'partId'>;
  /** Method notes (info/warning) about this part. */
  notes?: Diagnostic[];
}

export interface MethodContext {
  frame: WorldFrame;
  settings: ConversionSettings;
  /** Present only for automatic drawing-preserving inflation. */
  drawingTexture?: RasterImage;
  /**
   * Inflation only: half-depth (metres) at document point (x, y), `d` px inside the outline.
   * Replaces the global profile; used by anatomical reconstruction for per-part thickness.
   */
  heightAt?: (x: number, y: number, d: number) => number;
  /** Drawing-preserving inflation only: texture UV of the representative colour for the unseen side at (x, y). */
  backUVAt?: (x: number, y: number) => [number, number] | null;
  /** Inflation only: overrides front sampling in hidden anatomical overlap; null keeps projection. */
  frontUVAt?: (x: number, y: number) => [number, number] | null;
}

/** Shared interface every conversion method implements. */
export interface ConversionMethodImpl<S extends MethodSettings = MethodSettings> {
  id: ConversionMethod;
  label: string;
  /** Builds one object from the largest component only (other components must be small). */
  singleComponent?: boolean;
  /** Returns a reason when this method cannot represent the shape (convert reports METHOD_UNSUITABLE). */
  check?(shape: ComponentShape, settings: S, ctx: MethodContext): string | null;
  /** Triangle count this method will produce, for limit checks before building. */
  estimateTriangles(shape: ComponentShape, settings: S): number;
  build(shape: ComponentShape, settings: S, ctx: MethodContext): PartGeometry;
  materials(settings: S, ctx: MethodContext): MaterialDescription[];
}
