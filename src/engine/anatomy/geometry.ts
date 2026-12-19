import { squaredDistance } from '../pipeline/mask';

export interface RegionCenterline {
  points: Float64Array;
  widths: Float64Array;
  singleLine: boolean;
}

interface Bounds { minX: number; minY: number; maxX: number; maxY: number }

// Analysis is synchronous. Reuse the crop workspaces between parts/drawings;
// returned centre lines own their arrays and never refer to these buffers.
let capacity = 0;
let targets = new Uint8Array(0), distances = new Int32Array(0), traversal = new Int32Array(0);

function cropBuffers(size: number): { target: Uint8Array; distance: Int32Array; queue: Int32Array } {
  if (size > capacity) {
    capacity = Math.max(size, capacity * 2, 256);
    targets = new Uint8Array(capacity);
    distances = new Int32Array(capacity); traversal = new Int32Array(capacity);
  }
  const target = targets.subarray(0, size), distance = distances.subarray(0, size);
  target.fill(1); distance.fill(-1);
  return { target, distance, queue: traversal.subarray(0, size) };
}

/**
 * The tube helper's smoothing and arc-length sampling, applied directly to the
 * existing raster rather than rerasterizing, thinning and measuring coverage.
 * Geodesic cross-sections follow bent strokes and keep the line inside its own
 * region. This is not a second skeletonizer: no pixels are iteratively removed.
 */
export function generateRegionCenterline(
  labels: Int32Array, W: number, H: number, id: number,
  pivot: [number, number], scale: number, bounds?: Bounds,
): RegionCenterline | null {
  let minX = bounds?.minX ?? W, minY = bounds?.minY ?? H;
  let maxX = bounds?.maxX ?? -1, maxY = bounds?.maxY ?? -1;
  if (!bounds) {
    for (let i = 0; i < labels.length; i++) if (labels[i] === id) {
      const x = i % W, y = (i - x) / W;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return null;
  // A background border lets the existing exact transform measure edge parts.
  const w = maxX - minX + 3, h = maxY - minY + 3, size = w * h;
  const { target, distance, queue } = cropBuffers(size);
  const px = pivot[0] / scale - minX + 1, py = pivot[1] / scale - minY + 1;
  let start = -1, nearest = Infinity, area = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    if (labels[(y + minY - 1) * W + x + minX - 1] !== id) continue;
    const i = y * w + x, d = (x + 0.5 - px) ** 2 + (y + 0.5 - py) ** 2;
    target[i] = 0; area++;
    if (d < nearest) { nearest = d; start = i; }
  }
  if (start < 0 || area < 2) return null;
  const clearance = squaredDistance(target, w, h);
  let read = 0, write = 1, maxDistance = 0;
  queue[0] = start; distance[start] = 0;
  while (read < write) {
    const i = queue[read++], next = distance[i] + 1;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const j = i + dy * w + dx;
      if (target[j] || distance[j] >= 0) continue;
      distance[j] = next; queue[write++] = j;
      if (next > maxDistance) maxDistance = next;
    }
  }
  if (maxDistance < 1) return null;
  const count = maxDistance + 1;
  const sumX = new Float64Array(count), sumY = new Float64Array(count), sumW = new Float64Array(count);
  for (let k = 0; k < write; k++) {
    const i = queue[k], d = distance[i], x = i % w, y = (i - x) / w;
    // Weight by clearance to avoid tracing one edge of a broad limb.
    const weight = clearance[i];
    sumX[d] += (x + 0.5) * weight; sumY[d] += (y + 0.5) * weight; sumW[d] += weight;
  }
  const chosen = new Int32Array(count), best = new Float64Array(count).fill(Infinity);
  for (let k = 0; k < write; k++) {
    const i = queue[k], d = distance[i], x = i % w + 0.5, y = Math.floor(i / w) + 0.5;
    const score = (x - sumX[d] / sumW[d]) ** 2 + (y - sumY[d] / sumW[d]) ** 2;
    if (score < best[d]) { best[d] = score; chosen[d] = i; }
  }
  const raw = new Float64Array((count + 1) * 2), rawWidths = new Float64Array(count + 1);
  raw[0] = pivot[0]; raw[1] = pivot[1];
  for (let d = 0; d < count; d++) {
    const i = chosen[d], x = i % w, y = (i - x) / w;
    raw[2 * d + 2] = (minX + x - 0.5) * scale;
    raw[2 * d + 3] = (minY + y - 0.5) * scale;
    rawWidths[d + 1] = Math.max(1, 2 * Math.sqrt(clearance[i]) - 1) * scale;
  }
  rawWidths[0] = rawWidths[1];
  // As in the tube helper, smooth interior samples, preserving pivot and tip.
  const smoothed = raw.slice();
  for (let k = 1; k < count; k++) {
    const x = (raw[2 * k - 2] + 2 * raw[2 * k] + raw[2 * k + 2]) / 4;
    const y = (raw[2 * k - 1] + 2 * raw[2 * k + 1] + raw[2 * k + 3]) / 4;
    const gx = Math.floor(x / scale - minX + 1), gy = Math.floor(y / scale - minY + 1);
    if (gx >= 0 && gx < w && gy >= 0 && gy < h && !target[gy * w + gx]) {
      smoothed[2 * k] = x; smoothed[2 * k + 1] = y;
    }
  }
  const cumulative = new Float64Array(count + 1);
  let total = 0, widthSum = 0;
  for (let k = 1; k <= count; k++) {
    total += Math.hypot(smoothed[2 * k] - smoothed[2 * k - 2], smoothed[2 * k + 1] - smoothed[2 * k - 1]);
    cumulative[k] = total; widthSum += rawWidths[k];
  }
  if (!(total > scale * 0.5)) return null;
  const meanWidth = widthSum / count;
  const samples = Math.min(128, Math.max(3, Math.ceil(total / Math.max(scale, meanWidth * 0.25)) + 1));
  const points = new Float64Array(samples * 2), widths = new Float64Array(samples);
  let k = 0;
  for (let j = 0; j < samples; j++) {
    const at = total * j / (samples - 1);
    while (k < count - 1 && cumulative[k + 1] < at) k++;
    const segment = cumulative[k + 1] - cumulative[k], t = segment > 0 ? (at - cumulative[k]) / segment : 0;
    points[2 * j] = smoothed[2 * k] + t * (smoothed[2 * k + 2] - smoothed[2 * k]);
    points[2 * j + 1] = smoothed[2 * k + 1] + t * (smoothed[2 * k + 3] - smoothed[2 * k + 1]);
    widths[j] = rawWidths[k] + t * (rawWidths[k + 1] - rawWidths[k]);
  }
  return { points, widths, singleLine: meanWidth <= 3 * scale && total >= 4 * meanWidth };
}
