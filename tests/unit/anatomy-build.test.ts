import { describe, expect, test } from 'vitest';
import { toEngineData } from '../../src/engine/io/project';
import { codes, item, sameBytes, settingsFor } from './helpers';
import { reconstruct } from '../../src/engine/reconstruct';
import type { AnatomyPart, ConversionResult, DrawingDocument, MeshPart, Vec3 } from '../../src/engine/types';
import { createDocument } from '../../src/engine/raster/rasterize';
import { defaultSettings } from '../../src/engine/settings';
import { buildAnatomy } from '../../src/engine/anatomy/build';
import type { AnatomyLayout, LayoutPart } from '../../src/engine/anatomy/layout';
import { labelComponents } from '../../src/engine/pipeline/mask';
import { traceRings } from '../../src/engine/pipeline/contours';

const SYNTHETIC = ['anatomy-outline-dog', 'anatomy-filled-cat', 'anatomy-overlap-dog', 'anatomy-front-cat',
  'anatomy-two-leg-dog', 'anatomy-decorated-dog', 'anatomy-oversized-head', 'anatomy-messy-gap'];

function run(id: string, extra: Record<string, unknown> = {}): ConversionResult {
  const g = item(id);
  return reconstruct({ drawing: g.document, assets: g.assets, settings: settingsFor(g), category: g.category, ...extra });
}

function meshFor(r: Pick<ConversionResult, 'parts' | 'anatomy'>, part: AnatomyPart): MeshPart {
  const mesh = r.parts.find((m) => m.id === part.meshPartId);
  expect(mesh, `${part.id} mesh`).toBeDefined();
  return mesh!;
}

/** Rasterize actual projected triangles, including all independent and inferred volumes. */
function projection(parts: MeshPart[], reference: { properties: { bounds: MeshPart['properties']['bounds'] } | null }, resolution = 128): Uint8Array {
  const b = reference.properties!.bounds, w = b.max[0] - b.min[0], h = b.max[1] - b.min[1];
  const out = new Uint8Array(resolution * resolution);
  for (const p of parts) for (let t = 0; t < p.indices.length; t += 3) {
    const v = [p.indices[t], p.indices[t + 1], p.indices[t + 2]];
    const x = v.map((i) => (p.positions[3 * i] - b.min[0]) / w * resolution);
    const y = v.map((i) => (p.positions[3 * i + 1] - b.min[1]) / h * resolution);
    const den = (y[1] - y[2]) * (x[0] - x[2]) + (x[2] - x[1]) * (y[0] - y[2]);
    if (Math.abs(den) < 1e-8) continue;
    for (let iy = Math.max(0, Math.floor(Math.min(...y))); iy < Math.min(resolution, Math.ceil(Math.max(...y))); iy++) {
      for (let ix = Math.max(0, Math.floor(Math.min(...x))); ix < Math.min(resolution, Math.ceil(Math.max(...x))); ix++) {
        const a = ((y[1] - y[2]) * (ix + 0.5 - x[2]) + (x[2] - x[1]) * (iy + 0.5 - y[2])) / den;
        const c = ((y[2] - y[0]) * (ix + 0.5 - x[2]) + (x[0] - x[2]) * (iy + 0.5 - y[2])) / den;
        if (a >= -1e-6 && c >= -1e-6 && a + c <= 1 + 1e-6) out[iy * resolution + ix] = 1;
      }
    }
  }
  return out;
}

function verifySkin(r: Pick<ConversionResult, 'parts' | 'anatomy'>, p: AnatomyPart): void {
  const mesh = meshFor(r, p), skin = mesh.skin!, own = r.anatomy!.parts.indexOf(p);
  const parent = r.anatomy!.parts.findIndex((q) => q.id === p.parent);
  expect(skin, `${p.id} skin`).toBeDefined();
  const n = mesh.positions.length / 3;
  expect(skin.joints.length).toBe(n * 4);
  expect(skin.weights.length).toBe(n * 4);
  let ownVertices = 0;
  for (let v = 0; v < n; v++) {
    let sum = 0, ownWeight = 0;
    for (let k = 0; k < 4; k++) {
      const j = skin.joints[4 * v + k], w = skin.weights[4 * v + k];
      expect(Number.isFinite(w) && w >= 0 && w <= 1, `${p.id} weight`).toBe(true);
      expect(j).toBeLessThan(r.anatomy!.parts.length);
      if (w > 0) expect(j === own || j === parent, `${p.id} only own/parent influences`).toBe(true);
      if (j === own) ownWeight += w;
      sum += w;
    }
    expect(sum).toBeCloseTo(1, 4);
    if (ownWeight > 0.999) ownVertices++;
  }
  expect(ownVertices, `${p.id} owns vertices outside its collar`).toBeGreaterThan(0);
}

