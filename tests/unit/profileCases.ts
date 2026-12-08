import type { ProfileRequest, Pt } from '../../src/engine';

/** Conformance cases. Inputs are written to conformance/profile/cases.json for the GDScript port. */
export interface ProfileCase { id: string; note: string; request: ProfileRequest }

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const circle = (cx: number, cy: number, r: number, n: number, cw = false): Pt[] => {
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = ((cw ? -1 : 1) * 2 * Math.PI * i) / n;
    out.push([+(cx + r * Math.cos(a)).toFixed(6), +(cy + r * Math.sin(a)).toFixed(6)]);
  }
  return out;
};
// Deterministic wobble standing in for a hand-drawn outline.
// Radial wobble keeps the outline star-shaped, so it stays simple.
const wobbly = (n: number): Pt[] => circle(0, 0, 1, n).map(([x, y], i) => {
  const r = 0.8 * (1 + 0.015 * Math.sin(i * 1.7) + 0.01 * Math.cos(i * 2.3));
  return [+(x * r).toFixed(6), +(0.8 + y * r).toFixed(6)] as Pt;
});

export function profileCases(): ProfileCase[] {
  const steel = 7850, wood = 600, alu = 2700;
  return [
    { id: 'rect-body', note: 'rectangular vehicle body, solid', request: { outer: rect(-2, 0.3, 2, 1.5), depth: 1.8, densityKgPerM3: wood } },
    { id: 'tapered-race', note: 'tapered race-car body', request: { outer: [[-2.2, 0.2], [2.4, 0.2], [2.4, 0.45], [0.6, 0.9], [-1.0, 1.0], [-2.2, 0.7]], depth: 1.7, densityKgPerM3: alu, construction: { kind: 'shell', wall: 0.004 } } },
    { id: 'asymmetric-l', note: 'L-shaped asymmetrical body', request: { outer: [[0, 0], [3, 0], [3, 0.6], [1, 0.6], [1, 1.8], [0, 1.8]], depth: 1.2, densityKgPerM3: steel, construction: { kind: 'shell', wall: 0.003 } } },
    { id: 'hollow-box', note: 'closed hollow cargo container', request: { outer: rect(0, 0, 2, 1.2), depth: 1.6, densityKgPerM3: steel, construction: { kind: 'shell', wall: 0.003 } } },
    { id: 'open-container', note: 'open-top cargo container', request: { outer: rect(0, 0, 2, 1.2), depth: 1.6, densityKgPerM3: steel, construction: { kind: 'open', wall: 0.003 } } },
    { id: 'scoop', note: 'concave scoop drawn as a C, solid', request: { outer: [[0, 0], [1.6, 0], [1.6, 0.1], [0.12, 0.1], [0.12, 0.9], [1.0, 1.1], [1.0, 1.2], [0, 1.0]], depth: 1.8, densityKgPerM3: steel } },
    { id: 'v-wedge', note: 'side view of a plough wedge', request: { outer: [[0, 0], [0.9, 0], [0.2, 0.8], [0, 0.8]], depth: 1.8, densityKgPerM3: steel } },
    { id: 'hook', note: 'J-shaped hook', request: { outer: [[0, 0], [0.1, 0], [0.1, 1.0], [0.4, 1.0], [0.4, 0.7], [0.5, 0.7], [0.5, 1.1], [0, 1.1]], depth: 0.1, densityKgPerM3: steel } },
    { id: 'thin-panel', note: 'thin structural panel', request: { outer: rect(0, 0, 2, 0.8), depth: 0.004, densityKgPerM3: alu, construction: { kind: 'panel' } } },
    { id: 'body-with-holes', note: 'panel body with two holes', request: { outer: rect(0, 0, 3, 1.2), holes: [rect(0.4, 0.3, 1.0, 0.9), circle(2.0, 0.6, 0.3, 16, true)], depth: 1.0, densityKgPerM3: wood } },
    { id: 'large-bus', note: 'large, unusually proportioned shell', request: { outer: [[-6, 0.4], [6, 0.4], [6.2, 0.8], [6.2, 3.4], [-6, 3.6]], depth: 2.5, densityKgPerM3: steel, construction: { kind: 'shell', wall: 0.002 } } },
    { id: 'freehand-simplified', note: 'freehand-like outline with simplification', request: { outer: wobbly(120), depth: 1.0, densityKgPerM3: wood, simplifyTolerance: 0.01 } },
    { id: 'hole-shell', note: 'shell with a window hole', request: { outer: rect(0, 0, 2, 1.4), holes: [rect(0.5, 0.5, 1.5, 1.0)], depth: 1.4, densityKgPerM3: steel, construction: { kind: 'shell', wall: 0.004 } } },
    { id: 'malformed-bowtie', note: 'self-intersecting outline', request: { outer: [[0, 0], [1, 1], [1, 0], [0, 1]], depth: 1, densityKgPerM3: wood } },
    { id: 'malformed-few', note: 'two points', request: { outer: [[0, 0], [1, 1]], depth: 1, densityKgPerM3: wood } },
    { id: 'malformed-duplicates', note: 'repeated and collinear points', request: { outer: [[0, 0], [0, 0], [1, 0], [2, 0], [2, 1], [2, 1], [0, 1], [0, 0]], depth: 1, densityKgPerM3: wood } },
    { id: 'malformed-hole-outside', note: 'hole outside the outline', request: { outer: rect(0, 0, 1, 1), holes: [rect(2, 2, 3, 3)], depth: 1, densityKgPerM3: wood } },
    { id: 'malformed-zero-area', note: 'collinear points only', request: { outer: [[0, 0], [1, 0], [2, 0]], depth: 1, densityKgPerM3: wood } },
    { id: 'wall-too-thick', note: 'shell falls back to solid', request: { outer: rect(0, 0, 0.2, 0.2), depth: 1, densityKgPerM3: wood, construction: { kind: 'shell', wall: 0.08 } } },
    { id: 'open-no-opening', note: 'diamond with a narrow open cone', request: { outer: [[0, -1], [1, 0], [0, 1], [-1, 0]], depth: 1, densityKgPerM3: wood, construction: { kind: 'open', wall: 0.01, openAngleDeg: 30 } } },
    { id: 'bad-depth', note: 'non-positive depth', request: { outer: rect(0, 0, 1, 1), depth: 0, densityKgPerM3: wood } },
  ];
}
