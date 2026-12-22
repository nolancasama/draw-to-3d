import { mkdirSync, writeFileSync } from 'node:fs';
import { renderDocument } from '../src/engine/raster/rasterize';
import type { RasterImage, RGBA } from '../src/engine/types';
import { anatomyTruth, truthFixtures, type TruthPoint } from './anatomy-truth';
import { png } from './probe-render';

const OUT = '.tmp/anatomy-truth';
const RAW = process.argv.includes('--unlabelled');
const SIZE = 480;
const WIDTH = SIZE + (RAW ? 0 : 282);
const HEADER = 28;
const HEIGHT = SIZE + HEADER;
const BLACK = [24, 35, 44];
const BLUE = [0, 87, 125];
const RED = [160, 46, 55];
const AMBER = [138, 89, 9];
const WHITE = [255, 255, 255];
const GRID = [220, 232, 240];

// Five-bit rows for the small uppercase bitmap font used in this Node-only probe.
const font: Record<string, number[]> = {
  A:[14,17,17,31,17,17,17], B:[30,17,17,30,17,17,30], C:[14,17,16,16,16,17,14],
  D:[30,17,17,17,17,17,30], E:[31,16,16,30,16,16,31], F:[31,16,16,30,16,16,16],
  G:[14,17,16,23,17,17,15], H:[17,17,17,31,17,17,17], I:[14,4,4,4,4,4,14],
  J:[7,2,2,2,18,18,12], K:[17,18,20,24,20,18,17], L:[16,16,16,16,16,16,31],
  M:[17,27,21,21,17,17,17], N:[17,25,21,19,17,17,17], O:[14,17,17,17,17,17,14],
  P:[30,17,17,30,16,16,16], Q:[14,17,17,17,21,18,13], R:[30,17,17,30,20,18,17],
  S:[15,16,16,14,1,1,30], T:[31,4,4,4,4,4,4], U:[17,17,17,17,17,17,14],
  V:[17,17,17,17,17,10,4], W:[17,17,17,21,21,21,10], X:[17,17,10,4,10,17,17],
  Y:[17,17,10,4,4,4,4], Z:[31,1,2,4,8,16,31],
  '0':[14,17,19,21,25,17,14], '1':[4,12,4,4,4,4,14], '2':[14,17,1,2,4,8,31],
  '3':[30,1,1,14,1,1,30], '4':[2,6,10,18,31,2,2], '5':[31,16,16,30,1,1,30],
  '6':[14,16,16,30,17,17,14], '7':[31,1,2,4,8,8,8], '8':[14,17,17,14,17,17,14],
  '9':[14,17,17,15,1,1,14], '-':[0,0,0,31,0,0,0], '/':[1,1,2,4,8,16,16],
  '>':[16,8,4,2,4,8,16], '?':[14,17,1,2,4,0,4], '.':[0,0,0,0,0,0,4],
  ',':[0,0,0,0,0,4,8], '(':[2,4,8,8,8,4,2], ')':[8,4,2,2,2,4,8],
};

function tile(raster: RasterImage, paper: RGBA) {
  const rgb = new Uint8Array(WIDTH * HEIGHT * 3).fill(255);
  const scale = SIZE / Math.max(raster.width, raster.height);
  const plot = (x: number, y: number, color: readonly number[]) => {
    if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return;
    const offset = (y * WIDTH + x) * 3;
    rgb[offset] = color[0];
    rgb[offset + 1] = color[1];
    rgb[offset + 2] = color[2];
  };
  function line(from: TruthPoint, to: TruthPoint, color: readonly number[]) {
    const dx = to[0] - from[0], dy = to[1] - from[1];
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
    for (let i = 0; i <= steps; i++) plot(Math.round(from[0] + dx * i / steps), Math.round(from[1] + dy * i / steps), color);
  }
  function label(value: string, x: number, y: number, color = BLACK, zoom = 1) {
    for (const char of value.toUpperCase()) {
      font[char]?.forEach((bits, row) => {
        for (let col = 0; col < 5; col++) if (bits & (16 >> col)) {
          for (let j = 0; j < zoom; j++) for (let i = 0; i < zoom; i++) {
            plot(x + col * zoom + i, y + row * zoom + j, color);
          }
        }
      });
      x += 6 * zoom;
    }
  }
  for (let y = 0; y < Math.floor(raster.height * scale); y++) for (let x = 0; x < Math.floor(raster.width * scale); x++) {
    const src = (Math.floor(y / scale) * raster.width + Math.floor(x / scale)) * 4;
    const dst = ((y + HEADER) * WIDTH + x) * 3;
    const alpha = raster.data[src + 3] / 255;
    for (let c = 0; c < 3; c++) rgb[dst + c] = Math.round(raster.data[src + c] * alpha + paper[c] * (1 - alpha));
  }
  const locate = ([x, y]: TruthPoint): TruthPoint => [Math.round(x * scale), Math.round(y * scale) + HEADER];
  function grid() {
    for (let v = 50; v < Math.max(raster.width, raster.height); v += 50) {
      const [x, y] = locate([v, v]);
      for (let k = 10; k < SIZE; k++) {
        const vertical = ((k + HEADER) * WIDTH + x) * 3;
        const horizontal = (y * WIDTH + k) * 3;
        if (rgb[vertical] > 200) plot(x, k + HEADER, GRID);
        if (rgb[horizontal] > 200) plot(k, y, GRID);
      }
      label(String(v), x + 2, HEADER + 1, BLUE);
      label(String(v), 1, y + 2, BLUE);
    }
  }
  return { rgb, locate, plot, line, label, grid };
}

