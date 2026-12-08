/**
 * buildProfileSolid: vector profile -> render mesh, convex collision pieces and
 * construction-aware mass properties. Pure, synchronous, deterministic and never
 * throws. Mirrored by godot/addons/draw_to_3d/profile_builder.gd; conformance
 * fixtures in conformance/profile keep the two in step.
 */
import type { Diagnostic, Vec3 } from '../types';
import {
  cleanRing, hyp, mergeConvex, orient, perimeter, pointInRing, ringsIntersect, selfIntersects,
  signedArea, simplifyRing, triangulate,
} from './polygon';
import {
  PROFILE_FORMAT_VERSION, type ConstructionKind, type ConvexPiece, type ProfileMesh,
  type ProfileProperties, type ProfileRequest, type ProfileResult, type Pt,
} from './types';

const CLEAN_EPS = 1e-6;
const MIN_AREA = 1e-8;

function fail(diagnostics: Diagnostic[], kind: ConstructionKind): ProfileResult {
  return {
    ok: false, formatVersion: PROFILE_FORMAT_VERSION, construction: kind, outer: [], holes: [],
    mesh: { positions: [], normals: [], indices: [] }, collision: [], properties: null, anchors: {}, diagnostics,
  };
}

function finiteRing(r: unknown): r is Pt[] {
  if (!Array.isArray(r)) return false;
  for (const p of r) {
    if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return false;
  }
  return true;
}

export function buildProfileSolid(req: ProfileRequest): ProfileResult {
  const kind: ConstructionKind = req?.construction?.kind ?? 'solid';
  try {
    return build(req, kind);
  } catch (e) {
    return fail([{ severity: 'error', code: 'INTERNAL_ERROR', message: `Profile build failed: ${(e as Error)?.message ?? e}` }], kind);
  }
}

