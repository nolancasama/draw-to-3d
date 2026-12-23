// Debug test gallery: representative drawings defined as code (exact, reviewable, deterministic).
import type { ConversionMethod, ConversionSettings, DrawOp, DrawingDocument, Point, RasterImage, RGBA } from '../types';
import quickdraw from './quickdraw-fixtures.json';

export interface GalleryExpectation {
  ok: boolean;
  components?: number;
  holes?: number;
  /** Diagnostic codes that must appear. */
  codes?: string[];
  /** Every part should be a closed, valid solid. */
  closed?: boolean;
  /** Method reconstruct() should end up using (category items). */
  method?: ConversionMethod;
  /** The result should be a hollow container. */
  hollow?: boolean;
}

export interface GalleryItem {
  id: string;
  name: string;
  description: string;
  preset: 'assisted' | 'faithful';
  document: DrawingDocument;
  assets?: Record<string, RasterImage>;
  /** Optional settings adjustments (e.g. background key for an imported photo). */
  configure?: (s: ConversionSettings) => ConversionSettings;
  /** Category for reconstruct(); items without one are plain convert() cases. */
  category?: string;
  /** 'reconstruction' items demonstrate category-aware methods. */
  group?: 'engine' | 'reconstruction' | 'quickdraw';
  expect: GalleryExpectation;
}

const S = 600;
const BLACK: RGBA = [30, 30, 30, 255];
const RED: RGBA = [214, 48, 49, 255];
const BLUE: RGBA = [9, 132, 227, 255];
const YELLOW: RGBA = [253, 203, 110, 255];
const GREEN: RGBA = [0, 184, 148, 255];
const ORANGE: RGBA = [225, 112, 85, 255];
const BROWN: RGBA = [140, 90, 50, 255];
const GREY: RGBA = [120, 120, 130, 255];

let seq = 0;
const id = () => `op-${++seq}`;

function doc(ops: Omit<DrawOp, 'id'>[], size = S): DrawingDocument {
  return {
    width: size, height: size, paper: [255, 255, 255, 255], assets: {},
    layers: [{ id: 'layer-1', name: 'Layer 1', visible: true, opacity: 1, ops: ops.map((o) => ({ ...o, id: id() }) as DrawOp) }],
  };
}

const P = (x: number, y: number): Point => ({ x, y });
const stroke = (points: Point[], width: number, color: RGBA = BLACK) => ({ kind: 'stroke' as const, points, width, color });
const rect = (x: number, y: number, w: number, h: number, fill: RGBA | null, strokeC: RGBA | null = null, strokeWidth = 0, rotation = 0) =>
  ({ kind: 'rect' as const, x, y, w, h, rotation, fill, stroke: strokeC, strokeWidth });
const ellipse = (cx: number, cy: number, rx: number, ry: number, fill: RGBA | null, strokeC: RGBA | null = null, strokeWidth = 0, rotation = 0) =>
  ({ kind: 'ellipse' as const, cx, cy, rx, ry, rotation, fill, stroke: strokeC, strokeWidth });
const polygon = (points: Point[], fill: RGBA | null, strokeC: RGBA | null = null, strokeWidth = 0) =>
  ({ kind: 'polygon' as const, points, fill, stroke: strokeC, strokeWidth });
const line = (a: Point, b: Point, width: number, color: RGBA = BLACK) => ({ kind: 'line' as const, a, b, width, color });

function arc(cx: number, cy: number, r: number, a0: number, a1: number, n = 32): Point[] {
  const out: Point[] = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + ((a1 - a0) * i) / n;
    out.push(P(cx + r * Math.cos(t), cy + r * Math.sin(t)));
  }
  return out;
}

function star(cx: number, cy: number, r1: number, r2: number, n: number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? r2 : r1;
    const t = -Math.PI / 2 + (i * Math.PI) / n;
    out.push(P(cx + r * Math.cos(t), cy + r * Math.sin(t)));
  }
  return out;
}

/** Deterministic lumpy circle: radius varies with a fixed sum of sines. */
function lumpy(cx: number, cy: number, r: number, n = 90): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const k = 1 + 0.09 * Math.sin(3 * t + 0.4) + 0.05 * Math.sin(7 * t + 1.3) + 0.03 * Math.sin(11 * t);
    out.push(P(cx + r * k * Math.cos(t), cy + r * k * Math.sin(t) * 0.94));
  }
  return out;
}

/** Deterministic LCG for the noisy imported image. */
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function noisyScan(): RasterImage {
  const W = 300, H = 300;
  const data = new Uint8ClampedArray(W * H * 4);
  const rnd = lcg(12345);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    // off-white paper with grain
    const g = 235 + Math.floor(rnd() * 15);
    data[p] = g; data[p + 1] = g; data[p + 2] = g - 4; data[p + 3] = 255;
    const dx = x - 150, dy = y - 155;
    if ((dx * dx) / (95 * 95) + (dy * dy) / (70 * 70) <= 1) { data[p] = 40; data[p + 1] = 70; data[p + 2] = 160; }
  }
  // dust specks
  for (let i = 0; i < 40; i++) {
    const x = Math.floor(rnd() * (W - 3)), y = Math.floor(rnd() * (H - 3));
    const sz = 1 + Math.floor(rnd() * 2);
    for (let j = 0; j < sz; j++) for (let k = 0; k < sz; k++) {
      const p = ((y + j) * W + x + k) * 4;
      data[p] = 60; data[p + 1] = 60; data[p + 2] = 60;
    }
  }
  return { width: W, height: H, data };
}

/** A Quick, Draw! simplified drawing (strokes of [xs, ys] in 0..255) as a gallery-style document. */
export function quickdrawDocument(strokes: [number[], number[]][]): DrawingDocument {
  return doc(strokes.map(([xs, ys]) => stroke(xs.map((x, i) => P(60 + x * 1.88, 60 + ys[i] * 1.88)), 8)));
}

