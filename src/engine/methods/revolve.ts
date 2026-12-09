// Solids of revolution: ellipsoid (egg, melon), lathe (bottle, vase) and hollow lathe (cup, bowl).
// The drawn outline gives a radius at stations along a straight axis; the cross-section is a circle
// (or an ellipse when depthRatio != 1). Texture: orthographic front/back projection, like sphere.
import type { Diagnostic, EllipsoidSettings, LatheSettings, RevolveAxis } from '../types';
import type { ComponentShape, ConversionMethodImpl, MethodContext, PartGeometry } from './types';
import { MeshBuilder, polygonMoments, projectedMaterials, texU, texV, uvInset, worldX, worldY } from './shared';

export interface AxisFrame { ox: number; oy: number; ax: number; ay: number }

export interface Profile {
  axis: AxisFrame;
  /** Lateral offset of the axis from (ox, oy), along the perpendicular. */
  v0: number;
  u: number[];
  r: number[];
  /** Drawn outline area and the area of the revolved silhouette (document px²). */
  drawnArea: number;
  revolvedArea: number;
}

/** Long axis of the outline: unit vector pointing up the page (or right when horizontal). */
function axisFor(shape: ComponentShape, axis: RevolveAxis): AxisFrame {
  const m = polygonMoments([shape.rings[0]]);
  if (axis === 'vertical') return { ox: m.cx, oy: m.cy, ax: 0, ay: -1 };
  if (axis === 'horizontal') return { ox: m.cx, oy: m.cy, ax: 1, ay: 0 };
  const theta = 0.5 * Math.atan2(2 * m.ixy, m.ixx - m.iyy);
  let ax = Math.cos(theta), ay = Math.sin(theta);
  if (Math.abs(ay) > Math.abs(ax) ? ay > 0 : ax < 0) { ax = -ax; ay = -ay; }
  return { ox: m.cx, oy: m.cy, ax, ay };
}

/** Lateral extent of the outline across the line u = const: the interval containing the axis, else the widest. */
function crossing(rings: Float64Array[], a: AxisFrame, u: number, vAxis: number): [number, number] | null {
  const vs: number[] = [];
  const px = -a.ay, py = a.ax;
  for (const outer of rings) {
  const n = outer.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const xi = outer[2 * i] - a.ox, yi = outer[2 * i + 1] - a.oy, xj = outer[2 * j] - a.ox, yj = outer[2 * j + 1] - a.oy;
    const ui = xi * a.ax + yi * a.ay, uj = xj * a.ax + yj * a.ay;
    if ((ui > u) === (uj > u)) continue;
    const t = (u - ui) / (uj - ui);
    const vi = xi * px + yi * py, vj = xj * px + yj * py;
    vs.push(vi + t * (vj - vi));
  }
  }
  if (vs.length < 2) return null;
  vs.sort((p, q) => p - q);
  let best: [number, number] | null = null;
  for (let k = 0; k + 1 < vs.length; k += 2) {
    const iv: [number, number] = [vs[k], vs[k + 1]];
    if (iv[0] <= vAxis && vAxis <= iv[1]) return iv;
    if (!best || iv[1] - iv[0] > best[1] - best[0]) best = iv;
  }
  return best;
}

