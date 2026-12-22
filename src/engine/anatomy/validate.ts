import type { AnatomyDebug, MeshPart } from '../types';

interface Grid { width: number; height: number }
interface Projection {
  /** Location of world (0, 0) in grid coordinates, measured from cell edges. */
  originX: number;
  originY: number;
  pixelsPerMeter: number;
}

/** Orthographic triangle coverage in the drawing plane, sampled at analysis pixel centres. */
export function projectPartSilhouette(parts: readonly Pick<MeshPart, 'positions' | 'indices'>[], { width, height }: Grid,
  { originX, originY, pixelsPerMeter }: Projection): Uint8Array {
  const covered = new Uint8Array(width * height);
  for (const { positions, indices } of parts) {
    const xy = new Float64Array(positions.length / 3 * 2);
    for (let i = 0; i < positions.length / 3; i++) {
      xy[2 * i] = originX + positions[3 * i] * pixelsPerMeter;
      xy[2 * i + 1] = originY - positions[3 * i + 1] * pixelsPerMeter;
    }
    for (let t = 0; t < indices.length; t += 3) {
      const a = 2 * indices[t], b = 2 * indices[t + 1], c = 2 * indices[t + 2];
      const ax = xy[a], ay = xy[a + 1], bx = xy[b], by = xy[b + 1], cx = xy[c], cy = xy[c + 1];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-12) continue;
      const minX = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
      const maxX = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
      const minY = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
      const maxY = Math.min(height - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const i = y * width + x;
        if (covered[i]) continue;
        const px = x + 0.5, py = y + 0.5;
        const u = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const v = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        if (u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9) covered[i] = 1;
      }
    }
  }
  return covered;
}

/** Any nonzero label is part of the reference silhouette. Pixel counts are clipped to the grid. */
export function compareSilhouette(covered: Uint8Array, { width, height, data: labels }: Grid & { data: Uint8Array | Uint16Array }): NonNullable<AnatomyDebug['silhouette']> {
  const data = new Uint8Array(labels.length);
  let both = 0, missingPx = 0, extraPx = 0;
  for (let i = 0; i < data.length; i++) {
    if (labels[i]) {
      if (covered[i]) both++;
      else { data[i] = 1; missingPx++; }
    } else if (covered[i]) { data[i] = 2; extraPx++; }
  }
  const union = both + missingPx + extraPx;
  return { iou: union ? both / union : 1, missingPx, extraPx, width, height, data };
}
