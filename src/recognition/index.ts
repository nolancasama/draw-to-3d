// Optional drawing recognition for reconstruct(). Pure TS (no DOM), so it runs in a page, a worker or Node.
// The classifier is magic-stationery's Quick, Draw! CNN (138 classes, int8, ~0.4 MB): see its README.
// The engine never imports this module; hosts that recognise drawings themselves can skip it entirely.
import type { Contour, DrawingDocument, RecognitionResult } from '../engine/types';
import { logits, parseModel, softmax, type SketchModel } from './model';
import { RASTER, rasterize } from './raster';
import { bounds, inkLength, simplifyLikeQuickDraw, type Point, type Stroke } from './strokes';

export type { Stroke } from './strokes';

/** Below this much ink (document px) or this size the drawing has not really started. Same as magic-stationery. */
export const MIN_INK = 60;
export const MIN_SIZE = 26;

export interface Recognition extends RecognitionResult {
  /** Why recognition did not run, when it didn't. */
  skipped?: 'too-little' | 'no-strokes';
  /** Ink length and larger box side of the strokes, document px. */
  ink: number;
  size: number;
}

/**
 * Pen strokes of the visible layers, in document px. Filled shapes contribute their outline, which is how
 * a Quick, Draw! player would have drawn them. Fills and erasers contribute nothing; images are reported.
 */
export function documentStrokes(doc: DrawingDocument): { strokes: Stroke[]; hasImages: boolean } {
  const strokes: Stroke[] = [];
  let hasImages = false;
  const pt = (p: { x: number; y: number }): Point => [p.x, p.y];
  const rot = (cx: number, cy: number, x: number, y: number, a: number): Point => {
    const c = Math.cos(a), s = Math.sin(a);
    return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
  };
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const op of layer.ops) {
      switch (op.kind) {
        case 'stroke': if (op.points.length) strokes.push(op.points.map(pt)); break;
        case 'line': strokes.push([pt(op.a), pt(op.b)]); break;
        case 'polygon': if (op.points.length > 1) strokes.push([...op.points.map(pt), pt(op.points[0])]); break;
        case 'rect': {
          const cx = op.x + op.w / 2, cy = op.y + op.h / 2;
          const c = [[op.x, op.y], [op.x + op.w, op.y], [op.x + op.w, op.y + op.h], [op.x, op.y + op.h], [op.x, op.y]];
          strokes.push(c.map(([x, y]) => rot(cx, cy, x, y, op.rotation)));
          break;
        }
        case 'ellipse': {
          const s: Stroke = [];
          for (let i = 0; i <= 48; i++) {
            const t = (i / 48) * Math.PI * 2;
            s.push(rot(op.cx, op.cy, op.cx + op.rx * Math.cos(t), op.cy + op.ry * Math.sin(t), op.rotation));
          }
          strokes.push(s);
          break;
        }
        case 'image': hasImages = true; break;
        default: break;
      }
    }
  }
  return { strokes, hasImages };
}

/** Outline strokes from contours (for imported images, which have no pen strokes). */
export function contourStrokes(contours: Contour[]): Stroke[] {
  return contours.map((c) => {
    const s: Stroke = [];
    for (let i = 0; i < c.points.length; i += 2) s.push([c.points[i], c.points[i + 1]]);
    if (s.length) s.push([s[0][0], s[0][1]]);
    return s;
  });
}

export class SketchRecognizer {
  private readonly input = new Float32Array(RASTER * RASTER);
  readonly version: string;

  constructor(readonly model: SketchModel) {
    const h = model.header;
    this.version = `quickdraw-cnn-${h.labels.length}@${h.trained ?? 'unknown'}`;
  }

  static fromBytes(buf: ArrayBuffer): SketchRecognizer { return new SketchRecognizer(parseModel(buf)); }

  static async load(url: string): Promise<SketchRecognizer> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`model ${res.status}`);
    return SketchRecognizer.fromBytes(await res.arrayBuffer());
  }

  get labels(): readonly string[] { return this.model.labels; }

  /** Ranked guesses (top `top`). The strokes are copied, never modified: the drawing keeps its own resolution and colours. */
  recognize(strokes: readonly Stroke[], top = 8): Recognition {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const usable = strokes.filter((s) => s.length > 0);
    const b = bounds(usable);
    const size = b ? Math.max(b.maxX - b.minX, b.maxY - b.minY) : 0;
    const ink = inkLength(usable);
    const base = { classifier: this.version, ink, size };
    if (!usable.length) return { ...base, ranked: [], skipped: 'no-strokes', ms: 0 };
    if (ink < MIN_INK || size < MIN_SIZE) return { ...base, ranked: [], skipped: 'too-little', ms: 0 };
    rasterize(simplifyLikeQuickDraw(usable), this.input);
    const probs = softmax(logits(this.model, this.input), this.model.header.temperature || 1);
    const order = Array.from(probs.keys()).sort((a, c) => probs[c] - probs[a]).slice(0, top);
    const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return { ...base, ranked: order.map((i) => ({ label: this.model.labels[i], p: probs[i] })), ms };
  }
}
