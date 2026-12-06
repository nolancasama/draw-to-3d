import type { MeshValidation } from '../types';

/** Welds vertices by exact position equality. Returns welded id per vertex. */
export function weldPositions(positions: ArrayLike<number>): { ids: Int32Array; count: number } {
  const n = Math.floor(positions.length / 3);
  const ids = new Int32Array(n);
  const map = new Map<string, number>();
  let count = 0;
  for (let i = 0; i < n; i++) {
    const key = `${positions[3 * i]},${positions[3 * i + 1]},${positions[3 * i + 2]}`;
    let id = map.get(key);
    if (id === undefined) { id = count++; map.set(key, id); }
    ids[i] = id;
  }
  return { ids, count };
}

export function validateMesh(positions: ArrayLike<number>, indices: ArrayLike<number>): MeshValidation {
  let nonFinite = 0;
  for (let i = 0; i < positions.length; i++) if (!Number.isFinite(positions[i])) nonFinite++;
  const vcount = Math.floor(positions.length / 3);
  const { ids, count } = weldPositions(positions);
  const edgeCount = new Map<number, number>();
  const edgeDir = new Map<number, number>(); // +1 per a<b directed use, -1 per b<a
  let degenerate = 0;
  let volume6 = 0;
  const tris = Math.floor(indices.length / 3);
  let badIndex = 0;
  for (let t = 0; t < tris; t++) {
    const i0 = indices[3 * t], i1 = indices[3 * t + 1], i2 = indices[3 * t + 2];
    if (!(i0 < vcount && i1 < vcount && i2 < vcount && i0 >= 0 && i1 >= 0 && i2 >= 0)) { badIndex++; continue; }
    const ax = positions[3 * i0], ay = positions[3 * i0 + 1], az = positions[3 * i0 + 2];
    const bx = positions[3 * i1], by = positions[3 * i1 + 1], bz = positions[3 * i1 + 2];
    const cx = positions[3 * i2], cy = positions[3 * i2 + 1], cz = positions[3 * i2 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const area = 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(area >= 1e-12)) degenerate++;
    volume6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const w = [ids[i0], ids[i1], ids[i2]];
    for (let e = 0; e < 3; e++) {
      const a = w[e], b = w[(e + 1) % 3];
      if (a === b) continue;
      const key = a < b ? a * count + b : b * count + a;
      edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
      edgeDir.set(key, (edgeDir.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  let boundary = 0, nonManifold = 0, inconsistent = 0;
  for (const [key, c] of edgeCount) {
    if (c === 1) boundary++;
    else if (c > 2) nonManifold++;
    else if (edgeDir.get(key) !== 0) inconsistent++;
  }
  return {
    closed: boundary === 0 && tris > 0 && badIndex === 0,
    manifold: nonManifold === 0 && badIndex === 0,
    consistentWinding: inconsistent === 0,
    outwardOriented: volume6 > 0,
    boundaryEdges: boundary,
    nonManifoldEdges: nonManifold,
    degenerateTriangles: degenerate + badIndex,
    nonFiniteValues: nonFinite,
  };
}
