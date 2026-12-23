// Independent closed volumes assembled from the fixed 2D anatomy layout.
import { computeProperties } from '../mesh/properties';
import { validateMesh } from '../mesh/validate';
import { squaredDistance } from '../pipeline/mask';
import { inflateMethod } from '../methods/heightfield';
import { simplifyRing } from '../pipeline/simplify';
import { worldX, worldY } from '../methods/shared';
import type { WorldFrame } from '../methods/types';
import { anatomyControls, defaultMethodSettings } from '../settings';
import type {
  AnatomyAnchor, AnatomyControls, AnatomyInfo, AnatomyReference, AnatomyPart, AnatomyRole, CollisionShape, ConversionSettings, Diagnostic, InflateSettings,
  JointConstraint, MeshPart, RasterImage, Vec3,
} from '../types';
import type { AnatomyLayout, LayoutPart } from './layout';
import { anatomyDepthPriors, CONTOUR_CONFIDENCE_THRESHOLD, sideOf, resolveDepthOrder } from './depth';
import type { ThicknessField } from './thickness';
import { buildPartVolume, volumeParameters, type PartVolume } from './volumes';
import { createJointSurface } from './joints';
import { collarParentWeight, rumpAnchor, tryTailShear } from './anchors';
import { quadrupedJoint } from './reference/quadruped';

export const LIMB_DEPTH_SHARE = 0.5;
/**
 * Highest inflate grid resolution per part. The triangle budget picks the resolution below it, so a
 * larger budget gives finer parts (the default 11,000 settles near 22).
 */
export const ANATOMY_RESOLUTION = 48;
/**
 * Lowest per-part inflate resolution the triangle budget may coarsen to. A coarse animal keeps its
 * separate parts and its cleaned texture; below this the build falls back to one body.
 */
export const ANATOMY_MIN_RESOLUTION = 4;
/**
 * Outline simplification tolerance, × the part's grid cell. The traced outlines have a point every
 * fraction of a pixel; the inflation only ever adds points, so without this a part's outline alone set a
 * triangle floor that no budget could go below. 0.05 cells is under 2 px on a large torso at the default.
 */
const OUTLINE_TOLERANCE = 0.05;
/**
 * Built triangles per estimated triangle with simplified outlines, measured on the gallery animals
 * (0.55 at resolution 8 to 0.71 at 40); an overshoot is caught by the rebuild below.
 */
const ANATOMY_ESTIMATE_SCALE = 0.7;
const MAX_INFLUENCES = 4;
const RUMP_JOIN_DISTANCE_SHARE = 0.25;
/**
 * Tail roots tried from the rump anchor (0) towards the visible join (1). The join itself is excluded:
 * the torso has no thickness at its outline, so a root there could not be behind the body.
 */
const TAIL_ROOT_STEPS = [0, 0.25, 0.5, 0.75, 0.9];
/** A stepped tail root stays within this share of the torso's local half-depth. */
const TAIL_ROOT_DEPTH_SHARE = 0.8;
/** ... and at least this share of the rump depth, or the step is not behind the body. */
const TAIL_ROOT_MIN_DEPTH = 0.25;

