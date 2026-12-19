// AnatomyLayout + one continuous inflated body -> skinned body mesh, inferred far legs and the rig
// (AnatomyInfo). The body is built by convert() from the drawn outline with the thickness field
// (thickness.ts) as its depth, so its silhouette is the drawing and its parts flow into each other.
// The parts live on as skinning weights: every body vertex bends with the parts it lies in, blended
// across each join. Only legs a side view hides are separate meshes, placed behind the body.
import { computeProperties } from '../mesh/properties';
import { validateMesh } from '../mesh/validate';
import { labelComponents, squaredDistance } from '../pipeline/mask';
import { traceRings } from '../pipeline/contours';
import { inflateMethod } from '../methods/heightfield';
import { worldX, worldY } from '../methods/shared';
import type { ComponentShape, PartGeometry, WorldFrame } from '../methods/types';
import { defaultMethodSettings } from '../settings';
import type {
  AnatomyInfo, AnatomyPart, AnatomyRole, CollisionShape, ConversionSettings, Diagnostic, InflateSettings,
  JointConstraint, MeshPart, RasterImage, Vec3,
} from '../types';
import type { AnatomyLayout, LayoutPart } from './layout';
import type { ThicknessField } from './thickness';

/** Near/far limbs sit this share of the parent's local half-depth off the centre plane (clamped to fit). */
export const LIMB_DEPTH_SHARE = 0.5;
/** Influences kept per vertex. */
const MAX_INFLUENCES = 4;

/** Rest-pose joint limits by role (see DESIGN_DECISIONS 2026-12-19). */
export function jointFor(role: AnatomyRole, front: boolean): JointConstraint {
  switch (role) {
    case 'head': return { kind: 'ball', swingDeg: 40, twistDeg: 30 };
    case 'neck': return { kind: 'ball', swingDeg: 30, twistDeg: 20 };
    case 'leg': return front ? { kind: 'hinge', axis: [1, 0, 0], minDeg: -30, maxDeg: 30 } : { kind: 'hinge', axis: [0, 0, 1], minDeg: -60, maxDeg: 60 };
    case 'tail': return { kind: 'ball', swingDeg: 70, twistDeg: 20 };
    case 'ear': return { kind: 'hinge', axis: [0, 0, 1], minDeg: -20, maxDeg: 20 };
    default: return { kind: 'fixed' };
  }
}

export interface AnatomyBuildOptions {
  inferHiddenLegs: boolean;
  /** The continuous body: convert() of the drawing with `field.heightAt`, already re-centred. */
  body: MeshPart;
  /** convert()'s frame and re-centring shift for that body. */
  frame: WorldFrame;
  dx: number;
  dy: number;
  field: ThicknessField;
  /** The drawing texture (inferred far legs sample it like the body). */
  texture: RasterImage | null;
}

export interface AnatomyBuild {
  parts: MeshPart[];
  collision: CollisionShape[];
  anatomy: AnatomyInfo;
  notes: Diagnostic[];
  triangles: number;
}

/** Pixels of one debug region (1-based index), optionally grown into its parent by `grow` analysis px. */
function regionMask(layout: AnatomyLayout, self: number, parent: number, grow: number): Uint8Array {
  const L = layout.debug.labels, N = L.data.length, m = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (L.data[i] === self) m[i] = 1;
  if (parent && grow > 0) {
    // Distance from each pixel to the part itself (not to its background, which would take in the
    // whole parent: a head that contains the torso, ears wrapped round the head).
    const d = squaredDistance(m, L.width, L.height), g2 = grow * grow;
    for (let i = 0; i < N; i++) if (!m[i] && L.data[i] === parent && d[i] <= g2) m[i] = 1;
  }
  return m;
}

