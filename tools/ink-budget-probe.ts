// Ink/budget probe: builds anatomy items at several triangle budgets and software-renders each result
// orthographically from several yaw angles, sampling the result texture through the mesh UVs. Prints the
// visible dark-ink fraction per budget and writes PNGs to .tmp/ink-probe/ for inspection.
//   npm run ink:probe [-- <id...>]
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { buildGallery, quickdrawDocument } from '../src/engine/gallery';
import { reconstruct } from '../src/engine/reconstruct';
import { defaultSettings } from '../src/engine/settings';
import type { ConversionResult, ConversionSettings, DrawingDocument } from '../src/engine/types';
import heldOut from '../tests/fixtures/quickdraw-animals.json';

const BUDGETS = [5000, 11000, 30000, 80000];
const YAWS = [0, 35, 90];
const SIZE = 240;
const SHADE = process.argv.includes('--shade');
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const budgetArg = process.argv.find((a) => a.startsWith('--budgets='));
if (budgetArg) BUDGETS.splice(0, BUDGETS.length, ...budgetArg.slice(10).split(',').map(Number));
const anatomyArg = process.argv.find((a) => a.startsWith('--anatomy='));
const anatomy: Record<string, number> = anatomyArg ? Object.fromEntries(anatomyArg.slice(10).split(',').map((kv) => { const [k, v] = kv.split(':'); return [k, +v]; })) : {};
const tag = process.argv.find((a) => a.startsWith('--tag='))?.slice(6) ?? '';
const yawArg = process.argv.find((a) => a.startsWith('--yaws='));
if (yawArg) YAWS.splice(0, YAWS.length, ...yawArg.slice(7).split(',').map(Number));
const OUT = '.tmp/ink-probe';
mkdirSync(OUT, { recursive: true });

const items: { id: string; category: string; document: DrawingDocument; settings: ConversionSettings }[] = [];
for (const g of buildGallery()) {
  if (!g.id.startsWith('anatomy-')) continue;
  const s = defaultSettings(g.preset, 'medium');
  items.push({ id: g.id, category: g.category!, document: g.document, settings: g.configure ? g.configure(s) : s });
}
for (const [label, drawings] of Object.entries(heldOut as unknown as Record<string, [number[], number[]][][]>)) {
  drawings.forEach((d, n) => items.push({ id: `qdh-${label}-${n + 1}`, category: label, document: quickdrawDocument(d), settings: defaultSettings('assisted', 'medium') }));
}

