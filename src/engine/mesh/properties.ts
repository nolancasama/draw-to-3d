import type { Bounds, Measured, PhysicalProperties, Vec3 } from '../types';

const no = <T>(reason: string): Measured<T> => ({ available: false, reason });

/**
 * Bounds, dimensions and surface area always. Volume, mass, centre of mass and the inertia
 * tensor (about the COM, uniform density) only when `solid` is true, i.e. the caller has
 * verified the mesh is closed, manifold and outward oriented.
 */
export function computeProperties(positions: ArrayLike<number>, indices: ArrayLike<number>,
  densityKgPerM3: number, solid: boolean, notSolidReason = 'Mesh is not a closed, outward-oriented solid.'): PhysicalProperties {
  const n = Math.floor(positions.length / 3);
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const v = positions[3 * i + k];
    if (v < min[k]) min[k] = v;
    if (v > max[k]) max[k] = v;
  }
  if (n === 0) { min.fill(0); max.fill(0); }
  const bounds: Bounds = { min, max };
  const dimensions: Vec3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];

  // Integrate relative to the bounds centre for numerical stability.
  const o: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  let area = 0, vol = 0, mx = 0, my = 0, mz = 0;
  // second moments ∫ x_i x_j dV
  let xx = 0, yy = 0, zz = 0, xy = 0, yz = 0, zx = 0;
  const tris = Math.floor(indices.length / 3);
  for (let t = 0; t < tris; t++) {
    const a = indices[3 * t] * 3, b = indices[3 * t + 1] * 3, c = indices[3 * t + 2] * 3;
    const ax = positions[a] - o[0], ay = positions[a + 1] - o[1], az = positions[a + 2] - o[2];
    const bx = positions[b] - o[0], by = positions[b + 1] - o[1], bz = positions[b + 2] - o[2];
    const cx = positions[c] - o[0], cy = positions[c + 1] - o[1], cz = positions[c + 2] - o[2];
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    area += 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!solid) continue;
    const d = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx); // 6 * signed tet volume
    vol += d / 6;
    mx += (d / 24) * (ax + bx + cx);
    my += (d / 24) * (ay + by + cy);
    mz += (d / 24) * (az + bz + cz);
    // ∫ x_i x_j over tet (0,a,b,c) = d/120 * (sum_k p_ki p_kj + (Σp_i)(Σp_j))
    const sx = ax + bx + cx, sy = ay + by + cy, sz = az + bz + cz;
    const f = d / 120;
    xx += f * (ax * ax + bx * bx + cx * cx + sx * sx);
    yy += f * (ay * ay + by * by + cy * cy + sy * sy);
    zz += f * (az * az + bz * bz + cz * cz + sz * sz);
    xy += f * (ax * ay + bx * by + cx * cy + sx * sy);
    yz += f * (ay * az + by * bz + cy * cz + sy * sz);
    zx += f * (az * ax + bz * bx + cz * cx + sz * sx);
  }
  const base = { bounds, dimensions, surfaceArea: area };
  if (!solid) {
    return { ...base, volume: no(notSolidReason), mass: no(notSolidReason), centerOfMass: no(notSolidReason), inertiaTensor: no(notSolidReason) };
  }
  if (!(vol > 0) || !Number.isFinite(vol)) {
    const r = 'Enclosed volume is zero or invalid.';
    return { ...base, volume: no(r), mass: no(r), centerOfMass: no(r), inertiaTensor: no(r) };
  }
  if (!(densityKgPerM3 > 0)) {
    const r = 'Material density is not set.';
    return { ...base, volume: { available: true, value: vol }, mass: no(r), centerOfMass: no(r), inertiaTensor: no(r) };
  }
  const rho = densityKgPerM3;
  const m = rho * vol;
  const c: Vec3 = [mx / vol, my / vol, mz / vol];
  // shift second moments to COM: C' = C - V c c^T
  const Cxx = rho * (xx - vol * c[0] * c[0]), Cyy = rho * (yy - vol * c[1] * c[1]), Czz = rho * (zz - vol * c[2] * c[2]);
  const Cxy = rho * (xy - vol * c[0] * c[1]), Cyz = rho * (yz - vol * c[1] * c[2]), Czx = rho * (zx - vol * c[2] * c[0]);
  const I = [
    Cyy + Czz, -Cxy, -Czx,
    -Cxy, Cxx + Czz, -Cyz,
    -Czx, -Cyz, Cxx + Cyy,
  ];
  return {
    ...base,
    volume: { available: true, value: vol },
    mass: { available: true, value: m },
    centerOfMass: { available: true, value: [c[0] + o[0], c[1] + o[1], c[2] + o[2]] },
    inertiaTensor: { available: true, value: I },
  };
}
