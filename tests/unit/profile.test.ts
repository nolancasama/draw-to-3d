import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildProfileSolid, computeProperties, validateMesh, type ProfileResult } from '../../src/engine';
import { profileCases } from './profileCases';

const codes = (r: ProfileResult) => r.diagnostics.map((d) => d.code);
const byId = (id: string) => buildProfileSolid(profileCases().find((c) => c.id === id)!.request);

/** Point-in-convex-piece test (hull of the piece's prism points). */
function insideAnyPiece(r: ProfileResult, p: [number, number, number]): boolean {
  for (const piece of r.collision) {
    const pts = piece.points;
    const n = pts.length / 6;
    const z1 = pts[2], z0 = pts[3 * n + 2];
    if (p[2] < Math.min(z0, z1) || p[2] > Math.max(z0, z1)) continue;
    let inside = true;
    for (let i = 0; i < n; i++) {
      const ax = pts[3 * i], ay = pts[3 * i + 1], bx = pts[3 * ((i + 1) % n)], by = pts[3 * ((i + 1) % n) + 1];
      if ((bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax) < -1e-12) { inside = false; break; }
    }
    if (inside) return true;
  }
  return false;
}

describe('profile solids', () => {
  it('rectangular solid: exact volume, mass, COM and box inertia', () => {
    const r = byId('rect-body');
    expect(r.ok).toBe(true);
    const p = r.properties!;
    expect(p.materialVolume).toBeCloseTo(4 * 1.2 * 1.8, 9);
    expect(p.mass).toBeCloseTo(4 * 1.2 * 1.8 * 600, 6);
    expect(p.centerOfMass[0]).toBeCloseTo(0, 9);
    expect(p.centerOfMass[1]).toBeCloseTo(0.9, 9);
    expect(p.centerOfMass[2]).toBeCloseTo(0, 9);
    const m = p.mass;
    expect(p.inertiaTensor[0]).toBeCloseTo((m * (1.2 ** 2 + 1.8 ** 2)) / 12, 6);
    expect(p.inertiaTensor[4]).toBeCloseTo((m * (4 ** 2 + 1.8 ** 2)) / 12, 6);
    expect(p.inertiaTensor[8]).toBeCloseTo((m * (4 ** 2 + 1.2 ** 2)) / 12, 6);
    expect(p.frontalArea).toBeCloseTo(1.2 * 1.8, 9);
    expect(r.collision.length).toBe(1);
  });

  it('solid render mesh is closed and agrees with the piece-based mass properties', () => {
    for (const id of ['rect-body', 'scoop', 'hook', 'body-with-holes', 'freehand-simplified', 'v-wedge']) {
      const r = byId(id);
      expect(r.ok, id).toBe(true);
      const v = validateMesh(r.mesh.positions, r.mesh.indices);
      expect(v.closed && v.manifold && v.outwardOriented, id).toBe(true);
      const density = profileCases().find((c) => c.id === id)!.request.densityKgPerM3;
      const mp = computeProperties(r.mesh.positions, r.mesh.indices, density, true);
      expect(mp.mass.available && mp.mass.value, id).toBeCloseTo(r.properties!.mass, 4);
      const com = (mp.centerOfMass as { value: number[] }).value;
      for (let k = 0; k < 3; k++) expect(com[k], id).toBeCloseTo(r.properties!.centerOfMass[k], 6);
      const I = (mp.inertiaTensor as { value: number[] }).value;
      for (let k = 0; k < 9; k++) expect(I[k], id).toBeCloseTo(r.properties!.inertiaTensor[k], 3);
    }
  });

  it('collision pieces are convex, cover the profile area and keep concave cavities empty', () => {
    const r = byId('scoop');
    let area = 0;
    for (const piece of r.collision) {
      const n = piece.points.length / 6;
      for (let i = 0; i < n; i++) {
        const a = i * 3, b = ((i + 1) % n) * 3, c = ((i + 2) % n) * 3;
        const pts = piece.points;
        expect((pts[b] - pts[a]) * (pts[c + 1] - pts[a + 1]) - (pts[b + 1] - pts[a + 1]) * (pts[c] - pts[a])).toBeGreaterThanOrEqual(-1e-12);
      }
      area += piece.volume / 1.8;
    }
    expect(area).toBeCloseTo(r.properties!.profileArea, 9);
    expect(r.collision.length).toBeGreaterThan(1);
    expect(insideAnyPiece(r, [0.8, 0.5, 0])).toBe(false); // inside the scoop's mouth
    expect(insideAnyPiece(r, [0.05, 0.5, 0])).toBe(true); // the scoop's back wall
  });

  it('holes stay empty in collision and reduce mass', () => {
    const r = byId('body-with-holes');
    expect(r.holes.length).toBe(2);
    expect(insideAnyPiece(r, [0.7, 0.6, 0])).toBe(false);
    expect(insideAnyPiece(r, [2.0, 0.6, 0])).toBe(false);
    expect(insideAnyPiece(r, [0.2, 0.6, 0])).toBe(true);
    const solidArea = 3 * 1.2 - 0.36 - r.holes[1].reduce((s, _p, i, h) => s + (h[i][0] * h[(i + 1) % h.length][1] - h[(i + 1) % h.length][0] * h[i][1]) / 2, 0) * -1;
    expect(r.properties!.profileArea).toBeCloseTo(solidArea, 6);
  });

  it('shell mass comes from wall material, not enclosed volume', () => {
    const solid = buildProfileSolid({ ...profileCases().find((c) => c.id === 'hollow-box')!.request, construction: { kind: 'solid' } });
    const shell = byId('hollow-box');
    expect(shell.construction).toBe('shell');
    const p = shell.properties!;
    const expected = 2 * (2 * 1.2) * 0.003 + (2 * (2 + 1.2)) * 0.003 * (1.6 - 0.006) - 4 * 0.003 * 0.003 * (1.6 - 0.006);
    expect(p.materialVolume).toBeCloseTo(expected, 9);
    expect(p.mass).toBeLessThan(solid.properties!.mass / 50);
    expect(p.interiorVolume).toBeCloseTo(p.enclosedVolume - p.materialVolume, 12);
    expect(p.centerOfMass[1]).toBeCloseTo(0.6, 9);
    expect(insideAnyPiece(shell, [1, 0.6, 0])).toBe(false);
  });

  it('open container has no top wall but keeps floor, ends and side plates', () => {
    const open = byId('open-container');
    const closed = byId('hollow-box');
    expect(open.construction).toBe('open');
    expect(open.collision.filter((p) => p.role === 'wall').length).toBe(3);
    expect(closed.collision.filter((p) => p.role === 'wall').length).toBe(4);
    expect(open.properties!.centerOfMass[1]).toBeLessThan(0.6);
    expect(insideAnyPiece(open, [1, 1.199, 0])).toBe(false);
    expect(insideAnyPiece(open, [1, 0.001, 0])).toBe(true);
    expect(insideAnyPiece(open, [1, 0.6, 0.799])).toBe(true);
  });

  it('malformed input returns diagnostics, never throws', () => {
    expect(codes(byId('malformed-bowtie'))).toContain('SELF_INTERSECTING');
    expect(codes(byId('malformed-few'))).toContain('TOO_FEW_POINTS');
    expect(codes(byId('malformed-zero-area'))).toContain('TOO_FEW_POINTS');
    expect(codes(byId('bad-depth'))).toContain('INVALID_PARAMETERS');
    const dup = byId('malformed-duplicates');
    expect(dup.ok).toBe(true);
    expect(dup.outer.length).toBe(4);
    expect(codes(byId('malformed-hole-outside'))).toContain('HOLE_DROPPED');
    expect(byId('wall-too-thick').construction).toBe('solid');
    expect(codes(byId('wall-too-thick'))).toContain('WALL_TOO_THICK');
    expect(codes(byId('open-no-opening'))).toContain('NO_OPENING');
    expect(buildProfileSolid({ outer: [[0, 0], [1, NaN], [1, 1]], depth: 1, densityKgPerM3: 1 }).diagnostics[0].code).toBe('NON_FINITE');
    expect(buildProfileSolid(null as never).ok).toBe(false);
    const huge = buildProfileSolid({ outer: Array.from({ length: 600 }, (_, i) => [Math.cos(i / 600 * 6.283), Math.sin(i / 600 * 6.283)] as [number, number]), depth: 1, densityKgPerM3: 1 });
    expect(codes(huge)).toContain('LIMIT_POINTS');
  });

  it('is deterministic and keeps input coordinates (no recentring)', () => {
    const a = JSON.stringify(byId('freehand-simplified'));
    const b = JSON.stringify(byId('freehand-simplified'));
    expect(a).toBe(b);
    const r = byId('asymmetric-l');
    expect(r.properties!.bounds.min[0]).toBe(0);
    expect(r.properties!.bounds.max[1]).toBe(1.8);
    expect(byId('freehand-simplified').outer.length).toBeLessThan(120);
  });
});