/** Deliberately hand-labelled: these test the 3D seam without changing the frozen 2D analysis. */
function roundAnimal(species: 'cat' | 'dog', front: boolean) {
  const W = 180, H = 180, mpp = 0.005, labels = new Uint16Array(W * H);
  const [hx, hy, hr] = front ? [90, 55, 27] : [122, 65, 25];
  const ellipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
  const specs: { id: string; role: LayoutPart['role']; parent: string | null; pivot: [number, number]; axis: [number, number]; inside: (x: number, y: number) => boolean }[] = [
    { id: 'torso', role: 'torso', parent: null, pivot: front ? [90, 100] : [85, 95], axis: [0, 1], inside: (x, y) => front ? ellipse(x, y, 90, 100, 34, 45) : ellipse(x, y, 85, 95, 50, 30) },
    { id: 'head', role: 'head', parent: 'torso', pivot: front ? [90, 74] : [111, 80], axis: front ? [0, -1] : [0.7, -0.7], inside: (x, y) => ellipse(x, y, hx, hy, hr, hr) },
    { id: 'leg-front-near', role: 'leg', parent: 'torso', pivot: front ? [110, 130] : [115, 115], axis: [0, 1], inside: (x, y) => Math.abs(x - (front ? 110 : 115)) < 6 && y >= (front ? 130 : 115) && y <= 162 },
    { id: 'leg-back-near', role: 'leg', parent: 'torso', pivot: front ? [70, 130] : [55, 115], axis: [0, 1], inside: (x, y) => Math.abs(x - (front ? 70 : 55)) < 6 && y >= (front ? 130 : 115) && y <= 162 },
    { id: 'ear-left', role: 'ear', parent: 'head', pivot: [hx - 15, hy - 19], axis: [-0.2, -1], inside: (x, y) => ellipse(x, y, hx - 15, hy - hr, species === 'cat' ? 5 : 7, species === 'cat' ? 14 : 11) },
    { id: 'ear-right', role: 'ear', parent: 'head', pivot: [hx + 15, hy - 19], axis: [0.2, -1], inside: (x, y) => ellipse(x, y, hx + 15, hy - hr, species === 'cat' ? 5 : 7, species === 'cat' ? 14 : 11) },
    { id: 'tail', role: 'tail', parent: 'torso', pivot: front ? [60, 110] : [39, 100], axis: [-0.7, -0.7], inside: (x, y) => front ? ellipse(x, y, 53, 102, 6, 22) : ellipse(x, y, 32, 91, 6, 20) },
  ];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const torso = specs[0].inside(x + 0.5, y + 0.5), head = specs[1].inside(x + 0.5, y + 0.5);
    if (torso) labels[y * W + x] = 1;
    // Both retain drawn arcs, and both lose a shallow cap at their shared cut.
    if (head && (!torso || y < (front ? 74 : 80))) labels[y * W + x] = 2;
    for (let j = 2; j < specs.length; j++) if (specs[j].inside(x + 0.5, y + 0.5)) labels[y * W + x] = j + 1;
  }
  const parts: LayoutPart[] = specs.map((s, j): LayoutPart => {
    const data = Uint8Array.from(labels, (v) => +(v === j + 1)), mask = { width: W, height: H, data };
    const cc = labelComponents(mask, 1, true), rings = traceRings(Float32Array.from(data), mask, null, 0.5, cc.label, 1).filter((r) => !r.isHole).sort((a, b) => b.area - a.area).map((r) => r.points);
    expect(rings.length, `${s.id} fixture region`).toBe(1);
    const parentLabel = specs.findIndex((p) => p.id === s.parent) + 1;
    const touches = (i: number) => {
      const x = Math.floor(rings[0][i]), y = Math.floor(rings[0][i + 1]);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < H && labels[(y + dy) * W + x + dx] === parentLabel) return true;
      return false;
    };
    const runs: number[][] = []; let run: number[] = [];
    if (parentLabel) {
      // Start outside the shared arc so a cut that straddles ring[0] remains a single run.
      let start = 0;
      while (start < rings[0].length && touches(start)) start += 2;
      for (let k = 0; k < rings[0].length; k += 2) {
        const i = (start + k) % rings[0].length;
        if (touches(i)) run.push(rings[0][i], rings[0][i + 1]);
        else if (run.length) { runs.push(run); run = []; }
      }
      if (run.length) runs.push(run);
    }
    const cuts = runs.filter((r) => r.length >= 4).sort((a, b) => b.length - a.length).map((r) => Float64Array.from(r));
    if (s.parent) expect(cuts.length, `${s.id} fixture cut`).toBeGreaterThan(0);
    const tip: [number, number] = s.role === 'leg' ? [s.pivot[0], 162] : [s.pivot[0] + s.axis[0] * 20, s.pivot[1] + s.axis[1] * 20];
    const axisLength = Math.hypot(...s.axis);
    return { id: s.id, role: s.role, parent: s.parent, pivot: s.pivot, axis: [s.axis[0] / axisLength, s.axis[1] / axisLength], rings, cuts, confidence: 0.95, cue: 'ink-enclosed', centerline: s.role === 'leg' || s.role === 'tail' ? Float64Array.from([...s.pivot, ...tip]) : null, widths: s.role === 'leg' || s.role === 'tail' ? Float64Array.from([12, 12]) : null };
  });
  const texture = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
  for (let i = 0; i < labels.length; i++) texture.data.set(labels[i] === 2 ? [220, 140, 60, 255] : [100, 170, 110, 255], i * 4);
  // Place the face mark inside the head/torso overlap: the completed torso must never sample it.
  const eye: [number, number] = [hx + (front ? 7 : -8), hy + (front ? 14 : 12)];
  for (let y = eye[1] - 2; y <= eye[1] + 2; y++) for (let x = eye[0] - 2; x <= eye[0] + 2; x++) texture.data.set([10, 10, 10, 255], (y * W + x) * 4);
  const layout: AnatomyLayout = {
    family: 'quadruped', view: front ? 'front' : 'side-right', status: 'full', confidence: 0.95, parts, hiddenLegsLikely: !front,
    boundaryInk: { width: W, height: H, scale: 1, data: new Uint8Array(W * H) }, notes: [],
    debug: { labels: { width: W, height: H, data: labels }, regions: parts.map((p, j) => ({ partId: p.id, outline: Float32Array.from(p.rings[0]), areaPx: labels.reduce((n, v) => n + +(v === j + 1), 0), cue: p.cue })), decorations: [{ kind: 'eye', box: [eye[0] - 2, eye[1] - 2, 5, 5] }], boundaryInkPx: 0 },
  };
  const settings = settingsFor(item('anatomy-outline-dog'));
  const built = buildAnatomy(layout, settings, { inferHiddenLegs: true, frame: { metersPerPixel: mpp, originX: 90, originY: 163, docWidth: W, docHeight: H }, dx: 0, dy: 0, texture, debug: true });
  expect(typeof built, `${species} ${layout.view} build`).not.toBe('string');
  if (typeof built === 'string') throw new Error(built);
  return { built, layout, labels, mpp, W, H, hr, eye, texture };
}