export function drawnProfile(shape: ComponentShape, axis: RevolveAxis, stations: number, flip = false): Profile | null {
  const outer = shape.rings[0];
  const a = axisFor(shape, axis);
  if (flip) { a.ax = -a.ax; a.ay = -a.ay; }
  const n = outer.length / 2;
  let umin = Infinity, umax = -Infinity;
  for (let i = 0; i < n; i++) {
    const u = (outer[2 * i] - a.ox) * a.ax + (outer[2 * i + 1] - a.oy) * a.ay;
    if (u < umin) umin = u; if (u > umax) umax = u;
  }
  const span = umax - umin;
  if (!(span > 1)) return null;
  const N = Math.max(8, stations);
  const eps = span * 1e-3;
  const us: number[] = [], lo: number[] = [], hi: number[] = [];
  const sample = (vAxis: number) => {
    us.length = 0; lo.length = 0; hi.length = 0;
    for (let i = 0; i <= N; i++) {
      const t = (1 - Math.cos((Math.PI * i) / N)) / 2;
      const u = Math.min(umax - eps, Math.max(umin + eps, umin + t * span));
      if (us.length && u - us[us.length - 1] < eps * 0.5) continue; // clamped ends coincide
      const c = crossing(shape.rings, a, u, vAxis);
      if (!c) continue;
      us.push(u); lo.push(c[0]); hi.push(c[1]);
    }
  };
  sample(0);
  if (us.length < 3) return null;
  // Axis on the median midline of the narrower rows: a handle or spout only ever makes rows wider, so the
  // narrowest 30% of rows (ignoring the thin tips) see the body alone. Weighted by length along the axis.
  const rows = us.map((u, i) => ({ m: (hi[i] + lo[i]) / 2, wd: hi[i] - lo[i], w: (us[Math.min(us.length - 1, i + 1)] - us[Math.max(0, i - 1)]) / 2 || 1e-9 }));
  const widest = Math.max(...rows.map((x) => x.wd));
  const body = rows.filter((x) => x.wd >= 0.25 * widest);
  const widths = body.map((x) => x.wd).sort((p, q) => p - q);
  const cut = (widths[Math.floor(widths.length * 0.3)] ?? widest) * 1.1;
  const mids = (body.length ? body : rows).filter((x) => x.wd <= cut || !body.length).sort((p, q) => p.m - q.m);
  const half = mids.reduce((s, x) => s + x.w, 0) / 2;
  let acc = 0, v0 = mids[0].m;
  for (const x of mids) { acc += x.w; if (acc >= half) { v0 = x.m; break; } }
  sample(v0);
  if (us.length < 3) return null;
  // Rows that reach further out on one side (a handle, a spout) use the near side's radius; nearly
  // symmetric rows (hand wobble) average both sides. Blended between 5% and 20% asymmetry, so the rows
  // where a handle joins the body don't bulge into a flange.
  const r = us.map((_, i) => {
    const left = v0 - lo[i], right = hi[i] - v0, avg = (hi[i] - lo[i]) / 2;
    const near = Math.max(0, Math.min(left, right));
    const t = Math.min(1, Math.max(0, (Math.abs(right - left) / Math.max(1e-9, avg) - 0.05) / 0.15));
    return avg + (near - avg) * t;
  });
  // A flat end (bottle base, cup rim) is cut by the extreme station at a slightly tilted edge: its
  // measured width collapses. A wide end whose last station suddenly drops keeps its neighbour's radius.
  const rmax = Math.max(...r), L = r.length;
  if (L > 2 && r[1] > 0.3 * rmax && r[0] < 0.2 * r[1]) r[0] = r[1];
  if (L > 2 && r[L - 2] > 0.3 * rmax && r[L - 1] < 0.2 * r[L - 2]) r[L - 1] = r[L - 2];
  let revolvedArea = 0;
  for (let i = 1; i < us.length; i++) revolvedArea += (us[i] - us[i - 1]) * (r[i] + r[i - 1]);
  return { axis: a, v0, u: us.slice(), r, drawnArea: polygonMoments([outer]).area, revolvedArea };
}

/** Perfect ellipse with the outline's area moments (same centre, axes and second moments). */
export function fittedProfile(shape: ComponentShape, stations: number): Profile | null {
  const m = polygonMoments([shape.rings[0]]);
  const a = axisFor(shape, 'principal');
  const tr = (m.ixx + m.iyy) / 2, dd = Math.sqrt(((m.ixx - m.iyy) / 2) ** 2 + m.ixy * m.ixy);
  const A = 2 * Math.sqrt(Math.max(0, tr + dd)), B = 2 * Math.sqrt(Math.max(0, tr - dd));
  if (!(A > 1 && B > 0.5)) return null;
  const N = Math.max(8, stations);
  const u: number[] = [], r: number[] = [];
  for (let i = 0; i <= N; i++) {
    const t = -Math.cos((Math.PI * i) / N);
    u.push(t * A); r.push(B * Math.sqrt(Math.max(0, 1 - t * t)));
  }
  return { axis: a, v0: 0, u, r, drawnArea: m.area, revolvedArea: Math.PI * A * B };
}

