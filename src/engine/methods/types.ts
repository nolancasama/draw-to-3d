import type { ConversionMethod, FaceGroup, MaterialDescription, ConversionSettings, MethodSettings } from '../types';

/** One foreground component after contour processing, in document px. */
export interface ComponentShape {
  componentIndex: number;
  /** rings[0] = outer (CCW in y-up), rest = holes (CW in y-up). Document px, y down. */
  rings: Float64Array[];
  /** Cap triangulation (indices into the concatenated ring points). */
  capIndices: Uint32Array;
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

export interface PartGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  groups: { group: FaceGroup; start: number; count: number }[];
}

export interface MethodContext {
  frame: WorldFrame;
  settings: ConversionSettings;
}

/** Shared interface every conversion method implements. */
export interface ConversionMethodImpl<S extends MethodSettings = MethodSettings> {
  id: ConversionMethod;
  label: string;
  /** Triangle count this method will produce, for limit checks before building. */
  estimateTriangles(shape: ComponentShape, settings: S): number;
  build(shape: ComponentShape, settings: S, ctx: MethodContext): PartGeometry;
  materials(settings: S, ctx: MethodContext): MaterialDescription[];
}