/** Joint limits per role: the reference body plan's articulation constraints. */
export function jointFor(role: AnatomyRole, front: boolean): JointConstraint {
  return quadrupedJoint(role, front);
}
export interface AnatomyBuildOptions {
  inferHiddenLegs: boolean;
  /** Build the drawn-tail baseline for projected-geometry comparisons. */
  inferTailRoot?: boolean;
  frame: WorldFrame;
  dx: number;
  dy: number;
  texture: RasterImage | null;
  debug?: boolean;
  /** Per-part inflate resolution; set only by the triangle-budget retry. */
  resolution?: number;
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

function anchorFor(part: LayoutPart): AnatomyAnchor {
  switch (part.role) {
    case 'torso': return 'root';
    case 'leg': return part.id.startsWith('leg-back-') ? 'hip' : 'shoulder';
    case 'tail': return 'rump';
    case 'neck': case 'head': return 'neck-base';
    case 'ear': return 'head-top';
    case 'muzzle': return 'face';
    default: return 'other';
  }
}

export function buildAnatomy(layout: AnatomyLayout, settings: ConversionSettings, opts: AnatomyBuildOptions): AnatomyBuild | string {
  const root = layout.parts.find((p) => p.parent === null);
  if (!root) return 'The layout has no root part.';
  const { frame, dx, dy } = opts, mpp = frame.metersPerPixel, scale = layout.boundaryInk.scale;
  const front = layout.view === 'front';
  const controls = anatomyControls(settings), P = volumeParameters(controls);
  const world = (x: number, y: number, z: number): Vec3 => [worldX(frame, x) - dx, worldY(frame, y) - dy, z];
  const pending = layout.parts.filter((p) => p !== root), order = [root];
  while (pending.length) {
    const next = pending.findIndex((p) => order.some((q) => q.id === p.parent));
    if (next < 0) return 'The part hierarchy has a missing or cyclic parent.';
    order.push(pending.splice(next, 1)[0]);
  }
  const entries: { lp: LayoutPart; source: 'drawn' | 'inferred'; volume: PartVolume; z: number; behind?: boolean }[] = [];
  for (const lp of order) {
    const volume = buildPartVolume(layout, lp, mpp, controls);
    if (typeof volume === 'string') return volume;
    entries.push({ lp, source: 'drawn', volume, z: 0 });
  }
  const inferred: string[] = [];
  // v10: the reference body plan fitted in the analysis, used by the amount of referenceGuidance.
  const guidance = controls.referenceGuidance, reference = guidance > 0 ? layout.reference ?? null : null;
  const applied: string[] = [];
  if (opts.inferHiddenLegs && layout.hiddenLegsLikely && !front && !order.some((p) => p.role === 'leg' && sideOf(p) === 'far')) {
    for (const e of [...entries]) if (e.lp.role === 'leg' && sideOf(e.lp) === 'near')
      entries.push({ lp: { ...e.lp, id: e.lp.id.replace(/-near$/, '-far'), side: 'far' }, source: 'inferred', volume: e.volume, z: 0 });
    const n = entries.length - order.length;
    if (n) inferred.push(`The far-side legs were not drawn; ${n} were added behind the drawn legs, as mirror copies.`);
  }
  // A front view shows the front legs; the body plan's hind legs stand behind them at the hips. Each is a
  // copy of the front leg on its side, at the same drawn position (so the drawing-view silhouette is
  // unchanged), set back behind the torso's midplane instead of in front of it.
  if (reference && opts.inferHiddenLegs && front && !order.some((p) => p.role === 'leg' && p.id.startsWith('leg-back-'))) {
    const before = entries.length;
    for (const e of [...entries]) if (e.source === 'drawn' && e.lp.role === 'leg' && /^leg-front-(left|right)$/.test(e.lp.id))
      entries.push({ lp: { ...e.lp, id: e.lp.id.replace('leg-front-', 'leg-back-') }, source: 'inferred', volume: e.volume, z: 0, behind: true });
    const n = entries.length - before;
    if (n) {
      inferred.push(`The hind legs are hidden in this front view; ${n} were added behind the front legs at the hips, from the quadruped body plan.`);
      applied.push(`Added ${n} hidden hind leg${n > 1 ? 's' : ''} at the hips.`);
    }
  }
  // Confident three-quarter views: depth from the fitted plan (front end nearer the viewer when it faces
  // us), blended with the side-view placement by the guidance. Side and front views keep their v9 placement.
  const turned = reference?.threeQuarter ? reference : null;
  const facing = turned ? turned.facing * guidance : undefined;
  const index = new Map(entries.map((e, i) => [e.lp.id, i]));
  const drawnIds = new Set(order.map((p) => p.id));
  const drawnDepth = layout.debug.occlusion ?? resolveDepthOrder([...drawnIds], anatomyDepthPriors(layout.view, order));
  const occlusion = resolveDepthOrder([...index.keys()], [
    ...drawnDepth.relations.filter((e) => drawnIds.has(e.front) && drawnIds.has(e.back)),
    ...anatomyDepthPriors(layout.view, entries.map((e) => e.lp)).filter((e) => !drawnIds.has(e.front) || !drawnIds.has(e.back)),
  ]);
  // Hidden hind legs stand behind the torso (a view prior, like the side view's far legs).
  for (const e of entries) if (e.behind) occlusion.relations.push({ front: root.id, back: e.lp.id, confidence: 0.35, evidence: 'anatomy' });
  if (entries.some((e) => e.behind)) {
    const resolved = resolveDepthOrder([...index.keys()], occlusion.relations);
    occlusion.order = resolved.order; occlusion.relations = resolved.relations; occlusion.removed.push(...resolved.removed);
  }
  occlusion.removed.unshift(...drawnDepth.removed);
  const depthRanks = new Map(occlusion.order.map((id, rank) => [id, rank]));
  const rump = rumpAnchor(root, layout.view, entries[0].volume.halfDepth, facing);
  const meshes: MeshPart[] = [], rig: AnatomyPart[] = [], collision: CollisionShape[] = [], notes: Diagnostic[] = [];
  const surfaces = new Map<number, ReturnType<typeof createJointSurface>>();
  const base = defaultMethodSettings('inflate') as InflateSettings;
  const method: InflateSettings = { ...base, ...(settings.method.method === 'inflate' ? settings.method : {}), resolution: opts.resolution ?? ANATOMY_RESOLUTION };
  // The grid is relative to each part's own size, so without this an ear would cost as many triangles
  // as the torso. Head, torso and neck take the full resolution; smaller parts scale down by the square
  // root of their size, to half at most, so the budget goes where the surface is.
  const extentOf = (rings: Float64Array[]) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < rings[0].length; i += 2) {
      x0 = Math.min(x0, rings[0][i]); x1 = Math.max(x1, rings[0][i]); y0 = Math.min(y0, rings[0][i + 1]); y1 = Math.max(y1, rings[0][i + 1]);
    }
    return Math.max(1e-6, x1 - x0, y1 - y0);
  };
  const rootExtent = extentOf(entries[0].volume.rings);
  // Hidden hind legs (front views) take their front leg's resolution, so their drawing-view outline is
  // exactly the front leg's and the drawn silhouette is unchanged.
  const share = entries.map((e) => e.lp.role === 'head' || e.lp.role === 'torso' || e.lp.role === 'neck' ? 1
    : Math.min(1, Math.max(0.5, Math.sqrt(extentOf(e.volume.rings) / rootExtent))));
  const resolutionOf = (resolution: number, j: number) => Math.max(ANATOMY_MIN_RESOLUTION, Math.round(resolution * share[j]));
  const outlines = new Map<string, Float64Array[]>();
  const shapeOf = (resolution: number, j: number) => {
    const rings = entries[j].volume.rings, r = resolutionOf(resolution, j), key = `${j}:${r}`;
    let out = outlines.get(key);
    if (!out) {
      const tol = OUTLINE_TOLERANCE * Math.max(2, extentOf(rings) / r);
      out = rings.map((ring) => { const s = simplifyRing(ring, tol); return s.length >= 8 ? s : ring; });
      outlines.set(key, out);
    }
    return { componentIndex: j, rings: out, capIndices: new Uint32Array(0) };
  };
  // All parts share the triangle budget: coarsen every part's grid evenly rather than give up.
  // The inflate estimate runs under the built count for these small parts: calibrate it and step the
  // resolution down until the estimate fits, so the budget is met in one build instead of a rebuild.
  const estimateAt = (resolution: number) => ANATOMY_ESTIMATE_SCALE * entries.reduce((sum, e, j) =>
    sum + inflateMethod.estimateTriangles(shapeOf(resolution, j), { ...method, resolution: resolutionOf(resolution, j) }), 0);
  const budget = 0.95 * settings.limits.maxTriangles;
  if (opts.resolution === undefined) while (method.resolution > ANATOMY_MIN_RESOLUTION && estimateAt(method.resolution) > budget) method.resolution--;
  if (opts.debug) { layout.debug.volumes = []; layout.debug.joints = []; layout.debug.attachments = []; layout.debug.anchors = []; }
  let triangles = 0;
  for (let j = 0; j < entries.length; j++) {
    const e = entries[j], { lp, volume } = e;
    const side = sideOf(lp), anchor = anchorFor(lp);
    const parentIndex = lp.parent ? index.get(lp.parent) : undefined;
    const parent = parentIndex === undefined ? undefined : entries[parentIndex];
    e.z = parent?.z ?? 0;
    // Doc-px rigid shift along the part's own axis (an ear sunk into the head's curve), else zero.
    let sink = 0;
    if (parent) {
      // A global torso depth can float an ear or foot beyond the parent's thin local surface.
      // Sample the actual overlap near the pivot and use one rigid offset for the whole child.
      let parentHalf = parent.volume.localHalfDepthAt(lp.pivot[0], lp.pivot[1]);
      const reach = volume.inscribedRadius * scale * 0.5;
      for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]])
        parentHalf = Math.max(parentHalf, parent.volume.localHalfDepthAt(lp.pivot[0] + sx * reach, lp.pivot[1] + sy * reach));
      if (lp.role === 'head') {
        const a = headAttachment(volume, parent.volume, parentHalf, lp, controls, front, facing);
        e.z += a.forwardM;
        if (facing && a.forwardM) applied.push(`The head sits ${Math.round(Math.abs(a.forwardM) * 1000)} mm ${a.forwardM > 0 ? 'towards' : 'away from'} the viewer (three-quarter view).`);
        if (opts.debug) layout.debug.attachments!.push({
          partId: lp.id, parentId: parent.lp.id, treatment: volume.filletRadius > 0 ? 'blended' : 'pressed', pivot: [lp.pivot[0], lp.pivot[1]],
          forwardM: a.forwardM, forwardDir: [0, 0, 1], filletRadiusPx: volume.filletRadius * scale, overlapPx: volume.parentOverlapPx, minPenetrationM: a.minPenetrationM,
        });
      } else if (!front && lp.role === 'ear' && (side === 'near' || side === 'far')) {
        // Side-view ears stand apart on the head's round top, not on its thin outline: read the head's
        // depth a little inside the root, and set each ear well out towards its own side.
        const inward = parent.volume.inscribedRadius * scale * 0.4;
        const inner = parent.volume.localHalfDepthAt(lp.pivot[0] - lp.axis[0] * inward, lp.pivot[1] - lp.axis[1] * inward);
        const half = Math.max(parentHalf, inner);
        const offset = Math.max(0, Math.min(half - volume.halfDepth, 0.45 * P.overlapDepth * half));
        e.z += side === 'far' ? -offset : offset;
        // Out at that depth the round head has already curved down: sink the ear along its axis until
        // its root is inside the head, so it stands embedded instead of on a ridge above the surface.
        // Part overlap sets how deep: half the ear's depth inside at the default, its whole depth at most.
        const need = offset + Math.min(1, 2 * controls.partOverlap) * volume.halfDepth, maxSink = volume.inscribedRadius * scale * 1.2;
        for (sink = 0; sink < maxSink; sink += scale * 0.5)
          if (parent.volume.localHalfDepthAt(lp.pivot[0] - lp.axis[0] * sink, lp.pivot[1] - lp.axis[1] * sink) >= need) break;
        sink = Math.min(sink, maxSink);
      } else if (lp.role === 'leg' && (front || side === 'near' || side === 'far')) {
        const room = Math.max(0, parentHalf - volume.halfDepth * 0.6);
        const offset = Math.min(room, LIMB_DEPTH_SHARE * P.overlapDepth * parentHalf);
        const plain = side === 'far' || e.behind ? -1 : 1;
        // Three-quarter views: the plan's leg-root depth (-1 farthest .. 1 nearest), within the same safe range.
        const planned = turned?.legDepth[lp.id];
        e.z += offset * (planned === undefined ? plain : (1 - guidance) * plain + guidance * planned);
      }
    }
    // The fillet reads the parent's surface where this part's own depth placement put it. Ears stay
    // separate pointed volumes (their sink moves them off their drawn coordinates).
    volume.contact.parentHalfAt = parent && lp.role !== 'ear' ? parent.volume.lensHalfDepthAt : null;
    volume.contact.dz = parent ? parent.z - e.z : 0;
    const representative = opts.texture ? volume.representativeUV(opts.texture) : null;
    const g = inflateMethod.build(shapeOf(method.resolution, j), { ...method, resolution: resolutionOf(method.resolution, j) }, {
      frame, settings, drawingTexture: opts.texture ?? undefined, heightAt: volume.heightAt,
      backUVAt: () => representative,
      frontUVAt: (x, y) => volume.isDrawnAt(x, y) ? null : opts.texture ? volume.hiddenUVAt(x, y, opts.texture) ?? representative : representative,
    });
    for (let i = 0; i < g.positions.length; i += 3) {
      g.positions[i] -= dx + lp.axis[0] * sink * mpp; g.positions[i + 1] -= dy - lp.axis[1] * sink * mpp; g.positions[i + 2] += e.z;
    }
    triangles += g.indices.length / 3;
    // Far over budget: stop early; slightly over: finish, then rebuild coarser below.
    if (triangles > 3 * settings.limits.maxTriangles) return `The anatomical parts exceed the ${settings.limits.maxTriangles} triangle limit.`;
    const joints = new Uint16Array(g.positions.length / 3 * MAX_INFLUENCES), weights = new Float32Array(joints.length);
    let anchorPivot: [number, number] = [lp.pivot[0] - lp.axis[0] * sink, lp.pivot[1] - lp.axis[1] * sink];
    let pivot = world(...anchorPivot, e.z);
    let inferredRoot = false;
    const joint = parent ? jointFor(lp.role, front) : { kind: 'fixed' as const };
    const blend = parent ? volume.blendRadius * scale * mpp : 0;
    const maxAngle = joint.kind === 'ball' ? joint.swingDeg + joint.twistDeg :
      joint.kind === 'hinge' ? Math.max(Math.abs(joint.minDeg), Math.abs(joint.maxDeg)) : 0;
    let surface: ReturnType<typeof createJointSurface> | undefined;
    if (parentIndex !== undefined) {
      surface = surfaces.get(parentIndex);
      if (!surface) { surface = createJointSurface(meshes[parentIndex]); surfaces.set(parentIndex, surface); }
    }
    const drawnCoords = (i: number): [number, number] => [
      (g.positions[i] + dx) / mpp + frame.originX + lp.axis[0] * sink,
      frame.originY - (g.positions[i + 1] + dy) / mpp + lp.axis[1] * sink,
    ];
    if (lp.role === 'tail' && parent?.lp === root && surface && opts.inferTailRoot !== false) {
      const occluded = occlusion.relations.some((r) => r.front === root.id && r.back === lp.id
        && r.evidence === 'contour' && r.confidence >= CONTOUR_CONFIDENCE_THRESHOLD);
      const remote = rump.forwardX !== 0 && Math.abs(lp.pivot[0] - rump.point[0]) > rump.width * RUMP_JOIN_DISTANCE_SHARE;
      if (front || occluded || remote || turned) {
        const rootDepth = parent.z + (front || occluded || turned ? rump.depth : 0);
        // The rump anchor first; if rotating about it would pull the collar off the body (the visible join
        // is far from the anchor, e.g. a front-view tail drawn out to the side), step the root from the
        // anchor towards the visible join at the same rump depth. The first root that keeps the collar
        // attached is used, so the tail stays rooted behind the body as near the rump as is safe.
        let share = 0;
        for (const t of TAIL_ROOT_STEPS) {
          const point: [number, number] = [rump.point[0] + t * (lp.pivot[0] - rump.point[0]), rump.point[1] + t * (lp.pivot[1] - rump.point[1])];
          // Towards the outline the torso thins: keep the root inside its local depth there.
          const local = TAIL_ROOT_DEPTH_SHARE * parent.volume.localHalfDepthAt(point[0], point[1]);
          // Not behind (or, facing away, in front of) the torso there: not a rump root.
          if (t > 0 && local < TAIL_ROOT_MIN_DEPTH * Math.abs(rootDepth - parent.z)) continue;
          const depth = rootDepth < parent.z ? Math.max(rootDepth, parent.z - local) : Math.min(rootDepth, parent.z + local);
          const candidate = world(...point, t === 0 ? rootDepth : depth);
          if (tryTailShear(g, lp.centerline, pivot, candidate, world, (i) => volume.collarWeightAt(...drawnCoords(i)), surface, blend, maxAngle)) {
            inferredRoot = true; share = t; anchorPivot = point; pivot = candidate;
            break;
          }
        }
        if (inferredRoot) {
          inferred.push(share === 0 ? 'The tail is rooted at the rump; its depth eases back to the drawn depth along the tail.'
            : `The tail is rooted behind the body, ${Math.round(share * 100)} % of the way from the rump anchor to its visible join (nearer would loosen the joint); its depth eases back to the drawn depth along the tail.`);
          if (turned) applied.push('The tail is rooted at the rump at the three-quarter view\'s depth.');
        } else inferred.push('The tail keeps its drawn pivot because the rump placement would lose the attached collar at the joint limits.');
      }
    }
    // A hand-set pivot (AnatomyOverrides.pivots) is used only inside the part's own or its parent's volume:
    // a joint outside the body would swing the part loose. Collar weights below are computed about it.
    if (lp.pivotOverride && parent) {
      const [px, py] = lp.pivotOverride.point;
      const report = layout.debug.overrides?.find((o) => o.kind === 'pivot' && o.index === lp.pivotOverride!.index);
      if (volume.localHalfDepthAt(px, py) > 0 || parent.volume.localHalfDepthAt(px, py) > 0) {
        anchorPivot = [px, py];
        pivot = world(px, py, volume.localHalfDepthAt(px, py) > 0 ? e.z : parent.z);
        inferredRoot = true;
      } else if (report) {
        report.applied = false;
        report.reason = 'The pivot lies outside the part and its parent, so the drawn pivot was kept.';
      }
    }
    for (let v = 0; v < g.positions.length / 3; v++) {
      // The part's own drawing coordinates (before the sink shift) for its collar lookup.
      let parentWeight = parent ? volume.collarWeightAt(...drawnCoords(v * 3)) : 0;
      if (parentWeight > 0 && surface && maxAngle > 0) {
        const point: Vec3 = [g.positions[v * 3], g.positions[v * 3 + 1], g.positions[v * 3 + 2]];
        parentWeight = collarParentWeight(parentWeight, point, pivot, surface(point, blend), blend, maxAngle);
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
      attach: inferredRoot ? pivot : parent ? world(...anchorPivot, parent.z) : null,
      rotation: restRotation(lp.axis[0], -lp.axis[1]), length: length * mpp,
      joint, source: e.source,
      method: 'inflate', confidence: lp.confidence * (e.source === 'inferred' ? 0.8 : 1),
      blendRadius: blend, side, anchor, depthRank: depthRanks.get(lp.id), inferredRoot,
    });
    if (opts.debug) {
      const c = volume.crop;
      layout.debug.volumes!.push({ partId: lp.id, mode: volume.mode, ring: Float32Array.from(volume.rings[0]), inferred: volume.inferred.slice(),
        zones: { x: c.x, y: c.y, width: c.width, height: c.height, scale: c.scale, data: volume.zones.slice() }, halfDepthM: volume.halfDepth });
      if (lp.parent) layout.debug.joints!.push({ partId: lp.id, parentId: lp.parent, pivot: inferredRoot ? anchorPivot : [...lp.pivot], blendRadiusPx: volume.blendRadius * scale });
      layout.debug.anchors!.push({ partId: lp.id, anchor, drawnPivot: [...lp.pivot], pivot: [...anchorPivot] });
    }
  }
  if (opts.debug && triangles <= settings.limits.maxTriangles) layout.debug.missing = missingSilhouette(layout, entries.filter((e) => e.source === 'drawn').map((e) => e.volume));
  if (triangles > settings.limits.maxTriangles) {
    const next = Math.max(ANATOMY_MIN_RESOLUTION, Math.floor(method.resolution * Math.sqrt(0.85 * settings.limits.maxTriangles / triangles)));
    if (next >= method.resolution) return `The anatomical parts exceed the ${settings.limits.maxTriangles} triangle limit.`;
    return buildAnatomy(layout, settings, { ...opts, resolution: next });
  }
  inferred.push('Each part has its own round depth from its drawn width; hidden contours and local joint collars are inferred.');
  if (order.some((p) => p.role === 'leg')) inferred.push('Legs are placed within their parent volume with rigid near/far depth offsets.');
  if (opts.debug) layout.debug.occlusion = occlusion;
  const head = rig.find((p) => p.role === 'head');
  const tail = rig.find((p) => p.role === 'tail');
  const rumpWorld = tail?.inferredRoot ? tail.pivot : world(...rump.point, front ? rump.depth : 0);
  const hb = head && meshes[index.get(head.id)!].properties.bounds;
  const forward: Vec3 = hb && head ? [
    (hb.min[0] + hb.max[0]) / 2 - rumpWorld[0], (hb.min[1] + hb.max[1]) / 2 - rumpWorld[1],
    head.pivot[2] - rumpWorld[2],
  ] : [rump.forwardX, 0, 0];
  const length = Math.hypot(...forward);
  const orientation: NonNullable<AnatomyInfo['orientation']> = {
    forward: length > 0 ? [forward[0] / length, forward[1] / length, forward[2] / length] : [0, 0, 1],
    viewYawDeg: turned ? turned.info.view.yawDeg : 90 * rump.forwardX, confidence: head && layout.view !== 'unknown' ? layout.confidence : Math.min(0.25, layout.confidence),
  };
  if (turned) {
    applied.push(`Leg, head and rump depth follow the ${turned.info.view.label} viewpoint.`);
    inferred.push(`The drawing reads as a ${turned.info.view.label} view (${Math.round(turned.info.confidence * 100)} %): depth follows the reference body plan.`);
  }
  if (layout.reference && opts.debug && layout.debug.reference) {
    const built = new Set(entries.filter((e) => e.source === 'inferred').map((e) => e.lp.id));
    for (const b of layout.debug.reference.bones) if (b.status !== 'observed') b.status = b.partId && built.has(b.partId) ? 'inferred' : 'hidden';
  }
  const referenceInfo: AnatomyReference | undefined = layout.reference ? { ...layout.reference.info, guidance, applied } : undefined;
  return {
    parts: meshes, collision, notes, triangles,
    anatomy: { family: layout.family, view: layout.view, status: layout.status, confidence: layout.confidence,
      parts: rig, inferred, orientation, depthOrder: occlusion.order, ...(referenceInfo ? { reference: referenceInfo } : {}) },
  };
}