export function buildGallery(): GalleryItem[] {
  seq = 0;
  const items: GalleryItem[] = [];
  const add = (it: GalleryItem) => items.push(it);

  add({ id: 'square', name: 'Square', description: 'Solid square: the simplest block.', preset: 'faithful',
    document: doc([rect(150, 150, 300, 300, ORANGE)]), expect: { ok: true, components: 1, holes: 0, closed: true } });

  add({ id: 'circle', name: 'Circle', description: 'Filled circle.', preset: 'faithful',
    document: doc([ellipse(300, 300, 180, 180, BLUE)]), expect: { ok: true, components: 1, holes: 0, closed: true } });

  add({ id: 'star', name: 'Star', description: 'Concave five-point star.', preset: 'faithful',
    document: doc([polygon(star(300, 310, 230, 95, 5), YELLOW, BLACK, 6)]), expect: { ok: true, components: 1, holes: 0, closed: true } });

  add({ id: 'ring', name: 'Donut', description: 'Ring with one hole.', preset: 'faithful',
    document: doc([ellipse(300, 300, 150, 150, null, ORANGE, 90)]), expect: { ok: true, components: 1, holes: 1, closed: true } });

  add({ id: 'letter-a', name: 'Letter A', description: 'Thick-stroke A with its triangular hole.', preset: 'assisted',
    document: doc([stroke([P(150, 500), P(300, 100), P(450, 500)], 60, BLUE), line(P(210, 360), P(390, 360), 50, BLUE)]),
    expect: { ok: true, components: 1, holes: 1, closed: true } });

  add({ id: 'letter-b', name: 'Letter B', description: 'Letter B: two holes must survive.', preset: 'assisted',
    document: doc([
      line(P(180, 110), P(180, 490), 56, RED),
      stroke([P(180, 110), P(320, 110), ...arc(320, 200, 90, -Math.PI / 2, Math.PI / 2), P(180, 290)], 50, RED),
      stroke([P(180, 290), P(340, 290), ...arc(340, 390, 100, -Math.PI / 2, Math.PI / 2), P(180, 490)], 50, RED),
    ]),
    expect: { ok: true, components: 1, holes: 2, closed: true } });

  add({ id: 'concave', name: 'Concave polygon', description: 'U-shaped polygon with deep notch.', preset: 'faithful',
    document: doc([polygon([P(100, 120), P(240, 120), P(240, 380), P(360, 380), P(360, 120), P(500, 120), P(500, 500), P(100, 500)], GREEN)]),
    expect: { ok: true, components: 1, holes: 0, closed: true } });

  add({ id: 'disconnected', name: 'Disconnected shapes', description: 'Three separate shapes become three parts.', preset: 'faithful',
    document: doc([rect(60, 80, 160, 140, RED), ellipse(430, 160, 100, 80, BLUE), polygon([P(150, 520), P(300, 300), P(450, 520)], GREEN)]),
    expect: { ok: true, components: 3, holes: 0, closed: true } });

  add({ id: 'self-intersecting', name: 'Self-intersecting outline', description: 'Bow-tie polygon plus an overlapping scribble.', preset: 'faithful',
    document: doc([
      polygon([P(80, 120), P(520, 480), P(520, 120), P(80, 480)], ORANGE),
      stroke([P(120, 300), P(250, 200), P(380, 380), P(260, 420), P(200, 250), P(420, 180), P(480, 300)], 22, BLUE),
    ]),
    expect: { ok: true, closed: true } });

  add({ id: 'irregular-wheel', name: 'Irregular wheel', description: 'Lumpy, off-centre wheel with five spokes; faithful mode must keep the lumps.', preset: 'faithful',
    document: (() => {
      const rim = lumpy(300, 300, 220);
      // spokes end exactly on the drawn rim
      const spokes = [0, 1, 2, 3, 4].map((i) => line(P(318, 292), rim[(i * 18 + 3) % rim.length], 14, BLACK));
      return doc([polygon(rim, null, BLACK, 34), ellipse(318, 292, 34, 34, GREY), ...spokes]);
    })(),
    expect: { ok: true, components: 1, holes: 5, closed: true } });

  add({ id: 'bicycle-frame', name: 'Bicycle frame', description: 'Hand-drawn frame tubes forming two triangles.', preset: 'faithful',
    document: doc([
      stroke([P(140, 400), P(270, 250), P(300, 420), P(140, 400)], 16, RED),
      stroke([P(270, 250), P(470, 240), P(300, 420)], 16, RED),
      stroke([P(470, 240), P(505, 400)], 16, RED),
      stroke([P(255, 215), P(285, 215)], 14, BLACK),
      stroke([P(270, 250), P(262, 215)], 12, RED),
      stroke([P(470, 240), P(462, 200), P(430, 195)], 12, BLACK),
    ]),
    expect: { ok: true, components: 1, holes: 2, closed: true } });

  add({ id: 'cat', name: 'Cat silhouette', description: 'Sitting cat with ears and a tail.', preset: 'assisted',
    document: doc([
      ellipse(300, 410, 130, 110, GREY),
      ellipse(300, 250, 90, 80, GREY),
      polygon([P(220, 215), P(232, 140), P(275, 185)], GREY),
      polygon([P(380, 215), P(368, 140), P(325, 185)], GREY),
      stroke([P(420, 470), P(500, 440), P(520, 360), P(495, 300)], 30, GREY),
      ellipse(270, 245, 10, 14, YELLOW), ellipse(330, 245, 10, 14, YELLOW),
    ]),
    expect: { ok: true, components: 1, holes: 0, closed: true } });

  add({ id: 'fish', name: 'Fish silhouette', description: 'Fish with a painted eye and stripes (colour, not holes).', preset: 'assisted',
    document: doc([
      ellipse(270, 300, 190, 110, ORANGE),
      polygon([P(430, 300), P(560, 200), P(540, 300), P(560, 400)], ORANGE),
      polygon([P(240, 200), P(320, 140), P(340, 210)], ORANGE),
      ellipse(160, 280, 18, 18, [255, 255, 255, 255]), ellipse(160, 280, 8, 8, BLACK),
      stroke([P(260, 210), P(240, 300), P(260, 390)], 14, [255, 255, 255, 255]),
      stroke([P(320, 205), P(300, 300), P(320, 395)], 14, [255, 255, 255, 255]),
    ]),
    expect: { ok: true, components: 1, holes: 0, closed: true } });

  add({ id: 'bottle', name: 'Bottle profile', description: 'Bottle silhouette (for future rotational modelling; extruded here).', preset: 'faithful',
    document: doc([polygon([
      P(270, 60), P(330, 60), P(330, 120), P(340, 150), P(400, 220), P(410, 260), P(410, 520), P(400, 540),
      P(200, 540), P(190, 520), P(190, 260), P(200, 220), P(260, 150), P(270, 120),
    ], GREEN, BLACK, 5)]),
    expect: { ok: true, components: 1, holes: 0, closed: true } });

  add({ id: 'multicolor', name: 'Multicoloured object', description: 'Painted interior details must appear on the front.', preset: 'faithful',
    document: doc([
      rect(110, 150, 380, 300, RED),
      stroke([P(130, 230), P(470, 230)], 24, YELLOW),
      stroke([P(130, 370), P(470, 370)], 24, BLUE),
      ellipse(300, 300, 60, 60, GREEN),
      polygon(star(300, 300, 45, 20, 5), [255, 255, 255, 255]),
    ]),
    expect: { ok: true, components: 1, holes: 0, closed: true } });

  add({ id: 'outline-only', name: 'Outline only', description: 'Unfilled outlines: closed ellipse and an open curve. Should warn OUTLINE_ONLY.', preset: 'faithful',
    document: doc([ellipse(250, 300, 170, 200, null, BLACK, 7), stroke(arc(510, 300, 60, Math.PI * 0.6, Math.PI * 1.9, 24), 7)]),
    expect: { ok: true, components: 2, holes: 1, codes: ['OUTLINE_ONLY'], closed: true } });

  add({ id: 'outline-filled', name: 'Outline, fill enclosed', description: 'Same outline with "fill enclosed regions" on.', preset: 'assisted',
    document: doc([ellipse(250, 300, 170, 200, null, BLACK, 7)]),
    configure: (s) => ({ ...s, repairs: { ...s.repairs, fillEnclosedRegions: true } }),
    expect: { ok: true, components: 1, holes: 0, closed: true } });

  add({ id: 'nested', name: 'Nested hole with island', description: 'Square frame with a separate island in its hole.', preset: 'faithful',
    document: doc([rect(100, 100, 400, 400, null, BROWN, 60), rect(240, 240, 120, 120, BLUE)]),
    expect: { ok: true, components: 2, holes: 1, closed: true } });

  add({ id: 'gappy-outline', name: 'Outline with small gaps', description: 'Thick ring drawn with small breaks; assisted closes them.', preset: 'assisted',
    document: doc([
      // 16 px strokes leave ~4 px gaps between the round caps
      stroke(arc(300, 300, 170, 0.06, Math.PI - 0.06, 40), 16, ORANGE),
      stroke(arc(300, 300, 170, Math.PI + 0.06, 2 * Math.PI - 0.06, 40), 16, ORANGE),
    ]),
    expect: { ok: true, components: 1, holes: 1, closed: true } });

  add({ id: 'dot', name: 'Single dot', description: 'One brush dab.', preset: 'faithful',
    document: doc([stroke([P(300, 300)], 14)]), expect: { ok: true, components: 1, holes: 0, closed: true } });

  add({ id: 'empty', name: 'Empty', description: 'Nothing drawn.', preset: 'assisted',
    document: doc([]), expect: { ok: false, codes: ['EMPTY_DRAWING'] } });

  add({ id: 'hairline', name: 'Hairline', description: '1 px line: thin-feature warning.', preset: 'faithful',
    document: doc([line(P(100, 100), P(500, 480), 1.5)]), expect: { ok: true, codes: ['THIN_FEATURES'] } });

  const scan = noisyScan();
  const scanDoc = doc([{ kind: 'image', assetId: 'scan', x: 0, y: 0, w: 600, h: 600 } as Omit<DrawOp, 'id'>]);
  scanDoc.assets = { scan: { id: 'scan', mime: 'image/png', dataUrl: '', width: scan.width, height: scan.height } };
  add({ id: 'noisy-import', name: 'Noisy imported image', description: 'Scanned blob on grainy paper with dust; background keyed out, specks removed (assisted).',
    preset: 'assisted', document: scanDoc, assets: { scan },
    configure: (s) => ({ ...s, extraction: { ...s.extraction, backgroundKey: { color: [242, 242, 238, 255], tolerance: 40, connectedToBorderOnly: false } } }),
    expect: { ok: true, components: 1, holes: 0, closed: true } });

  addReconstruction(add);
  return items;
}

