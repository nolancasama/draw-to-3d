import type { AnatomyDebug } from '../engine';

type XY = [number, number];

export const DEPTH_OVERLAY_COLORS = { contour: '#007a86', anatomy: '#803ca3', override: '#c2410c', removed: '#973140', anchor: '#8e5700' };

// The labelled pixels give each drawn part's area centroid, including multiple regions and holes.
const centroidCache = new WeakMap<AnatomyDebug, Map<string, XY>>();
function centroids(debug: AnatomyDebug, maskScale: number): Map<string, XY> {
  const cached = centroidCache.get(debug);
  if (cached) return cached;
  const sums = new Map<string, [number, number, number]>();
  const byLabel = [undefined, ...debug.regions.map(({ partId }) => {
    if (!partId) return undefined;
    const sum: [number, number, number] = sums.get(partId) ?? [0, 0, 0];
    sums.set(partId, sum);
    return sum;
  })];
  const { data, width } = debug.labels;
  for (let i = 0; i < data.length; i++) {
    const sum = byLabel[data[i]];
    if (!sum) continue;
    sum[0] += i % width + 0.5;
    sum[1] += Math.floor(i / width) + 0.5;
    sum[2]++;
  }
  const result = new Map<string, XY>();
  for (const [id, [x, y, count]] of sums) {
    if (count) result.set(id, [x * maskScale / count, y * maskScale / count]);
  }
  // Hidden limbs have no labelled pixels. Use their projected volume's area centroid.
  for (const { partId, ring } of debug.volumes ?? []) {
    if (result.has(partId)) continue;
    let x = 0, y = 0, area = 0;
    for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length;
      const cross = ring[i] * ring[j + 1] - ring[i + 1] * ring[j];
      area += cross;
      x += (ring[i] + ring[j]) * cross;
      y += (ring[i + 1] + ring[j + 1]) * cross;
    }
    if (area) result.set(partId, [x / (3 * area), y / (3 * area)]);
  }
  centroidCache.set(debug, result);
  return result;
}

export function drawDepthOverlay(c: CanvasRenderingContext2D, debug: AnatomyDebug, maskScale: number, zoom: number): void {
  const { occlusion } = debug;
  if (!occlusion) return;
  const project = ([x, y]: XY): XY => [x * zoom, y * zoom];
  const centers = centroids(debug, maskScale);
  const labels = new Map<string, { center: XY; at: XY; rank: number }>();
  for (const [rank, id] of occlusion.order.entries()) {
    const centroid = centers.get(id);
    if (!centroid) continue;
    const center = project(centroid);
    const at: XY = [...center];
    // Mirrors can share the same projection. Offset their badges and point back to the centroid.
    while ([...labels.values()].some((label) => Math.hypot(at[0] - label.at[0], at[1] - label.at[1]) < 17)) at[1] += 17;
    labels.set(id, { center, at, rank });
  }

  c.save();
  c.scale(1 / zoom, 1 / zoom);
  c.lineJoin = 'round';
  const circle = (at: XY, radius: number) => {
    c.beginPath(); c.arc(at[0], at[1], radius, 0, Math.PI * 2);
  };
  const arrow = (edge: { front: string; back: string; confidence: number }, color: string, dashed: boolean) => {
    const from = labels.get(edge.front)?.at, to = labels.get(edge.back)?.at;
    if (!from || !to) return;
    const dx = to[0] - from[0], dy = to[1] - from[1], length = Math.hypot(dx, dy);
    const ux = dx / length, uy = dy / length;
    const bend = dashed ? 13 : 0;
    const cap = Math.min(10, length / 3);
    const x = to[0] - ux * cap, y = to[1] - uy * cap;
    c.globalAlpha = edge.confidence;
    c.strokeStyle = c.fillStyle = color;
    c.lineWidth = 2;
    c.setLineDash(dashed ? [4, 3] : []);
    c.beginPath();
    c.moveTo(from[0] + ux * cap, from[1] + uy * cap);
    c.quadraticCurveTo((from[0] + to[0]) / 2 - uy * bend, (from[1] + to[1]) / 2 + ux * bend, x, y);
    c.stroke();
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x - ux * 7 + uy * 4, y - uy * 7 - ux * 4);
    c.lineTo(x - ux * 7 - uy * 4, y - uy * 7 + ux * 4);
    c.fill();
  };

  for (const edge of occlusion.removed) arrow(edge, DEPTH_OVERLAY_COLORS.removed, true);
  for (const edge of occlusion.relations) arrow(edge, DEPTH_OVERLAY_COLORS[edge.evidence], false);
  c.setLineDash([]);
  c.strokeStyle = '#fff';
  c.fillStyle = DEPTH_OVERLAY_COLORS.contour;
  c.lineWidth = 1;
  for (const { at, confidence } of occlusion.relations) {
    if (!at) continue;
    c.globalAlpha = confidence;
    circle(project(at), 3); c.fill(); c.stroke();
  }

  c.globalAlpha = 1;
  c.font = '11px system-ui, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (const anchor of debug.anchors ?? []) {
    const drawn = project(anchor.drawnPivot), root = project(anchor.pivot);
    c.strokeStyle = c.fillStyle = DEPTH_OVERLAY_COLORS.anchor;
    c.lineWidth = 1.5;
    c.beginPath(); c.moveTo(...drawn); c.lineTo(...root); c.stroke();
    circle(drawn, 4); c.stroke();
    circle(root, 2.5); c.fill();
    const x = (drawn[0] + root[0]) / 2, y = (drawn[1] + root[1]) / 2 + 11;
    c.strokeStyle = '#fff'; c.lineWidth = 3;
    c.strokeText(anchor.anchor, x, y); c.fillText(anchor.anchor, x, y);
  }

  c.font = 'bold 10px system-ui, sans-serif';
  for (const { at, center, rank } of labels.values()) {
    c.strokeStyle = '#30364a'; c.lineWidth = 1;
    if (at[1] !== center[1]) {
      c.beginPath(); c.moveTo(...center); c.lineTo(...at); c.stroke();
    }
    c.fillStyle = '#fff';
    circle(at, 8); c.fill(); c.stroke();
    c.fillStyle = '#30364a'; c.fillText(String(rank), ...at);
  }
  c.restore();
}