/** Minimum head-in-parent penetration as a share of the thinner volume's half-depth (0.15 to 0.5). */
export function headMinPenetrationShare(headOverlap: number): number { return 0.15 + 0.35 * headOverlap; }

/**
 * The head's depth offset towards the viewer and the depth it stays pressed into its parent. Front views
 * only: the head sits in front of the torso as the drawing shows it, by headForward of its safe range.
 * The safe range is the offset at which, where the two outlines overlap, the head's back would still be
 * minPenetration inside the parent's front over a quarter of the overlap (75th percentile, so one
 * thin rim pixel neither allows nor forbids it). At 1 the head is as far forward as it can be without floating.
 * In a side view the animal's forward direction is in the drawing plane: no offset, silhouette kept.
 */
function headAttachment(head: PartVolume, parent: PartVolume, parentHalf: number, lp: LayoutPart, c: AnatomyControls, front: boolean, facing?: number) {
  const minPenetrationM = headMinPenetrationShare(c.headOverlap) * Math.min(head.halfDepth, parentHalf);
  // v10, three-quarter views: the head is offset along the fitted facing (cos yaw × guidance), at
  // least headForward of the safe range; towards the viewer when the animal faces us, away otherwise.
  const share = front ? c.headForward : facing ? Math.sign(facing) * Math.max(c.headForward, Math.abs(facing)) : 0;
  if (share === 0 || (front && c.headForward <= 0)) return { forwardM: 0, minPenetrationM };
  const { crop } = head, sums: number[] = [];
  for (let y = 0; y < crop.height; y += 1) for (let x = 0; x < crop.width; x += 1) {
    if (!crop.mask[y * crop.width + x]) continue;
    const px = (x + crop.x + 0.5) * crop.scale, py = (y + crop.y + 0.5) * crop.scale;
    const behind = parent.localHalfDepthAt(px, py);
    if (behind > 0) sums.push(behind + head.localHalfDepthAt(px, py));
  }
  sums.sort((a, b) => a - b);
  const reach = sums.length ? sums[Math.floor(0.75 * (sums.length - 1))] : parentHalf + head.localHalfDepthAt(lp.pivot[0], lp.pivot[1]);
  return { forwardM: share * Math.max(0, reach - minPenetrationM), minPenetrationM };
}