/** Wobbles a polyline like an unsteady hand (deterministic). */
function wobble(points: Point[], amp: number, seed: number): Point[] {
  const rnd = lcg(seed);
  let ox = 0, oy = 0;
  return points.map((p) => {
    ox = ox * 0.7 + (rnd() - 0.5) * amp; oy = oy * 0.7 + (rnd() - 0.5) * amp;
    return P(p.x + ox, p.y + oy);
  });
}

function ringPts(cx: number, cy: number, rx: number, ry: number, n = 64, a0 = 0, a1 = Math.PI * 2): Point[] {
  const out: Point[] = [];
  for (let i = 0; i <= n; i++) { const t = a0 + ((a1 - a0) * i) / n; out.push(P(cx + rx * Math.cos(t), cy + ry * Math.sin(t))); }
  return out;
}

/** Symmetric outline from [y, halfWidth] pairs, top to bottom. */
function profile(cx: number, half: [number, number][]): Point[] {
  return [...half.map(([y, w]) => P(cx + w, y)), ...half.slice().reverse().map(([y, w]) => P(cx - w, y))];
}

const CREAM: RGBA = [245, 232, 200, 255];
const WHITE: RGBA = [255, 255, 255, 255];
const PINK: RGBA = [240, 150, 170, 255];
const DARKGREEN: RGBA = [30, 120, 60, 255];