/** Intersections of an orthographic drawing-view ray with a mesh, retaining interpolated UVs. */
function samplesAt(p: MeshPart, x: number, y: number): { z: number; u: number; v: number }[] {
  const out: { z: number; u: number; v: number }[] = [];
  for (let t = 0; t < p.indices.length; t += 3) {
    const [a, b, c] = [p.indices[t], p.indices[t + 1], p.indices[t + 2]], pos = p.positions;
    const den = (pos[3 * b + 1] - pos[3 * c + 1]) * (pos[3 * a] - pos[3 * c]) + (pos[3 * c] - pos[3 * b]) * (pos[3 * a + 1] - pos[3 * c + 1]);
    if (Math.abs(den) < 1e-12) continue;
    const u = ((pos[3 * b + 1] - pos[3 * c + 1]) * (x - pos[3 * c]) + (pos[3 * c] - pos[3 * b]) * (y - pos[3 * c + 1])) / den;
    const v = ((pos[3 * c + 1] - pos[3 * a + 1]) * (x - pos[3 * c]) + (pos[3 * a] - pos[3 * c]) * (y - pos[3 * c + 1])) / den;
    if (u < -1e-7 || v < -1e-7 || u + v > 1 + 1e-7) continue;
    const w = 1 - u - v;
    out.push({ z: u * pos[3 * a + 2] + v * pos[3 * b + 2] + w * pos[3 * c + 2], u: u * p.uvs[2 * a] + v * p.uvs[2 * b] + w * p.uvs[2 * c], v: u * p.uvs[2 * a + 1] + v * p.uvs[2 * b + 1] + w * p.uvs[2 * c + 1] });
  }
  return out.sort((a, b) => a.z - b.z);
}

function rotate(point: Vec3, pivot: Vec3, axis: Vec3, degrees: number): Vec3 {
  const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), length = Math.hypot(...axis);
  const [nx, ny, nz] = axis.map((n) => n / length), [x, y, z] = point.map((n, k) => n - pivot[k]);
  const dot = nx * x + ny * y + nz * z;
  return [pivot[0] + x * c + (ny * z - nz * y) * s + nx * dot * (1 - c), pivot[1] + y * c + (nz * x - nx * z) * s + ny * dot * (1 - c), pivot[2] + z * c + (nx * y - ny * x) * s + nz * dot * (1 - c)];
}

function worldAxis(part: AnatomyPart, axis: Vec3): Vec3 {
  const [qx, qy, qz, qw] = part.rotation, [x, y, z] = axis;
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx];
}