/**
 * Shading continuity at contacts (normals only; positions untouched): near its parent's surface, a
 * part's normals lean towards the parent's, so light runs on across the crease instead of breaking
 * at it. Applied after the build, so changing it never rebuilds geometry. In place.
 */
export function smoothContactNormals(parts: MeshPart[], rig: AnatomyPart[], settings: ConversionSettings): void {
  const controls = anatomyControls(settings), P = volumeParameters(controls);
  if (controls.normalSmoothing <= 0) return;
  const byId = new Map(parts.map((p) => [p.id, p]));
  const surfaces = new Map<string, ReturnType<typeof createJointSurface>>();
  for (const a of rig) {
    const mesh = byId.get(a.meshPartId), parentRig = a.parent ? rig.find((q) => q.id === a.parent) : undefined;
    const parent = parentRig ? byId.get(parentRig.meshPartId) : undefined;
    const blend = a.blendRadius ?? 0;
    if (!mesh || !parent || !(blend > 0)) continue;
    let surface = surfaces.get(parent.id);
    if (!surface) { surface = createJointSurface(parent); surfaces.set(parent.id, surface); }
    const radius = Math.max(blend, P.flare > 0 ? blend * P.blendRadius : 0), n: Vec3 = [0, 0, 0];
    const pos = mesh.positions, nrm = mesh.normals;
    for (let v = 0; v < pos.length / 3; v++) {
      const distance = surface([pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]], radius, n);
      if (!(distance > 0 && distance < radius)) continue; // inside the parent (hidden) or beyond reach
      const t = 1 - distance / radius, w = controls.normalSmoothing * t * t;
      const nx = nrm[v * 3] * (1 - w) + n[0] * w, ny = nrm[v * 3 + 1] * (1 - w) + n[1] * w, nz = nrm[v * 3 + 2] * (1 - w) + n[2] * w;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-6) { nrm[v * 3] = nx / len; nrm[v * 3 + 1] = ny / len; nrm[v * 3 + 2] = nz / len; }
    }
  }
}

