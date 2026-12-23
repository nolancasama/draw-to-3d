import type { AnatomyDebug, AnatomyOverrides, AnatomyPose, AnatomyRole, AnatomyView } from '../types';
import type { DepthRelation } from './depth';
import type { LayoutPart } from './layout';
import { describeRegions, type Region } from './regions';
import { contacts, isForward, type TemplateResult } from './template-quadruped';

type Report = NonNullable<AnatomyDebug['overrides']>[number];
type Side = NonNullable<NonNullable<AnatomyOverrides['parts']>[number]['side']>;
const roles = new Set<AnatomyRole>(['torso', 'head', 'neck', 'leg', 'arm', 'ear', 'muzzle', 'beak', 'tail', 'wing', 'fin', 'trunk', 'segment', 'body']);
const views = new Set<AnatomyView>(['side-left', 'side-right', 'front', 'unknown']);
const poses = new Set<AnatomyPose>(['standing', 'sitting', 'walking', 'lying', 'jumping']);
const missingRegion = 'A point is outside the labelled regions.';

export function hasAnatomyOverrides(value?: AnatomyOverrides): boolean {
  return value?.view !== undefined || value?.viewYawDeg !== undefined || value?.pose !== undefined || !!(value?.parts?.length || value?.attach?.length || value?.depth?.length || value?.pivots?.length);
}

export function correctionLine(report: Report): string {
  const ids = report.partIds.length ? ` (${report.partIds.join(', ')})` : '';
  return `${report.applied ? 'Applied' : 'Ignored'} ${report.kind} correction ${report.index + 1}${ids}. ${report.reason}`;
}

/** Resolve point references on the label grid and keep region keys until IDs have settled. */
export class AnatomyCorrections {
  private readonly entries = new Map<Report, number[]>();
  private readonly partReports: Report[];
  private readonly attachmentReports: Report[];
  private readonly depthReports: Report[];
  private readonly pivotReports: Report[];
  readonly view: AnatomyView | undefined;
  /** v10: hand-set viewpoint (degrees) and pose for the reference body plan. */
  readonly viewYawDeg: number | undefined;
  readonly pose: AnatomyPose | undefined;
  readonly explicitSides = new Set<number>();
  changedPartRoles = false;

  constructor(private readonly value: AnatomyOverrides) {
    this.partReports = this.add('part', value.parts);
    this.attachmentReports = this.add('attach', value.attach);
    this.depthReports = this.add('depth', value.depth);
    this.pivotReports = this.add('pivot', value.pivots);
    if (value.view !== undefined) {
      const report = this.add('view', [value.view])[0];
      this.view = views.has(value.view) ? value.view : undefined;
      this.update(report, [], this.view !== undefined, this.view ? `Set the view to ${this.view}.` : 'The view is invalid.');
    }
    if (value.viewYawDeg !== undefined) {
      const report = this.add('viewpoint', [value.viewYawDeg])[0];
      const ok = typeof value.viewYawDeg === 'number' && Number.isFinite(value.viewYawDeg);
      this.viewYawDeg = ok ? value.viewYawDeg : undefined;
      this.update(report, [], ok, ok ? `Set the reference viewpoint to ${Math.round(value.viewYawDeg)}°.` : 'The viewpoint is invalid.');
    }
    if (value.pose !== undefined) {
      const report = this.add('pose', [value.pose])[0];
      this.pose = poses.has(value.pose) ? value.pose : undefined;
      this.update(report, [], this.pose !== undefined, this.pose ? `Set the pose to ${this.pose}.` : 'The pose is invalid.');
    }
  }

  get reports(): Report[] { return [...this.entries.keys()]; }

  private add(kind: Report['kind'], items: unknown): Report[] {
    if (!Array.isArray(items)) return [];
    return items.map((_, index) => {
      const report: Report = { kind, index, applied: false, partIds: [], reason: missingRegion };
      this.entries.set(report, []);
      return report;
    });
  }

  private update(report: Report, labels: number[], applied: boolean, reason: string) {
    this.entries.set(report, labels);
    report.applied = applied;
    report.reason = reason;
  }