function build(req: ProfileRequest, requestedKind: ConstructionKind): ProfileResult {
  const diags: Diagnostic[] = [];
  const err = (code: string, message: string, suggestion?: string) => {
    diags.push({ severity: 'error', code, message, suggestion });
    return fail(diags, requestedKind);
  };
  if (!['solid', 'shell', 'open', 'panel'].includes(requestedKind)) return err('INVALID_PARAMETERS', `Unknown construction "${requestedKind}".`);
  const depth = req.depth;
  const density = req.densityKgPerM3;
  if (!Number.isFinite(depth) || depth <= 0) return err('INVALID_PARAMETERS', 'Depth must be a positive number of metres.');
  if (!Number.isFinite(density) || density <= 0) return err('INVALID_PARAMETERS', 'Density must be positive.');
  const wall = req.construction?.wall ?? 0;
  if ((requestedKind === 'shell' || requestedKind === 'open') && (!Number.isFinite(wall) || wall <= 0)) {
    return err('INVALID_PARAMETERS', 'Shell and open constructions need a positive wall thickness.');
  }
  const maxPoints = req.limits?.maxPoints ?? 512;
  const maxPieces = req.limits?.maxPieces ?? 256;
  const tol = req.simplifyTolerance ?? 0;
  const smoothCos = Math.cos(((req.smoothAngleDeg ?? 30) * Math.PI) / 180);
  const holesIn = req.holes ?? [];
  if (!finiteRing(req.outer) || !Array.isArray(holesIn) || !holesIn.every(finiteRing)) {
    return err('NON_FINITE', 'The outline contains a missing or non-finite coordinate.');
  }

  // ── Outer ring ──
  let outer = cleanRing(req.outer, CLEAN_EPS);
  if (outer.length < 3) return err('TOO_FEW_POINTS', 'The outline needs at least three distinct points.', 'Draw a closed shape.');
  if (tol > 0) {
    const simplified = cleanRing(simplifyRing(outer, tol), CLEAN_EPS);
    if (simplified.length >= 3 && !selfIntersects(simplified)) outer = simplified;
    else diags.push({ severity: 'info', code: 'SIMPLIFY_SKIPPED', message: 'Simplification was skipped for the outline because it would have made the outline invalid.' });
  }
  if (selfIntersects(outer)) return err('SELF_INTERSECTING', 'The outline crosses itself.', 'Redraw it so the line does not cross over itself.');
  if (Math.abs(signedArea(outer)) <= MIN_AREA) return err('TOO_SMALL', 'The outline encloses no area.', 'Draw a larger closed shape.');
  if (signedArea(outer) < 0) outer.reverse();

  // ── Holes ──
  const holes: Pt[][] = [];
  for (let h = 0; h < holesIn.length; h++) {
    let ring = cleanRing(holesIn[h], CLEAN_EPS);
    if (tol > 0 && ring.length >= 3) {
      const s = cleanRing(simplifyRing(ring, tol), CLEAN_EPS);
      if (s.length >= 3 && !selfIntersects(s)) ring = s;
    }
    let reason = '';
    if (ring.length < 3 || Math.abs(signedArea(ring)) <= MIN_AREA) reason = 'it encloses no area';
    else if (selfIntersects(ring)) reason = 'it crosses itself';
    else if (ringsIntersect(ring, outer) || !ring.every((p) => pointInRing(p, outer))) reason = 'it is not inside the outline';
    else {
      for (const other of holes) {
        if (ringsIntersect(ring, other) || pointInRing(ring[0], other) || pointInRing(other[0], ring)) { reason = 'it overlaps another hole'; break; }
      }
    }
    if (reason) {
      diags.push({ severity: 'warning', code: 'HOLE_DROPPED', message: `Hole ${h + 1} was ignored because ${reason}.` });
      continue;
    }
    if (signedArea(ring) > 0) ring.reverse();
    holes.push(ring);
  }
  let pointCount = outer.length;
  for (const h of holes) pointCount += h.length;
  if (pointCount > maxPoints) {
    return err('LIMIT_POINTS', `The outline has ${pointCount} points (limit ${maxPoints}).`, 'Simplify the drawing or raise the simplification tolerance.');
  }

  // ── Convex decomposition of the profile ──
  const tri = triangulate(outer, holes);
  if (tri.fallback) diags.push({ severity: 'warning', code: 'TRIANGULATION_FALLBACK', message: 'Part of the outline was nearly degenerate; a numerical fallback was used.' });
  const keptHoles: Pt[][] = [];
  for (let h = 0; h < holes.length; h++) {
    if (tri.droppedHoles.includes(h)) diags.push({ severity: 'warning', code: 'HOLE_DROPPED', message: `A hole could not be connected to the outline and was ignored.` });
    else keptHoles.push(holes[h]);
  }
  const convexIdx = mergeConvex(tri.points, tri.triangles);
  const convex: Pt[][] = convexIdx.map((poly) => dedupe(poly.map((i) => tri.points[i])));

  const half = depth / 2;
  let kind: ConstructionKind = requestedKind;
  const profileArea = Math.abs(signedArea(outer)) - keptHoles.reduce((s, h) => s + Math.abs(signedArea(h)), 0);
  let rimLength = perimeter(outer);
  for (const h of keptHoles) rimLength += perimeter(h);
  if ((kind === 'shell' || kind === 'open') && (depth <= 2 * wall * 1.05 || profileArea - rimLength * wall <= 0.1 * profileArea)) {
    diags.push({
      severity: 'warning', code: 'WALL_TOO_THICK',
      message: 'The wall is too thick for this shape to be hollow, so it was built solid.',
      suggestion: 'Use a thinner wall, or make the shape larger or wider.',
    });
    kind = 'solid';
  }

  // ── Collision pieces ──
  const pieces: ConvexPiece[] = [];
  const prisms: { poly: Pt[]; z0: number; z1: number; role: ConvexPiece['role'] }[] = [];
  if (kind === 'solid' || kind === 'panel') {
    for (const poly of convex) prisms.push({ poly, z0: -half, z1: half, role: 'body' });
  } else {
    for (const poly of convex) {
      prisms.push({ poly, z0: half - wall, z1: half, role: 'plate' });
      prisms.push({ poly, z0: -half, z1: -half + wall, role: 'plate' });
    }
    const openCos = Math.cos(((req.construction?.openAngleDeg ?? 45) * Math.PI) / 180);
    let opened = 0;
    let fallbacks = 0;
    const rings = [outer, ...keptHoles];
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      const n = ring.length;
      const normals: Pt[] = [];
      for (let i = 0; i < n; i++) normals.push(edgeNormal(ring[i], ring[(i + 1) % n]));
      const inner: Pt[] = [];
      for (let i = 0; i < n; i++) {
        const a = normals[(i - 1 + n) % n], b = normals[i];
        const sx = a[0] + b[0], sy = a[1] + b[1];
        const denom = 1 + a[0] * b[0] + a[1] * b[1];
        let ox: number, oy: number;
        if (denom >= 0.125) { ox = (wall * sx) / denom; oy = (wall * sy) / denom; }
        else {
          const len = hyp(sx, sy);
          if (len > 1e-9) { ox = (sx / len) * wall * 4; oy = (sy / len) * wall * 4; } else { ox = b[0] * wall; oy = b[1] * wall; }
        }
        inner.push([ring[i][0] - ox, ring[i][1] - oy]);
      }
      for (let i = 0; i < n; i++) {
        const nrm = normals[i];
        if (kind === 'open' && r === 0 && nrm[1] >= openCos) { opened++; continue; }
        const j = (i + 1) % n;
        let quad: Pt[] = [ring[i], ring[j], inner[j], inner[i]];
        if (!isConvexCCW(quad)) {
          fallbacks++;
          quad = [ring[i], ring[j], [ring[j][0] - nrm[0] * wall, ring[j][1] - nrm[1] * wall], [ring[i][0] - nrm[0] * wall, ring[i][1] - nrm[1] * wall]];
        }
        prisms.push({ poly: quad, z0: -half + wall, z1: half - wall, role: 'wall' });
      }
    }
    if (kind === 'open' && opened === 0) {
      diags.push({ severity: 'warning', code: 'NO_OPENING', message: 'No edge of the outline faces upward, so the container has no opening.', suggestion: 'Give the shape a flat or upward-facing top edge.' });
    }
    if (fallbacks > 0) {
      diags.push({ severity: 'info', code: 'WALL_MITER_FALLBACK', message: `${fallbacks} wall segment(s) at sharp corners used square ends instead of mitred joints.` });
    }
  }
  if (prisms.length > maxPieces) {
    return err('LIMIT_PIECES', `The shape needs ${prisms.length} collision pieces (limit ${maxPieces}).`, 'Simplify the outline.');
  }

  // ── Mass properties (exact for non-overlapping prisms) ──
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const p of outer) { minx = Math.min(minx, p[0]); maxx = Math.max(maxx, p[0]); miny = Math.min(miny, p[1]); maxy = Math.max(maxy, p[1]); }
  const ox = (minx + maxx) / 2, oy = (miny + maxy) / 2;
  let V = 0, Mx = 0, My = 0, Mz = 0, Sxx = 0, Syy = 0, Szz = 0, Sxy = 0, Sxz = 0, Syz = 0;
  for (const pr of prisms) {
    const m = polygonMoments(pr.poly, ox, oy);
    const H = pr.z1 - pr.z0;
    const vol = m.area * H;
    pieces.push({ points: prismPoints(pr.poly, pr.z0, pr.z1), volume: vol, role: pr.role });
    V += vol;
    Mx += m.sx * H;
    My += m.sy * H;
    Mz += m.area * (pr.z1 * pr.z1 - pr.z0 * pr.z0) / 2;
    Sxx += m.sxx * H;
    Syy += m.syy * H;
    Szz += m.area * (pr.z1 * pr.z1 * pr.z1 - pr.z0 * pr.z0 * pr.z0) / 3;
    Sxy += m.sxy * H;
    Sxz += m.sx * (pr.z1 * pr.z1 - pr.z0 * pr.z0) / 2;
    Syz += m.sy * (pr.z1 * pr.z1 - pr.z0 * pr.z0) / 2;
  }
  if (!(V > 0)) return err('TOO_SMALL', 'The shape has no material volume.');
  const cx = Mx / V, cy = My / V, cz = Mz / V;
  const rho = density;
  const Cxx = rho * (Sxx - V * cx * cx), Cyy = rho * (Syy - V * cy * cy), Czz = rho * (Szz - V * cz * cz);
  const Cxy = rho * (Sxy - V * cx * cy), Cxz = rho * (Sxz - V * cx * cz), Cyz = rho * (Syz - V * cy * cz);
  const inertia = [Cyy + Czz, -Cxy, -Cxz, -Cxy, Cxx + Czz, -Cyz, -Cxz, -Cyz, Cxx + Cyy];
  const enclosed = profileArea * depth;
  const properties: ProfileProperties = {
    bounds: { min: [minx, miny, -half], max: [maxx, maxy, half] },
    dimensions: [maxx - minx, maxy - miny, depth],
    profileArea,
    enclosedVolume: enclosed,
    materialVolume: V,
    interiorVolume: kind === 'shell' || kind === 'open' ? Math.max(0, enclosed - V) : 0,
    mass: rho * V,
    centerOfMass: [cx + ox, cy + oy, cz],
    inertiaTensor: inertia,
    surfaceArea: 2 * profileArea + rimLength * depth,
    frontalArea: (maxy - miny) * depth,
    topArea: (maxx - minx) * depth,
  };

  // ── Render mesh ──
  const mesh: ProfileMesh = { positions: [], normals: [], indices: [] };
  if (kind === 'solid' || kind === 'panel') {
    appendCaps(mesh, tri.points, tri.triangles, -half, half);
    for (const ring of [outer, ...keptHoles]) appendSides(mesh, ring, -half, half, smoothCos);
  } else {
    for (const pr of prisms) {
      const fan: number[] = [];
      for (let i = 1; i + 1 < pr.poly.length; i++) fan.push(0, i, i + 1);
      appendCaps(mesh, pr.poly, fan, pr.z0, pr.z1);
      appendSides(mesh, pr.poly, pr.z0, pr.z1, 2);
    }
  }

  const ax = (minx + maxx) / 2, ay = (miny + maxy) / 2;
  const anchors: Record<string, Vec3> = {
    center: [ax, ay, 0], '+x': [maxx, ay, 0], '-x': [minx, ay, 0],
    '+y': [ax, maxy, 0], '-y': [ax, miny, 0], '+z': [ax, ay, half], '-z': [ax, ay, -half],
  };
  return {
    ok: true, formatVersion: PROFILE_FORMAT_VERSION, construction: kind, outer, holes: keptHoles,
    mesh, collision: pieces, properties, anchors, diagnostics: diags,
  };
}