/** Analysis pixels of the drawn regions (labels > 0) that no part volume covers. */
function missingSilhouette(layout: AnatomyLayout, volumes: PartVolume[]): { width: number; height: number; data: Uint8Array } {
  const L = layout.debug.labels, covered = new Uint8Array(L.data.length);
  for (const v of volumes) {
    const c = v.crop;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++)
      if (c.mask[y * c.width + x]) covered[(y + c.y) * L.width + x + c.x] = 1;
  }
  const data = new Uint8Array(L.data.length);
  for (let i = 0; i < data.length; i++) data[i] = L.data[i] && !covered[i] ? 1 : 0;
  return { width: L.width, height: L.height, data };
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
  interiorUV: (x: number, y: number) => [number, number] | null, classes?: Uint8Array): number {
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
  // Recorded as outline ink: outline-coloured pixels in the band, and any mark or ambiguous pixel it recolours.
  if (classes) for (let i = 0; i < N; i++) if (fill[i] && (classes[i] >= 3 || (!classes[i] && outlineLike(i) && field.dist[cell(i % W, Math.floor(i / W))] > 0))) classes[i] = 2;
  // Each pixel (outside ones too: the rim samples just past the edge) takes its nearest part's colour.
  const owner = new Uint16Array(N), fills = new Map<number, [number, number, number] | null>();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = cell(x, y), label = field.nearest[c];
    owner[y * W + x] = label;
    if (!fills.has(label)) fills.set(label, interior(x, y));
  }
  inpaint(texture, fill, owner, markBoxes(decorations, W, H));
  return count;
}