  /** Hand-authored role and side choices take precedence over the template's slot assignments. */
  relabel(template: TemplateResult, labels: Int32Array, regions: Region[], W: number, H: number, scale: number): Int32Array {
    if (!this.partReports.length) return labels;
    const { assignments, view } = template;
    const initial = labels;
    const lookup = pointLabel(initial, W, H, scale);
    const edits = new Map<number, Report>();
    const rolesChanged = new Set<number>();
    const sides = new Map<number, Side>();
    const merged = new Map<number, number>();
    let root = [...assignments].find(([, a]) => a.parent === null)![0];
    const front = view === 'front';
    const resolveMerge = (label: number) => {
      while (merged.has(label)) label = merged.get(label)!;
      return label;
    };
    for (const report of this.partReports) {
      const edit = this.value.parts![report.index];
      const label = lookup(edit?.at);
      if (!label) continue;
      if (merged.has(label)) {
        this.update(report, [label], false, 'An earlier correction merged this region.');
        continue;
      }
      const previous = assignments.get(label);
      if (edit.role === 'none') {
        const count = regions.length, adjacency = contacts(labels, W, H, count);
        let target = 0, length = 0;
        for (let other = 1; other <= count; other++) {
          const contact = adjacency[label * (count + 1) + other];
          if (contact > length) { target = other; length = contact; }
        }
        if (!target) {
          this.update(report, [label], false, 'The region has no shared edge with a neighbour.');
          continue;
        }
        labels = labels.map(id => id === label ? target : id);
        merged.set(label, target);
        assignments.delete(label);
        if (label === root) {
          const neighbour = assignments.get(target);
          assignments.set(target, neighbour ? { ...neighbour, parent: null } : { ...previous!, parent: null });
          root = target;
        }
        for (const [id, part] of assignments) if (part.parent === label) {
          part.parent = id === root ? null : id === target ? root : target;
        }
        if (!assignments.has(target)) assignments.set(target, { id: 'body', role: 'body', parent: root });
        this.update(report, [label], true, 'Merged into the neighbour with the longest shared edge.');
      } else {
        if (!roles.has(edit.role)) {
          this.update(report, [label], false, 'The role is invalid.');
          continue;
        }
        const side = edit.side;
        const sideRole = edit.role === 'leg' || edit.role === 'ear';
        if (side !== undefined && (!sideRole || !(front ? side === 'left' || side === 'right' : side === 'near' || side === 'far'))) {
          this.update(report, [label], false, 'That side is unavailable for this role and view.');
          continue;
        }
        if (!previous || previous.role !== edit.role) rolesChanged.add(label);
        assignments.set(label, { id: previous?.id ?? edit.role, role: edit.role, parent: previous ? previous.parent : root });
        if (edit.role === 'torso' && label !== root) {
          assignments.get(root)!.parent = label;
          assignments.get(label)!.parent = null;
          root = label;
        }
        if (side) sides.set(label, side);
        else sides.delete(label);
        this.update(report, [label], true, `Labelled the region ${side ? `${side} ` : ''}${edit.role}.`);
      }
      const older = edits.get(label);
      if (older) this.update(older, [label], false, 'Superseded by a later part correction.');
      edits.set(label, report);
    }
    this.changedPartRoles = rolesChanged.size > 0 || merged.size > 0;
    if (this.changedPartRoles) {
      const updated = describeRegions(labels, W, H);
      const adjacency = contacts(labels, W, H, updated.length);
      for (const [id, part] of assignments) {
        if (id === root || (!rolesChanged.has(id) && !rolesChanged.has(part.parent!))) continue;
        const wantsHead = part.role === 'ear' || part.role === 'muzzle' || part.role === 'beak';
        let parent = root, length = 0;
        if (wantsHead) for (const [candidate, p] of assignments) {
          const contact = adjacency[id * (updated.length + 1) + candidate];
          if (p.role === 'head' && contact > length) { parent = candidate; length = contact; }
        }
        part.parent = parent;
      }
      regions = updated;
    }
    for (const label of sides.keys()) if (assignments.has(label)) this.explicitSides.add(label);
    nameParts(template, regions, root, rolesChanged, sides);
    for (const [report, keys] of this.entries) this.entries.set(report, keys.map(resolveMerge));
    return labels;
  }

  reparent(assignments: TemplateResult['assignments'], lookup: ReturnType<typeof pointLabel>): void {
    for (const report of this.attachmentReports) {
      const edit = this.value.attach![report.index];
      const child = lookup(edit?.at), parent = lookup(edit?.parent);
      const part = assignments.get(child), target = assignments.get(parent);
      const ids = [child, parent];
      if (!part || !target) this.update(report, ids, false, missingRegion);
      else if (part.parent === null) this.update(report, ids, false, 'The root must stay unattached.');
      else {
        let ancestor: number | null = parent;
        while (ancestor !== null && ancestor !== child) ancestor = assignments.get(ancestor)!.parent;
        if (ancestor === child) this.update(report, ids, false, 'This attachment would create a cycle.');
        else {
          part.parent = parent;
          this.update(report, ids, true, 'Set the parent of the selected part.');
        }
      }
    }
  }

