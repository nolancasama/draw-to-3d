import type { AnatomyRole, AnatomyView } from '../types';
import type { Region } from './regions';

export interface Assignment { id: string; role: AnatomyRole; parent: number | null }
export interface TemplateResult { assignments: Map<number, Assignment>; view: AnatomyView; notes: string[] }

/** Contact length in pixel edges, indexed by region label. */
export function contacts(labels: Int32Array, W: number, H: number, count: number): Uint32Array {
  const side = count + 1, out = new Uint32Array(side * side);
  const add = (a: number, b: number) => { if (a && b && a !== b) { out[a * side + b]++; out[b * side + a]++; } };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (x + 1 < W) add(labels[i], labels[i + 1]);
    if (y + 1 < H) add(labels[i], labels[i + W]);
  }
  return out;
}

/** Labels drawn regions; never fits, stretches, or manufactures template geometry. */
export function labelQuadruped(regions: Region[], contact: Uint32Array, viewOverride?: AnatomyView): TemplateResult {
  const assignments = new Map<number, Assignment>(), notes: string[] = [];
  const side = regions.length + 1;
  const attached = (a: Region, b: Region) => contact[a.label * side + b.label] > 0;
  const w = (r: Region) => r.maxX - r.minX + 1, h = (r: Region) => r.maxY - r.minY + 1;
  let torso = regions[0], best = -Infinity;
  for (const r of regions) {
    if (!r.area) continue;
    let below = 0;
    for (const q of regions) if (attached(r, q) && q.y > r.y + h(r) * 0.35 && q.maxY > r.maxY + 2 && q.area < r.area * 0.65) below++;
    const score = r.area * (1 + 2 * Math.min(4, below));
    if (score > best) { torso = r; best = score; }
  }
  if (regions.length === 1) {
    assignments.set(torso.label, { id: 'body', role: 'body', parent: null });
    return { assignments, view: viewOverride ?? 'unknown', notes: ['No reliable internal boundary or silhouette neck was found.'] };
  }
  assignments.set(torso.label, { id: 'torso', role: 'torso', parent: null });
  let head: Region | undefined;
  best = -Infinity;
  for (const r of regions) {
    if (r === torso || !attached(torso, r) || r.area < torso.area * 0.12 || r.y > torso.y + h(torso) * 0.12) continue;
    const aspect = w(r) / h(r);
    if (aspect < 0.35 || aspect > 2.8) continue;
    const score = r.area * (r.y < torso.y ? 1.2 : 1);
    if (score > best) { best = score; head = r; }
  }
  if (head) assignments.set(head.label, { id: 'head', role: 'head', parent: torso.label });
  else notes.push('A head could not be distinguished reliably.');

  // A leg hangs below the torso. A hind leg split off with its thigh has a high centroid, so a region
  // that reaches well below the torso's bottom also counts, wherever its centroid is.
  // Stubby legs (a child's short legs) may be wider than tall when they hang below the torso.
  const hanging = (r: Region) => r.minY >= torso.y && r.maxY > torso.maxY + 2;
  const legs = regions.filter(r => r !== torso && r !== head && attached(torso, r)
    && h(r) >= w(r) * (hanging(r) ? 0.5 : 0.85)
    && r.maxY > torso.maxY + 2
    && (r.y > torso.y + h(torso) * 0.28 || r.maxY - torso.maxY >= Math.max(3, h(r) * 0.35)));
  let view: AnatomyView = 'unknown';
  if (head) {
    const dx = head.x - torso.x;
    const left = legs.filter(r => r.x < torso.x), right = legs.filter(r => r.x >= torso.x);
    const symmetric = left.length > 0 && left.length === right.length
      && Math.abs(legs.reduce((s, r) => s + r.x, 0) / legs.length - torso.x) < w(torso) * 0.16;
    if (Math.abs(dx) < w(torso) * 0.22 && head.y < torso.y - h(torso) * 0.25 && symmetric) view = 'front';
    else if (Math.abs(dx) >= w(torso) * 0.22) view = dx < 0 ? 'side-left' : 'side-right';
  }
  view = viewOverride ?? view;
  if (view === 'unknown') notes.push('The view is ambiguous.');
  const orderedLegs = legs.slice().sort((a, b) => a.x - b.x || a.y - b.y || a.label - b.label);
  const slots = new Map<string, number>();
  for (const r of orderedLegs) {
    let key: string, suffix: string;
    if (view === 'front') {
      const lr = r.x < torso.x ? 'left' : 'right';
      const n = slots.get(lr) ?? 0;
      key = lr; suffix = `${n === 0 ? 'front' : 'back'}-${lr}`;
    } else {
      const forward = viewOverride ? isForward(r, torso, view, head) : head ? (r.x - torso.x) * (head.x - torso.x) > 0 : r.x >= torso.x;
      key = forward ? 'front' : 'back';
      suffix = `${key}-${(slots.get(key) ?? 0) === 0 ? 'near' : 'far'}`;
    }
    const n = slots.get(key) ?? 0;
    if (n >= 2) { notes.push('Additional leg-like regions were retained in the torso.'); continue; }
    slots.set(key, n + 1);
    assignments.set(r.label, { id: `leg-${suffix}`, role: 'leg', parent: torso.label });
  }
  if (legs.length < 2) notes.push('Fewer than two legs could be distinguished reliably.');
  if (head) {
    const extras = regions.filter(r => !assignments.has(r.label) && attached(head!, r));
    // Ears stand on top of the head or, in a front view, droop at its sides: small, clearly
    // off-centre sideways, and not reaching below the head. (A side view's forward region is a muzzle.)
    const above = (r: Region) => r.y < head!.y - h(head!) * 0.18;
    const beside = (r: Region) => view === 'front' && Math.abs(r.x - head!.x) > w(head!) * 0.3 && r.y < head!.maxY
      && contact[r.label * side + head!.label] > contact[r.label * side + torso.label] && r.area < head!.area * 0.35;
    const ears = extras.filter(r => (above(r) || beside(r)) && r.area < head!.area * 0.5)
      .sort((a, b) => b.area - a.area || a.label - b.label).slice(0, 2)
      .sort((a, b) => a.x - b.x || a.label - b.label);
    for (let i = 0; i < Math.min(2, ears.length); i++) {
      const suffix = view === 'front' ? (i === 0 ? 'left' : 'right') : (i === 0 ? 'near' : 'far');
      assignments.set(ears[i].label, { id: `ear-${suffix}`, role: 'ear', parent: head.label });
    }
    const direction = view === 'side-left' ? -1 : 1;
    const muzzle = extras.filter(r => !assignments.has(r.label) && r.area < head!.area * 0.45
      && (r.x - head!.x) * direction > w(head!) * 0.25).sort((a, b) => b.area - a.area)[0];
    if (muzzle && view !== 'front') assignments.set(muzzle.label, { id: 'muzzle', role: 'muzzle', parent: head.label });
    // A side-view tail sticks out of the back end. For a centred front view, look
    // for a clear protrusion outside either side of the torso instead.
    const tailCandidates = regions.filter(r => !assignments.has(r.label) && attached(torso, r) && !hanging(r)
      && r.area < torso.area * 0.5).sort((a, b) => b.area - a.area);
    const sideTail = tailCandidates.find(r => (r.x - torso.x) * (viewOverride === 'side-left' ? -1 : viewOverride === 'side-right' ? 1 : head!.x - torso.x) < 0);
    const frontTail = !sideTail && view === 'front' ? tailCandidates.find(r => Math.abs(r.x - torso.x) > w(torso) * 0.44
      && Math.max(torso.minX - r.minX, r.maxX - torso.maxX) >= Math.max(4, w(r) * 0.35, w(torso) * 0.08)) : undefined;
    const tail = sideTail ?? frontTail;
    if (tail) assignments.set(tail.label, { id: 'tail', role: 'tail', parent: torso.label });
  }
  return { assignments, view, notes };
}

export function isForward(region: Region, torso: Region, view: AnatomyView, head?: Region): boolean {
  if (view === 'side-left') return region.x < torso.x;
  if (view === 'side-right') return region.x > torso.x;
  return head ? (region.x - torso.x) * (head.x - torso.x) > 0 : region.x >= torso.x;
}