/** Distance from a point to the parent solid; a buried collar vertex has distance zero. */
function outsideDistance(p: MeshPart, q: Vec3): number {
  const hits = samplesAt(p, q[0], q[1]);
  if (hits.length >= 2 && q[2] >= hits[0].z - 1e-7 && q[2] <= hits[hits.length - 1].z + 1e-7) return 0;
  let nearest = Infinity;
  const segment = (a: Vec3, b: Vec3) => {
    const d = b.map((n, k) => n - a[k]), len = d.reduce((n, v) => n + v * v, 0);
    const t = Math.max(0, Math.min(1, q.reduce((n, v, k) => n + (v - a[k]) * d[k], 0) / (len || 1)));
    return Math.hypot(...q.map((v, k) => v - a[k] - t * d[k]));
  };
  for (let t = 0; t < p.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => Array.from(p.positions.slice(p.indices[t + k] * 3, p.indices[t + k] * 3 + 3)) as Vec3);
    const u = b.map((n, k) => n - a[k]), v = c.map((n, k) => n - a[k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], n2 = n.reduce((s, k) => s + k * k, 0);
    if (n2 > 1e-20) {
      const distance = q.reduce((s, k, i) => s + (k - a[i]) * n[i], 0) / n2;
      const projected = q.map((k, i) => k - distance * n[i]);
      const signs = [[a, b], [b, c], [c, a]].map(([e, f]) => {
        const d = f.map((k, i) => k - e[i]), r = projected.map((k, i) => k - e[i]);
        return (d[1] * r[2] - d[2] * r[1]) * n[0] + (d[2] * r[0] - d[0] * r[2]) * n[1] + (d[0] * r[1] - d[1] * r[0]) * n[2];
      });
      if (signs.every((s) => s >= -1e-14)) nearest = Math.min(nearest, Math.abs(distance) * Math.sqrt(n2));
    }
    nearest = Math.min(nearest, segment(a, b), segment(b, c), segment(c, a));
  }
  return nearest;
}