function addReconstruction(add: (it: GalleryItem) => void): void {
  const R = (id: string, name: string, description: string, category: string, ops: Omit<DrawOp, 'id'>[], expect: GalleryExpectation, preset: 'assisted' | 'faithful' = 'assisted') =>
    add({ id, name, description, preset, category, group: 'reconstruction', document: doc(ops), expect });

  // Round
  R('basketball', 'Basketball', 'Orange ball with seams: recognised as a basketball it becomes a true sphere.', 'basketball',
    [polygon(wobble(ringPts(300, 300, 200, 196, 72), 5, 3), ORANGE, BLACK, 7),
      stroke(wobble([P(110, 300), P(490, 300)], 3, 4), 7), stroke(wobble(ringPts(300, 300, 60, 196, 24, -Math.PI / 2, Math.PI / 2), 3, 5), 7),
      stroke(wobble(ringPts(300, 300, 60, 196, 24, Math.PI / 2, Math.PI * 1.5), 3, 6), 7)],
    { ok: true, closed: true, method: 'sphere' });
  R('imperfect-circle', 'Imperfect circle (outline)', 'A shaky outline-only circle with a small gap: filled, then made round.', 'basketball',
    [stroke(wobble(ringPts(300, 310, 190, 180, 60, 0.02, Math.PI * 2 - 0.01), 7, 11), 9)],
    { ok: true, closed: true, method: 'sphere' });
  R('baseball', 'Baseball', 'White ball with red stitches.', 'baseball',
    [ellipse(300, 300, 170, 170, WHITE, BLACK, 6), stroke(ringPts(40, 300, 150, 110, 20, -0.75, 0.75), 6, RED), stroke(ringPts(560, 300, 150, 110, 20, Math.PI - 0.75, Math.PI + 0.75), 6, RED)],
    { ok: true, closed: true, method: 'sphere' });
  R('orange', 'Orange with a leaf', 'Lumpy orange with a leaf: the leaf is reconstructed separately when confidently detected.', 'orange',
    [polygon(lumpy(300, 330, 190), ORANGE), polygon([P(300, 150), P(380, 90), P(420, 120), P(330, 160)], DARKGREEN)],
    { ok: true, closed: true });
  R('apple-stem', 'Apple with stem', 'Brown stem at the top centre is its own round 3D part, not a stretched texture.', 'apple',
    [ellipse(300, 340, 167, 155, RED, BLACK, 5), stroke([P(298, 191), P(304, 142), P(320, 101)], 24, BROWN)],
    { ok: true, closed: true, components: 2, codes: ['MULTIPART_RECONSTRUCTION'] });
  R('apple-leaf', 'Apple with stem and leaf', 'The body, curved stem and leaf are separate attached solids.', 'apple',
    [ellipse(300, 340, 167, 155, RED), stroke([P(300, 190), P(309, 115)], 23, BROWN),
      polygon([P(311, 132), P(344, 85), P(407, 89), P(381, 120), P(335, 135)], DARKGREEN)],
    { ok: true, closed: true, components: 3, codes: ['MULTIPART_RECONSTRUCTION'] });
  R('apple-asymmetric', 'Hand-drawn apple', 'Uneven shoulders, a deep top dip and an off-centre leaning stem should survive the front projection.', 'apple',
    [polygon([P(320, 205), P(275, 169), P(217, 158), P(163, 181), P(126, 235), P(116, 310), P(130, 385),
      P(172, 454), P(228, 488), P(280, 477), P(313, 490), P(371, 465), P(414, 413), P(449, 334),
      P(454, 262), P(433, 205), P(393, 180), P(353, 181)], RED, BLACK, 7),
      stroke([P(322, 206), P(331, 153), P(352, 115)], 23, BROWN), ellipse(191, 268, 17, 27, WHITE)],
    { ok: true, closed: true, components: 2, method: 'inflate', codes: ['MULTIPART_RECONSTRUCTION', 'DRAWING_FIDELITY'] });
  R('pear-stem', 'Pear with stem', 'The stem is separated from the narrower upper fruit silhouette.', 'pear',
    [polygon(profile(300, [[170, 24], [195, 43], [245, 65], [310, 113], [375, 145], [440, 133], [486, 58], [497, 2]]), YELLOW),
      stroke([P(300, 175), P(294, 130), P(282, 103)], 21, BROWN)],
    { ok: true, closed: true, components: 2, codes: ['MULTIPART_RECONSTRUCTION'] });
  R('carrot-leaves', 'Carrot with leaves', 'The root and the foliage are separate solids, attached at the top of the root.', 'carrot',
    [polygon([P(220, 180), P(380, 180), P(364, 263), P(300, 500), P(240, 263)], ORANGE),
      polygon([P(300, 192), P(254, 74), P(281, 70), P(307, 119), P(337, 65), P(362, 91), P(327, 165)], DARKGREEN)],
    { ok: true, closed: true, components: 2, codes: ['MULTIPART_RECONSTRUCTION'] });
  R('egg', 'Egg', 'Egg with a narrow top: the drawn profile is kept.', 'egg',
    [polygon(profile(300, Array.from({ length: 33 }, (_, i) => { const t = i / 32, s = 2 * t - 1; return [90 + 415 * t, Math.max(2, 148 * Math.sqrt(Math.max(0, 1 - s * s)) * (1 + 0.16 * s))] as [number, number]; })), CREAM, BLACK, 5)],
    { ok: true, closed: true, method: 'ellipsoid' });
  R('watermelon', 'Watermelon', 'Striped oval melon lying on its side.', 'watermelon',
    [ellipse(300, 300, 240, 150, GREEN, DARKGREEN, 8), ...[-120, -40, 40, 120].map((dx) => stroke(wobble([P(300 + dx * 0.8, 165), P(300 + dx, 300), P(300 + dx * 0.8, 435)], 3, 20 + dx), 14, DARKGREEN))],
    { ok: true, closed: true, method: 'ellipsoid' });
  // Rotational
  R('bottle-3d', 'Bottle', 'The Phase 1 bottle, now rotational.', 'bottle',
    [polygon([P(270, 60), P(330, 60), P(330, 120), P(340, 150), P(400, 220), P(410, 260), P(410, 520), P(400, 540),
      P(200, 540), P(190, 520), P(190, 260), P(200, 220), P(260, 150), P(270, 120)], GREEN, BLACK, 5)],
    { ok: true, closed: true, method: 'lathe' }, 'faithful');
  R('vase', 'Vase', 'Curvy vase with a painted band.', 'vase',
    [polygon(profile(300, [[70, 70], [100, 60], [160, 55], [230, 110], [330, 150], [430, 120], [500, 80], [530, 85]]), BLUE, BLACK, 5),
      stroke([P(170, 330), P(430, 330)], 20, YELLOW)],
    { ok: true, closed: true, method: 'lathe' });
  R('cup', 'Cup', 'Tapered cup: a hollow container with a real cavity.', 'cup',
    [polygon(profile(300, [[150, 150], [470, 105]]), RED, BLACK, 6), stroke([P(160, 200), P(440, 200)], 12, WHITE)],
    { ok: true, closed: true, method: 'lathe', hollow: true });
  R('mug-handle', 'Mug with handle', 'Mug and handle: the body is hollow; the handle is reported as not revolved.', 'mug',
    [polygon(profile(260, [[160, 120], [470, 120]]), BLUE, BLACK, 6), stroke([P(370, 220), P(470, 240), P(475, 360), P(370, 400)], 34, BLUE)],
    { ok: true, closed: true, method: 'lathe', hollow: true, codes: ['FEATURES_NOT_REVOLVED'] });
  R('bowl', 'Bowl', 'Wide shallow bowl.', 'bowl',
    [polygon(ringPts(300, 250, 230, 210, 32, 0, Math.PI), YELLOW, BLACK, 6)],
    { ok: true, closed: true, method: 'lathe', hollow: true });
  R('mushroom-parts', 'Mushroom with cap and stalk', 'A domed cap is supported by a narrower independently reconstructed stalk.', 'mushroom',
    [rect(258, 255, 84, 215, CREAM), polygon(ringPts(300, 280, 185, 150, 48, Math.PI, Math.PI * 2), RED),
      ellipse(250, 208, 16, 13, CREAM), ellipse(350, 204, 19, 14, CREAM)],
    { ok: true, closed: true, components: 2, codes: ['MULTIPART_RECONSTRUCTION'] });
  // Organic
  R('cloud', 'Cloud', 'Puffy cloud: organic inflation.', 'cloud',
    [ellipse(200, 330, 110, 90, WHITE, BLUE, 6), ellipse(300, 260, 120, 110, WHITE, BLUE, 6), ellipse(410, 320, 110, 95, WHITE, BLUE, 6), ellipse(300, 360, 170, 70, WHITE, BLUE, 6),
      ellipse(200, 330, 104, 84, WHITE), ellipse(300, 260, 114, 104, WHITE), ellipse(410, 320, 104, 89, WHITE), ellipse(300, 360, 164, 64, WHITE)],
    { ok: true, closed: true, method: 'inflate' });
  R('snowman-parts', 'Snowman with three snowballs', 'Three rounded volumes are identified at the necks and stacked; face and buttons remain paint.', 'snowman',
    [ellipse(300, 465, 118, 120, WHITE, BLUE, 5), ellipse(300, 277, 94, 98, WHITE, BLUE, 5),
      ellipse(300, 123, 72, 74, WHITE, BLUE, 5), ellipse(278, 114, 6, 6, BLACK), ellipse(322, 114, 6, 6, BLACK),
      ellipse(300, 261, 7, 7, BLACK), ellipse(300, 305, 7, 7, BLACK)],
    { ok: true, closed: true, components: 3, codes: ['MULTIPART_RECONSTRUCTION'] });
  R('teddy', 'Teddy bear', 'Head, ears, body, arms and legs of overlapping blobs.', 'teddy-bear',
    [ellipse(300, 380, 120, 140, BROWN), ellipse(300, 190, 95, 85, BROWN), ellipse(225, 120, 35, 35, BROWN), ellipse(375, 120, 35, 35, BROWN),
      ellipse(180, 340, 45, 85, BROWN, null, 0, 0.5), ellipse(420, 340, 45, 85, BROWN, null, 0, -0.5), ellipse(235, 510, 55, 45, BROWN), ellipse(365, 510, 55, 45, BROWN),
      ellipse(300, 215, 35, 25, CREAM), ellipse(265, 175, 9, 11, BLACK), ellipse(335, 175, 9, 11, BLACK), ellipse(300, 205, 12, 9, BLACK), ellipse(300, 400, 70, 80, CREAM)],
    { ok: true, closed: true, method: 'inflate', codes: [] });
  R('fish-3d', 'Fish (organic)', 'The Phase 1 fish, inflated: round body, thin fins and tail.', 'fish',
    [ellipse(270, 300, 190, 110, ORANGE), polygon([P(430, 300), P(560, 200), P(540, 300), P(560, 400)], ORANGE), polygon([P(240, 200), P(320, 140), P(340, 210)], ORANGE),
      ellipse(160, 280, 18, 18, WHITE), ellipse(160, 280, 8, 8, BLACK),
      stroke([P(260, 210), P(240, 300), P(260, 390)], 14, WHITE), stroke([P(320, 205), P(300, 300), P(320, 395)], 14, WHITE)],
    { ok: true, closed: true, method: 'inflate', codes: ['ANATOMY_NOT_AVAILABLE'] });
  R('irregular-fruit', 'Irregular fruit', 'Lumpy strawberry with seeds.', 'strawberry',
    [polygon(wobble([...ringPts(300, 250, 170, 120, 24, Math.PI, Math.PI * 2), P(420, 330), P(300, 520), P(180, 330)], 10, 31), PINK, RED, 6),
      ...[0, 1, 2, 3, 4, 5].map((i) => ellipse(230 + (i % 3) * 70, 290 + Math.floor(i / 3) * 80, 6, 9, YELLOW)), polygon([P(230, 150), P(300, 110), P(370, 150), P(300, 175)], DARKGREEN)],
    { ok: true, closed: true, method: 'inflate' });
  // Flexible
  R('snake-straight', 'Straight snake', 'A straight thick stroke with a head.', 'snake',
    [stroke(wobble([P(80, 300), P(300, 296), P(520, 304)], 4, 41), 46, GREEN), ellipse(80, 300, 34, 30, GREEN), ellipse(70, 292, 5, 5, BLACK)],
    { ok: true, closed: true, method: 'tube' });
  R('snake-curved', 'Curved snake', 'S-shaped snake with stripes.', 'snake',
    [stroke(Array.from({ length: 40 }, (_, i) => P(70 + i * 12, 300 + 120 * Math.sin(i / 6))), 52, GREEN),
      ...[6, 14, 22, 30].map((i) => stroke([P(60 + i * 12, 270 + 120 * Math.sin(i / 6)), P(80 + i * 12, 330 + 120 * Math.sin(i / 6))], 10, YELLOW))],
    { ok: true, closed: true, method: 'tube' });
  R('snake-coiled', 'Coiled snake', 'A loose spiral: the coils do not touch.', 'snake',
    [stroke(Array.from({ length: 90 }, (_, i) => { const t = i / 89 * Math.PI * 4.2; const r = 30 + 17 * t; return P(300 + r * Math.cos(t), 300 + r * Math.sin(t)); }), 34, GREEN)],
    { ok: true, closed: true, method: 'tube' });
  R('worm', 'Worm', 'Short, wiggly, pink.', 'worm',
    [stroke(wobble(Array.from({ length: 20 }, (_, i) => P(150 + i * 16, 300 + 40 * Math.sin(i / 2.5))), 4, 51), 40, PINK)],
    { ok: true, closed: true, method: 'tube' });

  addAnatomyGallery(add);

  // Real drawings by Quick, Draw! players (held-out data, Google, CC BY 4.0): rough, often open outlines.
  const qd = quickdraw as unknown as Record<string, [number[], number[]][][]>;
  const catOf: Record<string, string> = { 'soccer ball': 'soccer-ball', 'light bulb': 'light-bulb' };
  for (const [label, drawings] of Object.entries(qd)) {
    drawings.forEach((d, n) => {
      add({ id: `qd-${label.replace(/ /g, '-')}-${n + 1}`, name: `Quick, Draw! ${label} #${n + 1}`, description: `A real player's ${label} from the Quick, Draw! dataset.`,
        preset: 'assisted', group: 'quickdraw', category: catOf[label] ?? label, document: quickdrawDocument(d), expect: { ok: true } });
    });
  }
}

