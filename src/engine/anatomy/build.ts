// Independent closed volumes assembled from the fixed 2D anatomy layout.
import { computeProperties } from '../mesh/properties';
import { validateMesh } from '../mesh/validate';
import { squaredDistance } from '../pipeline/mask';
import { inflateMethod } from '../methods/heightfield';
import { worldX, worldY } from '../methods/shared';
import type { WorldFrame } from '../methods/types';
import { defaultMethodSettings } from '../settings';
import type {
  AnatomyInfo, AnatomyPart, AnatomyRole, CollisionShape, ConversionSettings, Diagnostic, InflateSettings,
  JointConstraint, MeshPart, RasterImage, Vec3,
} from '../types';
import type { AnatomyLayout, LayoutPart } from './layout';
import type { ThicknessField } from './thickness';
import { buildPartVolume, type PartVolume } from './volumes';
import { createJointSurface } from './joints';

export const LIMB_DEPTH_SHARE = 0.5;
const MAX_INFLUENCES = 4;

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
  frame: WorldFrame;
  dx: number;
  dy: number;
  texture: RasterImage | null;
  debug?: boolean;
}
export interface AnatomyBuild {
  parts: MeshPart[];
  collision: CollisionShape[];
  anatomy: AnatomyInfo;
  notes: Diagnostic[];
  triangles: number;
}
function restRotation(ax: number, ay: number): [number, number, number, number] {
  const a = Math.atan2(-ax, ay) / 2;
  return [0, 0, Math.sin(a), Math.cos(a)];
}

