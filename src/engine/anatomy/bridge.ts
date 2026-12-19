// Endpoint bridging for open sketch outlines (anatomy analysis only; conversion geometry is untouched).
// Children leave gaps where a stroke should have met the outline. Morphological closing wide enough to
// bridge those gaps also merges neighbouring legs, so instead each open stroke end is extended to the
// nearest ink it is heading toward, within reach. A bridge must continue the stroke's own direction,
// so the free end of a single-line leg is never tied sideways to the next leg.
import type { DrawingDocument, DrawOp, Point, RGBA } from '../types';

/** Longest bridge, as a share of the drawing's long side. */
export const BRIDGE_REACH = 0.12;
/** A bridge may turn at most this far from the stroke's end direction. */
export const BRIDGE_MAX_TURN_DEG = 60;

interface Line { pts: Point[]; width: number; color: RGBA; layer: number }

function lines(doc: DrawingDocument): Line[] {
  const out: Line[] = [];
  doc.layers.forEach((layer, li) => {
    if (!layer.visible) return;
    for (const op of layer.ops) {
      if (op.kind === 'stroke' && op.points.length >= 2) out.push({ pts: op.points, width: op.width, color: op.color, layer: li });
      else if (op.kind === 'line') out.push({ pts: [op.a, op.b], width: op.width, color: op.color, layer: li });
    }
  });
  return out;
}

function closestOnSegment(p: Point, a: Point, b: Point): Point {
  const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return { x: a.x + dx * t, y: a.y + dy * t };
}

/** Direction the stroke is heading at one end (from a point a little back along it). */
function endDirection(pts: Point[], atStart: boolean, back: number): Point {
  const seq = atStart ? pts : pts.slice().reverse();
  const end = seq[0];
  let from = seq[seq.length - 1];
  let run = 0;
  for (let i = 1; i < seq.length; i++) {
    run += Math.hypot(seq[i].x - seq[i - 1].x, seq[i].y - seq[i - 1].y);
    if (run >= back) { from = seq[i]; break; }
  }
  const dx = end.x - from.x, dy = end.y - from.y, len = Math.hypot(dx, dy);
  return len > 0 ? { x: dx / len, y: dy / len } : { x: 0, y: 0 };
}

/** Returns a copy of the document with bridge lines added, or null when no end needed one. */
export function bridgeOpenStrokes(doc: DrawingDocument): DrawingDocument | null {
  const all = lines(doc);
  if (!all.length) return null;
  const reach = BRIDGE_REACH * Math.max(doc.width, doc.height);
  const cosTurn = Math.cos((BRIDGE_MAX_TURN_DEG * Math.PI) / 180);
  // Arc length along each line, to keep an end from bridging to its own neighbourhood.
  const arcs = all.map((l) => {
    const a = [0];
    for (let i = 1; i < l.pts.length; i++) a.push(a[i - 1] + Math.hypot(l.pts[i].x - l.pts[i - 1].x, l.pts[i].y - l.pts[i - 1].y));
    return a;
  });
  const added: { layer: number; op: Omit<Extract<DrawOp, { kind: 'line' }>, 'id'> }[] = [];
  all.forEach((l, li) => {
    for (const atStart of [true, false]) {
      const e = atStart ? l.pts[0] : l.pts[l.pts.length - 1];
      const eArc = atStart ? 0 : arcs[li][arcs[li].length - 1];
      const dir = endDirection(l.pts, atStart, Math.max(2 * l.width, reach * 0.25));
      let best: Point | null = null, bestD = Infinity, touching = false;
      all.forEach((m, mi) => {
        for (let k = 1; k < m.pts.length; k++) {
          // On its own line, only segments far along the stroke count (closing a loop).
          if (mi === li && Math.min(Math.abs(arcs[mi][k] - eArc), Math.abs(arcs[mi][k - 1] - eArc)) < 2 * reach) continue;
          const q = closestOnSegment(e, m.pts[k - 1], m.pts[k]);
          const d = Math.hypot(q.x - e.x, q.y - e.y);
          if (d <= (l.width + m.width) / 2) { touching = true; return; }
          if (d > reach || d >= bestD) continue;
          if (((q.x - e.x) * dir.x + (q.y - e.y) * dir.y) / d < cosTurn) continue;
          best = q; bestD = d;
        }
      });
      if (touching || !best) continue;
      const b: Point = best;
      added.push({ layer: l.layer, op: { kind: 'line', a: { x: e.x, y: e.y }, b: { x: b.x, y: b.y }, width: l.width, color: l.color } });
    }
  });
  if (!added.length) return null;
  const copy: DrawingDocument = { ...doc, layers: doc.layers.map((layer) => ({ ...layer, ops: layer.ops.slice() })) };
  added.forEach((a, i) => copy.layers[a.layer].ops.push({ ...a.op, id: `anatomy-bridge-${i}` } as DrawOp));
  return copy;
}