interface ProfilePoint { u: number; r: number; crease?: boolean }

interface RevolveResult { geometry: PartGeometry; loops: { u: number; r: number }[] }

/**
 * Revolves a profile path (u along the axis, r = radius) into a closed mesh. r = 0 points are poles.
 * `crease` duplicates the loop so the surfaces on either side get separate normals.
 */
function revolvePath(path: ProfilePoint[], p: Profile, M: number, depthRatio: number, ctx: MethodContext, inset: number): PartGeometry {
  const { frame } = ctx;
  const mpp = frame.metersPerPixel;
  const a = p.axis;
  const px = -a.ay, py = a.ax;
  const mb = new MeshBuilder();
  const point = (u: number, v: number) => [a.ox + u * a.ax + (p.v0 + v) * px, a.oy + u * a.ay + (p.v0 + v) * py] as const;
  // The outline stroke is `inset` wide measured along the outline normal; across a sloped wall that is
  // inset·sqrt(1 + slope²) in radius (capped), so shoulders and tapers skip the stroke too.
  const insetAt = (i: number) => {
    const a0 = path[Math.max(0, i - 1)], a1 = path[Math.min(path.length - 1, i + 1)];
    const du = a1.u - a0.u;
    const slope = Math.abs(du) > 1e-9 ? (a1.r - a0.r) / du : 0;
    return inset * Math.min(3, Math.sqrt(1 + slope * slope));
  };
  // Ends of the axis lie on the outline too: texture positions stay `inset` inside both ends.
  let uLo = Infinity, uHi = -Infinity;
  for (const q of path) { if (q.u < uLo) uLo = q.u; if (q.u > uHi) uHi = q.u; }
  const texAlong = (u: number) => (uHi - uLo > 2 * inset ? Math.min(uHi - inset, Math.max(uLo + inset, u)) : (uLo + uHi) / 2);
  const loop = (u: number, r: number, ins: number): number[] => {
    const tu = texAlong(u);
    if (r <= 0) {
      const [x, y] = point(u, 0);
      const [tx, ty] = point(tu, 0);
      return [mb.vertex(worldX(frame, x), worldY(frame, y), 0, texU(frame, tx), texV(frame, ty))];
    }
    const out: number[] = [];
    const ru = Math.max(0, r - ins);
    for (let j = 0; j < M; j++) {
      const t = (j / M) * Math.PI * 2;
      const c = Math.cos(t), s = Math.sin(t);
      const [x, y] = point(u, r * c);
      const [tx, ty] = point(tu, ru * c);
      out.push(mb.vertex(worldX(frame, x), worldY(frame, y), r * s * depthRatio * mpp, texU(frame, tx), texV(frame, ty)));
    }
    return out;
  };
  const band = (L1: number[], L2: number[]) => {
    for (let j = 0; j < M; j++) {
      const j1 = (j + 1) % M;
      const group = j < M / 2 ? 'front' : 'back';
      if (L1.length === 1 && L2.length === 1) continue;
      if (L1.length === 1) { mb.tri(group, L1[0], L2[j], L2[j1]); continue; }
      if (L2.length === 1) { mb.tri(group, L1[j], L2[0], L1[j1]); continue; }
      mb.tri(group, L1[j], L2[j], L2[j1]);
      mb.tri(group, L1[j], L2[j1], L1[j1]);
    }
  };
  let prev = loop(path[0].u, path[0].r, insetAt(0));
  for (let i = 1; i < path.length; i++) {
    const cur = loop(path[i].u, path[i].r, insetAt(i));
    band(prev, cur);
    prev = path[i].crease && path[i].r > 0 && i < path.length - 1 ? loop(path[i].u, path[i].r, insetAt(i)) : cur;
  }
  return mb.finish();
}

/** World point on the revolved surface (for collision hulls). */
function surfacePoint(p: Profile, u: number, r: number, t: number, depthRatio: number, ctx: MethodContext): [number, number, number] {
  const a = p.axis, f = ctx.frame;
  const px = -a.ay, py = a.ax;
  const v = r * Math.cos(t);
  const x = a.ox + u * a.ax + (p.v0 + v) * px, y = a.oy + u * a.ay + (p.v0 + v) * py;
  return [worldX(f, x), worldY(f, y), r * Math.sin(t) * depthRatio * f.metersPerPixel];
}