export function buildAnatomy(layout: AnatomyLayout, settings: ConversionSettings, opts: AnatomyBuildOptions): AnatomyBuild | string {
  const root = layout.parts.find((p) => p.parent === null);
  if (!root) return 'The layout has no root part.';
  const { frame, dx, dy } = opts, mpp = frame.metersPerPixel, scale = layout.boundaryInk.scale;
  const front = layout.view === 'front';
  const world = (x: number, y: number, z: number): Vec3 => [worldX(frame, x) - dx, worldY(frame, y) - dy, z];
  const pending = layout.parts.filter((p) => p !== root), order = [root];
  while (pending.length) {
    const next = pending.findIndex((p) => order.some((q) => q.id === p.parent));
    if (next < 0) return 'The part hierarchy has a missing or cyclic parent.';
    order.push(pending.splice(next, 1)[0]);
  }
  const entries: { lp: LayoutPart; source: 'drawn' | 'inferred'; volume: PartVolume; z: number }[] = [];
  for (const lp of order) {
    const volume = buildPartVolume(layout, lp, mpp);
    if (typeof volume === 'string') return volume;
    entries.push({ lp, source: 'drawn', volume, z: 0 });
  }
  const inferred: string[] = [];
  if (opts.inferHiddenLegs && layout.hiddenLegsLikely && !front && !order.some((p) => p.role === 'leg' && /-far$/.test(p.id))) {
    for (const e of [...entries]) if (e.lp.role === 'leg' && /-near$/.test(e.lp.id))
      entries.push({ lp: { ...e.lp, id: e.lp.id.replace(/-near$/, '-far') }, source: 'inferred', volume: e.volume, z: 0 });
    const n = entries.length - order.length;
    if (n) inferred.push(`The far-side legs were not drawn; ${n} were added behind the drawn legs, as mirror copies.`);
  }
  const index = new Map(entries.map((e, i) => [e.lp.id, i]));
  const meshes: MeshPart[] = [], rig: AnatomyPart[] = [], collision: CollisionShape[] = [], notes: Diagnostic[] = [];
  const surfaces = new Map<number, ReturnType<typeof createJointSurface>>();
  const base = defaultMethodSettings('inflate') as InflateSettings;
  const method: InflateSettings = { ...base, ...(settings.method.method === 'inflate' ? settings.method : {}), resolution: 14 };
  if (opts.debug) { layout.debug.volumes = []; layout.debug.joints = []; }
  let triangles = 0;
  for (let j = 0; j < entries.length; j++) {
    const e = entries[j], { lp, volume } = e;
    const parentIndex = lp.parent ? index.get(lp.parent) : undefined;
    const parent = parentIndex === undefined ? undefined : entries[parentIndex];
    e.z = parent?.z ?? 0;
    if (parent) {
      // A global torso depth can float an ear or foot beyond the parent's thin local surface.
      // Sample the actual overlap near the pivot and use one rigid offset for the whole child.
      let parentHalf = parent.volume.localHalfDepthAt(lp.pivot[0], lp.pivot[1]);
      const reach = volume.inscribedRadius * scale * 0.5;
      for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]])
        parentHalf = Math.max(parentHalf, parent.volume.localHalfDepthAt(lp.pivot[0] + sx * reach, lp.pivot[1] + sy * reach));
      if (front && lp.role === 'head') e.z += 0.35 * parentHalf;
      else if ((lp.role === 'leg' && (front || /-(near|far)$/.test(lp.id))) ||
        (!front && lp.role === 'ear' && /-(near|far)$/.test(lp.id))) {
        const room = Math.max(0, parentHalf - volume.halfDepth * 0.6);
        const offset = Math.min(room, LIMB_DEPTH_SHARE * parentHalf);
        e.z += /-far$/.test(lp.id) ? -offset : offset;
      }
    }
    const representative = opts.texture ? volume.representativeUV(opts.texture) : null;
    const shape = { componentIndex: j, rings: volume.rings, capIndices: new Uint32Array(0) };
    const g = inflateMethod.build(shape, method, {
      frame, settings, drawingTexture: opts.texture ?? undefined, heightAt: volume.heightAt,
      backUVAt: () => representative,
      frontUVAt: (x, y) => volume.isDrawnAt(x, y) ? null : representative,
    });
    for (let i = 0; i < g.positions.length; i += 3) {
      g.positions[i] -= dx; g.positions[i + 1] -= dy; g.positions[i + 2] += e.z;
    }
    triangles += g.indices.length / 3;
    if (triangles > settings.limits.maxTriangles) return `The anatomical parts exceed the ${settings.limits.maxTriangles} triangle limit.`;
    const joints = new Uint16Array(g.positions.length / 3 * MAX_INFLUENCES), weights = new Float32Array(joints.length);
    const pivot = world(lp.pivot[0], lp.pivot[1], e.z);
    const joint = parent ? jointFor(lp.role, front) : { kind: 'fixed' as const };
    const blend = parent ? volume.blendRadius * scale * mpp : 0;
    const maxAngle = joint.kind === 'ball' ? joint.swingDeg + joint.twistDeg :
      joint.kind === 'hinge' ? Math.max(Math.abs(joint.minDeg), Math.abs(joint.maxDeg)) : 0;
    let surface: ReturnType<typeof createJointSurface> | undefined;
    if (parentIndex !== undefined) {
      surface = surfaces.get(parentIndex);
      if (!surface) { surface = createJointSurface(meshes[parentIndex]); surfaces.set(parentIndex, surface); }
    }
    for (let v = 0; v < g.positions.length / 3; v++) {
      const x = (g.positions[v * 3] + dx) / mpp + frame.originX;
      const y = frame.originY - (g.positions[v * 3 + 1] + dy) / mpp;
      let parentWeight = parent ? volume.collarWeightAt(x, y) : 0;
      if (parentWeight > 0 && surface && maxAngle > 0) {
        const point: Vec3 = [g.positions[v * 3], g.positions[v * 3 + 1], g.positions[v * 3 + 2]];
        const distance = surface(point, blend);
        if (!Number.isFinite(distance)) parentWeight = 0;
        else {
          // Distance to a solid is 1-Lipschitz. Bound the own-bone displacement at every
          // published joint limit so this collar stays within its blend radius of the parent.
          const lever = Math.hypot(point[0] - pivot[0], point[1] - pivot[1], point[2] - pivot[2]);
          const travel = 2 * lever * Math.sin(Math.min(180, maxAngle) * Math.PI / 360);
          const ownLimit = travel > 1e-9 ? Math.max(0, (blend - distance) * 0.99 / travel) : 1;
          parentWeight = Math.max(parentWeight, 1 - Math.min(1, ownLimit));
        }
      }
      joints[v * 4] = j; weights[v * 4] = 1 - parentWeight;
      if (parentWeight > 0) { joints[v * 4 + 1] = parentIndex!; weights[v * 4 + 1] = parentWeight; }
    }
    const validation = validateMesh(g.positions, g.indices);
    if (!(validation.closed && validation.manifold && validation.consistentWinding && validation.outwardOriented && validation.nonFiniteValues === 0))
      return `The ${lp.id} volume could not be built as a closed outward-oriented solid.`;
    const id = `part-${lp.id}`;
    meshes.push({
      ...g, id, componentIndex: j, anatomyId: lp.id, skin: { joints, weights }, validation,
      properties: computeProperties(g.positions, g.indices, settings.material.densityKgPerM3, true),
    });
    collision.push({ kind: 'triangle-mesh', partId: id, convex: false });
    let length = 0;
    if (lp.centerline) for (let k = 2; k < lp.centerline.length; k += 2)
      length += Math.hypot(lp.centerline[k] - lp.centerline[k - 2], lp.centerline[k + 1] - lp.centerline[k - 1]);
    else for (let k = 0; k < lp.rings[0].length; k += 2)
      length = Math.max(length, Math.hypot(lp.rings[0][k] - lp.pivot[0], lp.rings[0][k + 1] - lp.pivot[1]));
    rig.push({
      id: lp.id, role: lp.role, meshPartId: id, parent: lp.parent,
      pivot,
      attach: parent ? world(lp.pivot[0], lp.pivot[1], parent.z) : null,
      rotation: restRotation(lp.axis[0], -lp.axis[1]), length: length * mpp,
      joint, source: e.source,
      method: 'inflate', confidence: lp.confidence * (e.source === 'inferred' ? 0.8 : 1),
      blendRadius: blend,
    });
    if (opts.debug) {
      layout.debug.volumes!.push({ partId: lp.id, mode: volume.mode, ring: Float32Array.from(volume.rings[0]), inferred: volume.inferred.slice() });
      if (lp.parent) layout.debug.joints!.push({ partId: lp.id, parentId: lp.parent, pivot: [...lp.pivot], blendRadiusPx: volume.blendRadius * scale });
    }
  }
  inferred.push('Each part has its own round depth from its drawn width; hidden contours and local joint collars are inferred.');
  if (order.some((p) => p.role === 'leg')) inferred.push('Legs are placed within their parent volume with rigid near/far depth offsets.');
  return {
    parts: meshes, collision, notes, triangles,
    anatomy: { family: layout.family, view: layout.view, status: layout.status, confidence: layout.confidence, parts: rig, inferred },
  };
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