// ── Conformance fixtures for the GDScript port ──
const root = resolve(__dirname, '../../conformance/profile');

function summary(r: ProfileResult) {
  const p = r.properties;
  return {
    ok: r.ok,
    construction: r.construction,
    codes: codes(r),
    outerPoints: r.outer.length,
    holes: r.holes.length,
    pieces: r.collision.length,
    walls: r.collision.filter((c) => c.role === 'wall').length,
    vertices: r.mesh.positions.length / 3,
    triangles: r.mesh.indices.length / 3,
    properties: p && {
      profileArea: p.profileArea, materialVolume: p.materialVolume, interiorVolume: p.interiorVolume,
      mass: p.mass, centerOfMass: p.centerOfMass, inertiaTensor: p.inertiaTensor,
      surfaceArea: p.surfaceArea, frontalArea: p.frontalArea,
    },
  };
}

describe('profile conformance fixtures', () => {
  it('match conformance/profile (UPDATE_CONFORMANCE=1 to regenerate)', () => {
    const cases = profileCases();
    const expected = Object.fromEntries(cases.map((c) => [c.id, summary(buildProfileSolid(c.request))]));
    const casesPath = resolve(root, 'cases.json'), expectedPath = resolve(root, 'expected.json');
    if (process.env.UPDATE_CONFORMANCE === '1' || !existsSync(expectedPath)) {
      mkdirSync(dirname(casesPath), { recursive: true });
      writeFileSync(casesPath, JSON.stringify({ format: 'draw-to-3d-profile-cases', formatVersion: 1, cases }, null, 1) + '\n');
      writeFileSync(expectedPath, JSON.stringify({ format: 'draw-to-3d-profile-expected', formatVersion: 1, results: expected }, null, 1) + '\n');
    }
    const stored = JSON.parse(readFileSync(expectedPath, 'utf8')).results;
    expect(JSON.parse(JSON.stringify(expected))).toEqual(stored);
  });
});
