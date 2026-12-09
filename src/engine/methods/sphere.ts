// Sphere: a true sphere fitted to a round outline. The pole axis points at the viewer (+Z), so
// latitude rings are concentric in the drawing and the texture is an orthographic projection:
// the front hemisphere shows the drawing exactly as drawn, the back shows it seen through.
import type { SphereSettings } from '../types';
import type { ComponentShape, ConversionMethodImpl } from './types';
import { MeshBuilder, polygonMoments, projectedMaterials, ringPerimeter, texU, texV, uvInset, worldX, worldY } from './shared';

/**
 * 4πA/P² of the outer ring: neat hand-drawn circles score 0.85–0.97. The limits are loose on purpose:
 * real Quick, Draw! balls are often squashed (aspect up to ~1.4) or have seams poking out, and a ball
 * should still come out round (calibrated on held-out player drawings, see DESIGN_DECISIONS).
 */
export const SPHERE_MIN_CIRCULARITY = 0.55;
export const SPHERE_MAX_ASPECT = 1.5;

export function fitCircle(shape: ComponentShape): { cx: number; cy: number; r: number; circularity: number; aspect: number } {
  const outer = shape.rings[0];
  const m = polygonMoments([outer]);
  const n = outer.length / 2;
  // Mean radial distance, weighted by edge length so dense and sparse parts of the outline count equally.
  let sum = 0, wsum = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x = (outer[2 * i] + outer[2 * j]) / 2, y = (outer[2 * i + 1] + outer[2 * j + 1]) / 2;
    const w = Math.sqrt((outer[2 * j] - outer[2 * i]) ** 2 + (outer[2 * j + 1] - outer[2 * i + 1]) ** 2);
    sum += Math.sqrt((x - m.cx) ** 2 + (y - m.cy) ** 2) * w; wsum += w;
  }
  const P = ringPerimeter(outer);
  const l1 = (m.ixx + m.iyy) / 2 + Math.sqrt(((m.ixx - m.iyy) / 2) ** 2 + m.ixy * m.ixy);
  const l2 = (m.ixx + m.iyy) / 2 - Math.sqrt(((m.ixx - m.iyy) / 2) ** 2 + m.ixy * m.ixy);
  return {
    cx: m.cx, cy: m.cy, r: wsum > 0 ? sum / wsum : 0,
    circularity: P > 0 ? (4 * Math.PI * m.area) / (P * P) : 0,
    aspect: l2 > 0 ? Math.sqrt(l1 / l2) : Infinity,
  };
}

export const sphereMethod: ConversionMethodImpl<SphereSettings> = {
  id: 'sphere',
  label: 'Sphere',
  singleComponent: true,

  check(shape) {
    const f = fitCircle(shape);
    if (f.aspect > SPHERE_MAX_ASPECT) return `The outline is ${f.aspect.toFixed(2)}× longer one way than the other, too long for a sphere (limit ${SPHERE_MAX_ASPECT}).`;
    if (f.circularity < SPHERE_MIN_CIRCULARITY) return `The outline is not round enough for a sphere (roundness ${f.circularity.toFixed(2)}, needs ${SPHERE_MIN_CIRCULARITY}).`;
    return null;
  },

  estimateTriangles(_shape, s) {
    const seg = Math.max(8, Math.round(s.segments));
    return seg * Math.max(2, Math.round(seg / 4)) * 2 * 2;
  },

  build(shape, s, ctx) {
    const { frame } = ctx;
    const mpp = frame.metersPerPixel;
    const f = fitCircle(shape);
    const seg = Math.max(8, Math.round(s.segments));
    const rings = Math.max(2, Math.round(seg / 4)); // latitude steps from pole to equator
    const R = f.r;
    const ins = uvInset(shape);
    const uvScale = R > ins * 2 ? (R - ins) / R : 0.5;
    const mb = new MeshBuilder();
    const cxw = worldX(frame, f.cx), cyw = worldY(frame, f.cy);
    // vertex rows: index k = 0 front pole ... rings equator ... 2*rings back pole
    const rowStart: number[] = [];
    const vert = (px: number, py: number, z: number) =>
      mb.vertex(worldX(frame, px), worldY(frame, py), z, texU(frame, f.cx + (px - f.cx) * uvScale), texV(frame, f.cy + (py - f.cy) * uvScale));
    for (let k = 0; k <= 2 * rings; k++) {
      const phi = (k / (2 * rings)) * Math.PI; // 0 at the front pole
      const rr = R * Math.sin(phi);
      const z = R * Math.cos(phi) * mpp;
      rowStart.push(mb.count);
      if (k === 0 || k === 2 * rings) { vert(f.cx, f.cy, z); continue; }
      for (let j = 0; j < seg; j++) {
        const t = (j / seg) * Math.PI * 2;
        vert(f.cx + rr * Math.cos(t), f.cy + rr * Math.sin(t), z);
      }
    }
    for (let k = 0; k < 2 * rings; k++) {
      const group = k < rings ? 'front' : 'back';
      for (let j = 0; j < seg; j++) {
        const j1 = (j + 1) % seg;
        if (k === 0) { mb.tri(group, rowStart[0], rowStart[1] + j, rowStart[1] + j1); continue; }
        if (k === 2 * rings - 1) { mb.tri(group, rowStart[k] + j, rowStart[k + 1], rowStart[k] + j1); continue; }
        const a = rowStart[k] + j, b = rowStart[k] + j1, c = rowStart[k + 1] + j, d = rowStart[k + 1] + j1;
        mb.tri(group, a, c, d); mb.tri(group, a, d, b);
      }
    }
    const g = mb.finish();
    // Analytic normals: exact for a sphere.
    for (let i = 0; i < g.positions.length; i += 3) {
      const x = g.positions[i] - cxw, y = g.positions[i + 1] - cyw, z = g.positions[i + 2];
      const l = Math.sqrt(x * x + y * y + z * z) || 1;
      g.normals[i] = x / l; g.normals[i + 1] = y / l; g.normals[i + 2] = z / l;
    }
    g.collision = [{ kind: 'sphere', center: [cxw, cyw, 0], radius: R * mpp }];
    if (f.circularity < 0.85) {
      g.notes = [{ severity: 'info', code: 'SHAPE_CORRECTED', componentIndex: shape.componentIndex,
        message: `The outline is only roughly round (roundness ${f.circularity.toFixed(2)}); the sphere is a perfect circle of the same average radius.` }];
    }
    return g;
  },

  materials(s, ctx) { return projectedMaterials(s, ctx); },
};
