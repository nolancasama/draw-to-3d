import { deflateSync } from 'node:zlib';
import type { ConversionResult } from '../src/engine/types';

export const SIZE = 240;

function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

export function png(width: number, height: number, rgb: Uint8Array): Buffer {
  const stride = width * 3, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4), crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const contents = Buffer.concat([Buffer.from(type), data]);
    crc.writeUInt32BE(crc32(contents));
    return Buffer.concat([length, contents, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

interface RenderFit { cx: number; cy: number; span: number }

/** Frame several results together so a change in depth cannot rescale one thumbnail. */
export function fitRender(results: readonly ConversionResult[], yawDeg: number): RenderFit {
  const angle = yawDeg * Math.PI / 180, ca = Math.cos(angle), sa = Math.sin(angle);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { parts } of results) for (const { positions } of parts) {
    for (let i = 0; i < positions.length; i += 3) {
      const x = Math.fround(positions[i] * ca - positions[i + 2] * sa), y = positions[i + 1];
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  if (minX === Infinity) return { cx: 0, cy: 0, span: 1 };
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, span: Math.max(maxX - minX, maxY - minY) * 1.05 || 1 };
}

/** Orthographic render yawed about +Y. Ink measurements always use the visible texture samples. */
export function render(r: ConversionResult, yawDeg: number, shade = false, fit = fitRender([r], yawDeg)):
  { rgb: Uint8Array; dark: number; covered: number } {
  const tex = r.texture, angle = yawDeg * Math.PI / 180, ca = Math.cos(angle), sa = Math.sin(angle);
  const { cx, cy, span } = fit;
  const S = SIZE, zbuf = new Float32Array(S * S).fill(-Infinity), rgb = new Uint8Array(S * S * 3).fill(235);
  const lum = new Float32Array(S * S).fill(-1);
  // Fixed upper-left light in camera space, rotated into mesh space for the interpolated normals.
  const lx = -0.45, ly = 0.57, lz = 0.69, lightLength = Math.hypot(lx, ly, lz);
  const lightX = (ca * lx + sa * lz) / lightLength, lightZ = (ca * lz - sa * lx) / lightLength;
  const lightY = ly / lightLength;
  for (const { positions, normals, uvs: uv, indices: ix } of r.parts) {
    const q = new Float32Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], z = positions[i + 2];
      q[i] = x * ca - z * sa;
      q[i + 1] = positions[i + 1];
      q[i + 2] = x * sa + z * ca;
    }
    const sx = (i: number) => ((q[3 * i] - cx) / span + 0.5) * S;
    const sy = (i: number) => (0.5 - (q[3 * i + 1] - cy) / span) * S;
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
        if (tex) {
          const u = w0 * uv[2 * i0] + w1 * uv[2 * i1] + w2 * uv[2 * i2];
          const v = w0 * uv[2 * i0 + 1] + w1 * uv[2 * i1 + 1] + w2 * uv[2 * i2 + 1];
          const tx = Math.max(0, Math.min(tex.width - 1, Math.floor(u * tex.width)));
          const ty = Math.max(0, Math.min(tex.height - 1, Math.floor(v * tex.height)));
          const k = (ty * tex.width + tx) * 4;
          rgb[3 * o] = tex.data[k]; rgb[3 * o + 1] = tex.data[k + 1]; rgb[3 * o + 2] = tex.data[k + 2];
          lum[o] = 0.299 * tex.data[k] + 0.587 * tex.data[k + 1] + 0.114 * tex.data[k + 2];
        }
        if (shade) {
          const nx = w0 * normals[3 * i0] + w1 * normals[3 * i1] + w2 * normals[3 * i2];
          const ny = w0 * normals[3 * i0 + 1] + w1 * normals[3 * i1 + 1] + w2 * normals[3 * i2 + 1];
          const nz = w0 * normals[3 * i0 + 2] + w1 * normals[3 * i1 + 2] + w2 * normals[3 * i2 + 2];
          const lambert = Math.max(0, (nx * lightX + ny * lightY + nz * lightZ) / (Math.hypot(nx, ny, nz) || 1));
          const value = Math.round(220 * (0.2 + 0.8 * lambert));
          rgb[3 * o] = rgb[3 * o + 1] = rgb[3 * o + 2] = value;
        }
      }
    }
  }
  let covered = 0, dark = 0;
  for (let i = 0; i < S * S; i++) if (zbuf[i] > -Infinity) {
    covered++;
    if (lum[i] >= 0 && lum[i] < 85) dark++;
  }
  return { rgb, dark: dark / Math.max(1, covered), covered };
}