mkdirSync(OUT, { recursive: true });
const fixtures = truthFixtures();
const columns = 4;
const contactWidth = columns * WIDTH;
const contactHeight = Math.ceil(fixtures.length / columns) * HEIGHT;
const contact = new Uint8Array(contactWidth * contactHeight * 3).fill(255);
fixtures.forEach((fixture, index) => {
  const { id, document, assets } = fixture;
  const truth = anatomyTruth[id];
  if (!RAW && !truth) throw new Error(`Missing anatomy truth for ${id}`);
  const { rgb, locate, plot, line, label, grid } = tile(renderDocument(document, assets), document.paper);
  label(id, 8, 7, BLACK, 2);
  if (RAW) grid();
  else {
    label(`VIEW ${truth.view}${truth.uncertain ? '?' : ''}`, SIZE + 10, 12, BLACK, 2);
    label('ROLE / SIDE / ANCHOR', SIZE + 10, 37);
    truth.depth.forEach(({ front, back, uncertain }) => {
      const [x, y] = locate(back), [fx, fy] = locate(front);
      const angle = Math.atan2(y - fy, x - fx);
      const end: TruthPoint = [x - 9 * Math.cos(angle), y - 9 * Math.sin(angle)];
      const start: TruthPoint = [fx + 7 * Math.cos(angle), fy + 7 * Math.sin(angle)];
      const color = uncertain ? AMBER : RED;
      line(start, end, color);
      for (const offset of [-0.5, 0.5]) {
        line(end, [end[0] - 12 * Math.cos(angle + offset), end[1] - 12 * Math.sin(angle + offset)], color);
      }
    });
    truth.parts.forEach(({ point, role, side, parent, anchor, uncertain, sideUncertain, attachmentUncertain }, i) => {
      const [x, y] = locate(point), color = uncertain ? AMBER : BLUE;
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const r2 = dx * dx + dy * dy;
        if (r2 <= 17) plot(x + dx, y + dy, r2 <= 8 ? color : WHITE);
      }
      const number = String(i + 1);
      for (let dy = -1; dy <= 7; dy++) for (let dx = -1; dx < number.length * 6; dx++) {
        plot(x + 6 + dx, y - 8 + dy, WHITE);
      }
      label(number, x + 6, y - 8, color);
      const legendY = 56 + 28 * i;
      label(`${number}. ${role}${uncertain ? '?' : ''} / ${side}${sideUncertain ? '?' : ''} / ${anchor}${attachmentUncertain ? '?' : ''}`, SIZE + 10, legendY, color);
      label(`(${point.join(', ')}) / PARENT ${parent ?? 'NONE'}`, SIZE + 22, legendY + 11);
    });
    const depthY = 66 + 28 * truth.parts.length;
    const pointNumber = (point: TruthPoint) => 1 + truth.parts.findIndex(({ point: p }) => p[0] === point[0] && p[1] === point[1]);
    label('DEPTH FRONT > BACK', SIZE + 10, depthY, RED);
    truth.depth.forEach(({ front, back, uncertain }, i) => {
      label(`${pointNumber(front)} > ${pointNumber(back)}${uncertain ? '?' : ''}`, SIZE + 10 + 54 * (i % 5), depthY + 14 + 12 * Math.floor(i / 5), uncertain ? AMBER : RED);
    });
    label('? = UNCERTAIN', SIZE + 10, HEIGHT - 16, AMBER);
  }
  const prefix = RAW ? 'raw-' : '';
  writeFileSync(`${OUT}/${prefix}${id}.png`, png(WIDTH, HEIGHT, rgb));
  const left = (index % columns) * WIDTH;
  const top = Math.floor(index / columns) * HEIGHT;
  for (let y = 0; y < HEIGHT; y++) {
    contact.set(rgb.subarray(y * WIDTH * 3, (y + 1) * WIDTH * 3), ((top + y) * contactWidth + left) * 3);
  }
});
writeFileSync(`${OUT}/${RAW ? 'raw-' : ''}contact.png`, png(contactWidth, contactHeight, contact));
console.log(`Wrote ${fixtures.length} drawing sheets and a contact sheet to ${OUT}`);