  depth(parts: Map<number, LayoutPart>, lookup: ReturnType<typeof pointLabel>): DepthRelation[] {
    const edges: DepthRelation[] = [];
    for (const report of this.depthReports) {
      const edit = this.value.depth![report.index];
      const a = lookup(edit?.front), b = lookup(edit?.back);
      const front = parts.get(a)?.id, back = parts.get(b)?.id;
      if (!front || !back) this.update(report, [a, b], false, missingRegion);
      else if (front === back) this.update(report, [a, b], false, 'Both points name the same part.');
      else if (reachable(edges, back, front)) this.update(report, [a, b], false, 'This relation would contradict earlier depth corrections.');
      else {
        edges.push({ front, back, confidence: 1, evidence: 'override' });
        this.update(report, [a, b], true, 'Set the first part in front of the second.');
      }
    }
    return edges;
  }

  pivots(parts: Map<number, LayoutPart>, lookup: ReturnType<typeof pointLabel>): void {
    const overrides = new Map<number, Report>();
    for (const report of this.pivotReports) {
      const edit = this.value.pivots![report.index];
      const a = lookup(edit?.at), b = lookup(edit?.pivot);
      const part = parts.get(a);
      if (!part || !b) { this.update(report, [a], false, missingRegion); continue; }
      const older = overrides.get(a);
      if (older) this.update(older, [a], false, 'Superseded by a later pivot correction.');
      overrides.set(a, report);
      part.pivotOverride = { point: edit.pivot, index: report.index };
      this.update(report, [a], true, 'Set the anatomical pivot.');
    }
  }

  /** Part ids per report, through any absorption of unlabelled regions (absorbed[label] = surviving label). */
  setPartIds(parts: Map<number, LayoutPart>, absorbed?: Int32Array) {
    for (const [report, labels] of this.entries) {
      report.partIds = [...new Set(labels.flatMap(label => parts.get(absorbed?.[label] || label)?.id ?? []))];
    }
  }
}

export function pointLabel(labels: Int32Array, W: number, H: number, scale: number) {
  return (point?: [number, number]): number => {
    if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return 0;
    const x = Math.floor(point[0] / scale), y = Math.floor(point[1] / scale);
    return x >= 0 && y >= 0 && x < W && y < H ? labels[y * W + x] : 0;
  };
}

function reachable(edges: DepthRelation[], start: string, goal: string): boolean {
  const pending = new Set([start]);
  for (const id of pending) {
    if (id === goal) return true;
    for (const edge of edges) if (edge.front === id) pending.add(edge.back);
  }
  return false;
}

function nameParts({ assignments, view }: TemplateResult, regions: Region[], root: number, changed: Set<number>, sides: Map<number, Side>) {
  const front = view === 'front';
  const head = [...assignments].find(([, part]) => part.role === 'head')?.[0];
  const torso = regions[root - 1];
  const used = new Set<string>();
  const alternate: Record<Side, Side> = { near: 'far', far: 'near', left: 'right', right: 'left' };
  // Explicit sides take slots first. A drawn peer that occupied the requested slot can take the vacated one.
  const order = [...assignments.keys()].sort((a, b) => Number(sides.has(b)) - Number(sides.has(a)) || Number(changed.has(a)) - Number(changed.has(b)));
  for (const id of order) {
    const part = assignments.get(id)!;
    const role = part.role, region = regions[id - 1];
    let name = changed.has(id) ? role : part.id;
    if (role === 'ear' || role === 'leg') {
      const existing = !changed.has(id) ? /^(.*)-(near|far|left|right)$/.exec(part.id) : null;
      const side = sides.get(id) ?? existing?.[2] as Side | undefined ?? (front ? region.x < torso.x ? 'left' : 'right' : 'near');
      const legSlot = front ? used.has(`leg-front-${side}`) ? 'back' : 'front' : isForward(region, torso, view, head ? regions[head - 1] : undefined) ? 'front' : 'back';
      const stem = existing?.[1] ?? (role === 'leg' ? `leg-${legSlot}` : 'ear');
      name = `${stem}-${side}`;
      if (used.has(name) && !sides.has(id)) name = `${stem}-${alternate[side]}`;
      for (let n = 2; used.has(name); n++) name = `${stem}-${n}-${side}`;
    } else {
      const stem = name;
      for (let n = 2; used.has(name); n++) name = `${stem}-${n}`;
    }
    part.id = name;
    used.add(name);
  }
}