function dedupe(poly: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of poly) {
    const q = out[out.length - 1];
    if (q && q[0] === p[0] && q[1] === p[1]) continue;
    out.push(p);
  }
  if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  return out;
}

/** Outward normal of a ring edge (right of the travel direction). */
function edgeNormal(a: Pt, b: Pt): Pt {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = hyp(dx, dy);
  return len > 0 ? [dy / len, -dx / len] : [0, 0];
}

function isConvexCCW(poly: Pt[]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i++) if (!(orient(poly[i], poly[(i + 1) % n], poly[(i + 2) % n]) > 0)) return false;
  return true;
}

/** Area moments of a CCW polygon relative to (ox, oy): area, ∫x, ∫y, ∫x², ∫y², ∫xy. */
function polygonMoments(poly: Pt[], ox: number, oy: number) {
  let area = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const x0 = poly[i][0] - ox, y0 = poly[i][1] - oy;
    const x1 = poly[(i + 1) % n][0] - ox, y1 = poly[(i + 1) % n][1] - oy;
    const c = x0 * y1 - x1 * y0;
    area += c / 2;
    sx += ((x0 + x1) * c) / 6;
    sy += ((y0 + y1) * c) / 6;
    sxx += ((x0 * x0 + x0 * x1 + x1 * x1) * c) / 12;
    syy += ((y0 * y0 + y0 * y1 + y1 * y1) * c) / 12;
    sxy += ((x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c) / 24;
  }
  return { area, sx, sy, sxx, syy, sxy };
}

