// AnatomyLayout: the frozen seam between 2D anatomical analysis (analyze.ts) and 3D part
// building (build.ts). Everything here is in document px (y down), before any world transform.
// Analysis decides WHAT the parts are and where they join; building decides their volume.
import type { AnatomyDebug, AnatomyFamily, AnatomyPart, AnatomyRole, AnatomyView } from '../types';
import type { ReferenceFit } from './reference/fit';

/** One 2D part found in the drawing. */
export interface LayoutPart {
  /** Becomes AnatomyPart.id: 'torso', 'head', 'leg-front-near', 'ear-left', 'tail', ... */
  id: string;
  role: AnatomyRole;
  /** Parent LayoutPart.id; null only for the root (torso, or 'body' for a whole-silhouette fallback). */
  parent: string | null;
  /**
   * Region outline: rings[0] outer (CCW in y-up), rest holes. Document px. Includes the drawn outline
   * ink around this part; does NOT include the neighbouring part.
   */
  rings: Float64Array[];
  /**
   * Cut edges: polylines (xy pairs, document px) where this part was separated from its parent.
   * Building must treat them as open (no pinch to zero thickness) and extend the part into the
   * parent by an overlap so the join has no gap.
   */
  cuts: Float64Array[];
  /** Joint location on the cut, document px (midpoint of the main cut for drawn parts). */
  pivot: [number, number];
  /** Requested anatomical pivot, checked against the built collar before it becomes the rig pivot. */
  pivotOverride?: { point: [number, number]; index: number };
  /** Direction from the pivot along the part, away from the parent (unit, document px axes). */
  axis: [number, number];
  /** Centre line from pivot to tip for elongated parts (legs, tail, trunk), xy pairs; null otherwise. */
  centerline: Float64Array | null;
  /** Drawn width along the centre line (document px), one per centre line point; null otherwise. */
  widths: Float64Array | null;
  /** 0..1 */
  confidence: number;
  cue: AnatomyDebug['regions'][number]['cue'];
  /** Viewer-relative side inferred from contour evidence or the template's slot assignment. */
  side?: AnatomyPart['side'];
}

export interface AnatomyLayout {
  family: AnatomyFamily;
  view: AnatomyView;
  status: 'full' | 'partial';
  confidence: number;
  parts: LayoutPart[];
  /**
   * True only for a side view showing at most two legs (front and back near legs), so the far-side
   * legs are hidden. Building may then add far legs (source 'inferred'); never for a front view.
   */
  hiddenLegsLikely: boolean;
  /** Analysis-resolution mask pixels of ink that formed part boundaries (texture removes them). */
  boundaryInk: { width: number; height: number; scale: number; data: Uint8Array };
  debug: AnatomyDebug;
  /** Reasons the confidence was lowered, plain English, for diagnostics. */
  notes: string[];
  /** v10: the reference body plan fitted to this layout (null when there is no torso to fit). */
  reference?: ReferenceFit | null;
}

/** Families whose template is implemented. Others report ANATOMY_NOT_AVAILABLE. */
export const ANATOMY_FAMILIES_IMPLEMENTED: readonly AnatomyFamily[] = ['quadruped'];

/** Below this overall confidence the planner falls back to the single-body chain (ANATOMY_FALLBACK). */
export const ANATOMY_MIN_CONFIDENCE = 0.5;
