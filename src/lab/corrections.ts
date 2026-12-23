import type { AnatomyDebug, AnatomyOverrides, DebugStages } from '../engine';
import type { LabState } from './state';

type XY = [number, number];
type PartEdit = NonNullable<AnatomyOverrides['parts']>[number];
type Region = AnatomyDebug['regions'][number];
type OverrideKind = NonNullable<AnatomyDebug['overrides']>[number]['kind'];

const roles: [PartEdit['role'], string][] = [
  ['torso', 'Torso'], ['head', 'Head'], ['neck', 'Neck'], ['leg', 'Leg'], ['arm', 'Arm'], ['ear', 'Ear'],
  ['muzzle', 'Muzzle'], ['beak', 'Beak'], ['tail', 'Tail'], ['wing', 'Wing'], ['fin', 'Fin'], ['trunk', 'Trunk'],
  ['segment', 'Segment'], ['body', 'Body'], ['none', 'Not a part'],
];
const arrayKeys = { part: 'parts', attach: 'attach', depth: 'depth', pivot: 'pivots' } as const;
/** Reference viewpoints offered for correction (yaw degrees; see AnatomyOverrides.viewYawDeg). */
const viewpoints: [string, string][] = [
  ['', 'Auto'], ['0', 'Front'], ['45', 'Three-quarter front, facing right'], ['-45', 'Three-quarter front, facing left'],
  ['90', 'Side, facing right'], ['-90', 'Side, facing left'], ['135', 'Three-quarter rear, facing right'],
  ['-135', 'Three-quarter rear, facing left'], ['180', 'Rear'],
];
const poses: [string, string][] = [['', 'Auto'], ['standing', 'Standing'], ['sitting', 'Sitting'], ['walking', 'Walking'], ['lying', 'Lying'], ['jumping', 'Jumping']];

export function correctionRegionAt(stages: DebugStages | undefined, at: readonly [number, number]): Region | undefined {
  const debug = stages?.anatomy;
  if (!debug) return;
  const { width, height, data } = debug.labels;
  const x = Math.floor(at[0] / stages.maskScale), y = Math.floor(at[1] / stages.maskScale);
  if (x >= 0 && x < width && y >= 0 && y < height) return debug.regions[data[y * width + x] - 1];
}

function sameRegion(stages: DebugStages | undefined, a: readonly [number, number], b: readonly [number, number]): boolean {
  const region = correctionRegionAt(stages, a);
  return region !== undefined && region === correctionRegionAt(stages, b);
}

const referencePoints = new WeakMap<DebugStages, Map<string, XY>>();
function partPoints(stages: DebugStages, doc: LabState['doc']): Map<string, XY> {
  const cached = referencePoints.get(stages);
  if (cached) return cached;
  const points = new Map<string, XY>();
  const debug = stages.anatomy!;
  const { width, height, data } = debug.labels;
  const preferred = new Set<string>();
  for (let i = 0; i < data.length; i++) {
    const label = data[i], id = debug.regions[label - 1]?.partId;
    if (!id || preferred.has(id)) continue;
    const x = i % width, y = Math.floor(i / width);
    const inside = x > 0 && x + 1 < width && y > 0 && y + 1 < height &&
      data[i - 1] === label && data[i + 1] === label && data[i - width] === label && data[i + width] === label;
    if (inside || !points.has(id)) {
      const k = stages.maskScale;
      points.set(id, [(x * k + Math.min((x + 1) * k, doc.width)) / 2, (y * k + Math.min((y + 1) * k, doc.height)) / 2]);
    }
    if (inside) preferred.add(id);
  }
  referencePoints.set(stages, points);
  return points;
}

function replace<T>(entries: readonly T[] | undefined, index: number, entry?: T): T[] {
  const copy = [...(entries ?? [])];
  if (index >= 0) copy.splice(index, 1, ...(entry === undefined ? [] : [entry]));
  else if (entry !== undefined) copy.push(entry);
  return copy;
}

