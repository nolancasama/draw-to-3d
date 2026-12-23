// Pose from the segmented drawing: standing, sitting, walking, lying or jumping. The pose is kept
// separate from the body plan, so a sitting dog is read as a dog that sits, not as a standing dog with
// malformed legs. Deterministic rules on the drawn torso and legs; conservative (standing) when unsure.
import type { AnatomyPose, AnatomyView } from '../../types';
import type { LayoutPart } from '../layout';

export interface PoseEstimate { kind: AnatomyPose; confidence: number; evidence: string[] }

export interface RingShape { cx: number; cy: number; minX: number; maxX: number; minY: number; maxY: number; area: number; angleDeg: number; elongation: number }

/** Area moments of an outer ring (document px, y down). angleDeg: major axis, 0 = horizontal, positive = right end up. */
export function ringShape(ring: Float64Array): RingShape {
  let a = 0, cx = 0, cy = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const x0 = ring[2 * i], y0 = ring[2 * i + 1], j = (i + 1) % n, x1 = ring[2 * j], y1 = ring[2 * j + 1];
    const c = x0 * y1 - x1 * y0;
    a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    minX = Math.min(minX, x0); maxX = Math.max(maxX, x0); minY = Math.min(minY, y0); maxY = Math.max(maxY, y0);
  }
  if (Math.abs(a) < 1e-9) return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, minX, maxX, minY, maxY, area: 0, angleDeg: 0, elongation: 1 };
  cx /= 3 * a; cy /= 3 * a;
  let xx = 0, yy = 0, xy = 0;
  for (let i = 0; i < n; i++) {
    const x0 = ring[2 * i] - cx, y0 = ring[2 * i + 1] - cy, j = (i + 1) % n, x1 = ring[2 * j] - cx, y1 = ring[2 * j + 1] - cy;
    const c = x0 * y1 - x1 * y0;
    xx += (x0 * x0 + x0 * x1 + x1 * x1) * c; yy += (y0 * y0 + y0 * y1 + y1 * y1) * c;
    xy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c;
  }
  xx /= 12 * a; yy /= 12 * a; xy /= 24 * a;
  const tr = xx + yy, det = xx * yy - xy * xy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
  const l1 = tr / 2 + disc, l2 = Math.max(1e-12, tr / 2 - disc);
  // Image y is down: negate to report "right end up" as positive.
  const angle = -0.5 * Math.atan2(2 * xy, xx - yy) * 180 / Math.PI;
  return { cx, cy, minX, maxX, minY, maxY, area: Math.abs(a) / 2, angleDeg: angle, elongation: Math.sqrt(l1 / l2) };
}

function legGeometry(p: LayoutPart): { length: number; angleDeg: number; tipY: number; tipX: number } {
  const c = p.centerline;
  if (c && c.length >= 4) {
    let length = 0;
    for (let i = 2; i < c.length; i += 2) length += Math.hypot(c[i] - c[i - 2], c[i + 1] - c[i - 1]);
    const dx = c[c.length - 2] - c[0], dy = c[c.length - 1] - c[1];
    // Angle from straight down; positive = the foot is to the right of the root.
    return { length, angleDeg: Math.atan2(dx, dy) * 180 / Math.PI, tipX: c[c.length - 2], tipY: c[c.length - 1] };
  }
  const s = ringShape(p.rings[0]);
  return { length: s.maxY - s.minY, angleDeg: 0, tipX: s.cx, tipY: s.maxY };
}

/** forwardX: +1 the animal faces image right, -1 left, 0 unknown or front view. */
export function classifyPose(parts: readonly LayoutPart[], view: AnatomyView): PoseEstimate {
  const torso = parts.find((p) => p.role === 'torso');
  if (!torso) return { kind: 'standing', confidence: 0.2, evidence: ['No torso: standing assumed.'] };
  const t = ringShape(torso.rings[0]);
  const th = t.maxY - t.minY, tw = t.maxX - t.minX;
  const head = parts.find((p) => p.role === 'head');
  const forwardX = view === 'side-right' ? 1 : view === 'side-left' ? -1 : 0;
  // Slivers labelled as legs are segmentation noise; a pose is read only from substantial legs.
  const legs = parts.filter((p) => p.role === 'leg').map((p) => ({ p, ...legGeometry(p) })).filter((l) => l.length >= 0.2 * th);
  const evidence: string[] = [];
  const side = forwardX !== 0;

  // Sitting (side views): the torso stands steeply with its front end up, the head on top.
  if (side && t.elongation > 1.2) {
    const frontUp = t.angleDeg * forwardX;
    if (frontUp > 30 && frontUp < 80 && (!head || ringShape(head.rings[0]).cy < t.cy)) {
      evidence.push(`The torso rises ${Math.round(frontUp)}° towards the head.`);
      const back = legs.filter((l) => l.p.id.startsWith('leg-back-'));
      if (back.some((l) => l.length < th * 0.6)) evidence.push('A hind leg is folded short.');
      return { kind: 'sitting', confidence: Math.min(0.85, 0.55 + (frontUp - 30) / 100 + (evidence.length > 1 ? 0.1 : 0)), evidence };
    }
  }
  if (side && th > tw * 1.15 && head && ringShape(head.rings[0]).maxY < t.cy) {
    evidence.push('The torso is taller than long, with the head above it.');
    return { kind: 'sitting', confidence: 0.5, evidence };
  }
  if (legs.length) {
    const below = legs.map((l) => l.tipY - t.maxY);
    const horizontal = legs.filter((l) => Math.abs(l.angleDeg) > 55).length;
    // Lying: at least two real legs, and most lie sideways along the ground without reaching below the
    // torso. Legs that merely end high (often a segmentation artefact) are not enough.
    if (legs.length >= 2 && horizontal >= Math.ceil(legs.length * 0.75) && Math.max(...below) < th * 0.4) {
      evidence.push('Most legs lie sideways along the ground.');
      return { kind: 'lying', confidence: 0.55, evidence };
    }
    if (side && legs.length >= 2) {
      // Relative to the facing direction: forward-swung legs have a positive angle.
      const front = legs.filter((l) => l.p.id.startsWith('leg-front-')).map((l) => l.angleDeg * forwardX);
      const back = legs.filter((l) => l.p.id.startsWith('leg-back-')).map((l) => l.angleDeg * forwardX);
      if (front.length && back.length && Math.max(...front) > 35 && Math.min(...back) < -35) {
        evidence.push('Front legs reach forward and hind legs stretch back.');
        return { kind: 'jumping', confidence: 0.6, evidence };
      }
      const angles = legs.map((l) => l.angleDeg * forwardX);
      const spread = Math.max(...angles) - Math.min(...angles);
      if (spread > 28) {
        evidence.push(`The legs are splayed ${Math.round(spread)}° apart.`);
        return { kind: 'walking', confidence: 0.5, evidence };
      }
    }
    evidence.push('Legs hang below a level torso.');
    return { kind: 'standing', confidence: legs.length >= 2 ? 0.7 : 0.45, evidence };
  }
  evidence.push('No legs were found: standing assumed.');
  return { kind: 'standing', confidence: 0.3, evidence };
}