function crc32(b: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < b.length; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
function png(w: number, h: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1); }
  const chunk = (t: string, d: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Orthographic unlit render (texture colour only), camera yawed about +y. Returns rgb and dark fraction. */
function render(r: ConversionResult, yawDeg: number): { rgb: Uint8Array; dark: number; covered: number } {
  const tex = r.texture!, a = (yawDeg * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  const proj = r.parts.map((p) => {
    const n = p.positions.length / 3, q = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const x = p.positions[3 * i], y = p.positions[3 * i + 1], z = p.positions[3 * i + 2];
      q[3 * i] = x * ca - z * sa; q[3 * i + 1] = y; q[3 * i + 2] = x * sa + z * ca;
      lo[0] = Math.min(lo[0], q[3 * i]); hi[0] = Math.max(hi[0], q[3 * i]); lo[1] = Math.min(lo[1], y); hi[1] = Math.max(hi[1], y);
    }
    return q;
  });
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1]) * 1.05, cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2;
  const S = SIZE, zbuf = new Float32Array(S * S).fill(-Infinity), rgb = new Uint8Array(S * S * 3).fill(235);
  const lum = new Float32Array(S * S).fill(-1);
  r.parts.forEach((p, pi) => {
    const q = proj[pi], uv = p.uvs, ix = p.indices;
    const sx = (i: number) => ((q[3 * i] - cx) / span + 0.5) * S, sy = (i: number) => (0.5 - (q[3 * i + 1] - cy) / span) * S;
    for (let t = 0; t < ix.length; t += 3) {
      const i0 = ix[t], i1 = ix[t + 1], i2 = ix[t + 2];
      const x0 = sx(i0), y0 = sy(i0), x1 = sx(i1), y1 = sy(i1), x2 = sx(i2), y2 = sy(i2);
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(area) < 1e-12) continue;
      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(S - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(S - 1, Math.ceil(Math.max(y0, y1, y2)));
      for (let py = minY; py <= maxY; py++) for (let px = minX; px <= maxX; px++) {
        const fx = px + 0.5, fy = py + 0.5;
        const w0 = ((x1 - fx) * (y2 - fy) - (x2 - fx) * (y1 - fy)) / area;
        const w1 = ((x2 - fx) * (y0 - fy) - (x0 - fx) * (y2 - fy)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * q[3 * i0 + 2] + w1 * q[3 * i1 + 2] + w2 * q[3 * i2 + 2];
        const o = py * S + px;
        if (z <= zbuf[o]) continue;
        zbuf[o] = z;
        if (SHADE) {
          // Flat Lambert from the face normal in view space (geometry only, no texture).
          const ax = q[3 * i1] - q[3 * i0], ay = q[3 * i1 + 1] - q[3 * i0 + 1], az = q[3 * i1 + 2] - q[3 * i0 + 2];
          const bx = q[3 * i2] - q[3 * i0], by = q[3 * i2 + 1] - q[3 * i0 + 1], bz = q[3 * i2 + 2] - q[3 * i0 + 2];
          let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
          const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
          if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
          const c = Math.round(255 * Math.max(0.08, 0.25 + 0.75 * (nx * -0.35 + ny * 0.55 + nz * 0.76)));
          rgb[3 * o] = rgb[3 * o + 1] = rgb[3 * o + 2] = Math.min(255, c);
          lum[o] = 255;
          continue;
        }
        const u = w0 * uv[2 * i0] + w1 * uv[2 * i1] + w2 * uv[2 * i2], v = w0 * uv[2 * i0 + 1] + w1 * uv[2 * i1 + 1] + w2 * uv[2 * i2 + 1];
        const tx = Math.max(0, Math.min(tex.width - 1, Math.floor(u * tex.width))), ty = Math.max(0, Math.min(tex.height - 1, Math.floor(v * tex.height)));
        const k = (ty * tex.width + tx) * 4;
        rgb[3 * o] = tex.data[k]; rgb[3 * o + 1] = tex.data[k + 1]; rgb[3 * o + 2] = tex.data[k + 2];
        lum[o] = 0.299 * tex.data[k] + 0.587 * tex.data[k + 1] + 0.114 * tex.data[k + 2];
      }
    }
  });
  let covered = 0, dark = 0;
  for (let i = 0; i < S * S; i++) if (lum[i] >= 0) { covered++; if (lum[i] < 85) dark++; }
  return { rgb, dark: dark / Math.max(1, covered), covered };
}

const report: Record<string, unknown> = {};
for (const it of items.filter((x) => !only.length || only.includes(x.id))) {
  const row: Record<string, string> = {};
  const sheet = new Uint8Array(SIZE * YAWS.length * SIZE * BUDGETS.length * 3).fill(255);
  BUDGETS.forEach((budget, bi) => {
    const settings = { ...it.settings, limits: { ...it.settings.limits, maxTriangles: budget }, anatomy: { ...it.settings.anatomy!, ...anatomy } };
    const r = reconstruct({ drawing: it.document, settings, category: it.category });
    if (r.reconstruction?.anatomy !== 'built' || !r.texture) { row[budget] = `not built (${r.reconstruction?.anatomy})`; return; }
    const cells: string[] = [];
    YAWS.forEach((yaw, yi) => {
      const { rgb, dark } = render(r, yaw);
      for (let y = 0; y < SIZE; y++) sheet.set(rgb.subarray(y * SIZE * 3, (y + 1) * SIZE * 3), ((bi * SIZE + y) * SIZE * YAWS.length + yi * SIZE) * 3);
      writeFileSync(`${OUT}/${it.id}-${budget}-y${yaw}${SHADE ? '-shade' : ''}.png`, png(SIZE, SIZE, rgb));
      cells.push(`y${yaw}:${(dark * 100).toFixed(2)}%`);
    });
    row[budget] = `${r.diagnostics.stats.triangles} tris  ${cells.join(' ')}`;
  });
  writeFileSync(`${OUT}/${it.id}-sheet${SHADE ? '-shade' : ''}${tag}.png`, png(SIZE * YAWS.length, SIZE * BUDGETS.length, sheet));
  report[it.id] = row;
}
console.log(JSON.stringify(report, null, 1));