/** Pixels inside the detected marks' boxes (eyes, whiskers, stripes): never a fill source first. */
function markBoxes(decorations: AnatomyLayout['debug']['decorations'], W: number, H: number): Uint8Array {
  const out = new Uint8Array(W * H);
  for (const { box: [bx, by, bw, bh] } of decorations)
    for (let y = Math.max(0, Math.floor(by) - 1); y < Math.min(H, Math.ceil(by + bh) + 1); y++)
      for (let x = Math.max(0, Math.floor(bx) - 1); x < Math.min(W, Math.ceil(bx + bw) + 1); x++) out[y * W + x] = 1;
  return out;
}

/**
 * Fills the marked pixels breadth-first from clean neighbours: first from the same part's pixels that
 * are not detected marks, so a whisker, nose or stripe touching the cleaned band is never smeared across
 * it (the steep rim of a volume stretches that band); then from the same part; then from anything.
 * Nearest-pixel filling keeps a part's local colour (an ear's orange rim, not its pink middle). Clears `mark`.
 */
function inpaint(texture: RasterImage, mark: Uint8Array, owner: Uint16Array, avoid: Uint8Array): void {
  const W = texture.width, N = W * texture.height, d = texture.data, queue = new Int32Array(N);
  for (let pass = 0; pass < 3; pass++) {
    let head = 0, tail = 0;
    for (let i = 0; i < N; i++) if (!mark[i] && (pass > 0 || !avoid[i])) {
      const x = i % W;
      if ((x && mark[i - 1]) || (x < W - 1 && mark[i + 1]) || (i >= W && mark[i - W]) || (i < N - W && mark[i + W])) queue[tail++] = i;
    }
    while (head < tail) {
      const i = queue[head++], x = i % W;
      for (const j of [x ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (j < 0 || j >= N || !mark[j] || (pass < 2 && owner[j] !== owner[i])) continue;
        mark[j] = 0;
        d[4 * j] = d[4 * i]; d[4 * j + 1] = d[4 * i + 1]; d[4 * j + 2] = d[4 * i + 2]; d[4 * j + 3] = d[4 * i + 3];
        queue[tail++] = j;
      }
    }
  }
}

/**
 * Removes the construction ink the child drew between body parts (head/body, legs, tail, ears) from the
 * texture, at texture resolution. The segmentation seams say where such lines can be; colour says which
 * pixels are the line: pixels near a seam lying on the colour ramp from the part's own fill towards the
 * measured line colour, grown along the stroke (a cut can sit off the stroke's centre) and out over its
 * anti-aliased fringe. Each erased pixel takes the colour of the nearest clean pixel of its OWN part, so
 * no colour crosses a join and no halo of another part is left. Eyes, stripes and other marks that do
 * not lie on a seam, and colours off that ramp (pink inner ears, a cream muzzle), are kept. The layout's
 * seams and labels are only read. In place; returns the number of pixels recoloured.
 */
export function eraseBoundaryInk(texture: RasterImage, field: ThicknessField, inkPx: number, labels: AnatomyLayout['debug']['labels'],
  decorations: AnatomyLayout['debug']['decorations'], interiorUV: (x: number, y: number) => [number, number] | null, classes?: Uint8Array): number {
  const W = texture.width, H = texture.height, N = W * H, d = texture.data, k = field.scale;
  const FW = labels.width, FH = labels.height, L = labels.data;
  const cell = (x: number, y: number) => Math.min(FH - 1, Math.floor(y / k)) * FW + Math.min(FW - 1, Math.floor(x / k));
  const seam = new Uint8Array(FW * FH);
  let seams = 0;
  for (let i = 0; i < FW * FH; i++) {
    const a = L[i];
    if (!a) continue;
    const x = i % FW;
    if ((x < FW - 1 && L[i + 1] && L[i + 1] !== a) || (i + FW < FW * FH && L[i + FW] && L[i + FW] !== a)) {
      seam[i] = 1; seams++;
      if (x < FW - 1) seam[i + 1] = 1;
      if (i + FW < FW * FH) seam[i + FW] = 1;
    }
  }
  if (!seams) return 0;
  const seamD2 = squaredDistance(seam, FW, FH);
  const line = Math.max(2, inkPx);
  // Seed band: the stroke the seam was cut through. Reach: how far the stroke may run from the cut.
  const seedBand = (line / 2 + 1.5) / k + 0.75, reach = (2 * line + 4) / k + 1;
  // Fill colour per part (cached by label): the most common colour deep inside it.
  const fills = new Map<number, [number, number, number] | null>();
  const fillOf = (x: number, y: number, label: number) => {
    let c = fills.get(label);
    if (c === undefined) {
      const uv = interiorUV(x, y);
      c = uv ? (() => { const p = 4 * (Math.min(H - 1, Math.floor(uv[1] * H)) * W + Math.min(W - 1, Math.floor(uv[0] * W))); return [d[p], d[p + 1], d[p + 2]] as [number, number, number]; })() : null;
      fills.set(label, c);
    }
    return c;
  };
  const labelAt = new Uint16Array(N), near = new Uint8Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = cell(x, y), i = y * W + x;
    labelAt[i] = L[c];
    if (L[c] && seamD2[c] <= reach * reach) near[i] = seamD2[c] <= seedBand * seedBand ? 2 : 1;
  }
  // The line colour: the most common colour in the seed band that clearly differs from its part's fill.
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i < N; i++) if (near[i] === 2) {
    const x = i % W, f = fillOf(x, (i - x) / W, labelAt[i]), p = 4 * i;
    if (!f || Math.abs(d[p] - f[0]) + Math.abs(d[p + 1] - f[1]) + Math.abs(d[p + 2] - f[2]) < 90) continue;
    const key = (d[p] >> 4) * 256 + (d[p + 1] >> 4) * 16 + (d[p + 2] >> 4);
    const e = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += d[p]; e.g += d[p + 1]; e.b += d[p + 2];
    bins.set(key, e);
  }
  const top = [...bins.values()].sort((a, b) => b.n - a.n)[0];
  if (!top || top.n < 4) return 0; // a filled drawing without drawn joins: nothing to remove
  const ink = [top.r / top.n, top.g / top.n, top.b / top.n];
  // Per part: its fill colour and the ramp fill → line colour (0 fill, 1 line).
  let maxLabel = 0;
  for (let i = 0; i < FW * FH; i++) if (L[i] > maxLabel) maxLabel = L[i];
  const fillR = new Float64Array(maxLabel + 1), fillG = new Float64Array(maxLabel + 1), fillB = new Float64Array(maxLabel + 1);
  const rampLen2 = new Float64Array(maxLabel + 1);
  for (let i = 0; i < N; i++) {
    const label = labelAt[i];
    if (!label || rampLen2[label]) continue;
    const x = i % W, f = fillOf(x, (i - x) / W, label);
    const len2 = f ? (ink[0] - f[0]) ** 2 + (ink[1] - f[1]) ** 2 + (ink[2] - f[2]) ** 2 : 0;
    // No fill, or line and fill alike (the join is invisible already): -1, never ink.
    rampLen2[label] = f && len2 >= 60 * 60 ? len2 : -1;
    if (f) { fillR[label] = f[0]; fillG[label] = f[1]; fillB[label] = f[2]; }
  }
  const keep = new Uint8Array(N);
  for (const dec of decorations) {
    const [bx, by, bw, bh] = dec.box;
    // A "mark" within reach of a join is the join's own drawn line (the analysis can take it for one).
    if (seamD2[cell(bx + bw / 2, by + bh / 2)] <= (reach + Math.min(bw, bh) / 2 / k) ** 2) continue;
    for (let y = Math.max(0, Math.floor(by)); y < Math.min(H, Math.ceil(by + bh)); y++)
      for (let x = Math.max(0, Math.floor(bx)); x < Math.min(W, Math.ceil(bx + bw)); x++) keep[y * W + x] = 1;
  }
  // Classify each pixel once: 2 = line core, 1 = partial ink (anti-aliased fringe), 0 = neither.
  const inkClass = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const label = labelAt[i], len2 = rampLen2[label];
    if (!label || len2 <= 0) continue;
    const p = 4 * i, vr = ink[0] - fillR[label], vg = ink[1] - fillG[label], vb = ink[2] - fillB[label];
    const cr = d[p] - fillR[label], cg = d[p + 1] - fillG[label], cb = d[p + 2] - fillB[label];
    const t = (cr * vr + cg * vg + cb * vb) / len2;
    const or = cr - t * vr, og = cg - t * vg, ob = cb - t * vb, off2 = or * or + og * og + ob * ob;
    inkClass[i] = t > 0.45 && off2 < 70 * 70 ? 2 : t > 0.08 && off2 < 90 * 90 ? 1 : 0;
  }
  const isCore = (i: number) => inkClass[i] === 2;
  const mark = new Uint8Array(N), queue = new Int32Array(N);
  let head = 0, tail = 0;
  // Seeds: line pixels on the cut, and line pixels where a join line meets the outer outline (a cut
  // can sit a stroke or two away from the drawn line; a construction line runs outline to outline,
  // an eye does not).
  const rim = (line + 1.5) / k;
  for (let i = 0; i < N; i++) {
    if (!near[i] || keep[i]) continue;
    const x = i % W;
    if ((near[i] === 2 || field.dist[cell(x, (i - x) / W)] <= rim) && isCore(i)) { mark[i] = 1; queue[tail++] = i; }
  }
  while (head < tail) {
    const i = queue[head++], x = i % W;
    for (const j of [x ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
      if (j < 0 || j >= N || mark[j] || keep[j] || !near[j] || !isCore(j)) continue;
      mark[j] = 1; queue[tail++] = j;
    }
  }
  // A stroke that continues removed join ink at two ends far apart (a body's outline drawn on through
  // an overlapping head) is a join line too, wherever its middle lies. A mouth, a whisker or a stripe
  // meets the join lines at most at one end.
  const seen = new Uint8Array(N), comp: number[] = [];
  for (let s0 = 0; s0 < N; s0++) {
    if (seen[s0] || mark[s0] || keep[s0] || !labelAt[s0] || !isCore(s0)) continue;
    comp.length = 0; comp.push(s0); seen[s0] = 1;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let c = 0; c < comp.length && comp.length < N / 50; c++) {
      const i = comp[c], x = i % W;
      for (const j of [x ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (j < 0 || j >= N || seen[j] || keep[j] || !labelAt[j]) continue;
        if (mark[j]) { const y = (i - x) / W; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); continue; }
        if (!isCore(j)) continue;
        seen[j] = 1; comp.push(j);
      }
    }
    if (comp.length >= N / 50 || !Number.isFinite(minX) || Math.hypot(maxX - minX, maxY - minY) < 6 * line) continue;
    for (const i of comp) { mark[i] = 1; queue[tail++] = i; }
  }
  // Anti-aliased fringe: up to two pixels of partial ink round the stroke, never a kept mark.
  let ring = queue.slice(0, tail);
  for (let pass = 0; pass < 2; pass++) {
    const next: number[] = [];
    for (const i of ring) {
      const x = i % W;
      for (const j of [x ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (j < 0 || j >= N || mark[j] || keep[j] || !labelAt[j]) continue;
        if (inkClass[j]) { mark[j] = 1; next.push(j); }
      }
    }
    ring = Int32Array.from(next);
  }
  let count = 0;
  for (let i = 0; i < N; i++) count += mark[i];
  if (classes) for (let i = 0; i < N; i++) {
    const label = labelAt[i];
    if (mark[i]) classes[i] = 1;
    else if (!label || rampLen2[label] <= 0) continue;
    else if (keep[i]) {
      // A kept mark's own ink: anything clearly off its part's fill colour.
      const p = 4 * i;
      if (Math.abs(d[p] - fillR[label]) + Math.abs(d[p + 1] - fillG[label]) + Math.abs(d[p + 2] - fillB[label]) >= 60) classes[i] = 3;
    } else if (near[i] && inkClass[i] === 2) classes[i] = 4;
  }
  if (!count) return 0;
  // Fill from the clean fill colour of the same part first: no colour crosses the join.
  inpaint(texture, mark, labelAt, markBoxes(decorations, W, H));
  return count;
}