function prismPoints(poly: Pt[], z0: number, z1: number): number[] {
  const out: number[] = [];
  for (const p of poly) out.push(p[0], p[1], z1);
  for (const p of poly) out.push(p[0], p[1], z0);
  return out;
}

function appendCaps(mesh: ProfileMesh, points: Pt[], triangles: number[], z0: number, z1: number): void {
  const base = mesh.positions.length / 3;
  const ids = new Map<number, number>();
  const used: number[] = [];
  for (const i of triangles) if (!ids.has(i)) { ids.set(i, used.length); used.push(i); }
  for (const i of used) { mesh.positions.push(points[i][0], points[i][1], z1); mesh.normals.push(0, 0, 1); }
  for (const i of used) { mesh.positions.push(points[i][0], points[i][1], z0); mesh.normals.push(0, 0, -1); }
  const k = used.length;
  for (let t = 0; t < triangles.length; t += 3) {
    const a = ids.get(triangles[t])!, b = ids.get(triangles[t + 1])!, c = ids.get(triangles[t + 2])!;
    mesh.indices.push(base + a, base + b, base + c);
    mesh.indices.push(base + k + a, base + k + c, base + k + b);
  }
}

/** Side quads for one ring. smoothCos > 1 means always flat. */
function appendSides(mesh: ProfileMesh, ring: Pt[], z0: number, z1: number, smoothCos: number): void {
  const n = ring.length;
  const normals: Pt[] = [];
  for (let i = 0; i < n; i++) normals.push(edgeNormal(ring[i], ring[(i + 1) % n]));
  const vertexNormal = (edge: number, other: number): Pt => {
    const a = normals[edge], b = normals[other];
    if (a[0] * b[0] + a[1] * b[1] >= smoothCos) {
      const sx = a[0] + b[0], sy = a[1] + b[1];
      const len = hyp(sx, sy);
      if (len > 1e-12) return [sx / len, sy / len];
    }
    return a;
  };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const na = vertexNormal(i, (i - 1 + n) % n), nb = vertexNormal(i, j);
    const base = mesh.positions.length / 3;
    mesh.positions.push(ring[i][0], ring[i][1], z1, ring[j][0], ring[j][1], z1, ring[j][0], ring[j][1], z0, ring[i][0], ring[i][1], z0);
    mesh.normals.push(na[0], na[1], 0, nb[0], nb[1], 0, nb[0], nb[1], 0, na[0], na[1], 0);
    mesh.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
}
