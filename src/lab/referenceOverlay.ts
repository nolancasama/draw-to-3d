import type { AnatomyDebug, AnatomyReference } from '../engine';

/** Colours of the Reference anatomy overlay (also used by its legend). */
export const REFERENCE_OVERLAY_COLORS = { near: '#0b6e4f', far: '#b4570b', center: '#1f3f99', hidden: '#8a8a8a', inferred: '#c2186b', anchor: '#6a1b9a', forward: '#d32f2f' };

/**
 * The fitted reference body plan on the drawing: its skeleton (solid = matched to a drawn part, dashed =
 * not drawn; magenta = added by the build), near/far or left/right limbs by colour, attachment anchors
 * with a thin line to the drawn join each one explains, the rump-to-head forward arrow, and a caption
 * with the plan, viewpoint, pose and confidence. Document px; the canvas is already in document space.
 */
export function drawReferenceOverlay(c: CanvasRenderingContext2D, ref: NonNullable<AnatomyDebug['reference']>, info: AnatomyReference | undefined, zoom: number): void {
  const J = ref.joints, at = (i: number): [number, number] => [J[3 * i], J[3 * i + 1]];
  const px = 1 / zoom;
  c.save();
  c.lineCap = 'round';
  // Not-drawn bones first, so a drawn bone at the same place (a front leg over its hidden hind leg) stays visible.
  const rank = (status: string) => status === 'observed' ? 2 : status === 'inferred' ? 1 : 0;
  for (const b of [...ref.bones].sort((p, q) => rank(p.status) - rank(q.status))) {
    const [x0, y0] = at(b.from), [x1, y1] = at(b.to);
    const colour = b.status === 'inferred' ? REFERENCE_OVERLAY_COLORS.inferred : b.status === 'hidden' ? REFERENCE_OVERLAY_COLORS.hidden
      : b.side === 'far' || b.side === 'right' ? REFERENCE_OVERLAY_COLORS.far : b.side === 'near' || b.side === 'left' ? REFERENCE_OVERLAY_COLORS.near : REFERENCE_OVERLAY_COLORS.center;
    c.setLineDash(b.status === 'observed' ? [] : [6 * px, 4 * px]);
    c.strokeStyle = 'rgba(255,255,255,0.85)'; c.lineWidth = 6 * px;
    c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
    c.strokeStyle = colour; c.lineWidth = 3 * px; c.stroke();
  }
  c.setLineDash([]);
  for (let i = 0; i < ref.jointIds.length; i++) {
    const [x, y] = at(i);
    c.beginPath(); c.arc(x, y, 3 * px, 0, Math.PI * 2);
    c.fillStyle = '#fff'; c.fill(); c.strokeStyle = '#222'; c.lineWidth = 1 * px; c.stroke();
  }
  // Anchors: diamonds, with a thin line to the drawn join they correspond to.
  c.font = `${11 * px}px system-ui, sans-serif`;
  const placed: [number, number][] = [];
  ref.anchors.forEach((a, i) => {
    const x = ref.anchorPoints[3 * i], y = ref.anchorPoints[3 * i + 1], r = 5 * px;
    if (a.drawnAt) {
      c.strokeStyle = REFERENCE_OVERLAY_COLORS.anchor; c.lineWidth = 1 * px; c.setLineDash([2 * px, 2 * px]);
      c.beginPath(); c.moveTo(x, y); c.lineTo(a.drawnAt[0], a.drawnAt[1]); c.stroke(); c.setLineDash([]);
    }
    c.beginPath(); c.moveTo(x, y - r); c.lineTo(x + r, y); c.lineTo(x, y + r); c.lineTo(x - r, y); c.closePath();
    c.fillStyle = a.partId ? REFERENCE_OVERLAY_COLORS.anchor : 'rgba(255,255,255,0.9)'; c.fill();
    c.strokeStyle = REFERENCE_OVERLAY_COLORS.anchor; c.lineWidth = 1.5 * px; c.stroke();
    // Anchors that project to the same place (shoulder and hip in a front view) stack their labels.
    let ly = y;
    while (placed.some(([px0, py0]) => Math.abs(px0 - x) < 40 * px && Math.abs(py0 - ly) < 12 * px)) ly += 13 * px;
    placed.push([x, ly]);
    c.fillStyle = 'rgba(255,255,255,0.85)';
    const w = c.measureText(a.name).width;
    c.fillRect(x + r + 2 * px, ly - 9 * px, w + 4 * px, 12 * px);
    c.fillStyle = REFERENCE_OVERLAY_COLORS.anchor; c.fillText(a.name, x + r + 4 * px, ly + 1 * px);
  });
  // Forward arrow: rump to neck base.
  const f = ref.forward, dx = f[2] - f[0], dy = f[3] - f[1], len = Math.hypot(dx, dy);
  if (len > 1e-6) {
    const ux = dx / len, uy = dy / len, head = 12 * px;
    c.strokeStyle = REFERENCE_OVERLAY_COLORS.forward; c.fillStyle = REFERENCE_OVERLAY_COLORS.forward; c.lineWidth = 2.5 * px;
    c.beginPath(); c.moveTo(f[0], f[1]); c.lineTo(f[2] - ux * head, f[3] - uy * head); c.stroke();
    c.beginPath(); c.moveTo(f[2], f[3]); c.lineTo(f[2] - ux * head - uy * head * 0.5, f[3] - uy * head + ux * head * 0.5);
    c.lineTo(f[2] - ux * head + uy * head * 0.5, f[3] - uy * head - ux * head * 0.5); c.closePath(); c.fill();
  } else {
    // Facing the viewer (or away): a ring with a dot (towards) or a cross (away).
    const toward = (info?.view.yawDeg ?? 0) === 0 || Math.abs(info?.view.yawDeg ?? 0) < 90;
    c.strokeStyle = c.fillStyle = REFERENCE_OVERLAY_COLORS.forward; c.lineWidth = 2 * px;
    c.beginPath(); c.arc(f[0], f[1], 9 * px, 0, Math.PI * 2); c.stroke();
    if (toward) { c.beginPath(); c.arc(f[0], f[1], 3 * px, 0, Math.PI * 2); c.fill(); }
    else { c.beginPath(); c.moveTo(f[0] - 6 * px, f[1] - 6 * px); c.lineTo(f[0] + 6 * px, f[1] + 6 * px); c.moveTo(f[0] + 6 * px, f[1] - 6 * px); c.lineTo(f[0] - 6 * px, f[1] + 6 * px); c.stroke(); }
  }
  if (info) {
    const lines = [
      `Body plan: ${info.plan}`,
      `View: ${info.view.label} · ${Math.round(info.confidence * 100)} %${info.ambiguous ? ' (ambiguous)' : ''}`,
      `Pose: ${info.pose.kind} · ${Math.round(info.pose.confidence * 100)} %`,
    ];
    c.font = `${12 * px}px system-ui, sans-serif`;
    const w = Math.max(...lines.map((l) => c.measureText(l).width)) + 12 * px;
    c.fillStyle = 'rgba(255,255,255,0.9)'; c.fillRect(6 * px, 6 * px, w, lines.length * 16 * px + 8 * px);
    c.fillStyle = '#1b1b1b';
    lines.forEach((l, i) => c.fillText(l, 12 * px, 22 * px + i * 16 * px));
  }
  c.restore();
}
