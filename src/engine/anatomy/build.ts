// AnatomyLayout -> per-part closed meshes + rig (AnatomyInfo). Reuses the existing builders:
// organic inflation for torso/head/ears/muzzle/body, tube sweeps for legs and tail.
// Joins: a child part's region is extended across its cut into the parent, so the edge where its
// inflation thins out lies hidden inside the parent and the visible join is the child's full section.
import { computeProperties } from '../mesh/properties';
import { validateMesh } from '../mesh/validate';
import { labelComponents, squaredDistance } from '../pipeline/mask';
import { traceRings } from '../pipeline/contours';
import { inflateMethod } from '../methods/heightfield';
import { measureOutlineInk, worldX, worldY } from '../methods/shared';
import { sweep, type Centerline } from '../methods/tube';
import type { ComponentShape, MethodContext, PartGeometry, WorldFrame } from '../methods/types';
import { defaultMethodSettings } from '../settings';
import type {
  AnatomyInfo, AnatomyPart, AnatomyRole, CollisionShape, ConversionSettings, Diagnostic, InflateSettings,
  JointConstraint, MeshPart, RasterImage, RGBA, TubeSettings, Vec3,
} from '../types';
import type { AnatomyLayout, LayoutPart } from './layout';

/** Thickness of each inflated role, relative to its widest inscribed diameter (1 = round). */
export const ROLE_THICKNESS: Partial<Record<AnatomyRole, number>> = {
  torso: 0.8, body: 0.7, head: 0.9, muzzle: 0.75, ear: 0.3, neck: 0.8,
};
/** Near/far limbs sit this share of the torso's half-depth off the centre plane (clamped to fit). */
export const LIMB_DEPTH_SHARE = 0.5;
/** A single-line leg or tail gets at least this share of the torso's inscribed radius as its radius. */
export const MIN_LIMB_RADIUS_SHARE = 0.16;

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
  /** Full-resolution texture (bled drawing) and paper, to measure each part's outline ink. */
  texture: RasterImage | null;
  paper: RGBA;
  docWidth: number;
  docHeight: number;
}

export interface AnatomyBuild {
  parts: MeshPart[];
  collision: CollisionShape[];
  anatomy: AnatomyInfo;
  notes: Diagnostic[];
  triangles: number;
}

interface Built { lp: LayoutPart; anatomyId: string; geo: PartGeometry; z: number; source: 'drawn' | 'inferred'; method: 'inflate' | 'tube'; tube?: { a: Vec3; b: Vec3; r: number } }

const TUBE_ROLES = new Set<AnatomyRole>(['leg', 'tail', 'trunk', 'arm']);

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

function translateZ(g: PartGeometry, dz: number): void {
  if (!dz) return;
  for (let i = 2; i < g.positions.length; i += 3) g.positions[i] += dz;
}

/** Largest |z| of a mesh's vertices within `r` metres of (x, y): the local half-depth. */
function halfDepthAt(g: PartGeometry, x: number, y: number, r: number): number {
  let m = 0;
  const p = g.positions;
  for (let i = 0; i < p.length; i += 3) {
    if ((p[i] - x) ** 2 + (p[i + 1] - y) ** 2 <= r * r && Math.abs(p[i + 2]) > m) m = Math.abs(p[i + 2]);
  }
  return m;
}