function ringsOf(mask: Uint8Array, W: number, H: number, scale: number): Float64Array[] {
  const cc = labelComponents({ width: W, height: H, data: mask }, 1, true);
  if (!cc.count) return [];
  let best = 1;
  for (let id = 2; id <= cc.count; id++) if (cc.area[id] > cc.area[best]) best = id;
  const only = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) only[i] = cc.label[i] === best ? 1 : 0;
  const one = labelComponents({ width: W, height: H, data: only }, 1, true);
  const rings = traceRings(Float32Array.from(only), { width: W, height: H, data: only }, null, 0.5, one.label, scale);
  const outer = rings.filter((r) => !r.isHole).sort((a, b) => b.area - a.area)[0];
  return outer ? [outer.points, ...rings.filter((r) => r.isHole && r.component === outer.component).map((r) => r.points)] : [];
}

/** Largest inscribed radius of a region, analysis px. */
function inscribed(mask: Uint8Array, W: number, H: number): number {
  const bg = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) bg[i] = mask[i] ? 0 : 1;
  const d = squaredDistance(bg, W, H);
  let m = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] && d[i] > m) m = d[i];
  return Math.sqrt(m);
}

/** Unit quaternion [x,y,z,w] whose local +Y is `axis` and local +Z is world +Z made orthogonal. */
function restRotation(ax: number, ay: number): [number, number, number, number] {
  // Columns: X = Y × Z, Y = axis, Z = +Z (axis lies in the xy plane, so it is already orthogonal).
  const len = Math.hypot(ax, ay) || 1, yx = ax / len, yy = ay / len;
  const m00 = yy, m01 = yx, m10 = -yx, m11 = yy; // X = (yy, -yx, 0), Y = (yx, yy, 0), Z = (0,0,1)
  const trace = m00 + m11 + 1;
  const w = Math.sqrt(Math.max(0, 1 + trace)) / 2;
  const z = (m10 - m01) / (4 * w || 1);
  return [0, 0, z, w];
}

/** Largest |z| of a mesh's vertices within `r` metres of (x, y): the local half-depth. */
function halfDepthAt(p: Float32Array, x: number, y: number, r: number): number {
  let m = 0;
  for (let i = 0; i < p.length; i += 3) {
    if ((p[i] - x) ** 2 + (p[i + 1] - y) ** 2 <= r * r && Math.abs(p[i + 2]) > m) m = Math.abs(p[i + 2]);
  }
  return m;
}

/** Recomputes smooth vertex normals (area-weighted) after vertices moved. */
function recomputeNormals(pos: Float32Array, idx: Uint32Array, out: Float32Array): void {
  out.fill(0);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { out[k] += nx; out[k + 1] += ny; out[k + 2] += nz; }
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1;
    out[i] /= l; out[i + 1] /= l; out[i + 2] /= l;
  }
}

