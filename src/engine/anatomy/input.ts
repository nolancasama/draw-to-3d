import type { AnatomyFamily, ConvertRequest, DrawingDocument, RasterImage, RGBA } from '../types';
import { renderDocument } from '../raster/rasterize';
import { buildField, thresholdField, type Mask } from '../pipeline/mask';
import { applyRepairs } from '../pipeline/repairs';
import { validateSettings } from '../settings';
import { bridgeOpenStrokes } from './bridge';

/** An outline counts as closed when filling it at least this many times its ink area. */
export const ANATOMY_CLOSED_RATIO = 2;
/** Gap-closing radii tried for open outlines, as a share of the drawing's long side. */
export const ANATOMY_GAP_STEPS = [0.015, 0.025, 0.035];

/** Analysis pixels, with the same integer document-pixel scale used by convert(). */
export interface AnatomyInput {
  mask: Mask;
  /** After closing/speck removal, BEFORE either small-hole or enclosed-region filling. */
  preFillMask: Mask;
  image: RasterImage;
  maskScale: number;
  paper: RGBA;
  family: AnatomyFamily;
  /**
   * Document pixels where the drawing has no paint (transparent, or keyed out as background), 1 = empty.
   * Inside a body the analysis closed, those pixels are paper, not the ink the texture bled into them.
   */
  empty?: Uint8Array;
}

/**
 * Replays only convert's input/mask/repair stages. Enclosure filling is enabled for this
 * analysis copy, even if conversion would retain holes. Conversion settings/output are untouched.
 * A caller already in the pipeline can instead supply AnatomyInput directly.
 */
export function prepareAnatomyInput(req: ConvertRequest, family: AnatomyFamily = 'quadruped'): AnatomyInput | null {
  try {
    if (!req?.drawing || !req.settings || validateSettings(req.settings).length) return null;
    const drawing = req.drawing;
    const W = Math.floor(drawing.width), H = Math.floor(drawing.height);
    if (!(W > 0 && H > 0) || W * H > req.settings.limits.maxInputPixels) return null;
    const isDoc = Array.isArray((drawing as DrawingDocument).layers);
    const paper: RGBA = isDoc ? (drawing as DrawingDocument).paper : [255, 255, 255, 255];
    const rendered = isDoc ? renderDocument(drawing as DrawingDocument, req.assets) : drawing as RasterImage;
    if (rendered.data.length !== W * H * 4) return null;
    const close = (img: RasterImage, radius: number) => {
      const field = buildField(img, req.settings.extraction);
      const raw = thresholdField(field);
      const pre = applyRepairs(raw, {
        ...req.settings.repairs, closeGapsRadius: radius, fillHolesBelowArea: 0, fillEnclosedRegions: false,
      }, field.scale).mask;
      const filled = applyRepairs(pre, {
        closeGapsRadius: 0, removeSpecksBelowArea: 0, fillHolesBelowArea: 0, fillEnclosedRegions: true,
      }, field.scale).mask;
      let ink = 0, all = 0;
      for (let i = 0; i < pre.data.length; i++) { ink += pre.data[i]; all += filled.data[i]; }
      return { img, field, pre, filled, closed: all >= ink * ANATOMY_CLOSED_RATIO };
    };
    // Children leave gaps in outlines. An outline that does not enclose its interior is first repaired
    // by extending open stroke ends to the ink they head toward (bridge.ts), then retried with wider
    // gap closing (a share of the drawing's long side), smallest first, so gaps between legs are not
    // bridged unless the outline itself needs it.
    const standard = req.settings.repairs.closeGapsRadius;
    let best = close(rendered, standard);
    // Bridging also runs for closed outlines: legs drawn as lines that stop just short of the body are
    // joined to it (the direction rule keeps free ends from tying to their neighbours).
    if (isDoc) {
      const bridged = bridgeOpenStrokes(drawing as DrawingDocument);
      if (bridged) {
        const next = close(renderDocument(bridged, req.assets), standard);
        const area = (m: Mask) => m.data.reduce((a, v) => a + v, 0);
        if (next.closed || (!best.closed && area(next.filled) > area(best.filled))) best = next;
      }
    }
    for (const share of ANATOMY_GAP_STEPS) {
      if (best.closed) break;
      const next = close(best.img, Math.max(standard, share * Math.max(W, H)));
      if (next.closed) best = next;
    }
    const { field, img: image } = best, preFillMask = best.pre, mask = best.filled;
    // Alpha-weighted averaging preserves ink colour at the same block boundaries as buildField.
    const data = new Uint8ClampedArray(mask.width * mask.height * 4);
    const sums = new Float64Array(data.length);
    const k = field.scale;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const s = (y * W + x) * 4, p = (Math.floor(y / k) * mask.width + Math.floor(x / k)) * 4;
      if (field.keyed?.[y * W + x]) continue;
      const a = image.data[s + 3];
      sums[p] += image.data[s] * a; sums[p + 1] += image.data[s + 1] * a;
      sums[p + 2] += image.data[s + 2] * a; sums[p + 3] += a;
    }
    for (let p = 0; p < data.length; p += 4) {
      const a = sums[p + 3];
      if (a) {
        data[p] = sums[p] / a; data[p + 1] = sums[p + 1] / a; data[p + 2] = sums[p + 2] / a;
        data[p + 3] = a / (k * k);
      }
    }
    const empty = new Uint8Array(W * H), alphaMin = req.settings.extraction.alphaThreshold, keyed = best.field.keyed;
    for (let i = 0; i < W * H; i++) if (rendered.data[i * 4 + 3] < alphaMin || keyed?.[i]) empty[i] = 1;
    return { mask, preFillMask, image: { width: mask.width, height: mask.height, data }, maskScale: k, paper, family, empty };
  } catch {
    return null;
  }
}
