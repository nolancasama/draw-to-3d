import { describe, expect, test } from 'vitest';
import { buildGallery } from '../../src/engine';
import { codes, convertItem, sameBytes } from './helpers';

describe('gallery regression', () => {
  for (const g of buildGallery()) {
    test(g.id, () => {
      const r = convertItem(g);
      const e = g.expect;
      const multipart = codes(r).includes('MULTIPART_RECONSTRUCTION');
      expect(r.ok, JSON.stringify(r.diagnostics.messages)).toBe(e.ok);
      if (e.components !== undefined) {
        expect(r.diagnostics.stats.components).toBe(e.components);
        expect(r.parts.length).toBe(e.components);
      }
      if (e.holes !== undefined) expect(r.diagnostics.stats.holes).toBe(e.holes);
      for (const c of e.codes ?? []) expect(codes(r)).toContain(c);
      if (e.method) expect(r.reconstruction?.usedMethod, JSON.stringify(r.reconstruction?.fallbacks)).toBe(e.method);
      if (e.hollow !== undefined) expect(r.reconstruction?.capabilities.hollow).toBe(e.hollow);
      if (e.closed) {
        for (const p of r.parts) {
          const v = p.validation;
          expect(v.closed, `${p.id} closed`).toBe(true);
          expect(v.manifold, `${p.id} manifold`).toBe(true);
          expect(v.consistentWinding, `${p.id} winding`).toBe(true);
          expect(v.outwardOriented, `${p.id} outward`).toBe(true);
          expect(v.degenerateTriangles).toBe(0);
          expect(v.nonFiniteValues).toBe(0);
          expect(p.properties.volume.available).toBe(true);
        }
        expect(r.properties?.mass.available).toBe(!multipart);
      }
      if (r.ok) {
        // placement convention: lowest point on y = 0, centred in x, depth centred on z = 0
        const b = r.properties!.bounds;
        expect(b.min[1]).toBeCloseTo(0, 6);
        expect(b.min[0] + b.max[0]).toBeCloseTo(0, 5);
        expect(b.min[2] + b.max[2]).toBeCloseTo(0, 6);
        expect(r.texture!.data.length).toBe(r.texture!.width * r.texture!.height * 4);
        if (!multipart) expect(r.texture!.data.length).toBe(g.document.width * g.document.height * 4);
        // groups are contiguous and cover all indices
        for (const p of r.parts) {
          let at = 0;
          for (const grp of p.groups) { expect(grp.start).toBe(at); at += grp.count; }
          expect(at).toBe(p.indices.length);
          for (let i = 0; i < p.normals.length; i += 3) {
            expect(Math.hypot(p.normals[i], p.normals[i + 1], p.normals[i + 2])).toBeCloseTo(1, 4);
          }
        }
      }
    });
  }

  test('conversion is deterministic (byte-identical output)', () => {
    for (const g of buildGallery()) {
      const a = convertItem(g), b = convertItem(g);
      expect(a.parts.length).toBe(b.parts.length);
      a.parts.forEach((p, i) => {
        expect(sameBytes(p.positions, b.parts[i].positions)).toBe(true);
        expect(sameBytes(p.indices, b.parts[i].indices)).toBe(true);
        expect(sameBytes(p.uvs, b.parts[i].uvs)).toBe(true);
      });
      if (a.texture) expect(sameBytes(a.texture.data, b.texture!.data)).toBe(true);
    }
  });
});
