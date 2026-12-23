import type { AnatomyOverrides, ConversionResult, ConversionSettings, DrawingDocument, Layer, RasterImage, RGBA, ReconstructionStyle } from '../engine';
import type { Recognition } from '../recognition';
import { createDocument, defaultSettings } from '../engine';

export type Tool = 'brush' | 'eraser' | 'line' | 'rect' | 'ellipse' | 'polygon' | 'fill';

export interface EditorOptions {
  tool: Tool;
  color: RGBA;
  width: number;
  shapeFilled: boolean;
  fillTolerance: number;
  grid: boolean;
  snap: boolean;
  gridSize: number;
  symmetry: boolean;
}

export interface DebugOverlays {
  mask: boolean; rawContours: boolean; simplified: boolean; triangulation: boolean; anatomy: boolean; volumes: boolean;
  /** Anatomy ink classes: red removed (construction, outline lighter), green kept detail, yellow ambiguous. */
  inkClasses: boolean;
  /** Where each volume's outline came from: blue hidden completion, orange buried overlap, purple fillet. */
  zones: boolean;
  attachment: boolean;
  depthOrder: boolean;
  /** v10: the fitted reference body plan. */
  reference: boolean;
  /** Drawn silhouette no part volume covers (magenta). */
  missing: boolean;
  /** Projected mesh comparison: red missing pixels, blue extra pixels. */
  silhouette: boolean;
}

type Listener = () => void;
type Topic = 'doc' | 'settings' | 'editor' | 'result' | 'overlays' | 'status' | 'corrections';

/** Small observable app state. Everything the lab shows derives from here. */
export class LabState {
  doc: DrawingDocument = createDocument(800, 800);
  /** Decoded pixels for doc.assets (never saved; rebuilt from dataUrls). */
  assets: Record<string, RasterImage> = {};
  activeLayerId = 'layer-1';
  settings: ConversionSettings = defaultSettings('assisted');
  editor: EditorOptions = {
    tool: 'brush', color: [30, 30, 30, 255], width: 12, shapeFilled: true, fillTolerance: 32,
    grid: false, snap: false, gridSize: 25, symmetry: false,
  };
  overlays: DebugOverlays = { mask: false, rawContours: false, simplified: false, triangulation: false, anatomy: false, volumes: false, inkClasses: false, zones: false, missing: false, attachment: false, depthOrder: false, silhouette: false, reference: false };
  autoConvert = true;
  /**
   * How the method is chosen. 'auto': from the category (the player's choice, else recognition);
   * 'manual': settings.method exactly as set.
   */
  recon: { selection: 'auto' | 'manual'; recognize: boolean; category: string | null; style: ReconstructionStyle } =
    { selection: 'auto', recognize: true, category: null, style: 'drawing' };
  /** Latest recognition of the drawing (null = not run / unavailable). */
  recognition: Recognition | null = null;
  recognizerStatus: 'loading' | 'ready' | 'unavailable' = 'loading';
  result: ConversionResult | null = null;
  resultSource: { drawing: DrawingDocument; overrides: AnatomyOverrides | undefined } | null = null;
  converting = false;
  lastError: string | null = null;

  private correctionPick: { at: readonly [number, number] | null; pickingPivot: boolean } = { at: null, pickingPivot: false };
  get correctionSelection(): Readonly<typeof this.correctionPick> { return this.correctionPick; }
  get anatomyStagesForDrawing() {
    return this.resultSource?.drawing === this.doc ? this.result?.diagnostics.stages : undefined;
  }

  selectCorrectionRegion(at: readonly [number, number] | null, pickingPivot = false): void {
    this.correctionPick = { at, pickingPivot };
    this.emit('corrections');
  }

  private listeners = new Map<string, Set<Listener>>();
  on(topic: Topic, fn: Listener): void {
    if (!this.listeners.has(topic)) this.listeners.set(topic, new Set());
    this.listeners.get(topic)!.add(fn);
  }
  emit(topic: Topic): void {
    this.listeners.get(topic)?.forEach((fn) => fn());
  }

  activeLayer(): Layer {
    return this.doc.layers.find((l) => l.id === this.activeLayerId) ?? this.doc.layers[this.doc.layers.length - 1];
  }
}

/** Undo/redo over document snapshots. Ops are immutable, so snapshots share them. */
export class History {
  private undoStack: DrawingDocument[] = [];
  private redoStack: DrawingDocument[] = [];
  constructor(private limit = 200) {}

  static snapshot(doc: DrawingDocument): DrawingDocument {
    return { ...doc, layers: doc.layers.map((l) => ({ ...l, ops: [...l.ops] })), assets: { ...doc.assets } };
  }
  push(before: DrawingDocument): void {
    this.undoStack.push(History.snapshot(before));
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }
  undo(current: DrawingDocument): DrawingDocument | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push(History.snapshot(current));
    return prev;
  }
  redo(current: DrawingDocument): DrawingDocument | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(History.snapshot(current));
    return next;
  }
  clear(): void { this.undoStack = []; this.redoStack = []; }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
}

export function hexToRgba(hex: string): RGBA {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}
export function rgbaToHex(c: RGBA): string {
  return '#' + [c[0], c[1], c[2]].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}