export function buildAnatomy(layout: AnatomyLayout, settings: ConversionSettings, opts: AnatomyBuildOptions): AnatomyBuild | string {
  const L = layout.debug.labels, W = L.width, H = L.height;
  const { frame, dx, dy, field } = opts, mpp = frame.metersPerPixel, scale = field.scale;
  const notes: Diagnostic[] = [];
  const root = layout.parts.find((p) => p.parent === null);
  if (!root) return 'The layout has no root part.';
  const front = layout.view === 'front';
  // Document px -> final world (convert()'s mapping, then its re-centring shift).
  const world = (x: number, y: number, z: number): Vec3 => [worldX(frame, x) - dx, worldY(frame, y) - dy, z];
  const toDoc = (wx: number, wy: number): [number, number] => [(wx + dx) / mpp + frame.originX, frame.originY - (wy + dy) / mpp];

  // Rig order: root first, then layout order (parents before children). Region index -> rig index.
  const order = [root, ...layout.parts.filter((p) => p !== root)];
  const rigIndex = new Map(order.map((p, i) => [p.id, i]));
  const regionToRig = new Int32Array(layout.debug.regions.length + 1).fill(0);
  layout.debug.regions.forEach((r, i) => { regionToRig[i + 1] = r.partId && rigIndex.has(r.partId) ? rigIndex.get(r.partId)! : 0; });

  // ── Skin weights: a Gaussian-weighted vote of the regions around each vertex, so a vertex near a
  // join bends partly with each side.
  const body = opts.body;
  const nV = body.positions.length / 3;
  const joints = new Uint16Array(nV * MAX_INFLUENCES), weights = new Float32Array(nV * MAX_INFLUENCES);
  const bw = Math.max(1.5, field.blend * 0.6), S = 3; // 7×7 samples over ±bw analysis px
  const acc = new Float64Array(order.length);
  for (let v = 0; v < nV; v++) {
    const [x, y] = toDoc(body.positions[3 * v], body.positions[3 * v + 1]);
    const ax = x / scale, ay = y / scale;
    acc.fill(0);
    for (let j = -S; j <= S; j++) for (let i = -S; i <= S; i++) {
      const sx = Math.min(W - 1, Math.max(0, Math.floor(ax + (i / S) * bw))), sy = Math.min(H - 1, Math.max(0, Math.floor(ay + (j / S) * bw)));
      const reg = field.nearest[sy * W + sx];
      if (!reg) continue;
      acc[regionToRig[reg]] += Math.exp(-2 * ((i * i + j * j) / (S * S)));
    }
    const best: number[] = [];
    for (let k = 0; k < acc.length; k++) if (acc[k] > 0) best.push(k);
    best.sort((a, b) => acc[b] - acc[a] || a - b);
    const top = best.slice(0, MAX_INFLUENCES);
    const sum = top.reduce((s, k) => s + acc[k], 0);
    if (!top.length || sum <= 0) { joints[v * MAX_INFLUENCES] = 0; weights[v * MAX_INFLUENCES] = 1; continue; }
    top.forEach((k, n) => { joints[v * MAX_INFLUENCES + n] = k; weights[v * MAX_INFLUENCES + n] = acc[k] / sum; });
  }

  // ── Depth placement. Side view: near limbs (and ears) toward the viewer, far ones away; front view:
  // legs forward. Each part's offset moves its vertices by their weight, so joins shear smoothly.
  const shift = new Float64Array(order.length);
  const pivotWorld = (lp: LayoutPart) => world(lp.pivot[0], lp.pivot[1], 0);
  const reach = Math.max(field.rootRadius * 0.6, 4) * scale * mpp;
  const ownHalf = (lp: LayoutPart) => {
    // A limb's own half-depth: its role depth × its drawn half-width (median along its centre line).
    const w = lp.widths && lp.widths.length ? [...lp.widths].sort((a, b) => a - b)[lp.widths.length >> 1] / 2 : 0;
    return w * mpp;
  };
  for (const lp of order) {
    if (lp.role !== 'leg' && lp.role !== 'ear') continue;
    const near = /-near$/.test(lp.id), far = /-far$/.test(lp.id);
    if (!front && !near && !far) continue;
    if (front && lp.role !== 'leg') continue;
    const [px, py] = pivotWorld(lp);
    const parentHalf = halfDepthAt(body.positions, px, py, reach);
    const room = Math.max(0, parentHalf - ownHalf(lp) * 0.6);
    const z = Math.min(room, LIMB_DEPTH_SHARE * parentHalf);
    shift[rigIndex.get(lp.id)!] = front ? z : (near ? z : -z);
  }
  const positions = body.positions;
  if (shift.some((s) => s !== 0)) {
    for (let v = 0; v < nV; v++) {
      let dz = 0;
      for (let n = 0; n < MAX_INFLUENCES; n++) dz += weights[v * MAX_INFLUENCES + n] * shift[joints[v * MAX_INFLUENCES + n]];
      positions[3 * v + 2] += dz;
    }
    recomputeNormals(positions, body.indices, body.normals);
  }

  const rho = settings.material.densityKgPerM3;
  const meshes: MeshPart[] = [], collision: CollisionShape[] = [];
  const bodyId = 'part-body';
  const addMesh = (id: string, g: { positions: Float32Array; normals: Float32Array; uvs: Float32Array; indices: Uint32Array; groups: MeshPart['groups'] },
    anatomyId: string, label: string, skin?: MeshPart['skin']) => {
    const validation = validateMesh(g.positions, g.indices);
    const solid = validation.closed && validation.manifold && validation.consistentWinding && validation.outwardOriented && validation.nonFiniteValues === 0;
    if (!solid) notes.push({ severity: 'warning', code: 'MESH_NOT_CLOSED', message: `The ${label} is not a closed solid; its volume is not shown.` });
    meshes.push({
      id, componentIndex: meshes.length, positions: g.positions, normals: g.normals, uvs: g.uvs, indices: g.indices, groups: g.groups,
      validation, properties: computeProperties(g.positions, g.indices, rho, solid), anatomyId, ...(skin ? { skin } : {}),
    });
    collision.push({ kind: 'triangle-mesh', partId: id, convex: false });
  };
  addMesh(bodyId, body, root.id, 'body', { joints, weights });

  // ── Hidden far legs: side view, legs drawn on the near side only. Each is the near leg's own region
  // (grown into the body so its top is buried), inflated with the same depth field, placed behind.
  const inferred: string[] = [];
  const farParts: { lp: LayoutPart; id: string; meshId: string; z: number }[] = [];
  if (opts.inferHiddenLegs && layout.hiddenLegsLikely && !front) {
    const nearLegs = order.filter((p) => p.role === 'leg' && /-near$/.test(p.id));
    const hasFar = order.some((p) => p.role === 'leg' && /-far$/.test(p.id));
    if (nearLegs.length && !hasFar) {
      const regionOf = new Map(layout.debug.regions.map((r, i) => [r.partId, i + 1]));
      const baseInflate = defaultMethodSettings('inflate') as InflateSettings;
      const back = { backFace: (settings.method as InflateSettings).backFace ?? baseInflate.backFace, backColor: (settings.method as InflateSettings).backColor ?? baseInflate.backColor };
      for (const lp of nearLegs) {
        const self = regionOf.get(lp.id) ?? 0, parent = lp.parent ? regionOf.get(lp.parent) ?? 0 : 0;
        if (!self) continue;
        const own = regionMask(layout, self, 0, 0);
        const mask = regionMask(layout, self, parent, Math.max(2, inscribed(own, W, H) * 1.5));
        const rings = ringsOf(mask, W, H, scale);
        if (!rings.length) continue;
        const shape: ComponentShape = { componentIndex: 0, rings, capIndices: new Uint32Array(0) };
        // Its top is buried in the body, where the field has the body's depth: cap it at the leg's own,
        // or it would bulge out behind the body.
        const cap = 1.1 * (ownHalf(lp) || inscribed(own, W, H) * scale * mpp);
        const g: PartGeometry = inflateMethod.build(shape, { ...baseInflate, ...back, resolution: 14 } as InflateSettings,
          { frame, settings, drawingTexture: opts.texture ?? undefined, heightAt: (x, y, d) => Math.min(field.heightAt(x, y, d), cap) });
        const z = -shift[rigIndex.get(lp.id)!] || -LIMB_DEPTH_SHARE * ownHalf(lp);
        for (let i = 0; i < g.positions.length; i += 3) { g.positions[i] -= dx; g.positions[i + 1] -= dy; g.positions[i + 2] += z; }
        const id = lp.id.replace(/-near$/, '-far'), meshId = `part-${id}`;
        addMesh(meshId, g, id, id.replace(/-/g, ' '));
        farParts.push({ lp, id, meshId, z });
      }
      if (farParts.length) inferred.push(`The far-side legs were not drawn; ${farParts.length === 1 ? 'one was' : `${farParts.length} were`} added behind the drawn ${farParts.length === 1 ? 'leg' : 'legs'}, as mirror copies.`);
    }
  }
  if (order.some((p) => p.role === 'leg')) inferred.push('Leg depth is placed inside the body\'s thickness; the drawing shows only their side.');
  inferred.push('Depth is inferred from the drawn width of each part: round in cross-section, blending smoothly where parts join.');

  // ── Rig.
  const rig: AnatomyPart[] = [];
  const partLength = (lp: LayoutPart) => {
    let len = 0;
    if (lp.centerline) for (let k = 2; k < lp.centerline.length; k += 2) len += Math.hypot(lp.centerline[k] - lp.centerline[k - 2], lp.centerline[k + 1] - lp.centerline[k - 1]);
    else for (let k = 0; k < lp.rings[0].length; k += 2) len = Math.max(len, Math.hypot(lp.rings[0][k] - lp.pivot[0], lp.rings[0][k + 1] - lp.pivot[1]));
    return len * mpp;
  };
  const rigPart = (lp: LayoutPart, id: string, meshPartId: string, z: number, parentZ: number, source: 'drawn' | 'inferred'): AnatomyPart => ({
    id, role: lp.role, meshPartId, parent: lp.parent, pivot: world(lp.pivot[0], lp.pivot[1], z),
    attach: lp.parent ? world(lp.pivot[0], lp.pivot[1], parentZ) : null,
    // Document y grows downward: the world axis is (ax, -ay).
    rotation: restRotation(lp.axis[0], -lp.axis[1]), length: partLength(lp),
    joint: lp.parent ? jointFor(lp.role, front) : { kind: 'fixed' },
    source, method: 'inflate', confidence: source === 'inferred' ? lp.confidence * 0.8 : lp.confidence,
  });
  for (const lp of order) {
    const z = shift[rigIndex.get(lp.id)!];
    const pz = lp.parent ? shift[rigIndex.get(lp.parent) ?? 0] : 0;
    rig.push(rigPart(lp, lp.id, bodyId, z, pz, 'drawn'));
  }
  for (const f of farParts) rig.push(rigPart(f.lp, f.id, f.meshId, f.z, f.lp.parent ? shift[rigIndex.get(f.lp.parent) ?? 0] : 0, 'inferred'));

  const triangles = meshes.reduce((s, m) => s + m.indices.length / 3, 0);
  const anatomy: AnatomyInfo = { family: layout.family, view: layout.view, status: layout.status, confidence: layout.confidence, parts: rig, inferred };
  return { parts: meshes, collision, anatomy, notes, triangles };
}