/** Convex pieces: one hull per band of stations (a stack of frustums). */
function bandHulls(p: Profile, rows: { u: number; r: number }[], depthRatio: number, ctx: MethodContext, maxBands = 10, angles = 12) {
  const out: { kind: 'convex-hull'; points: number[] }[] = [];
  const step = Math.max(1, Math.ceil((rows.length - 1) / maxBands));
  for (let i = 0; i < rows.length - 1; i += step) {
    const j = Math.min(rows.length - 1, i + step);
    const pts: number[] = [];
    for (let k = i; k <= j; k++) {
      const row = rows[k];
      if (row.r <= 0) { pts.push(...surfacePoint(p, row.u, 0, 0, depthRatio, ctx)); continue; }
      for (let q = 0; q < angles; q++) pts.push(...surfacePoint(p, row.u, row.r, (q / angles) * Math.PI * 2, depthRatio, ctx));
    }
    out.push({ kind: 'convex-hull', points: pts });
  }
  return out;
}

const POLE_FRACTION = 0.06;

/** Profile path for a closed solid: poles where the drawing narrows to a point, flat caps elsewhere. */
function solidPath(p: Profile): ProfilePoint[] {
  const rmax = Math.max(...p.r);
  const n = p.u.length;
  const path: ProfilePoint[] = [];
  const startPole = p.r[0] < POLE_FRACTION * rmax, endPole = p.r[n - 1] < POLE_FRACTION * rmax;
  path.push({ u: p.u[0], r: 0 });
  if (!startPole) path.push({ u: p.u[0], r: p.r[0], crease: true });
  for (let i = 1; i < n - 1; i++) path.push({ u: p.u[i], r: Math.max(p.r[i], 1e-3) });
  if (!endPole) path.push({ u: p.u[n - 1], r: p.r[n - 1], crease: true });
  path.push({ u: p.u[n - 1], r: 0 });
  return path;
}

/** A drawing that is mostly not round about any axis (a perspective cup, a side-on animal) is refused: revolving it would drop most of what was drawn. */
export const MIN_REVOLVED_FRACTION = 0.5;
function mostlyLost(p: Profile): string | null {
  if (p.drawnArea <= 0 || p.revolvedArea >= MIN_REVOLVED_FRACTION * p.drawnArea) return null;
  return `only about ${Math.round((p.revolvedArea / p.drawnArea) * 100)}% of the drawing is round about an axis, so revolving it would drop the rest.`;
}

function lostAreaNote(p: Profile, componentIndex: number): Diagnostic[] {
  if (p.drawnArea <= 0 || p.revolvedArea >= 0.88 * p.drawnArea) return [];
  const pct = Math.round((1 - p.revolvedArea / p.drawnArea) * 100);
  return [{ severity: 'info', code: 'FEATURES_NOT_REVOLVED', componentIndex,
    message: `About ${pct}% of the drawing (for example a handle or spout) is not round about the axis and is not part of the rotational body.`,
    suggestion: 'Choose a different axis, or use organic inflation to keep every part of the outline.' }];
}

function segmentsOf(s: { segments: number }): number {
  const M = Math.max(8, Math.round(s.segments));
  return M % 2 ? M + 1 : M;
}

// ─── Ellipsoid ──────────────────────────────────────────────────────────────

