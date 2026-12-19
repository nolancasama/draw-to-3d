import { labelComponents, type Mask } from '../pipeline/mask';
import { traceRings } from '../pipeline/contours';

export interface Region {
  label: number;
  area: number;
  x: number;
  y: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  exposure: number;
}

export function describeRegions(labels: Int32Array, W: number, H: number): Region[] {
  let count = 0;
  for (let i = 0; i < labels.length; i++) count = Math.max(count, labels[i]);
  const regions: Region[] = Array.from({ length: count }, (_, i) => ({
    label: i + 1, area: 0, x: 0, y: 0, minX: W, minY: H, maxX: -1, maxY: -1, exposure: 0,
  }));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, id = labels[i];
    if (!id) continue;
    const r = regions[id - 1];
    r.area++; r.x += x + 0.5; r.y += y + 0.5;
    r.minX = Math.min(r.minX, x); r.maxX = Math.max(r.maxX, x);
    r.minY = Math.min(r.minY, y); r.maxY = Math.max(r.maxY, y);
    if (!x || !y || x === W - 1 || y === H - 1 || !labels[i - 1] || !labels[i + 1] || !labels[i - W] || !labels[i + W]) r.exposure++;
  }
  for (const r of regions) if (r.area) { r.x /= r.area; r.y /= r.area; }
  return regions;
}

/** Stable four-neighbour geodesic Voronoi growth, restricted to the silhouette. */
export function growLabels(labels: Int32Array, mask: Mask): void {
  const W = mask.width, H = mask.height, queue = new Int32Array(labels.length);
  let read = 0, write = 0;
  for (let i = 0; i < labels.length; i++) if (labels[i]) queue[write++] = i;
  const add = (i: number, id: number) => {
    if (mask.data[i] && !labels[i]) { labels[i] = id; queue[write++] = i; }
  };
  while (read < write) {
    const i = queue[read++], x = i % W, id = labels[i];
    if (x) add(i - 1, id); if (x < W - 1) add(i + 1, id);
    if (i >= W) add(i - W, id); if (i < W * (H - 1)) add(i + W, id);
  }
}

/** Background enclosures with actual silhouette exposure; internal lenses/spots are absorbed. */
export function enclosedRegions(preFill: Mask, silhouette: Mask): Int32Array | null {
  const bg = labelComponents(preFill, 0, false);
  const N = silhouette.data.length;
  let total = 0, enclosed = 0;
  for (let i = 0; i < N; i++) total += silhouette.data[i];
  for (let id = 1; id <= bg.count; id++) if (!bg.touchesBorder[id]) enclosed += bg.area[id];
  if (enclosed < total * 0.15) return null;
  const seeds = new Int32Array(N), map = new Int32Array(bg.count + 1);
  let count = 0;
  for (let id = 1; id <= bg.count; id++) {
    if (!bg.touchesBorder[id] && bg.area[id] >= Math.max(6, total * 0.001)) map[id] = ++count;
  }
  if (!count || count > 64) return null;
  for (let i = 0; i < N; i++) if (silhouette.data[i]) seeds[i] = map[bg.label[i]];
  const labels = seeds.slice();
  growLabels(labels, silhouette);
  const regions = describeRegions(labels, silhouette.width, silhouette.height);
  const keep = new Int32Array(count + 1);
  count = 0;
  for (const r of regions) if (r.exposure >= Math.max(4, Math.sqrt(r.area) * 0.22)) keep[r.label] = ++count;
  if (!count) return null;
  // An overlap lens has no exterior of its own. Give the entire lens to the
  // smaller exposed neighbour (normally the head), instead of inventing a cut
  // halfway through its empty interior. The cut then follows existing ink.
  const stride = regions.length + 1, contact = new Uint32Array(stride * stride);
  const W = silhouette.width, H = silhouette.height;
  const add = (a: number, b: number) => {
    if (a && b && a !== b) { contact[a * stride + b]++; contact[b * stride + a]++; }
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (x + 1 < W) add(labels[i], labels[i + 1]);
    if (y + 1 < H) add(labels[i], labels[i + W]);
  }
  for (const r of regions) if (!keep[r.label]) {
    let target = 0, smallest = Infinity;
    for (const q of regions) if (keep[q.label] && q.exposure && contact[r.label * stride + q.label] && q.area < smallest) {
      target = keep[q.label]; smallest = q.area;
    }
    keep[r.label] = target;
  }
  for (let i = 0; i < N; i++) labels[i] = keep[labels[i]];
  growLabels(labels, silhouette);
  return labels;
}

/** Local crops keep contour extraction proportional to the part rather than canvas × parts. */
export function regionRings(labels: Int32Array, W: number, region: Region, scale: number): Float64Array[] {
  const w = region.maxX - region.minX + 1, h = region.maxY - region.minY + 1;
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    data[y * w + x] = labels[(y + region.minY) * W + x + region.minX] === region.label ? 1 : 0;
  }
  const mask = { width: w, height: h, data };
  const cc = labelComponents(mask, 1, true);
  // A region split into pieces (a stray fringe left after absorption) keeps its largest piece.
  if (!cc.count) return [];
  const rings = traceRings(Float32Array.from(data), mask, null, 0.5, cc.label, scale);
  const outer = rings.filter(r => !r.isHole).sort((a, b) => b.area - a.area)[0];
  if (!outer) return [];
  const result = [outer, ...rings.filter(r => r.isHole && r.component === outer.component)].map(r => r.points);
  for (const r of result) for (let i = 0; i < r.length; i += 2) { r[i] += region.minX * scale; r[i + 1] += region.minY * scale; }
  return result;
}