/**
 * Unseen-side colour per body part: for each region, the most common colour deep inside it (so not
 * its outline or a small mark), as a texture UV. The returned lookup gives a document point the colour
 * of the region it lies in, so the back of an orange head is orange behind a cream body.
 */
export function regionBackUV(field: ThicknessField, labels: AnatomyLayout['debug']['labels'], texture: RasterImage): (x: number, y: number) => [number, number] | null {
  const FW = field.width, FH = field.height, k = field.scale;
  let n = 1;
  for (let i = 0; i < labels.data.length; i++) if (labels.data[i] + 1 > n) n = labels.data[i] + 1;
  const deepest = new Float32Array(n);
  for (let i = 0; i < FW * FH; i++) if (labels.data[i] && field.dist[i] > deepest[labels.data[i]]) deepest[labels.data[i]] = field.dist[i];
  const bins = Array.from({ length: n }, () => new Map<number, { count: number; x: number; y: number; depth: number }>());
  for (let ay = 0; ay < FH; ay++) for (let ax = 0; ax < FW; ax++) {
    const i = ay * FW + ax, reg = labels.data[i];
    if (!reg || field.dist[i] < deepest[reg] * 0.5) continue;
    const x = Math.min(texture.width - 1, Math.floor((ax + 0.5) * k)), y = Math.min(texture.height - 1, Math.floor((ay + 0.5) * k));
    const p = (y * texture.width + x) * 4, d = texture.data;
    const key = (d[p] >> 4) * 256 + (d[p + 1] >> 4) * 16 + (d[p + 2] >> 4);
    const b = bins[reg].get(key);
    if (!b) bins[reg].set(key, { count: 1, x, y, depth: field.dist[i] });
    else { b.count++; if (field.dist[i] > b.depth) Object.assign(b, { x, y, depth: field.dist[i] }); }
  }
  const uv: ([number, number] | null)[] = bins.map((m) => {
    const best = [...m.values()].sort((a, b) => b.count - a.count || b.depth - a.depth)[0];
    return best ? [(best.x + 0.5) / texture.width, (best.y + 0.5) / texture.height] : null;
  });
  return (x, y) => {
    const ax = Math.min(FW - 1, Math.max(0, Math.floor(x / k))), ay = Math.min(FH - 1, Math.max(0, Math.floor(y / k)));
    return uv[field.nearest[ay * FW + ax]] ?? null;
  };
}