export const ellipsoidMethod: ConversionMethodImpl<EllipsoidSettings> = {
  id: 'ellipsoid',
  label: 'Ellipsoid / egg',
  singleComponent: true,

  check(shape, s) {
    const p = s.profile === 'fitted' ? fittedProfile(shape, 16) : drawnProfile(shape, s.axis, 16);
    if (!p) return 'The outline is too small or too thin to find an axis.';
    return mostlyLost(p);
  },

  estimateTriangles(_shape, s) { const M = segmentsOf(s); return M * (M + 2) * 2; },

  build(shape, s, ctx) {
    const M = segmentsOf(s);
    const p = (s.profile === 'fitted' ? fittedProfile(shape, M) : drawnProfile(shape, s.axis, M))!;
    // An ellipsoid is closed at both ends.
    const path: ProfilePoint[] = [{ u: p.u[0], r: 0 }];
    for (let i = 1; i < p.u.length - 1; i++) path.push({ u: p.u[i], r: Math.max(p.r[i], 1e-3) });
    path.push({ u: p.u[p.u.length - 1], r: 0 });
    const g = revolvePath(path, p, M, s.depthRatio, ctx, uvInset(shape));
    const rows = path.map((q) => ({ u: q.u, r: q.r }));
    g.collision = bandHulls(p, rows, s.depthRatio, ctx, 8);
    g.notes = s.profile === 'fitted'
      ? [{ severity: 'info', code: 'SHAPE_CORRECTED', componentIndex: shape.componentIndex, message: 'The outline was replaced by a perfect ellipse with the same size and direction.' }]
      : lostAreaNote(p, shape.componentIndex);
    return g;
  },

  materials(s, ctx) { return projectedMaterials(s, ctx); },
};

// ─── Lathe (solid or hollow) ────────────────────────────────────────────────

interface HollowPlan { outer: { u: number; r: number }[]; inner: { u: number; r: number }[]; capacityPx3: number; rimTrimmed: boolean }

function planHollow(p: Profile, wallPx: number): HollowPlan | string {
  const n = p.u.length;
  let top = n - 1;
  let rimTrimmed = false;
  if (p.r[top] < 1.5 * wallPx) {
    // A rim drawn in perspective (an ellipse on top) closes the outline over the opening. Cut the profile
    // at its widest point in the top 30%: that is the rim.
    const span = p.u[n - 1] - p.u[0];
    let k = -1;
    for (let i = n - 1; i >= 0 && p.u[i] >= p.u[n - 1] - 0.3 * span; i--) if (k < 0 || p.r[i] > p.r[k]) k = i;
    if (k > 2 && p.r[k] >= 1.5 * wallPx) { top = k; rimTrimmed = true; }
    else return `The opening is narrower than the walls are thick (opening radius ${p.r[top].toFixed(0)} px, wall ${wallPx.toFixed(0)} px).`;
  }
  const inner: { u: number; r: number }[] = [];
  const bottomU = p.u[0] + wallPx;
  for (let i = top; i >= 0; i--) {
    if (p.u[i] < bottomU) break;
    const i0 = Math.max(0, i - 1), i1 = Math.min(top, i + 1);
    const slope = (p.r[i1] - p.r[i0]) / Math.max(1e-9, p.u[i1] - p.u[i0]);
    const ri = p.r[i] - wallPx * Math.sqrt(1 + slope * slope);
    if (ri < 0.25 * wallPx) break;
    inner.push({ u: p.u[i], r: ri });
  }
  if (inner.length < 3) return 'The shape is too narrow for a cavity with walls of this thickness.';
  const outer = p.u.slice(0, top + 1).map((u, i) => ({ u, r: p.r[i] }));
  let cap = 0;
  for (let i = 1; i < inner.length; i++) {
    const r1 = inner[i - 1].r, r2 = inner[i].r, h = Math.abs(inner[i - 1].u - inner[i].u);
    cap += (Math.PI / 3) * h * (r1 * r1 + r1 * r2 + r2 * r2);
  }
  return { outer, inner, capacityPx3: cap, rimTrimmed };
}

