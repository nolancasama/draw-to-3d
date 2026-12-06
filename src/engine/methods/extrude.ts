// Mode A: flat extrusion. Front cap +Z, back cap -Z, side walls per ring edge.
import type { ExtrudeSettings, MaterialDescription } from '../types';
import type { ComponentShape, ConversionMethodImpl, MethodContext, PartGeometry } from './types';

const SPLIT_COS = Math.cos((30 * Math.PI) / 180);
/** Side UVs sample the drawing this far inside the outline (document px). 3 px clears the
 *  anti-aliased fringe of strokes and of upscaled imported images (see DESIGN_DECISIONS). */
const EDGE_SAMPLE_INSET = 3;

export const extrudeMethod: ConversionMethodImpl<ExtrudeSettings> = {
  id: 'extrude',
  label: 'Flat extrusion',

  estimateTriangles(shape) {
    let pts = 0;
    for (const r of shape.rings) pts += r.length / 2;
    return shape.capIndices.length / 3 * 2 + pts * 2;
  },

  build(shape: ComponentShape, s: ExtrudeSettings, ctx: MethodContext): PartGeometry {
    const { frame } = ctx;
    const mpp = frame.metersPerPixel;
    const hz = Math.fround(s.depth / 2);
    const rings = shape.rings;
    let totalPts = 0;
    for (const r of rings) totalPts += r.length / 2;

    // World xy per ring point, computed once and reused so caps and walls weld exactly.
    const wx = new Float32Array(totalPts), wy = new Float32Array(totalPts);
    const dx = new Float64Array(totalPts), dy = new Float64Array(totalPts);
    {
      let k = 0;
      for (const r of rings) for (let i = 0; i < r.length / 2; i++, k++) {
        dx[k] = r[2 * i]; dy[k] = r[2 * i + 1];
        wx[k] = (r[2 * i] - frame.originX) * mpp;
        wy[k] = (frame.originY - r[2 * i + 1]) * mpp;
      }
    }
    const capTris = shape.capIndices.length / 3;
    const vCount = totalPts * 2 + totalPts * 4;
    const positions = new Float32Array(vCount * 3);
    const normals = new Float32Array(vCount * 3);
    const uvs = new Float32Array(vCount * 2);
    const indices = new Uint32Array(capTris * 6 + totalPts * 6);
    let v = 0, ii = 0;
    const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, w: number) => {
      positions[3 * v] = x; positions[3 * v + 1] = y; positions[3 * v + 2] = z;
      normals[3 * v] = nx; normals[3 * v + 1] = ny; normals[3 * v + 2] = nz;
      uvs[2 * v] = u; uvs[2 * v + 1] = w;
      return v++;
    };
    const U = (x: number) => Math.min(1, Math.max(0, x / frame.docWidth));
    const V = (y: number) => Math.min(1, Math.max(0, y / frame.docHeight));

    // Caps
    const frontBase = v;
    for (let k = 0; k < totalPts; k++) put(wx[k], wy[k], hz, 0, 0, 1, U(dx[k]), V(dy[k]));
    const backBase = v;
    for (let k = 0; k < totalPts; k++) put(wx[k], wy[k], -hz, 0, 0, -1, U(dx[k]), V(dy[k]));
    const ci = shape.capIndices;
    const groups: PartGeometry['groups'] = [];
    let start = ii;
    for (let t = 0; t < capTris; t++) {
      let a = ci[3 * t], b = ci[3 * t + 1], c = ci[3 * t + 2];
      const cross = (wx[b] - wx[a]) * (wy[c] - wy[a]) - (wy[b] - wy[a]) * (wx[c] - wx[a]);
      if (cross < 0) { const tmp = b; b = c; c = tmp; }
      indices[ii++] = frontBase + a; indices[ii++] = frontBase + b; indices[ii++] = frontBase + c;
    }
    groups.push({ group: 'front', start, count: ii - start });
    start = ii;
    for (let t = 0; t < capTris; t++) {
      let a = ci[3 * t], b = ci[3 * t + 1], c = ci[3 * t + 2];
      const cross = (wx[b] - wx[a]) * (wy[c] - wy[a]) - (wy[b] - wy[a]) * (wx[c] - wx[a]);
      if (cross > 0) { const tmp = b; b = c; c = tmp; }
      indices[ii++] = backBase + a; indices[ii++] = backBase + b; indices[ii++] = backBase + c;
    }
    groups.push({ group: 'back', start, count: ii - start });

    // Side walls. Rings run with the solid on their left (y-up), so the outward normal of
    // edge (dx, dy) is (dy, -dx).
    start = ii;
    let offset = 0;
    for (const r of rings) {
      const n = r.length / 2;
      const enx = new Float64Array(n), eny = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const a = offset + i, b = offset + ((i + 1) % n);
        const ex = wx[b] - wx[a], ey = wy[b] - wy[a];
        const len = Math.hypot(ex, ey) || 1;
        enx[i] = ey / len; eny[i] = -ex / len;
      }
      // Smooth normal at each vertex (average of adjacent edge normals) and split flag.
      const snx = new Float64Array(n), sny = new Float64Array(n);
      const split = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const p = (i + n - 1) % n;
        const sx = enx[p] + enx[i], sy = eny[p] + eny[i];
        const len = Math.hypot(sx, sy);
        if (len < 1e-9) { snx[i] = enx[i]; sny[i] = eny[i]; split[i] = 1; continue; }
        snx[i] = sx / len; sny[i] = sy / len;
        if (enx[p] * enx[i] + eny[p] * eny[i] < SPLIT_COS) split[i] = 1;
      }
      // Edge-sample UV: the drawing colour just inside the outline (inward = -smooth normal;
      // world y-up -> document y-down flips the y component).
      const su = new Float32Array(n), sv = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        su[i] = U(dx[offset + i] - snx[i] * EDGE_SAMPLE_INSET);
        sv[i] = V(dy[offset + i] + sny[i] * EDGE_SAMPLE_INSET);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = offset + i, b = offset + j;
        const nax = split[i] ? enx[i] : snx[i], nay = split[i] ? eny[i] : sny[i];
        const nbx = split[j] ? enx[i] : snx[j], nby = split[j] ? eny[i] : sny[j];
        const af = put(wx[a], wy[a], hz, nax, nay, 0, su[i], sv[i]);
        const ab = put(wx[a], wy[a], -hz, nax, nay, 0, su[i], sv[i]);
        const bb = put(wx[b], wy[b], -hz, nbx, nby, 0, su[j], sv[j]);
        const bf = put(wx[b], wy[b], hz, nbx, nby, 0, su[j], sv[j]);
        indices[ii++] = af; indices[ii++] = ab; indices[ii++] = bb;
        indices[ii++] = af; indices[ii++] = bb; indices[ii++] = bf;
      }
      offset += n;
    }
    groups.push({ group: 'side', start, count: ii - start });
    return { positions, normals, uvs, indices, groups };
  },

  materials(s: ExtrudeSettings, ctx: MethodContext): MaterialDescription[] {
    const m = ctx.settings.material;
    const base = { roughness: m.roughness, metalness: m.metalness, opacity: m.opacity };
    return [
      { group: 'front', source: 'texture', color: [255, 255, 255, 255], ...base },
      s.backFace === 'through'
        ? { group: 'back', source: 'texture', color: [255, 255, 255, 255], ...base }
        : { group: 'back', source: 'color', color: [...s.backColor] as MaterialDescription['color'], ...base },
      s.sideColoring === 'edge-sample'
        ? { group: 'side', source: 'texture', color: [255, 255, 255, 255], ...base }
        : { group: 'side', source: 'color', color: [...s.sideColor] as MaterialDescription['color'], ...base },
    ];
  },
};