/**
 * Recolours the drawn outline round the silhouette with the neighbouring interior colour. On a round 3D
 * body the outline is the shape's edge, shown by shading; left in the texture it wraps round legs and
 * corners as dark bands. `inkPx` is the measured outline width (document px); 0 = a filled drawing,
 * nothing to do. In place; returns the number of pixels recoloured.
 */
export function eraseOutlineInk(texture: RasterImage, field: ThicknessField, inkPx: number, labels: AnatomyLayout['debug']['labels'], decorations: AnatomyLayout['debug']['decorations'],
  interiorUV: (x: number, y: number) => [number, number] | null): number {
  if (inkPx < 1) return 0;
  const W = texture.width, H = texture.height, N = W * H, d = texture.data, k = field.scale;
  const FW = field.width, FH = field.height;
  const band = (inkPx + 1.5) / k; // analysis px
  const cell = (x: number, y: number) => Math.min(FH - 1, Math.floor(y / k)) * FW + Math.min(FW - 1, Math.floor(x / k));
  // The outline colour: the most common colour near the edge that differs clearly from the interior
  // colour of the part it lies on. (The analysis silhouette is slightly dilated, so the band also holds
  // fill and bled colour.)
  const interior = (x: number, y: number): [number, number, number] | null => {
    const uv = interiorUV(x, y);
    if (!uv) return null;
    const p = 4 * (Math.min(H - 1, Math.floor(uv[1] * H)) * W + Math.min(W - 1, Math.floor(uv[0] * W)));
    return [d[p], d[p + 1], d[p + 2]];
  };
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = cell(x, y), dd = field.dist[c];
    if (!(dd > 0 && dd <= band)) continue;
    const p = 4 * (y * W + x), own = interior(x, y);
    if (own && Math.abs(d[p] - own[0]) + Math.abs(d[p + 1] - own[1]) + Math.abs(d[p + 2] - own[2]) < 90) continue;
    const key = (d[p] >> 4) * 256 + (d[p + 1] >> 4) * 16 + (d[p + 2] >> 4);
    const e = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += d[p]; e.g += d[p + 1]; e.b += d[p + 2];
    bins.set(key, e);
  }
  const top = [...bins.values()].sort((a, b) => b.n - a.n)[0];
  const median = top ? [top.r / top.n, top.g / top.n, top.b / top.n] : [0, 0, 0];
  // Distance (analysis px) to a join: pixels whose 4-neighbour belongs to another part.
  const seam = new Uint8Array(FW * FH);
  for (let i = 0; i < FW * FH; i++) {
    const a = labels.data[i];
    if (!a) continue;
    const x = i % FW;
    if ((x < FW - 1 && labels.data[i + 1] && labels.data[i + 1] !== a) || (i + FW < FW * FH && labels.data[i + FW] && labels.data[i + FW] !== a)) { seam[i] = 1; if (x < FW - 1) seam[i + 1] = 1; if (i + FW < FW * FH) seam[i + FW] = 1; }
  }
  // The analysis cuts a join at its narrowest point, which can sit a stroke or two away from the line
  // the child actually drew there; reach a little past the blend width.
  const seamD2 = squaredDistance(seam, FW, FH), seamReach = (field.blend + (2 * inkPx + 2) / k) ** 2;
  // Detected eyes and markings are surface detail: never recoloured.
  const keep = new Uint8Array(N);
  for (const dec of decorations) {
    const [bx, by, bw, bh] = dec.box;
    // A "mark" centred on a join is the join's own drawn line (the analysis can take it for one).
    const centre = cell(bx + bw / 2, by + bh / 2);
    if (seamD2[centre] <= ((2 * inkPx + 4) / k + field.blend / 2) ** 2) continue;
    for (let y = Math.max(0, Math.floor(by)); y < Math.min(H, Math.ceil(by + bh)); y++) for (let x = Math.max(0, Math.floor(bx)); x < Math.min(W, Math.ceil(bx + bw)); x++) keep[y * W + x] = 1;
  }
  const outlineLike = (i: number) => {
    const p = 4 * i;
    return Math.abs(d[p] - median[0]) + Math.abs(d[p + 1] - median[1]) + Math.abs(d[p + 2] - median[2]) < 90;
  };
  // 0 = colour source (interior), 1 = to fill: the outline band, the outside (which then bleeds interior
  // colour), and join lines: outline-coloured strokes connected to the outline band, near a join.
  // Eyes, mouths and stripes are separate marks inside a part, so they are not reached.
  const fill = new Uint8Array(N);
  const queue = new Int32Array(N);
  let head = 0, tail = 0, count = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = cell(x, y), i = y * W + x;
    if (field.dist[c] <= band) {
      fill[i] = 1; count++;
      if (field.dist[c] > 0 && outlineLike(i)) queue[tail++] = i;
    }
  }
  while (head < tail) {
    const i = queue[head++], x = i % W;
    const go = (j: number) => {
      if (fill[j] || keep[j] || !outlineLike(j)) return;
      const jx = j % W, c = cell(jx, (j - jx) / W);
      if (seamD2[c] > seamReach) return;
      fill[j] = 1; count++; queue[tail++] = j;
    };
    if (x) go(i - 1); if (x < W - 1) go(i + 1); if (i >= W) go(i - W); if (i < N - W) go(i + W);
  }
  // The strokes' anti-aliased edges (part outline, part fill colour): two more pixels round each line.
  let ring = queue.slice(0, tail);
  for (let pass = 0; pass < 2; pass++) {
    const next: number[] = [];
    for (const i of ring) {
      const x = i % W;
      for (const j of [x ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (j < 0 || j >= N || fill[j] || keep[j]) continue;
        fill[j] = 1; count++; next.push(j);
      }
    }
    ring = Int32Array.from(next);
  }
  head = 0; tail = 0;
  for (let i = 0; i < N; i++) if (!fill[i]) {
    const x = i % W;
    if ((x && fill[i - 1]) || (x < W - 1 && fill[i + 1]) || (i >= W && fill[i - W]) || (i < N - W && fill[i + W])) queue[tail++] = i;
  }
  while (head < tail) {
    const i = queue[head++], x = i % W;
    const visit = (j: number) => {
      if (!fill[j]) return;
      fill[j] = 0;
      d[4 * j] = d[4 * i]; d[4 * j + 1] = d[4 * i + 1]; d[4 * j + 2] = d[4 * i + 2]; d[4 * j + 3] = d[4 * i + 3];
      queue[tail++] = j;
    };
    if (x) visit(i - 1); if (x < W - 1) visit(i + 1); if (i >= W) visit(i - W); if (i < N - W) visit(i + W);
  }
  return count;
}