export function buildAnatomy(layout: AnatomyLayout, settings: ConversionSettings, opts: AnatomyBuildOptions): AnatomyBuild | string {
  const L = layout.debug.labels, W = L.width, H = L.height, scale = layout.boundaryInk.scale;
  const mpp = settings.metersPerPixel;
  const notes: Diagnostic[] = [];
  const indexOf = new Map<string, number>();
  layout.debug.regions.forEach((r, i) => { if (r.partId) indexOf.set(r.partId, i + 1); });

  // Frame from the whole silhouette, like convert(): x centred on the drawing, y = 0 at its lowest point.
  let minX = Infinity, maxX = -Infinity, maxY = -Infinity, longSide = 0;
  for (const p of layout.parts) for (let i = 0; i < p.rings[0].length; i += 2) {
    const x = p.rings[0][i], y = p.rings[0][i + 1];
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  let minY = Infinity;
  for (const p of layout.parts) for (let i = 1; i < p.rings[0].length; i += 2) if (p.rings[0][i] < minY) minY = p.rings[0][i];
  longSide = Math.max(maxX - minX, maxY - minY, 1);
  const frame: WorldFrame = { metersPerPixel: mpp, originX: (minX + maxX) / 2, originY: maxY, docWidth: opts.docWidth, docHeight: opts.docHeight };
  // With the drawing texture, inflation keeps the drawn front, samples the rim inward (no outline
  // belt round the edge) and gives the back a representative interior colour instead of a
  // mirrored face (DESIGN_DECISIONS: drawing fidelity).
  const ctx: MethodContext = { frame, settings, drawingTexture: opts.texture ?? undefined };
  const baseInflate = defaultMethodSettings('inflate') as InflateSettings;
  const baseTube = defaultMethodSettings('tube') as TubeSettings;
  const back = { backFace: (settings.method as InflateSettings).backFace ?? baseInflate.backFace, backColor: (settings.method as InflateSettings).backColor ?? baseInflate.backColor };
  const resolution = ('resolution' in settings.method ? (settings.method as InflateSettings).resolution : baseInflate.resolution);

  const root = layout.parts.find((p) => p.parent === null);
  if (!root) return 'The layout has no root part.';
  const rootIdx = indexOf.get(root.id) ?? 0;
  const rootMask = rootIdx ? regionMask(layout, rootIdx, 0, 0) : null;
  const torsoRadiusPx = rootMask ? inscribed(rootMask, W, H) * scale : longSide * 0.1;
  const front = layout.view === 'front';
  const built: Built[] = [];
  let triangles = 0;

  const inflatePart = (lp: LayoutPart): PartGeometry | null => {
    const self = indexOf.get(lp.id) ?? 0;
    if (!self) return null;
    const parent = lp.parent ? indexOf.get(lp.parent) ?? 0 : 0;
    const own = regionMask(layout, self, 0, 0);
    const r = inscribed(own, W, H);
    // Grow into the parent by most of the part's own radius: the thin edge hides inside the parent.
    const mask = parent ? regionMask(layout, self, parent, Math.max(2, r * 0.9)) : own;
    const rings = ringsOf(mask, W, H, scale);
    if (!rings.length) return null;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < rings[0].length; i += 2) { x0 = Math.min(x0, rings[0][i]); x1 = Math.max(x1, rings[0][i]); y0 = Math.min(y0, rings[0][i + 1]); y1 = Math.max(y1, rings[0][i + 1]); }
    // Same sampling density across parts: a part gets resolution in proportion to its size.
    const res = Math.max(10, Math.round(resolution * Math.max(x1 - x0, y1 - y0) / longSide));
    const shape: ComponentShape = { componentIndex: 0, rings, capIndices: new Uint32Array(0) };
    if (opts.texture) shape.outlineInk = measureOutlineInk(opts.texture, opts.paper, [lp.rings[0]]);
    const s: InflateSettings = { ...baseInflate, ...back, thickness: ROLE_THICKNESS[lp.role] ?? 0.7, resolution: res };
    return inflateMethod.build(shape, s, ctx);
  };

  const tubePart = (lp: LayoutPart): { geo: PartGeometry; a: Vec3; b: Vec3; r: number } | null => {
    const cl = lp.centerline, wd = lp.widths;
    if (!cl || !wd || cl.length < 4) return null;
    const n = cl.length / 2;
    const radii: number[] = [];
    let mean = 0;
    for (let i = 0; i < n; i++) mean += wd[i] / 2 / n;
    const thin = mean <= 3 * scale;
    const minR = thin ? torsoRadiusPx * MIN_LIMB_RADIUS_SHARE : scale;
    for (let i = 0; i < n; i++) radii.push(Math.max(minR, wd[i] / 2));
    // Extend the start back into the parent so the tube's rounded end is buried there.
    const ax = cl[2] - cl[0], ay = cl[3] - cl[1], al = Math.hypot(ax, ay) || 1;
    const back2 = Math.max(radii[0] * 1.6, 2 * scale);
    const pts = [cl[0] - (ax / al) * back2, cl[1] - (ay / al) * back2];
    const rr = [radii[0]];
    for (let i = 0; i < n; i++) { pts.push(cl[2 * i], cl[2 * i + 1]); rr.push(radii[i]); }
    let length = 0;
    for (let i = 2; i < pts.length; i += 2) length += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
    const meanRadius = rr.reduce((a, b) => a + b, 0) / rr.length;
    const c: Centerline = { pts, radii: rr, length, meanRadius, coverage: 1, elongation: length / Math.max(1e-6, 2 * meanRadius) };
    // Sample the texture inside the drawn outline, as the plain tube method does: otherwise the
    // outline stroke wraps round the tube's sides as dark stripes. Capped so thin legs keep colour.
    const ink = opts.texture ? measureOutlineInk(opts.texture, opts.paper, [lp.rings[0]]) : 0;
    const inset = Math.min(Math.max(1.5, ink + 1.5), meanRadius * 0.6);
    const geo = sweep(c, { ...baseTube, ...back, depthRatio: 1 }, ctx, inset);
    const a: Vec3 = [worldX(frame, pts[0]), worldY(frame, pts[1]), 0];
    const b: Vec3 = [worldX(frame, pts[pts.length - 2]), worldY(frame, pts[pts.length - 1]), 0];
    return { geo, a, b, r: meanRadius * mpp };
  };

  // Root first, then children in layout order (parents before children).
  const geoOf = new Map<string, Built>();
  const order = [root, ...layout.parts.filter((p) => p !== root)];
  for (const lp of order) {
    const parentBuilt = lp.parent ? geoOf.get(lp.parent) ?? null : null;
    if (lp.parent && !parentBuilt) { notes.push({ severity: 'info', code: 'ANATOMY_PART_SKIPPED', message: `The ${lp.id} was skipped because its parent was not built.` }); continue; }
    let b: Built | null = null;
    if (TUBE_ROLES.has(lp.role)) {
      const t = tubePart(lp);
      if (t) b = { lp, anatomyId: lp.id, geo: t.geo, z: 0, source: 'drawn', method: 'tube', tube: { a: t.a, b: t.b, r: t.r } };
    }
    if (!b) {
      const g = inflatePart(lp);
      if (!g) { notes.push({ severity: 'info', code: 'ANATOMY_PART_SKIPPED', message: `The ${lp.id} could not be built and stays part of its parent's outline.` }); if (!lp.parent) return 'The torso could not be built.'; continue; }
      b = { lp, anatomyId: lp.id, geo: g, z: 0, source: 'drawn', method: 'inflate' };
    }
    // Depth placement. Side view: near limbs toward the viewer, far ones away; front view: limbs forward.
    const parentHalf = parentBuilt ? halfDepthAt(parentBuilt.geo, worldX(frame, lp.pivot[0]), worldY(frame, lp.pivot[1]), Math.max(torsoRadiusPx * 0.6, 4 * scale) * mpp) : 0;
    const ownHalf = b.tube ? b.tube.r : 0;
    const room = Math.max(0, parentHalf - ownHalf * 0.6);
    const near = /-near$/.test(lp.id), far = /-far$/.test(lp.id);
    let z = parentBuilt?.z ?? 0;
    if (lp.role === 'leg' || lp.role === 'ear') {
      if (!front && (near || far)) z += (near ? 1 : -1) * Math.min(room, LIMB_DEPTH_SHARE * parentHalf);
      else if (front && lp.role === 'leg') z += Math.min(room, LIMB_DEPTH_SHARE * parentHalf);
    }
    translateZ(b.geo, z); b.z = z;
    if (b.tube) { b.tube.a[2] = z; b.tube.b[2] = z; }
    built.push(b); geoOf.set(lp.id, b);
  }

  // Hidden far legs: side view, at most two legs drawn, both near: copy each behind the torso.
  const inferred: string[] = [];
  if (opts.inferHiddenLegs && layout.hiddenLegsLikely && !front) {
    const nearLegs = built.filter((b) => b.lp.role === 'leg' && /-near$/.test(b.anatomyId));
    const hasFar = built.some((b) => b.lp.role === 'leg' && /-far$/.test(b.anatomyId));
    if (nearLegs.length && !hasFar) {
      for (const nb of nearLegs) {
        const g: PartGeometry = { ...nb.geo, positions: nb.geo.positions.slice(), normals: nb.geo.normals.slice(), uvs: nb.geo.uvs.slice(), indices: nb.geo.indices.slice(), groups: nb.geo.groups.map((x) => ({ ...x })) };
        translateZ(g, -2 * nb.z);
        const id = nb.anatomyId.replace(/-near$/, '-far');
        const tube = nb.tube ? { a: [nb.tube.a[0], nb.tube.a[1], -nb.z] as Vec3, b: [nb.tube.b[0], nb.tube.b[1], -nb.z] as Vec3, r: nb.tube.r } : undefined;
        built.push({ lp: nb.lp, anatomyId: id, geo: g, z: -nb.z, source: 'inferred', method: nb.method, tube });
      }
      inferred.push(`The far-side legs were not drawn; ${nearLegs.length === 1 ? 'one was' : `${nearLegs.length} were`} added behind the drawn ${nearLegs.length === 1 ? 'leg' : 'legs'}, as mirror copies.`);
    }
  }
  if (built.some((b) => b.lp.role === 'leg' && b.source === 'drawn')) inferred.push('Leg depth is placed inside the body\'s thickness; the drawing shows only their side.');
  inferred.push('Each part\'s thickness is inferred from its drawn width: thick in the middle, thin at the edge.');

  // Re-centre in x and re-ground in y over all parts (the placement convention).
  let lowest = Infinity, left = Infinity, right = -Infinity;
  for (const b of built) for (let i = 0; i < b.geo.positions.length; i += 3) {
    const p = b.geo.positions;
    if (p[i + 1] < lowest) lowest = p[i + 1]; if (p[i] < left) left = p[i]; if (p[i] > right) right = p[i];
  }
  const dx = (left + right) / 2, dy = lowest;
  for (const b of built) {
    const p = b.geo.positions;
    for (let i = 0; i < p.length; i += 3) { p[i] -= dx; p[i + 1] -= dy; }
    if (b.tube) { b.tube.a[0] -= dx; b.tube.a[1] -= dy; b.tube.b[0] -= dx; b.tube.b[1] -= dy; }
  }

  const rho = settings.material.densityKgPerM3;
  const parts: MeshPart[] = [], collision: CollisionShape[] = [], rig: AnatomyPart[] = [];
  const world = (x: number, y: number, z: number): Vec3 => [worldX(frame, x) - dx, worldY(frame, y) - dy, z];
  built.forEach((b, i) => {
    const id = `part-${b.anatomyId}`;
    const validation = validateMesh(b.geo.positions, b.geo.indices);
    const solid = validation.closed && validation.manifold && validation.consistentWinding && validation.outwardOriented && validation.nonFiniteValues === 0;
    if (!solid) notes.push({ severity: 'warning', code: 'MESH_NOT_CLOSED', message: `The ${b.anatomyId} is not a closed solid; its volume is not shown.` });
    parts.push({
      id, componentIndex: i, positions: b.geo.positions, normals: b.geo.normals, uvs: b.geo.uvs, indices: b.geo.indices,
      groups: b.geo.groups, validation, properties: computeProperties(b.geo.positions, b.geo.indices, rho, solid), anatomyId: b.anatomyId,
    });
    triangles += b.geo.indices.length / 3;
    if (b.tube) collision.push({ kind: 'capsule', partId: id, a: b.tube.a, b: b.tube.b, radius: b.tube.r });
    else collision.push({ kind: 'triangle-mesh', partId: id, convex: false });
    const lp = b.lp;
    const pivot = world(lp.pivot[0], lp.pivot[1], b.z);
    // Length: along the centre line for tubes, else the farthest outline point from the pivot.
    let len = 0;
    if (lp.centerline) for (let k = 2; k < lp.centerline.length; k += 2) len += Math.hypot(lp.centerline[k] - lp.centerline[k - 2], lp.centerline[k + 1] - lp.centerline[k - 1]);
    else for (let k = 0; k < lp.rings[0].length; k += 2) len = Math.max(len, Math.hypot(lp.rings[0][k] - lp.pivot[0], lp.rings[0][k + 1] - lp.pivot[1]));
    const parentAnatomy = lp.parent ?? null;
    rig.push({
      id: b.anatomyId, role: lp.role, meshPartId: id, parent: parentAnatomy, pivot,
      attach: parentAnatomy ? world(lp.pivot[0], lp.pivot[1], geoOf.get(parentAnatomy)?.z ?? 0) : null,
      // Document y grows downward: the world axis is (ax, -ay).
      rotation: restRotation(lp.axis[0], -lp.axis[1]), length: len * mpp,
      joint: lp.parent ? jointFor(lp.role, front) : { kind: 'fixed' },
      source: b.source, method: b.method, confidence: b.source === 'inferred' ? lp.confidence * 0.8 : lp.confidence,
    });
  });

  const anatomy: AnatomyInfo = { family: layout.family, view: layout.view, status: layout.status, confidence: layout.confidence, parts: rig, inferred };
  return { parts, collision, anatomy, notes, triangles };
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
