// Joint attachment queries against the actual triangulated parent, independent of its depth field.
import type { MeshPart, Vec3 } from '../types';

/** Exact closest-point distance to a triangle, including its edges and vertices. */
function triangleDistanceSquared(t: Float64Array, i: number, x: number, y: number, z: number): number {
  const ax = t[i], ay = t[i + 1], az = t[i + 2];
  const bx = t[i + 3], by = t[i + 4], bz = t[i + 5];
  const cx = t[i + 6], cy = t[i + 7], cz = t[i + 8];
  const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
  const px = x - ax, py = y - ay, pz = z - az;
  const d1 = ux * px + uy * py + uz * pz, d2 = vx * px + vy * py + vz * pz;
  if (d1 <= 0 && d2 <= 0) return px * px + py * py + pz * pz;
  const qx = x - bx, qy = y - by, qz = z - bz;
  const d3 = ux * qx + uy * qy + uz * qz, d4 = vx * qx + vy * qy + vz * qz;
  if (d3 >= 0 && d4 <= d3) return qx * qx + qy * qy + qz * qz;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const f = d1 / (d1 - d3 || 1), dx = px - f * ux, dy = py - f * uy, dz = pz - f * uz;
    return dx * dx + dy * dy + dz * dz;
  }
  const rx = x - cx, ry = y - cy, rz = z - cz;
  const d5 = ux * rx + uy * ry + uz * rz, d6 = vx * rx + vy * ry + vz * rz;
  if (d6 >= 0 && d5 <= d6) return rx * rx + ry * ry + rz * rz;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const f = d2 / (d2 - d6 || 1), dx = px - f * vx, dy = py - f * vy, dz = pz - f * vz;
    return dx * dx + dy * dy + dz * dz;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const f = (d4 - d3) / (d4 - d3 + d5 - d6 || 1);
    const dx = qx - f * (cx - bx), dy = qy - f * (cy - by), dz = qz - f * (cz - bz);
    return dx * dx + dy * dy + dz * dz;
  }
  const den = va + vb + vc;
  if (Math.abs(den) < 1e-30) return Math.min(px * px + py * py + pz * pz, qx * qx + qy * qy + qz * qz, rx * rx + ry * ry + rz * rz);
  const b = vb / den, c = vc / den;
  const dx = px - b * ux - c * vx, dy = py - b * uy - c * vy, dz = pz - b * uz - c * vz;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * The parent is an inflated part: each drawing-view ray crosses a back and a front surface.
 * Returns distance to that solid (zero inside), or Infinity when farther away than radius.
 * XY buckets restrict both the ray test and exact triangle-distance queries to nearby geometry.
 * With `normal`, a point outside within radius also gets the nearest triangle's outward unit normal.
 */
export function createJointSurface(mesh: MeshPart): (point: Vec3, radius: number, normal?: Vec3) => number {
  const count = mesh.indices.length / 3, triangles = new Float64Array(count * 9);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let j = 0; j < mesh.indices.length; j++) {
    const source = mesh.indices[j] * 3, target = j * 3;
    const x = mesh.positions[source], y = mesh.positions[source + 1];
    triangles[target] = x; triangles[target + 1] = y; triangles[target + 2] = mesh.positions[source + 2];
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  if (!count) return () => Infinity;
  const cell = Math.max(0.002, Math.max(maxX - minX, maxY - minY) / 16);
  const width = Math.max(1, Math.floor((maxX - minX) / cell) + 1), height = Math.max(1, Math.floor((maxY - minY) / cell) + 1);
  const buckets: number[][] = Array.from({ length: width * height }, () => []);
  const column = (x: number) => Math.max(0, Math.min(width - 1, Math.floor((x - minX) / cell)));
  const row = (y: number) => Math.max(0, Math.min(height - 1, Math.floor((y - minY) / cell)));
  for (let j = 0; j < count; j++) {
    const i = j * 9;
    const x0 = column(Math.min(triangles[i], triangles[i + 3], triangles[i + 6]));
    const x1 = column(Math.max(triangles[i], triangles[i + 3], triangles[i + 6]));
    const y0 = row(Math.min(triangles[i + 1], triangles[i + 4], triangles[i + 7]));
    const y1 = row(Math.max(triangles[i + 1], triangles[i + 4], triangles[i + 7]));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) buckets[y * width + x].push(j);
  }
  const seen = new Uint32Array(count);
  let stamp = 0;
  return (point, radius, normal) => {
    if (!(radius >= 0) || !point.every(Number.isFinite)) return Infinity;
    const [x, y, z] = point;
    if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
      let back = Infinity, front = -Infinity;
      for (const j of buckets[row(y) * width + column(x)]) {
        const i = j * 9;
        const ax = triangles[i], ay = triangles[i + 1], bx = triangles[i + 3], by = triangles[i + 4], cx = triangles[i + 6], cy = triangles[i + 7];
        const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
        if (Math.abs(den) < 1e-20) continue;
        const a = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / den;
        const b = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / den;
        if (a < -1e-8 || b < -1e-8 || a + b > 1 + 1e-8) continue;
        const hit = a * triangles[i + 2] + b * triangles[i + 5] + (1 - a - b) * triangles[i + 8];
        back = Math.min(back, hit); front = Math.max(front, hit);
      }
      if (z >= back && z <= front) return 0;
    }
    if (x + radius < minX || x - radius > maxX || y + radius < minY || y - radius > maxY) return Infinity;
    const x0 = column(x - radius), x1 = column(x + radius), y0 = row(y - radius), y1 = row(y + radius);
    stamp = (stamp + 1) >>> 0;
    if (!stamp) { seen.fill(0); stamp = 1; }
    const limit = radius * radius;
    let nearest = Infinity, at = -1;
    for (let iy = y0; iy <= y1; iy++) for (let ix = x0; ix <= x1; ix++) for (const j of buckets[iy * width + ix]) {
      if (seen[j] === stamp) continue;
      seen[j] = stamp;
      const d2 = triangleDistanceSquared(triangles, j * 9, x, y, z);
      if (d2 <= limit && d2 < nearest) { nearest = d2; at = j; }
    }
    if (normal && at >= 0) {
      // The parent's smooth vertex normals at that triangle (a face normal would show its facets).
      let nx = 0, ny = 0, nz = 0;
      for (let k = 0; k < 3; k++) {
        const v = mesh.indices[at * 3 + k] * 3;
        nx += mesh.normals[v]; ny += mesh.normals[v + 1]; nz += mesh.normals[v + 2];
      }
      const len = Math.hypot(nx, ny, nz) || 1;
      normal[0] = nx / len; normal[1] = ny / len; normal[2] = nz / len;
    }
    return Math.sqrt(nearest);
  };
}