/**
 * Removes ink that became a reconstructed part boundary from the texture: those pixels take the colour
 * of the nearest pixel that is not boundary ink (breadth-first), so the line between head and body does
 * not show on the surface. Decorations (eyes, stripes) are never in the boundary mask. In place.
 */
export function eraseBoundaryInk(texture: RasterImage, boundary: AnatomyLayout['boundaryInk']): number {
  const W = texture.width, H = texture.height, N = W * H, d = texture.data, k = boundary.scale;
  const marked = new Uint8Array(N);
  let count = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const bx = Math.floor(x / k), by = Math.floor(y / k);
    if (bx < boundary.width && by < boundary.height && boundary.data[by * boundary.width + bx]) { marked[y * W + x] = 1; count++; }
  }
  if (!count) return 0;
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  for (let i = 0; i < N; i++) if (!marked[i]) {
    const x = i % W;
    if ((x && marked[i - 1]) || (x < W - 1 && marked[i + 1]) || (i >= W && marked[i - W]) || (i < N - W && marked[i + W])) queue[tail++] = i;
  }
  while (head < tail) {
    const i = queue[head++], x = i % W;
    const visit = (j: number) => {
      if (!marked[j]) return;
      marked[j] = 0;
      d[4 * j] = d[4 * i]; d[4 * j + 1] = d[4 * i + 1]; d[4 * j + 2] = d[4 * i + 2]; d[4 * j + 3] = d[4 * i + 3];
      queue[tail++] = j;
    };
    if (x) visit(i - 1); if (x < W - 1) visit(i + 1); if (i >= W) visit(i - W); if (i < N - W) visit(i + W);
  }
  return count;
}
