import type { PartGeometry } from '../methods/types';
import type { AnatomyView, Vec3 } from '../types';
import type { createJointSurface } from './joints';
import type { LayoutPart } from './layout';

import { FRONT_RUMP_DEPTH_SHARE, RUMP_HEIGHT_SHARE, SIDE_RUMP_DEPTH_SHARE } from './reference/quadruped';

/**
 * The tail root on the drawn torso (the reference plan's rump anchor). facing (v10): cos of the fitted
 * yaw in a three-quarter view (+ faces the viewer, so the rump is farther away; - faces away, so the
 * rump is nearer), scaled by the reference guidance; undefined keeps the plain front/side depth.
 */
export function rumpAnchor(torso: LayoutPart, view: AnatomyView, halfDepth: number, facing?: number) {
  const forwardX = view === 'side-right' ? 1 : view === 'side-left' ? -1 : 0;
  const depth = facing === undefined
    ? -halfDepth * (view === 'front' ? FRONT_RUMP_DEPTH_SHARE : SIDE_RUMP_DEPTH_SHARE)
    : -halfDepth * Math.sign(facing || 1) * (SIDE_RUMP_DEPTH_SHARE + (FRONT_RUMP_DEPTH_SHARE - SIDE_RUMP_DEPTH_SHARE) * Math.abs(facing));
  if (!forwardX) return { point: torso.pivot, width: 0, forwardX, depth };
  const ring = torso.rings[0];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    minX = Math.min(minX, ring[i]); maxX = Math.max(maxX, ring[i]);
    minY = Math.min(minY, ring[i + 1]); maxY = Math.max(maxY, ring[i + 1]);
  }
  const y = minY + RUMP_HEIGHT_SHARE * (maxY - minY);
  let rear = Infinity;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if ((ring[i + 1] > y) === (ring[j + 1] > y)) continue;
    const t = (y - ring[j + 1]) / (ring[i + 1] - ring[j + 1]);
    rear = Math.min(rear, forwardX * (ring[j] + t * (ring[i] - ring[j])));
  }
  const point: [number, number] = [Number.isFinite(rear) ? forwardX * rear : forwardX > 0 ? minX : maxX, y];
  return { point, width: maxX - minX, forwardX, depth };
}

/** Distance to the parent is 1-Lipschitz. Bound displacement through every published joint limit. */
export function collarParentWeight(weight: number, point: Vec3, pivot: Vec3, distance: number, blend: number, angle: number): number {
  if (!Number.isFinite(distance)) return 0;
  const lever = Math.hypot(point[0] - pivot[0], point[1] - pivot[1], point[2] - pivot[2]);
  const travel = 2 * lever * Math.sin(Math.min(180, angle) * Math.PI / 360);
  const ownLimit = travel > 1e-9 ? Math.max(0, (blend - distance) * 0.99 / travel) : 1;
  return Math.max(weight, 1 - Math.min(1, ownLimit));
}

/** Apply a Z-only shear if the warped tail still presses into the parent and can keep a mixed collar. */
export function tryTailShear(
  geometry: PartGeometry, centerline: Float64Array | null, drawn: Vec3, anchor: Vec3,
  world: (x: number, y: number, z: number) => Vec3,
  collarWeightAt: (positionIndex: number) => number, surface: ReturnType<typeof createJointSurface>,
  blend: number, angle: number,
): boolean {
  if (!centerline || blend <= 0) return false;
  let length = 0;
  const segments: { x: number; y: number; ux: number; uy: number; length: number; start: number }[] = [];
  let [x, y] = drawn;
  for (let i = 2; i < centerline.length; i += 2) {
    const [nx, ny] = world(centerline[i], centerline[i + 1], 0);
    const dx = nx - x, dy = ny - y, d = Math.hypot(dx, dy);
    if (d <= 1e-9) continue;
    segments.push({ x, y, ux: dx / d, uy: dy / d, length: d, start: length });
    length += d; x = nx; y = ny;
  }
  if (!length) return false;

  const { positions, normals } = geometry, shift = anchor[2] - drawn[2];
  const z = new Float32Array(positions.length / 3), slope = new Float32Array(2 * z.length);
  let mixed = false, pressed = false;
  for (let v = 0, i = 0; i < positions.length; v++, i += 3) {
    let nearest = Infinity, along = 0, ux = 0, uy = 0;
    for (const s of segments) {
      const dx = positions[i] - s.x, dy = positions[i + 1] - s.y;
      const p = dx * s.ux + dy * s.uy, a = Math.max(0, Math.min(s.length, p));
      const d2 = (dx - a * s.ux) ** 2 + (dy - a * s.uy) ** 2;
      if (d2 >= nearest) continue;
      nearest = d2; along = s.start + a;
      ux = p === a ? s.ux : 0; uy = p === a ? s.uy : 0;
    }
    const t = along / length, derivative = -6 * shift * t * (1 - t) / length;
    z[v] = positions[i + 2] + shift * (1 - t * t * (3 - 2 * t));
    slope[2 * v] = derivative * ux; slope[2 * v + 1] = derivative * uy;
    const weight = collarWeightAt(i);
    if (weight <= 0) continue;
    const point: Vec3 = [positions[i], positions[i + 1], z[v]];
    const distance = surface(point, blend);
    if (distance === 0) pressed = true;
    if (distance < blend && collarParentWeight(weight, point, anchor, distance, blend, angle) < 1 - 1e-5) mixed = true;
  }
  if (!pressed || !mixed) return false;

  for (let v = 0, i = 0; i < positions.length; v++, i += 3) {
    positions[i + 2] = z[v];
    // Inverse-transpose of the depth shear, retaining the outline's explicit rim normals.
    const nz = normals[i + 2], nx = normals[i] - nz * slope[2 * v], ny = normals[i + 1] - nz * slope[2 * v + 1];
    const n = Math.hypot(nx, ny, nz) || 1;
    normals[i] = nx / n; normals[i + 1] = ny / n; normals[i + 2] = nz / n;
  }
  return true;
}
