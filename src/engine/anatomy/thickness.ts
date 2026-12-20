// Role proportions for independent volumes and silhouette-only texture cleanup.
// Geometry fields live in volumes.ts and are evaluated on each part's bounding box.
import { squaredDistance } from '../pipeline/mask';
import type { AnatomyRole } from '../types';
import type { AnatomyLayout } from './layout';

export const ROLE_DEPTH: Partial<Record<AnatomyRole, number>> = {
  torso: 0.78, body: 0.78, head: 0.9, neck: 0.85, muzzle: 0.85, ear: 0.3, leg: 0.95, arm: 0.95, tail: 1, trunk: 1,
};
export const BLEND_SHARE = 0.3;

/** Full silhouette lookup used ONLY for outline/join ink cleanup and representative colour. */
export interface ThicknessField {
  width: number;
  height: number;
  scale: number;
  dist: Float32Array;
  nearest: Int32Array;
  rootRadius: number;
  blend: number;
}

export function textureField(layout: AnatomyLayout): ThicknessField {
  const L = layout.debug.labels, W = L.width, H = L.height, N = W * H;
  const bg = new Uint8Array(N);
  for (let i = 0; i < N; i++) bg[i] = L.data[i] ? 0 : 1;
  const d2 = squaredDistance(bg, W, H), dist = new Float32Array(N), nearest = new Int32Array(N);
  const root = layout.parts.find((p) => !p.parent);
  const rootIndex = layout.debug.regions.findIndex((r) => r.partId === root?.id) + 1;
  let rootRadius = 0, head = 0, tail = 0;
  const queue = new Int32Array(N);
  for (let i = 0; i < N; i++) if (L.data[i]) {
    dist[i] = Math.sqrt(d2[i]); nearest[i] = L.data[i]; queue[tail++] = i;
    if (L.data[i] === rootIndex) rootRadius = Math.max(rootRadius, dist[i]);
  }
  while (head < tail) {
    const i = queue[head++], x = i % W;
    const visit = (j: number) => {
      if (nearest[j]) return;
      nearest[j] = nearest[i]; queue[tail++] = j;
    };
    if (x) visit(i - 1); if (x < W - 1) visit(i + 1);
    if (i >= W) visit(i - W); if (i < N - W) visit(i + W);
  }
  return { width: W, height: H, scale: layout.boundaryInk.scale, dist, nearest, rootRadius, blend: Math.max(2, Math.round(BLEND_SHARE * rootRadius)) };
}