function write(state: LabState, next: AnatomyOverrides, changed: () => void): void {
  const overrides: AnatomyOverrides = {};
  if (next.view) overrides.view = next.view;
  if (next.viewYawDeg !== undefined) overrides.viewYawDeg = next.viewYawDeg;
  if (next.pose) overrides.pose = next.pose;
  if (next.parts?.length) overrides.parts = next.parts;
  if (next.attach?.length) overrides.attach = next.attach;
  if (next.depth?.length) overrides.depth = next.depth;
  if (next.pivots?.length) overrides.pivots = next.pivots;
  if (Object.keys(overrides).length) state.settings.anatomyOverrides = overrides;
  else delete state.settings.anatomyOverrides;
  changed();
}

export function setCorrectionPivot(state: LabState, at: XY, pivot: XY, changed: () => void): void {
  const overrides = state.settings.anatomyOverrides;
  const index = overrides?.pivots?.findIndex((entry) => sameRegion(state.anatomyStagesForDrawing, entry.at, at)) ?? -1;
  state.selectCorrectionRegion(at);
  write(state, { ...overrides, pivots: replace(overrides?.pivots, index, { at, pivot }) }, changed);
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const option = (value: string, label: string, current: string) =>
  `<option value="${escape(value)}"${value === current ? ' selected' : ''}>${escape(label)}</option>`;

function activeCorrections(overrides: AnatomyOverrides) {
  const point = ([x, y]: XY) => `(${Math.round(x)}, ${Math.round(y)})`;
  const entries: { kind: OverrideKind; index: number; label: string }[] = [];
  if (overrides.view) entries.push({ kind: 'view', index: 0, label: `View · ${overrides.view}` });
  if (overrides.viewYawDeg !== undefined) entries.push({ kind: 'viewpoint', index: 0, label: `Viewpoint · ${viewpoints.find(([v]) => Number(v) === overrides.viewYawDeg && v !== '')?.[1] ?? `${overrides.viewYawDeg}°`}` });
  if (overrides.pose) entries.push({ kind: 'pose', index: 0, label: `Pose · ${overrides.pose}` });
  overrides.parts?.forEach(({ at, role, side }, index) => entries.push({
    kind: 'part', index, label: `${roles.find(([value]) => value === role)?.[1] ?? role}${side ? ` · ${side}` : ''} at ${point(at)}`,
  }));
  overrides.attach?.forEach(({ at, parent }, index) => entries.push({ kind: 'attach', index, label: `Parent of ${point(at)} to ${point(parent)}` }));
  overrides.depth?.forEach(({ front, back }, index) => entries.push({ kind: 'depth', index, label: `Depth · ${point(front)} in front of ${point(back)}` }));
  overrides.pivots?.forEach(({ at, pivot }, index) => entries.push({ kind: 'pivot', index, label: `Pivot of ${point(at)} to ${point(pivot)}` }));
  return entries;
}

export function buildCorrections(host: HTMLElement, state: LabState, changed: () => void): void {
  function render(): void {
    const stages = state.anatomyStagesForDrawing, debug = stages?.anatomy;
    const overrides = state.settings.anatomyOverrides ?? {};
    const { at, pickingPivot } = state.correctionSelection;
    const region = at && correctionRegionAt(stages, at);
    const partId = region && region.partId;
    const parts = stages ? state.result?.anatomy?.parts ?? [] : [];
    const part = parts.find((p) => p.id === partId);
    const byPoint = (entry: { at: XY }) => at !== null && sameRegion(stages, at, entry.at);
    const partIndex = overrides.parts?.findIndex(byPoint) ?? -1;
    const attachIndex = overrides.attach?.findIndex(byPoint) ?? -1;
    const partEdit = overrides.parts?.[partIndex], attachEdit = overrides.attach?.[attachIndex];
    const role = partEdit?.role ?? part?.role ?? roles.find(([value]) => partId && (partId === value || partId.startsWith(value + '-')))?.[0] ?? '';
    const side = partEdit?.side ?? part?.side ?? '';
    const view = overrides.view ?? '';
    const front = (state.result?.anatomy?.view ?? view) === 'front';
    const pickEnabled = state.overlays.anatomy || state.overlays.depthOrder;
    const points = stages && debug ? partPoints(stages, state.doc) : new Map<string, XY>();
    const currentParent = attachEdit ? correctionRegionAt(stages, attachEdit.parent)?.partId : undefined;
    const parents = [...points.keys()].filter((id) => id !== partId);
    const relations = debug?.occlusion?.relations ?? [];
    const entries = activeCorrections(overrides);
    const reports = state.resultSource?.overrides === state.settings.anatomyOverrides ? debug?.overrides : undefined;
    const depthOpen = host.querySelector('details')?.open;
    const focused = host.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.testid : undefined;
    const status = pickingPivot ? 'Click the drawing to place the pivot. Press Esc to cancel.'
      : region ? `Selected ${partId ?? 'unassigned region'}`
      : !debug ? 'Convert a drawing with an anatomical template to select its regions.'
      : !pickEnabled ? 'Turn on Body parts or Depth order to select a region.'
      : 'Click a region on the drawing to select it.';

    host.innerHTML = `
      <div class="section-head"><h4>Corrections</h4></div>
      <p class="note" role="status" data-testid="correction-selection">${escape(status)}</p>
      ${region ? `
        <div class="field"><label for="correction-role">Role</label><select id="correction-role" data-testid="correction-role">
          ${role ? '' : '<option value="" disabled selected>Unassigned</option>'}
          ${roles.map(([value, label]) => option(value, label, role)).join('')}
        </select></div>
        ${role === 'leg' || role === 'ear' ? `
          <div class="field"><label for="correction-side">Side</label><select id="correction-side" data-testid="correction-side">
            ${option('', 'Auto', side)}
            ${(front ? [['left', 'Left'], ['right', 'Right']] : [['near', 'Near'], ['far', 'Far']])
              .map(([value, label]) => option(value, label, side)).join('')}
          </select></div>` : ''}
        ${partId ? `
          <div class="field"><label for="correction-parent">Parent</label><select id="correction-parent" data-testid="correction-parent"${parents.length ? '' : ' disabled'}>
            ${option('', part?.parent ? `Auto (${part.parent})` : 'Auto', currentParent ?? '')}
            ${parents.map((id) => option(id, id, currentParent ?? '')).join('')}
          </select></div>
          <button type="button" data-testid="correction-pivot" aria-pressed="${pickingPivot}">${pickingPivot ? 'Cancel pivot' : 'Set pivot'}</button>` : ''}
      ` : ''}
      <div class="field"><label for="correction-view">View</label><select id="correction-view" data-testid="correction-view">
        ${[['', 'Auto'], ['side-left', 'Side-left'], ['side-right', 'Side-right'], ['front', 'Front']]
          .map(([value, label]) => option(value, label, view)).join('')}
        ${view === 'unknown' ? option('unknown', 'Unknown', view) : ''}
      </select></div>
      <div class="field"><label for="correction-viewpoint" title="Viewpoint of the reference body plan: turns the reconstruction's depth (three-quarter views).">Viewpoint</label><select id="correction-viewpoint" data-testid="correction-viewpoint">
        ${viewpoints.map(([value, label]) => option(value, label, overrides.viewYawDeg === undefined ? '' : String(overrides.viewYawDeg))).join('')}
      </select></div>
      <div class="field"><label for="correction-pose">Pose</label><select id="correction-pose" data-testid="correction-pose">
        ${poses.map(([value, label]) => option(value, label, overrides.pose ?? '')).join('')}
      </select></div>
      ${relations.length ? `<details${depthOpen ? ' open' : ''}>
        <summary>Depth relations (${relations.length})</summary>
        ${relations.map(({ front, back, evidence }, i) => `
          <div class="field correction-row"><span>${escape(front)} → ${escape(back)} <small>(${evidence})</small></span>
          <button type="button" data-swap="${i}" data-testid="correction-swap-${i}" aria-label="Swap ${escape(front)} and ${escape(back)}"${points.has(front) && points.has(back) ? '' : ' disabled title="Both parts need a drawn region"'}>Swap</button></div>
        `).join('')}
      </details>` : ''}
      ${entries.length ? `
        <div class="section-head correction-active"><h4>Active corrections</h4><button type="button" data-testid="correction-clear">Clear corrections</button></div>
        ${entries.map(({ kind, index, label }) => {
          const report = reports?.find((r) => r.kind === kind && r.index === index);
          return `<div class="field correction-row">
            <span>${escape(label)}${report ? `<small>${report.applied ? 'Applied' : 'Ignored'} · ${escape(report.reason)}</small>` : ''}</span>
            <button type="button" data-remove="${kind}" data-index="${index}" data-testid="correction-remove-${kind}-${index}" aria-label="Remove ${escape(label)}">Remove</button>
          </div>`;
        }).join('')}
      ` : ''}
    `;
    const select = (id: string, apply: (v: string) => void) => {
      const el = host.querySelector<HTMLSelectElement>(`#correction-${id}`);
      el?.addEventListener('change', () => apply(el.value));
    };
    select('view', (v) => write(state, { ...overrides, view: v ? v as AnatomyOverrides['view'] : undefined }, changed));
    select('viewpoint', (v) => write(state, { ...overrides, viewYawDeg: v === '' ? undefined : Number(v) }, changed));
    select('pose', (v) => write(state, { ...overrides, pose: v ? v as AnatomyOverrides['pose'] : undefined }, changed));
    if (at) {
      const atPoint: XY = [...at];
      select('role', (v) => write(state, { ...overrides, parts: replace(overrides.parts, partIndex, { at: atPoint, role: v as PartEdit['role'] }) }, changed));
      select('side', (v) => write(state, { ...overrides, parts: replace(overrides.parts, partIndex,
        { at: atPoint, role: role as PartEdit['role'], side: (v || undefined) as PartEdit['side'] }) }, changed));
      select('parent', (v) => {
        const parent = points.get(v);
        write(state, { ...overrides, attach: replace(overrides.attach, attachIndex, parent ? { at: atPoint, parent } : undefined) }, changed);
      });
      host.querySelector('[data-testid=correction-pivot]')?.addEventListener('click', () => state.selectCorrectionRegion(at, !pickingPivot));
    }
    host.querySelectorAll<HTMLButtonElement>('[data-swap]').forEach((button) => button.addEventListener('click', () => {
      const edge = relations[Number(button.dataset.swap)];
      const front = points.get(edge.back), back = points.get(edge.front);
      if (!front || !back) return;
      const index = overrides.depth?.findIndex((d) => (sameRegion(stages, d.front, front) && sameRegion(stages, d.back, back))
        || (sameRegion(stages, d.front, back) && sameRegion(stages, d.back, front))) ?? -1;
      write(state, { ...overrides, depth: replace(overrides.depth, index, { front, back }) }, changed);
    }));
    host.querySelectorAll<HTMLButtonElement>('[data-remove]').forEach((button) => button.addEventListener('click', () => {
      const kind = button.dataset.remove as OverrideKind, index = Number(button.dataset.index);
      if (kind === 'view') write(state, { ...overrides, view: undefined }, changed);
      else if (kind === 'viewpoint') write(state, { ...overrides, viewYawDeg: undefined }, changed);
      else if (kind === 'pose') write(state, { ...overrides, pose: undefined }, changed);
      else {
        const key = arrayKeys[kind];
        write(state, { ...overrides, [key]: overrides[key]?.filter((_, i) => i !== index) }, changed);
      }
    }));
    host.querySelector('[data-testid=correction-clear]')?.addEventListener('click', () => write(state, {}, changed));
    if (focused) host.querySelector<HTMLElement>(`[data-testid="${focused}"]`)?.focus({ preventScroll: true });
  }
  for (const event of ['corrections', 'doc', 'settings', 'overlays', 'result'] as const) state.on(event, render);
  render();
}