/** Anatomical evidence is in the drawing itself: no category-specific geometry metadata. */
function addAnatomyGallery(add: (it: GalleryItem) => void): void {
  const outlineWidth = 7;
  const torso = [P(170, 280), P(190, 245), P(240, 225), P(330, 225), P(385, 235),
    P(420, 250), P(420, 290), P(400, 335), P(375, 365), P(210, 365), P(180, 335), P(170, 305)];
  const head = [P(420, 250), P(425, 205), P(450, 180), P(490, 180), P(520, 205),
    P(530, 235), P(520, 260), P(480, 285), P(445, 290), P(420, 290)];
  const frontLeg = [P(345, 365), P(375, 365), P(375, 455), P(345, 455)];
  const backLeg = [P(210, 365), P(240, 365), P(240, 455), P(210, 455)];
  const tail = [P(170, 280), P(135, 255), P(115, 220), P(100, 205), P(92, 218),
    P(110, 265), P(140, 295), P(170, 305)];
  const ear = [P(450, 180), P(440, 135), P(475, 153), P(490, 180)];
  const muzzle = [P(520, 205), P(555, 215), P(558, 235), P(530, 235)];
  const sideRegions = [torso, head, frontLeg, backLeg, tail, ear, muzzle];
  const outlined = (regions: Point[][]) => regions.map((points) => polygon(points, null, BLACK, outlineWidth));
  const register = (fixtureId: string, name: string, description: string, category: 'dog' | 'cat',
    ops: Omit<DrawOp, 'id'>[], closeGaps = false) => add({
    id: fixtureId, name, description, category, group: 'reconstruction', preset: 'assisted',
    document: doc(ops), expect: { ok: true },
    configure: (s) => ({ ...s, repairs: { ...s.repairs, fillEnclosedRegions: true,
      ...(closeGaps ? { closeGapsRadius: 3 } : {}) } }),
  });

  register('anatomy-outline-dog', 'Anatomy: outlined dog',
    'Right-facing dog with adjoining outlined torso, head, two legs, tail, ear and muzzle.', 'dog', outlined(sideRegions));

  // One continuous filled silhouette. Narrow bridges, rather than painted lines,
  // distinguish the head, two ears, two legs and tail from its central body.
  register('anatomy-filled-cat', 'Anatomy: filled cat',
    'Continuous left-facing silhouette: geometric necks, two ears, two legs and a raised tail.', 'cat', [
      ellipse(300, 300, 130, 75, GREY),
      polygon([P(200, 265), P(165, 235), P(160, 215), P(185, 205), P(225, 265)], GREY),
      ellipse(145, 210, 57, 52, GREY),
      polygon([P(104, 176), P(107, 125), P(134, 161)], GREY),
      polygon([P(157, 160), P(190, 133), P(187, 179)], GREY),
      stroke([P(220, 350), P(218, 400), P(210, 455)], 27, GREY),
      stroke([P(365, 350), P(372, 400), P(377, 455)], 27, GREY),
      stroke([P(420, 300), P(465, 285), P(485, 250), P(480, 190)], 19, GREY),
    ]);

  register('anatomy-overlap-dog', 'Anatomy: overlapping head',
    'Right-facing dog whose outlined head overlaps the body, retaining both drawn outlines.', 'dog', [
      ...outlined([torso, frontLeg, backLeg, tail]),
      ellipse(422, 228, 77, 66, null, BLACK, outlineWidth),
      polygon([P(395, 168), P(385, 130), P(425, 163)], null, BLACK, outlineWidth),
      ellipse(448, 216, 5, 6, BLACK),
    ]);

  register('anatomy-front-cat', 'Anatomy: front cat',
    'Front-facing cat with a centred head, two symmetric front legs and two pointed ears.', 'cat', outlined([
      [P(265, 270), P(335, 270), P(370, 315), P(380, 380), P(365, 430), P(235, 430), P(220, 380), P(230, 315)],
      [P(265, 270), P(225, 245), P(210, 210), P(220, 170), P(250, 150), P(350, 150),
        P(380, 170), P(390, 210), P(375, 245), P(335, 270)],
      [P(220, 170), P(215, 105), P(250, 150)],
      [P(350, 150), P(385, 105), P(380, 170)],
      [P(245, 430), P(275, 430), P(275, 495), P(245, 495)],
      [P(325, 430), P(355, 430), P(355, 495), P(325, 495)],
    ]));

  register('anatomy-front-tail-cat', 'Anatomy: front cat with a side tail',
    'The front cat with a tail curling out from the side of its body; anatomically it grows from the rump, behind.', 'cat', outlined([
      [P(265, 270), P(335, 270), P(370, 315), P(380, 380), P(365, 430), P(235, 430), P(220, 380), P(230, 315)],
      [P(265, 270), P(225, 245), P(210, 210), P(220, 170), P(250, 150), P(350, 150),
        P(380, 170), P(390, 210), P(375, 245), P(335, 270)],
      [P(220, 170), P(215, 105), P(250, 150)],
      [P(350, 150), P(385, 105), P(380, 170)],
      [P(245, 430), P(275, 430), P(275, 495), P(245, 495)],
      [P(325, 430), P(355, 430), P(355, 495), P(325, 495)],
      [P(376, 405), P(420, 400), P(452, 368), P(462, 318), P(446, 312), P(436, 356), P(414, 380), P(378, 384)],
    ]));

  const mirror = (regions: Point[][]) => regions.map((points) => points.map((p) => P(S - p.x, p.y)));
  register('anatomy-two-leg-dog', 'Anatomy: two visible legs',
    'Left-facing dog with only its near front and back legs drawn; hidden legs are a side-view inference.', 'dog',
    outlined(mirror(sideRegions)));

  register('anatomy-decorated-dog', 'Anatomy: stripes and spots',
    'The outlined dog with multicolour stripes, spots and facial marks entirely inside its regions.', 'dog', [
      ...sideRegions.map((points, i) => polygon(points, i === 0 ? CREAM : ORANGE, BLACK, outlineWidth)),
      stroke([P(250, 255), P(245, 280), P(255, 315)], 10, BLUE),
      stroke([P(295, 250), P(290, 280), P(300, 320)], 10, GREEN),
      ellipse(345, 275, 12, 9, RED), ellipse(330, 335, 8, 7, BROWN),
      ellipse(478, 212, 5, 6, BLACK), stroke([P(475, 253), P(493, 255)], 4),
    ]);

  register('anatomy-oversized-head', 'Anatomy: oversized head',
    'Right-facing dog with a head larger than its short torso and two deliberately stubby legs.', 'dog', outlined([
      [P(155, 300), P(180, 275), P(230, 270), P(285, 280), P(315, 300), P(315, 340),
        P(290, 370), P(180, 370), P(155, 345)],
      [P(315, 300), P(305, 250), P(320, 200), P(365, 165), P(435, 165), P(485, 200),
        P(510, 255), P(495, 305), P(450, 340), P(375, 350), P(315, 340)],
      [P(185, 370), P(210, 370), P(210, 405), P(185, 405)],
      [P(265, 370), P(290, 370), P(290, 405), P(265, 405)],
      [P(155, 300), P(115, 275), P(90, 235), P(80, 245), P(105, 295), P(155, 325)],
      [P(365, 165), P(355, 120), P(395, 165)],
    ]));

  // Coloured animals whose parts are separated by drawn black construction lines: two small
  // ears each, inner-ear marks, whiskers, stripes. The lines must leave the texture; the marks stay.
  const LINE = 6;
  register('anatomy-lined-cat', 'Anatomy: lined cat, two ears',
    'Right-facing orange cat: black lines between head, body, two small ears, legs and tail; stripes, inner ears and whiskers.', 'cat', [
      polygon([P(215, 340), P(245, 340), P(245, 450), P(215, 450)], ORANGE, BLACK, LINE),
      polygon([P(350, 340), P(380, 340), P(380, 450), P(350, 450)], ORANGE, BLACK, LINE),
      polygon([P(190, 300), P(150, 280), P(125, 240), P(116, 196), P(138, 194), P(148, 234), P(170, 262), P(195, 278)], ORANGE, BLACK, LINE),
      polygon([P(170, 300), P(185, 270), P(230, 255), P(340, 255), P(390, 268), P(405, 295), P(400, 340), P(375, 370),
        P(205, 370), P(178, 345)], ORANGE, BLACK, LINE),
      polygon([P(404, 212), P(410, 148), P(448, 192)], ORANGE, BLACK, LINE),
      polygon([P(452, 190), P(486, 150), P(494, 214)], ORANGE, BLACK, LINE),
      polygon([P(414, 196), P(416, 170), P(432, 192)], PINK),
      polygon([P(468, 190), P(482, 172), P(484, 198)], PINK),
      ellipse(450, 245, 58, 54, ORANGE, BLACK, LINE),
      ellipse(468, 232, 6, 8, BLACK), polygon([P(494, 250), P(504, 250), P(499, 258)], PINK),
      stroke([P(480, 262), P(500, 258)], 2), stroke([P(480, 268), P(500, 270)], 2),
      stroke([P(282, 262), P(276, 305)], 8, BROWN), stroke([P(322, 262), P(316, 305)], 8, BROWN),
    ]);
  register('anatomy-lined-dog', 'Anatomy: lined front dog, two ears',
    'Front-facing brown dog: black lines between head, body, two drooping ears and legs; cream muzzle, eyes and nose.', 'dog', [
      polygon([P(250, 420), P(282, 420), P(282, 500), P(250, 500)], BROWN, BLACK, LINE),
      polygon([P(318, 420), P(350, 420), P(350, 500), P(318, 500)], BROWN, BLACK, LINE),
      polygon([P(255, 270), P(345, 270), P(380, 320), P(385, 390), P(365, 430), P(235, 430), P(215, 390), P(220, 320)], BROWN, BLACK, LINE),
      ellipse(228, 215, 24, 52, BROWN, BLACK, LINE, 0.35),
      ellipse(372, 215, 24, 52, BROWN, BLACK, LINE, -0.35),
      ellipse(300, 205, 72, 66, BROWN, BLACK, LINE),
      ellipse(300, 235, 32, 22, CREAM), ellipse(275, 195, 7, 8, BLACK), ellipse(325, 195, 7, 8, BLACK), ellipse(300, 225, 10, 7, BLACK),
    ]);

  // v10 reference-guided fixtures. A three-quarter view: the head is drawn over the front of the torso
  // (its outline hides the torso's), both eyes show on the turned face, and all four legs are visible,
  // the far pair a little higher. The reference fit should read a turned animal facing right.
  register('anatomy-three-quarter-dog', 'Anatomy: three-quarter dog',
    'Dog turned towards the viewer, facing right: the head overlaps the front of the body, two eyes, four legs with the far pair higher.', 'dog', [
      polygon([P(280, 452), P(306, 452), P(306, 372), P(280, 372)], null, BLACK, outlineWidth),
      polygon([P(222, 452), P(248, 452), P(248, 372), P(222, 372)], null, BLACK, outlineWidth),
      polygon([P(190, 300), P(150, 262), P(128, 222), P(146, 214), P(166, 252), P(196, 280)], null, BLACK, outlineWidth),
      ellipse(285, 315, 115, 70, WHITE, BLACK, outlineWidth),
      polygon([P(318, 470), P(346, 470), P(346, 370), P(318, 370)], WHITE, BLACK, outlineWidth),
      polygon([P(196, 470), P(224, 470), P(224, 370), P(196, 370)], WHITE, BLACK, outlineWidth),
      polygon([P(352, 178), P(346, 120), P(384, 160)], null, BLACK, outlineWidth),
      polygon([P(408, 162), P(440, 118), P(444, 182)], null, BLACK, outlineWidth),
      ellipse(390, 222, 64, 60, WHITE, BLACK, outlineWidth),
      ellipse(392, 210, 6, 7, BLACK), ellipse(424, 210, 6, 7, BLACK), ellipse(412, 238, 9, 6, BLACK),
    ]);

  // A sitting cat facing left: the torso rises steeply towards the head, the front legs stand straight
  // and the hind leg is a folded haunch. The pose should read as sitting, not as a standing cat.
  register('anatomy-sitting-cat', 'Anatomy: sitting cat',
    'Left-facing cat sitting up: a steep torso, straight front legs, a folded haunch and a tail along the ground.', 'cat', outlined([
      [P(250, 250), P(300, 222), P(350, 250), P(385, 320), P(392, 400), P(360, 440), P(275, 440), P(245, 400), P(232, 320)],
      [P(250, 250), P(215, 245), P(190, 215), P(188, 170), P(215, 140), P(262, 138), P(292, 165), P(300, 222)],
      [P(196, 158), P(192, 108), P(226, 142)],
      [P(250, 139), P(272, 100), P(285, 150)],
      [P(250, 440), P(276, 440), P(276, 520), P(250, 520)],
      [P(330, 440), P(392, 400), P(410, 470), P(380, 520), P(318, 520), P(318, 480)],
      [P(392, 470), P(440, 500), P(500, 505), P(505, 520), P(440, 520), P(392, 500)],
    ]));

  // A 3 px break between round caps at the top of the torso is within the
  // assisted close-gaps repair; the remaining closed regions stay unambiguous.
  const gappyTorso = [P(280, 225), ...torso.slice(3), ...torso.slice(0, 3), P(270, 225)];
  register('anatomy-messy-gap', 'Anatomy: gappy sketch',
    'Outlined dog with a small gap in the torso and an uneven head contour, repaired before analysis.', 'dog', [
      stroke(gappyTorso, outlineWidth), ...outlined([frontLeg, backLeg, tail, ear, muzzle]),
      polygon(wobble(head, 3, 197), null, BLACK, outlineWidth),
    ], true);
}