export const latheMethod: ConversionMethodImpl<LatheSettings> = {
  id: 'lathe',
  label: 'Rotational solid / container',
  singleComponent: true,

  check(shape, s, ctx) {
    const p = drawnProfile(shape, s.axis, 24, s.hollow && s.openEnd === 'bottom');
    if (!p) return 'The outline is too small or too thin to find an axis.';
    const lost = mostlyLost(p);
    if (lost) return lost;
    if (s.hollow) {
      const plan = planHollow(p, s.wallThickness / ctx.frame.metersPerPixel);
      if (typeof plan === 'string') return plan;
    }
    return null;
  },

  estimateTriangles(_shape, s) { const M = segmentsOf(s); return M * (M + 4) * 2 * (s.hollow ? 2 : 1); },

  build(shape, s, ctx) {
    const M = segmentsOf(s);
    const p = drawnProfile(shape, s.axis, M, s.hollow && s.openEnd === 'bottom')!;
    const notes = lostAreaNote(p, shape.componentIndex);
    if (!s.hollow) {
      const path = solidPath(p);
      const g = revolvePath(path, p, M, s.depthRatio, ctx, uvInset(shape));
      g.collision = bandHulls(p, path.map((q) => ({ u: q.u, r: q.r })), s.depthRatio, ctx);
      g.notes = notes;
      return g;
    }
    const mpp = ctx.frame.metersPerPixel;
    const plan = planHollow(p, s.wallThickness / mpp) as HollowPlan;
    const o = plan.outer, inn = plan.inner;
    const rmax = Math.max(...p.r);
    const path: ProfilePoint[] = [{ u: o[0].u, r: 0 }];
    if (o[0].r >= POLE_FRACTION * rmax) path.push({ u: o[0].u, r: o[0].r, crease: true });
    for (let i = 1; i < o.length - 1; i++) path.push({ u: o[i].u, r: Math.max(o[i].r, 1e-3) });
    path.push({ u: o[o.length - 1].u, r: o[o.length - 1].r, crease: true });
    path.push({ u: inn[0].u, r: inn[0].r, crease: true });
    for (let i = 1; i < inn.length - 1; i++) path.push({ u: inn[i].u, r: inn[i].r });
    path.push({ u: inn[inn.length - 1].u, r: inn[inn.length - 1].r, crease: true });
    path.push({ u: inn[inn.length - 1].u, r: 0 });
    const g = revolvePath(path, p, M, s.depthRatio, ctx, uvInset(shape));
    g.capacity = plan.capacityPx3 * s.depthRatio * mpp * mpp * mpp;

    // Collision: the solid base below the cavity, then wall pieces per band and sector. The cavity stays empty.
    const coll: { kind: 'convex-hull'; points: number[] }[] = [];
    const cavityBottom = inn[inn.length - 1].u;
    const base: number[] = [];
    const A = 12;
    for (const row of o) {
      if (row.u > cavityBottom + 1e-9) break;
      for (let q = 0; q < A; q++) base.push(...surfacePoint(p, row.u, row.r, (q / A) * Math.PI * 2, s.depthRatio, ctx));
    }
    const rOuterAt = (u: number) => {
      for (let i = 1; i < o.length; i++) if (o[i].u >= u) {
        const t = (u - o[i - 1].u) / Math.max(1e-9, o[i].u - o[i - 1].u);
        return o[i - 1].r + t * (o[i].r - o[i - 1].r);
      }
      return o[o.length - 1].r;
    };
    for (let q = 0; q < A; q++) base.push(...surfacePoint(p, cavityBottom, rOuterAt(cavityBottom), (q / A) * Math.PI * 2, s.depthRatio, ctx));
    coll.push({ kind: 'convex-hull', points: base });
    const innerUp = inn.slice().reverse(); // bottom to rim
    const bands = Math.min(6, innerUp.length - 1);
    const sectors = 12;
    for (let b = 0; b < bands; b++) {
      const i0 = Math.round((b * (innerUp.length - 1)) / bands), i1 = Math.round(((b + 1) * (innerUp.length - 1)) / bands);
      for (let k = 0; k < sectors; k++) {
        const t0 = (k / sectors) * Math.PI * 2, t1 = ((k + 1) / sectors) * Math.PI * 2;
        const pts: number[] = [];
        for (const row of innerUp.slice(i0, i1 + 1)) {
          const ro = rOuterAt(row.u);
          for (const t of [t0, t1]) pts.push(...surfacePoint(p, row.u, row.r, t, s.depthRatio, ctx), ...surfacePoint(p, row.u, ro, t, s.depthRatio, ctx));
        }
        coll.push({ kind: 'convex-hull', points: pts });
      }
    }
    g.collision = coll;
    g.notes = plan.rimTrimmed
      ? [...notes, { severity: 'info', code: 'RIM_TRIMMED', componentIndex: shape.componentIndex,
        message: 'The top of the outline closes over the opening (a rim drawn in perspective), so the container was cut at its widest point near the top.' }]
      : notes;
    return g;
  },

  materials(s, ctx) { return projectedMaterials(s, ctx); },
};
