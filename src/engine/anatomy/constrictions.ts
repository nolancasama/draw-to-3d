// Distance-field opening separates thick lobes and the thin branches left at their bases.
// There is deliberately no anatomy, colour, or preferred orientation in this stage.
import { squaredDistance, type Mask } from '../pipeline/mask';

/** Foreground is partitioned into 1..N; zero is reserved for background. */
export function splitConstrictions(mask: Mask): Int32Array {
  const { width: w, height: h, data } = mask;
  const n = w * h;
  const result = new Int32Array(n);
  if (!w || !h || data.length !== n) return result;
  const background = new Uint8Array(n);
  let pixels = 0;
  for (let i = 0; i < n; i++) {
    background[i] = data[i] ? 0 : 1;
    if (data[i]) pixels++;
  }
  if (!pixels) return result;
  const distance = squaredDistance(background, w, h);
  // Treat the grid boundary as background too, including an entirely filled mask.
  let maximum = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!data[i]) continue;
    const border = Math.min(x + 1, y + 1, w - x, h - y);
    distance[i] = Math.min(distance[i], border * border);
    if (distance[i] > maximum) maximum = distance[i];
  }
  const maxRadius = Math.sqrt(maximum);
  if (maxRadius < 3) {
    labelRemaining(mask, result, new Int32Array(n), 0);
    return result;
  }
  const queue = new Int32Array(n);
  const core = new Uint8Array(n);
  let radius = Math.max(2, maxRadius * 0.36);
  let coreLabels = new Int32Array(n);
  let coreCount = 0;
  // A second lobe must retain both area and substantial thickness above the neck.
  // This rejects a shallow bump that appears only at the final erosion level.
  for (const fraction of [0.36, 0.46, 0.56, 0.64]) {
    const r = Math.max(2, maxRadius * fraction);
    const r2 = r * r;
    for (let i = 0; i < n; i++) core[i] = data[i] && distance[i] > r2 ? 1 : 0;
    const labels = new Int32Array(n);
    let count = 0;
    for (let start = 0; start < n; start++) {
      if (!core[start] || labels[start]) continue;
      const id = ++count;
      let read = 0, end = 1, peak = 0;
      queue[0] = start;
      labels[start] = id;
      while (read < end) {
        const i = queue[read++];
        if (distance[i] > peak) peak = distance[i];
        const x = i % w;
        if (x && core[i - 1] && !labels[i - 1]) { labels[i - 1] = id; queue[end++] = i - 1; }
        if (x + 1 < w && core[i + 1] && !labels[i + 1]) { labels[i + 1] = id; queue[end++] = i + 1; }
        if (i >= w && core[i - w] && !labels[i - w]) { labels[i - w] = id; queue[end++] = i - w; }
        if (i + w < n && core[i + w] && !labels[i + w]) { labels[i + w] = id; queue[end++] = i + w; }
      }
      if (end < Math.max(4, maximum * 0.025) || peak < r2 * 1.44) {
        for (let k = 0; k < end; k++) labels[queue[k]] = -1;
        count--;
      }
    }
    for (let i = 0; i < n; i++) if (labels[i] < 0) labels[i] = 0;
    if (fraction === 0.36 || count >= 2) {
      radius = r;
      coreLabels = labels;
      coreCount = count;
    }
    if (count >= 2) break;
  }
  if (!coreCount) {
    labelRemaining(mask, result, queue, 0);
    return result;
  }
  for (let i = 0; i < n; i++) core[i] = coreLabels[i] ? 1 : 0;
  const fromCore = squaredDistance(core, w, h);
  // One extra pixel closes raster fringes rather than making them a long false branch.
  const openingRadius = radius + 1;
  const opening2 = openingRadius * openingRadius;
  let read = 0, end = 0;
  for (let i = 0; i < n; i++) if (coreLabels[i]) {
    result[i] = coreLabels[i];
    queue[end++] = i;
  }
  while (read < end) {
    const i = queue[read++], x = i % w;
    const id = result[i];
    if (x && data[i - 1] && !result[i - 1] && fromCore[i - 1] <= opening2) { result[i - 1] = id; queue[end++] = i - 1; }
    if (x + 1 < w && data[i + 1] && !result[i + 1] && fromCore[i + 1] <= opening2) { result[i + 1] = id; queue[end++] = i + 1; }
    if (i >= w && data[i - w] && !result[i - w] && fromCore[i - w] <= opening2) { result[i - w] = id; queue[end++] = i - w; }
    if (i + w < n && data[i + w] && !result[i + w] && fromCore[i + w] <= opening2) { result[i + w] = id; queue[end++] = i + w; }
  }
  const visited = new Uint8Array(n);
  let count = coreCount;
  for (let start = 0; start < n; start++) {
    if (!data[start] || result[start] || visited[start]) continue;
    read = 0; end = 1;
    queue[0] = start; visited[start] = 1;
    let farthest = 0;
    while (read < end) {
      const i = queue[read++], x = i % w;
      if (fromCore[i] > farthest) farthest = fromCore[i];
      if (x && data[i - 1] && !result[i - 1] && !visited[i - 1]) { visited[i - 1] = 1; queue[end++] = i - 1; }
      if (x + 1 < w && data[i + 1] && !result[i + 1] && !visited[i + 1]) { visited[i + 1] = 1; queue[end++] = i + 1; }
      if (i >= w && data[i - w] && !result[i - w] && !visited[i - w]) { visited[i - w] = 1; queue[end++] = i - w; }
      if (i + w < n && data[i + w] && !result[i + w] && !visited[i + w]) { visited[i + w] = 1; queue[end++] = i + w; }
    }
    const reach = Math.sqrt(farthest) - openingRadius;
    if (end >= Math.max(6, maximum * 0.035) && reach >= Math.max(2, radius * 0.45)) {
      const id = ++count;
      for (let k = 0; k < end; k++) result[queue[k]] = id;
    }
  }
  // Assign the rejected shallow fringes to their nearest surviving region. Every
  // silhouette pixel survives; the template can subsequently reject uncertain roles.
  read = 0; end = 0;
  for (let i = 0; i < n; i++) if (result[i]) queue[end++] = i;
  while (read < end) {
    const i = queue[read++], x = i % w, id = result[i];
    if (x && data[i - 1] && !result[i - 1]) { result[i - 1] = id; queue[end++] = i - 1; }
    if (x + 1 < w && data[i + 1] && !result[i + 1]) { result[i + 1] = id; queue[end++] = i + 1; }
    if (i >= w && data[i - w] && !result[i - w]) { result[i - w] = id; queue[end++] = i - w; }
    if (i + w < n && data[i + w] && !result[i + w]) { result[i + w] = id; queue[end++] = i + w; }
  }
  // Detached tiny components have no reachable core; keep them available to the
  // caller's decoration/component filter rather than silently losing their pixels.
  labelRemaining(mask, result, queue, count);
  return result;
}

/** A disconnected component must never share the fallback label of another one. */
function labelRemaining(mask: Mask, result: Int32Array, queue: Int32Array, count: number): void {
  const { width: w, data } = mask, n = data.length;
  for (let start = 0; start < n; start++) {
    if (!data[start] || result[start]) continue;
    const id = ++count;
    let read = 0, end = 1;
    queue[0] = start; result[start] = id;
    while (read < end) {
      const i = queue[read++], x = i % w;
      if (x && data[i - 1] && !result[i - 1]) { result[i - 1] = id; queue[end++] = i - 1; }
      if (x + 1 < w && data[i + 1] && !result[i + 1]) { result[i + 1] = id; queue[end++] = i + 1; }
      if (i >= w && data[i - w] && !result[i - w]) { result[i - w] = id; queue[end++] = i - w; }
      if (i + w < n && data[i + w] && !result[i + w]) { result[i + w] = id; queue[end++] = i + w; }
    }
  }
}