describe('anatomical build', () => {
  for (const species of ['cat', 'dog'] as const) for (const front of [false, true]) {
    test(`${species} ${front ? 'front' : 'side'}: round independent volumes, hidden colour and local collars`, () => {
      const f = roundAnimal(species, front), { built, layout, mpp, W, H } = f;
      const headPart = built.anatomy.parts.find((p) => p.role === 'head')!, torsoPart = built.anatomy.parts.find((p) => p.role === 'torso')!;
      const head = meshFor(built, headPart), torso = meshFor(built, torsoPart);
      expect(head).not.toBe(torso);
      for (const p of built.anatomy.parts) {
        const mesh = meshFor(built, p);
        expect(mesh.validation.closed && mesh.validation.manifold && mesh.validation.outwardOriented, p.id).toBe(true);
        verifySkin(built, p);
      }
      const hb = head.properties.bounds;
      expect((hb.max[2] - hb.min[2]) / 2, 'head has its own round depth').toBeGreaterThanOrEqual(0.6 * f.hr * mpp);
      if (front) expect((hb.max[2] + hb.min[2]) / 2, 'front head sits forward').toBeGreaterThan(0);
      const volumes = layout.debug.volumes!;
      expect(volumes?.length).toBe(built.anatomy.parts.length);
      for (const p of [headPart, torsoPart]) {
        const v = volumes.find((v) => v.partId === p.id)!;
        expect(v.mode, `${p.id} hidden contour`).toBe('completed');
        expect(v.ring.length / 2).toBe(v.inferred.length);
        expect(v.inferred.some((n) => n === 1)).toBe(true);
        expect(v.ring.every(Number.isFinite)).toBe(true);
      }
      let overlapDepth = 0;
      for (let v = 0; v < torso.positions.length; v += 3) {
        const x = Math.floor(torso.positions[v] / mpp + 90), y = Math.floor(163 - torso.positions[v + 1] / mpp);
        if (x >= 0 && y >= 0 && x < W && y < H && f.labels[y * W + x] === 2) overlapDepth = Math.max(overlapDepth, Math.abs(torso.positions[v + 2]));
      }
      expect(overlapDepth, 'torso remains a volume behind the head').toBeGreaterThan(mpp);
      const bounds = { min: [-90 * mpp, (163 - H) * mpp, -1] as Vec3, max: [(W - 90) * mpp, 163 * mpp, 1] as Vec3 };
      const projected = projection(built.parts, { properties: { bounds } }, W);
      let union = 0, different = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const drawn = +(f.labels[y * W + x] > 0), actual = projected[(H - 1 - y) * W + x];
        if (drawn || actual) union++;
        if (drawn !== actual) different++;
      }
      expect(different / union, 'completed pixels stay behind the drawn silhouette').toBeLessThan(0.025);
      const eyeHits = samplesAt(head, (f.eye[0] + 0.5 - 90) * mpp, (163 - f.eye[1] - 0.5) * mpp);
      expect(eyeHits.length, 'eye ray intersects head front and back').toBeGreaterThanOrEqual(2);
      const colour = (s: typeof eyeHits[number]) => {
        const x = Math.max(0, Math.min(W - 1, Math.floor(s.u * W))), y = Math.max(0, Math.min(H - 1, Math.floor(s.v * H)));
        return Array.from(f.texture.data.slice((y * W + x) * 4, (y * W + x) * 4 + 3));
      };
      expect(colour(eyeHits[eyeHits.length - 1]).reduce((a, b) => a + b), 'head front retains the eye').toBeLessThan(100);
      expect(colour(eyeHits[0]).reduce((a, b) => a + b), 'head back has representative colour').toBeGreaterThan(200);
      const hiddenHits = samplesAt(torso, (f.eye[0] + 0.5 - 90) * mpp, (163 - f.eye[1] - 0.5) * mpp);
      expect(hiddenHits.length, 'completed torso lies behind the facial mark').toBeGreaterThanOrEqual(2);
      for (const hit of hiddenHits) expect(colour(hit).reduce((a, b) => a + b), 'hidden torso uses its own colour on both sides').toBeGreaterThan(200);
      for (const mesh of built.parts) for (let v = 0; v < mesh.uvs.length; v += 2) {
        const x = mesh.uvs[v] * W, y = mesh.uvs[v + 1] * H;
        if (Math.abs(x - f.eye[0] - 0.5) > 2.5 || Math.abs(y - f.eye[1] - 0.5) > 2.5) continue;
        expect(mesh.anatomyId, 'face pixels belong only to head').toBe('head');
        expect(mesh.positions[v / 2 * 3 + 2], 'face pixels are on +z side').toBeGreaterThan((hb.max[2] + hb.min[2]) / 2);
      }
      expect(layout.debug.joints?.length).toBe(built.anatomy.parts.length - 1);
      for (const p of built.anatomy.parts) if (p.parent) {
        const mesh = meshFor(built, p), parent = meshFor(built, built.anatomy.parts.find((q) => q.id === p.parent)!);
        const joint = layout.debug.joints!.find((j) => j.partId === p.id)!;
        expect(joint.parentId).toBe(p.parent);
        expect(joint.blendRadiusPx * mpp).toBeCloseTo(p.blendRadius!, 5);
        const poses: { axis: Vec3; angle: number }[] = p.joint.kind === 'hinge'
          ? [p.joint.minDeg, p.joint.maxDeg].map((angle) => ({ axis: p.joint.kind === 'hinge' ? p.joint.axis : [0, 0, 1] as Vec3, angle }))
          : p.joint.kind === 'ball' ? [{ axis: [1, 0, 0], angle: p.joint.swingDeg }, { axis: [1, 0, 0], angle: -p.joint.swingDeg }, { axis: [0, 1, 0], angle: p.joint.twistDeg }, { axis: [0, 1, 0], angle: -p.joint.twistDeg }] : [];
        const skin = mesh.skin!, own = built.anatomy.parts.indexOf(p), parentBone = built.anatomy.parts.findIndex((q) => q.id === p.parent);
        const collar: { point: Vec3; childWeight: number }[] = [];
        for (let v = 0; v < mesh.positions.length / 3; v++) {
          let ownWeight = 0, parentWeight = 0;
          for (let k = 0; k < 4; k++) { if (skin.joints[4 * v + k] === own) ownWeight += skin.weights[4 * v + k]; if (skin.joints[4 * v + k] === parentBone) parentWeight += skin.weights[4 * v + k]; }
          if (parentWeight > 1e-5 && ownWeight > 1e-5) collar.push({ point: Array.from(mesh.positions.slice(v * 3, v * 3 + 3)) as Vec3, childWeight: ownWeight });
        }
        if (poses.length) expect(collar.length, `${p.id} has a weighted collar`).toBeGreaterThan(0);
        // Exercise all collar vertices at every published limit; buried points are inside the solid.
        for (const pose of poses) for (const c of collar) {
          const turned = rotate(c.point, p.pivot, worldAxis(p, pose.axis), pose.angle);
          const skinned = c.point.map((v, k) => v + c.childWeight * (turned[k] - v)) as Vec3;
          expect(outsideDistance(parent, skinned), `${p.id} collar at ${pose.angle} degrees`).toBeLessThanOrEqual(p.blendRadius! + mpp);
        }
      }
    }, 120_000);
  }

  for (const id of SYNTHETIC) {
    test(`${id}: closed parts and a valid rig`, () => {
      const r = run(id);
      expect(r.ok).toBe(true);
      expect(r.reconstruction?.anatomy).toBe('built');
      expect(r.reconstruction?.animationReadiness).toBe('rig');
      expect(r.reconstruction?.capabilities.articulated).toBe(true);
      const a = r.anatomy!;
      expect(r.parts.length).toBe(a.parts.length);
      expect(new Set(a.parts.map((p) => p.meshPartId)).size).toBe(a.parts.length);
      for (const p of a.parts) {
        expect(p.meshPartId).toBe(`part-${p.id}`);
        expect(meshFor(r, p).anatomyId).toBe(p.id);
        expect(p.method).toBe('inflate');
        verifySkin(r, p);
      }
      for (const p of r.parts) {
        expect(p.validation.closed && p.validation.manifold && p.validation.outwardOriented, p.anatomyId).toBe(true);
        expect(p.properties.volume.available).toBe(true);
      }
      // The lab's worker transfers every array; a buffer shared between parts makes postMessage throw.
      const bufs = r.parts.flatMap((p) => [p.positions.buffer, p.normals.buffer, p.uvs.buffer, p.indices.buffer, ...(p.skin ? [p.skin.joints.buffer, p.skin.weights.buffer] : [])]);
      expect(new Set(bufs).size).toBe(bufs.length);
      const ids = new Set(a.parts.map((p) => p.id));
      expect(a.parts.filter((p) => p.parent === null).length).toBe(1);
      const b = r.properties!.bounds;
      const slack = 0.02;
      for (const p of a.parts) {
        if (p.parent) expect(ids.has(p.parent), `${p.id} parent`).toBe(true);
        expect(r.parts.some((m) => m.id === p.meshPartId)).toBe(true);
        expect(Math.hypot(...p.rotation)).toBeCloseTo(1, 6);
        for (let k = 0; k < 3; k++) {
          expect(p.pivot[k]).toBeGreaterThanOrEqual(b.min[k] - slack);
          expect(p.pivot[k]).toBeLessThanOrEqual(b.max[k] + slack);
        }
        expect(p.length).toBeGreaterThan(0);
      }
      // Every child mesh reaches its parent's mesh: their bounding boxes overlap.
      for (const p of a.parts) if (p.parent) {
        const c = r.parts.find((m) => m.id === p.meshPartId)!.properties.bounds;
        const q = r.parts.find((m) => m.id === a.parts.find((x) => x.id === p.parent)!.meshPartId)!.properties.bounds;
        for (let k = 0; k < 3; k++) expect(c.min[k] <= q.max[k] && q.min[k] <= c.max[k], `${p.id} touches ${p.parent}`).toBe(true);
        const parentArea = (q.max[0] - q.min[0]) * (q.max[1] - q.min[1]);
        const cover = Math.max(0, Math.min(c.max[0], q.max[0]) - Math.max(c.min[0], q.min[0])) *
          Math.max(0, Math.min(c.max[1], q.max[1]) - Math.max(c.min[1], q.min[1]));
        expect(cover / parentArea, `${p.id} does not absorb its parent`).toBeLessThan(0.6);
        expect(p.blendRadius, `${p.id} local collar`).toBeGreaterThan(0);
      }
    }, 60_000);
  }

  test('hidden legs: far legs in side views with two drawn legs; hind legs at the hips in front views', () => {
    for (const id of SYNTHETIC) {
      const a = run(id).anatomy!;
      const inferred = a.parts.filter((p) => p.source === 'inferred');
      for (const p of inferred) {
        expect(p.role).toBe('leg');
        if (a.view === 'front') {
          expect(p.id, id).toMatch(/^leg-back-(left|right)$/);
          expect(p.anchor).toBe('hip');
        } else expect(p.id).toMatch(/-far$/);
      }
      if (a.view === 'front') expect(inferred.length, id).toBe(a.parts.filter((p) => /^leg-front-/.test(p.id)).length);
      if (inferred.length && a.view !== 'front') expect(a.inferred.some((s) => /far-side legs/.test(s))).toBe(true);
    }
    const plain = run('anatomy-front-cat', { settings: { ...settingsFor(item('anatomy-front-cat')), anatomy: { ...settingsFor(item('anatomy-front-cat')).anatomy!, referenceGuidance: 0 } } }).anatomy!;
    expect(plain.parts.some((p) => p.source === 'inferred')).toBe(false);
    const off = run('anatomy-two-leg-dog', { inferHiddenLegs: false }).anatomy!;
    expect(off.parts.some((p) => p.source === 'inferred')).toBe(false);
  }, 120_000);

  test('the assembled drawing-view silhouette is preserved by the independent volumes', () => {
    for (const id of ['anatomy-outline-dog', 'anatomy-filled-cat', 'anatomy-front-cat', 'anatomy-decorated-dog']) {
      const plain = run(id, { anatomy: 'off' }), r = run(id);
      const assembled = projection(r.parts, plain), drawn = projection(plain.parts, plain);
      let different = 0, union = 0;
      for (let i = 0; i < drawn.length; i++) { if (drawn[i] !== assembled[i]) different++; if (drawn[i] || assembled[i]) union++; }
      expect(different / union, id).toBeLessThan(0.035);
    }
  }, 120_000);

  test('legs keep their drawn thickness down to the foot (no pinched ends)', () => {
    for (const id of ['anatomy-outline-dog', 'anatomy-filled-cat']) {
      const r = run(id), a = r.anatomy!;
      a.parts.forEach((leg) => {
        if (leg.role !== 'leg' || leg.source !== 'drawn') return;
        const body = meshFor(r, leg);
        const verts: number[] = [];
        for (let v = 0; v < body.positions.length / 3; v++) verts.push(v);
        let y0 = Infinity, y1 = -Infinity;
        for (const v of verts) { y0 = Math.min(y0, body.positions[3 * v + 1]); y1 = Math.max(y1, body.positions[3 * v + 1]); }
        // Front-to-back depth in a horizontal slice of the leg.
        const depth = (lo: number, hi: number) => { let z0 = Infinity, z1 = -Infinity; for (const v of verts) { const y = (body.positions[3 * v + 1] - y0) / (y1 - y0); if (y >= lo && y <= hi) { z0 = Math.min(z0, body.positions[3 * v + 2]); z1 = Math.max(z1, body.positions[3 * v + 2]); } } return z1 - z0; };
        expect(depth(0.05, 0.25) / depth(0.4, 0.6), `${id} ${leg.id}`).toBeGreaterThan(0.75);
      });
    }
  }, 120_000);

  test('outline and join lines leave the texture; eyes and markings stay', () => {
    // anatomy-decorated-dog: black outlines on coloured parts, an eye at (478, 212), a red spot at (345, 275).
    const r = run('anatomy-decorated-dog'), t = r.texture!;
    const px = (x: number, y: number) => { const p = 4 * (y * t.width + x); return [t.data[p], t.data[p + 1], t.data[p + 2]]; };
    const dark = (c: number[]) => c[0] + c[1] + c[2] < 240;
    expect(dark(px(478, 212)), 'eye').toBe(true);
    const spot = px(345, 275);
    expect(spot[0] > 150 && spot[1] < 110, 'red spot').toBe(true);
    // The line the child drew across the top of a leg, where it joins the body.
    expect(dark(px(230, 365)), 'leg join line').toBe(false);
    // No black outline left anywhere on the silhouette band: count dark pixels outside the marks.
    const plain = run('anatomy-decorated-dog', { anatomy: 'off' }).texture!;
    let before = 0, after = 0;
    for (let i = 0; i < t.data.length; i += 4) {
      if (plain.data[i] + plain.data[i + 1] + plain.data[i + 2] < 120) before++;
      if (t.data[i] + t.data[i + 1] + t.data[i + 2] < 120) after++;
    }
    expect(after).toBeLessThan(before * 0.25);
  }, 60_000);

  test("anatomy 'off' and non-animal gallery categories keep identical geometry and texture", () => {
    const off = run('anatomy-outline-dog', { anatomy: 'off' });
    expect(off.reconstruction?.anatomy).toBe('off');
    expect(off.anatomy).toBeUndefined();
    expect(off.parts.length).toBe(1);
    for (const id of ['basketball', 'apple-stem', 'carrot-leaves']) {
      const on = run(id), disabled = run(id, { anatomy: 'off' });
      expect(on.reconstruction?.anatomy).toBeNull();
      expect(on.anatomy).toBeUndefined();
      expect(on.parts.length).toBe(disabled.parts.length);
      on.parts.forEach((p, i) => {
        for (const key of ['positions', 'normals', 'uvs', 'indices'] as const) expect(sameBytes(p[key], disabled.parts[i][key]), `${id} ${key}`).toBe(true);
      });
      expect(sameBytes(on.texture!.data, disabled.texture!.data), `${id} texture`).toBe(true);
    }
  }, 60_000);

  test('an unsegmentable dog falls back with ANATOMY_FALLBACK and a reason', () => {
    const doc: DrawingDocument = createDocument(600, 600);
    doc.layers[0].ops.push({ id: 'blob', kind: 'ellipse', cx: 300, cy: 300, rx: 200, ry: 150, rotation: 0, fill: [150, 110, 70, 255], stroke: null, strokeWidth: 0 });
    const g = item('anatomy-outline-dog');
    const r = reconstruct({ drawing: doc, settings: settingsFor(g), category: 'dog' });
    expect(r.ok).toBe(true);
    expect(r.reconstruction?.anatomy).toBe('fallback');
    expect(codes(r)).toContain('ANATOMY_FALLBACK');
    expect(r.parts.length).toBe(1);
    expect(r.reconstruction?.animationReadiness).toBe('static');
  }, 60_000);

  test('families without a template report ANATOMY_NOT_AVAILABLE', () => {
    const r = run('qd-bird-1');
    expect(r.reconstruction?.anatomy).toBe('unsupported');
    expect(codes(r)).toContain('ANATOMY_NOT_AVAILABLE');
  }, 60_000);

  test('lined cat and dog: both drawn ears are independent, tapered, embedded volumes', () => {
    for (const id of ['anatomy-lined-cat', 'anatomy-lined-dog']) {
      const r = run(id), a = r.anatomy!;
      expect(r.reconstruction?.anatomy, id).toBe('built');
      const ears = a.parts.filter((p) => p.role === 'ear');
      expect(ears.length, `${id}: both drawn ears survive`).toBe(2);
      const head = meshFor(r, a.parts.find((p) => p.role === 'head')!);
      for (const ear of ears) {
        const m = meshFor(r, ear), b = m.properties.bounds;
        expect(m.validation.closed && m.validation.manifold && m.validation.outwardOriented, `${id} ${ear.id} closed`).toBe(true);
        const depth = b.max[2] - b.min[2], span = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]);
        // A volume, not a sheet; not a ball either.
        expect(depth / span, `${id} ${ear.id} depth`).toBeGreaterThan(0.15);
        expect(depth / span, `${id} ${ear.id} not spherical`).toBeLessThan(0.65);
        // Thick root, thin tip: depth of the third nearest the pivot against the third farthest from it.
        const n = m.positions.length / 3, d = (v: number) => Math.hypot(m.positions[3 * v] - ear.pivot[0], m.positions[3 * v + 1] - ear.pivot[1]);
        const order = Array.from({ length: n }, (_, v) => v).sort((p, q) => d(p) - d(q));
        const zSpan = (vs: number[]) => Math.max(...vs.map((v) => m.positions[3 * v + 2])) - Math.min(...vs.map((v) => m.positions[3 * v + 2]));
        // A pointed cat ear tapers to its tip; a drooping dog ear is a flat lobe, well thinner than the head.
        if (id === 'anatomy-lined-cat') expect(zSpan(order.slice(-Math.floor(n / 6))), `${id} ${ear.id} tapers`).toBeLessThan(0.8 * zSpan(order.slice(0, Math.floor(n / 3))));
        else expect(depth, `${id} ${ear.id} flatter than the head`).toBeLessThan(0.5 * (head.properties.bounds.max[2] - head.properties.bounds.min[2]));
        // The root is buried in the head: the pivot lies within the head's bounds.
        const hb = head.properties.bounds;
        expect(ear.pivot[1] <= hb.max[1] && ear.pivot[1] >= hb.min[1], `${id} ${ear.id} root in head`).toBe(true);
      }
      if (id === 'anatomy-lined-cat') {
        // Side view: near and far ears stand apart on the round head.
        const z = ears.map((e) => { const b = meshFor(r, e).properties.bounds; return (b.max[2] + b.min[2]) / 2; });
        expect(Math.abs(z[0] - z[1]), 'ears apart in depth').toBeGreaterThan(0.2 * (head.properties.bounds.max[2] - head.properties.bounds.min[2]));
      }
    }
  }, 120_000);

  test('lined animals: construction lines leave the texture; eyes, whiskers, stripes and inner ears stay', () => {
    const sum = (t: { width: number; data: Uint8ClampedArray | Uint8Array }, x: number, y: number) => {
      let best = Infinity;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const p = 4 * ((y + dy) * t.width + x + dx); best = Math.min(best, t.data[p] + t.data[p + 1] + t.data[p + 2]);
      }
      return best;
    };
    const darkShare = (id: string) => {
      const t = run(id).texture!, plain = run(id, { anatomy: 'off' }).texture!;
      let before = 0, after = 0;
      for (let i = 0; i < t.data.length; i += 4) {
        if (plain.data[i] + plain.data[i + 1] + plain.data[i + 2] < 150) before++;
        if (t.data[i] + t.data[i + 1] + t.data[i + 2] < 150) after++;
      }
      return { t, share: after / before };
    };
    const cat = darkShare('anatomy-lined-cat');
    expect(cat.share, 'cat lines removed').toBeLessThan(0.15);
    expect(sum(cat.t, 468, 232), 'cat eye').toBeLessThan(150);
    expect(sum(cat.t, 490, 260), 'cat whisker').toBeLessThan(300);
    const stripe = cat.t.data.slice(4 * (285 * cat.t.width + 279), 4 * (285 * cat.t.width + 279) + 3);
    expect(stripe[0] < 180 && stripe[2] < 80, 'cat stripe').toBe(true);
    const pink = cat.t.data.slice(4 * (186 * cat.t.width + 421), 4 * (186 * cat.t.width + 421) + 3);
    expect(pink[0] > 200 && pink[2] > 140, 'inner ear').toBe(true);
    // The head/body and ear/head lines: where they were drawn, the surface takes the part colour.
    for (const [x, y] of [[412, 240], [430, 196], [470, 192], [370, 272]]) expect(sum(cat.t, x, y), `cat line at ${x},${y}`).toBeGreaterThan(300);
    const dog = darkShare('anatomy-lined-dog');
    expect(dog.share, 'dog lines removed').toBeLessThan(0.3);
    for (const [x, y] of [[275, 195], [325, 195], [300, 225]]) expect(sum(dog.t, x, y), `dog face ${x},${y}`).toBeLessThan(150);
    const muzzle = dog.t.data.slice(4 * (243 * dog.t.width + 300), 4 * (243 * dog.t.width + 300) + 3);
    expect(muzzle[0] > 220 && muzzle[2] > 160, 'cream muzzle').toBe(true);
  }, 120_000);

  test('the default triangle budget is 11,000; animals and fine meshes coarsen to fit it', () => {
    expect(defaultSettings().limits.maxTriangles).toBe(11000);
    for (const id of ['anatomy-outline-dog', 'anatomy-lined-cat', 'qd-banana-1']) {
      const r = run(id), tris = r.parts.reduce((s, p) => s + p.indices.length / 3, 0);
      expect(r.ok, id).toBe(true);
      expect(tris, id).toBeLessThanOrEqual(11000);
      if (id.startsWith('anatomy')) expect(r.reconstruction?.anatomy, id).toBe('built');
    }
    expect(run('qd-banana-1').diagnostics.repairs.some((x) => x.kind === 'triangle-budget')).toBe(true);
  }, 120_000);

  test('engine data carries the rig and part ids; output is deterministic', () => {
    const a = run('anatomy-front-cat'), b = run('anatomy-front-cat');
    const e = toEngineData(a);
    expect(e.formatVersion).toBe(10);
    expect(e.anatomy?.parts.length).toBe(a.anatomy!.parts.length);
    expect(e.parts.every((p) => typeof p.anatomyId === 'string')).toBe(true);
    // Timings differ run to run; everything else must be identical.
    const stable = (x: ReturnType<typeof toEngineData>) => JSON.stringify({ ...x, diagnostics: { ...x.diagnostics, timings: [], totalMs: 0 } });
    expect(stable(toEngineData(b))).toBe(stable(e));
  }, 60_000);
});
