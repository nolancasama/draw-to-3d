import {
  buildGallery, createDocument, createRegistry, defaultSettings, FAMILIES, parseProject, serializeProject, settingsFor, toEngineData,
  type ConversionMethod, type ConversionResult, type ConversionSettings, type GalleryItem, type RGBA,
} from './engine';
import { contourStrokes, documentStrokes, SketchRecognizer, type Recognition } from './recognition';
import { ConversionClient } from './engine/worker/client';
import { exportGLB } from './adapters/three';
import { Editor } from './lab/editor';
import { buildDebug, renderResults, updateDebug } from './lab/infoPanels';
import { cornerColor, decodeAssets, decodeDataUrl, download, makeAssetRef, opaqueCorners, rasterToDataUrl, readFileDataUrl } from './lab/io';
import { methodName, renderSettings, updateObjectPanel, type ObjectHooks } from './lab/settingsPanel';
import { History, LabState, hexToRgba, rgbaToHex, type Tool } from './lab/state';
import { Viewport, type DisplayMode, type PoseName, type ViewName } from './lab/viewport';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

const state = new LabState();
const history = new History();
const editor = new Editor(state, history, $('#canvas-host'), settingsChanged);
const viewport = new Viewport($('#viewport-host'));
const client = new ConversionClient();
const gallery = buildGallery();
const registry = createRegistry();
let recognizer: SketchRecognizer | null = null;
SketchRecognizer.load(`${import.meta.env.BASE_URL}models/sketch-model.bin`)
  .then((r) => { recognizer = r; state.recognizerStatus = 'ready'; if (state.recon.selection === 'auto') scheduleConvert(); else refreshObjectPanel(); })
  .catch(() => { state.recognizerStatus = 'unavailable'; refreshObjectPanel(); });

// ─── Status / toast ──────────────────────────────────────────────────────────
function setStatus(text: string, kind: '' | 'ok' | 'warn' | 'err' | 'busy' = ''): void {
  const s = $('#status');
  s.textContent = text;
  s.className = `status-pill ${kind}`;
}
let toastTimer = 0;
function toast(text: string): void {
  const t = $('#toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { t.hidden = true; }, 4200);
}

// ─── Conversion ──────────────────────────────────────────────────────────────
let convertSeq = 0;
let pendingTimer = 0;
let lastConvertDone: Promise<void> = Promise.resolve();

function scheduleConvert(): void {
  if (!state.autoConvert) { setStatus('Not converted', ''); return; }
  clearTimeout(pendingTimer);
  pendingTimer = window.setTimeout(() => { void convertNow(); }, 250);
}

function convertNow(): Promise<void> {
  clearTimeout(pendingTimer);
  const seq = ++convertSeq;
  setStatus('Converting…', 'busy');
  const overrides = state.settings.anatomyOverrides;
  const req = { drawing: state.doc, assets: state.assets, settings: structuredClone(state.settings), debug: true };
  let job;
  if (state.recon.selection === 'auto') {
    const recognition = recognizeNow();
    job = client.reconstruct({ ...req, selection: 'auto', style: state.recon.style, category: state.recon.category, recognition: recognition && !recognition.skipped ? recognition : null });
  } else {
    state.recognition = null;
    job = client.reconstruct({ ...req, selection: 'manual' });
  }
  const p = job.then((out) => {
    if ('cancelled' in out || seq !== convertSeq) return;
    state.resultSource = { drawing: req.drawing, overrides };
    applyResult(out);
  });
  lastConvertDone = p;
  return p;
}

/** Runs the classifier on the drawing's pen strokes (a few ms, main thread) unless a category is chosen. */
function recognizeNow(): Recognition | null {
  if (state.recon.category || !state.recon.recognize || !recognizer) { state.recognition = null; return null; }
  const { strokes, hasImages } = documentStrokes(state.doc);
  let input = strokes;
  // Imported images have no pen strokes: use the outline of the last conversion instead.
  if (!strokes.length && hasImages && state.result?.diagnostics.stages) input = contourStrokes(state.result.diagnostics.stages.simplifiedContours);
  state.recognition = recognizer.recognize(input);
  return state.recognition;
}

function applyResult(r: ConversionResult): void {
  state.result = r;
  viewport.setResult(r);
  syncPoseControls();
  const msgBox = $('#viewport-message');
  if (!r.ok) {
    const e = r.diagnostics.messages.find((m) => m.severity === 'error');
    msgBox.innerHTML = `<h3>No 3D object yet</h3><p>${escapeHtml(e?.message ?? 'The conversion failed.')}</p>${e?.suggestion ? `<p>→ ${escapeHtml(e.suggestion)}</p>` : ''}<p>Your drawing has not been changed.</p>`;
    msgBox.hidden = false;
    setStatus('Failed', 'err');
  } else {
    msgBox.hidden = true;
    const warn = r.diagnostics.messages.some((m) => m.severity === 'warning');
    setStatus(`${r.diagnostics.totalMs.toFixed(0)} ms${warn ? ' · check' : ''}`, warn ? 'warn' : 'ok');
  }
  state.emit('result');
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// ─── Tool rail ───────────────────────────────────────────────────────────────
const ICONS: Record<string, string> = {
  brush: '<path d="M4 20c2 0 4-1 4-3s-2-2-2-2l9-9 3 3-9 9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  eraser: '<path d="M8 20h11M5 15l8-8 6 6-6 6H9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  line: '<path d="M5 19L19 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  rect: '<rect x="5" y="6" width="14" height="12" rx="1" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8" ry="6" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  polygon: '<path d="M12 4l8 6-3 9H7l-3-9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  fill: '<path d="M6 11l6-6 6 6-6 6z M18 15c0 2 1 3 1 4a1 1 0 01-2 0c0-1 1-2 1-4z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
  undo: '<path d="M9 7L5 11l4 4M5 11h9a5 5 0 010 10h-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  redo: '<path d="M15 7l4 4-4 4M19 11h-9a5 5 0 000 10h3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  clear: '<path d="M6 7h12M9 7V5h6v2M8 7l1 12h6l1-12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
};
const TOOLS: [Tool, string, string][] = [
  ['brush', 'Brush (B)', 'b'], ['eraser', 'Eraser (E)', 'e'], ['line', 'Line (L)', 'l'], ['rect', 'Rectangle (R), Shift = square', 'r'],
  ['ellipse', 'Ellipse (O), Shift = circle', 'o'], ['polygon', 'Polygon (P): click points, double-click or Enter to close', 'p'], ['fill', 'Fill (F)', 'f'],
];
const svg = (name: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

function buildRail(): void {
  const rail = $('#tool-rail');
  rail.innerHTML = '';
  for (const [tool, title] of TOOLS) {
    const b = document.createElement('button');
    b.innerHTML = svg(tool); b.title = title; b.dataset.tool = tool; b.dataset.testid = `tool-${tool}`;
    b.setAttribute('aria-pressed', String(state.editor.tool === tool));
    b.addEventListener('click', () => setTool(tool));
    rail.append(b);
  }
  rail.append(Object.assign(document.createElement('div'), { className: 'rail-sep' }));
  for (const [name, title, fn] of [['undo', 'Undo (Ctrl+Z)', undo], ['redo', 'Redo (Ctrl+Y)', redo], ['clear', 'Clear layer', clearLayer]] as const) {
    const b = document.createElement('button');
    b.innerHTML = svg(name); b.title = title; b.dataset.testid = `action-${name}`;
    b.addEventListener('click', () => fn());
    rail.append(b);
  }
  syncRail();
}
function syncRail(): void {
  document.querySelectorAll<HTMLButtonElement>('#tool-rail [data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === state.editor.tool)));
  const u = document.querySelector<HTMLButtonElement>('[data-testid=action-undo]');
  const r = document.querySelector<HTMLButtonElement>('[data-testid=action-redo]');
  if (u) u.disabled = !history.canUndo;
  if (r) r.disabled = !history.canRedo;
}
function setTool(t: Tool): void { editor.cancelInProgress(); state.editor.tool = t; syncRail(); buildToolOptions(); state.emit('editor'); }

// ─── Tool options + layers ───────────────────────────────────────────────────
const SWATCHES: RGBA[] = [[30, 30, 30, 255], [255, 255, 255, 255], [214, 48, 49, 255], [225, 112, 85, 255], [253, 203, 110, 255], [0, 184, 148, 255], [9, 132, 227, 255], [108, 92, 231, 255], [140, 90, 50, 255], [120, 120, 130, 255]];

function buildToolOptions(): void {
  const host = $('#tool-options');
  const ed = state.editor;
  const shape = ed.tool === 'rect' || ed.tool === 'ellipse' || ed.tool === 'polygon';
  const widthUsed = ed.tool === 'brush' || ed.tool === 'eraser' || ed.tool === 'line' || (shape && !ed.shapeFilled);
  host.innerHTML = `
    <div class="group"><input type="color" data-testid="color" value="${rgbaToHex(ed.color)}" title="Colour">
      <div class="swatches">${SWATCHES.map((c, i) => `<button class="swatch${rgbaToHex(c) === rgbaToHex(ed.color) ? ' active' : ''}" data-sw="${i}" style="background:${rgbaToHex(c)}" title="${rgbaToHex(c)}"></button>`).join('')}</div></div>
    ${widthUsed ? `<div class="group"><span>Width</span><input type="range" min="1" max="80" step="1" value="${ed.width}" data-testid="width"><span class="value" id="width-val">${ed.width}px</span></div>` : ''}
    ${shape ? `<div class="group"><label class="check"><input type="checkbox" data-testid="shape-filled" ${ed.shapeFilled ? 'checked' : ''}> Filled</label></div>` : ''}
    ${ed.tool === 'fill' ? `<div class="group"><span>Tolerance</span><input type="range" min="0" max="128" value="${ed.fillTolerance}" data-testid="fill-tol"><span class="value" id="tol-val">${ed.fillTolerance}</span></div>` : ''}
    <div class="group"><label class="check"><input type="checkbox" data-opt="grid" ${ed.grid ? 'checked' : ''}> Grid</label>
      <label class="check"><input type="checkbox" data-opt="snap" ${ed.snap ? 'checked' : ''}> Snap</label>
      <label class="check"><input type="checkbox" data-opt="symmetry" data-testid="symmetry" ${ed.symmetry ? 'checked' : ''}> Mirror</label></div>
    <div class="group" data-testid="layers"><span>Layer</span><select data-testid="layer-select">${state.doc.layers.map((l) => `<option value="${l.id}" ${l.id === state.activeLayer().id ? 'selected' : ''}>${escapeHtml(l.name)}${l.visible ? '' : ' (hidden)'}</option>`).join('')}</select>
      <button data-layer="toggle" title="Show / hide layer">${state.activeLayer().visible ? 'Hide' : 'Show'}</button>
      <button data-layer="add" title="Add layer">+</button>
      <button data-layer="del" title="Delete layer" ${state.doc.layers.length < 2 ? 'disabled' : ''}>−</button></div>`;
  host.querySelector<HTMLInputElement>('[data-testid=color]')!.addEventListener('input', (e) => { ed.color = hexToRgba((e.target as HTMLInputElement).value); buildToolOptions(); });
  host.querySelectorAll<HTMLButtonElement>('[data-sw]').forEach((b) => b.addEventListener('click', () => { ed.color = [...SWATCHES[Number(b.dataset.sw)]] as RGBA; buildToolOptions(); }));
  host.querySelector<HTMLInputElement>('[data-testid=width]')?.addEventListener('input', (e) => { ed.width = Number((e.target as HTMLInputElement).value); $('#width-val').textContent = `${ed.width}px`; });
  host.querySelector<HTMLInputElement>('[data-testid=shape-filled]')?.addEventListener('change', (e) => { ed.shapeFilled = (e.target as HTMLInputElement).checked; buildToolOptions(); });
  host.querySelector<HTMLInputElement>('[data-testid=fill-tol]')?.addEventListener('input', (e) => { ed.fillTolerance = Number((e.target as HTMLInputElement).value); $('#tol-val').textContent = String(ed.fillTolerance); });
  host.querySelectorAll<HTMLInputElement>('[data-opt]').forEach((cb) => cb.addEventListener('change', () => { (ed as unknown as Record<string, boolean>)[cb.dataset.opt!] = cb.checked; state.emit('editor'); }));
  host.querySelector<HTMLSelectElement>('[data-testid=layer-select]')!.addEventListener('change', (e) => { state.activeLayerId = (e.target as HTMLSelectElement).value; buildToolOptions(); });
  host.querySelectorAll<HTMLButtonElement>('[data-layer]').forEach((b) => b.addEventListener('click', () => layerAction(b.dataset.layer!)));
}

function replaceDoc(mutate: () => void): void {
  history.push(state.doc);
  mutate();
  editor.reset();
  syncRail(); buildToolOptions();
  state.emit('doc');
}

function layerAction(kind: string): void {
  const layer = state.activeLayer();
  if (kind === 'toggle') {
    replaceDoc(() => { state.doc = { ...state.doc, layers: state.doc.layers.map((l) => (l.id === layer.id ? { ...l, visible: !l.visible } : l)) }; });
  } else if (kind === 'add') {
    const id = `layer-${Date.now().toString(36)}`;
    replaceDoc(() => { state.doc = { ...state.doc, layers: [...state.doc.layers, { id, name: `Layer ${state.doc.layers.length + 1}`, visible: true, opacity: 1, ops: [] }] }; state.activeLayerId = id; });
  } else if (kind === 'del' && state.doc.layers.length > 1) {
    replaceDoc(() => { state.doc = { ...state.doc, layers: state.doc.layers.filter((l) => l.id !== layer.id) }; state.activeLayerId = state.doc.layers[state.doc.layers.length - 1].id; });
  }
}

function undo(): void {
  const d = history.undo(state.doc);
  if (!d) return;
  state.doc = d; ensureActiveLayer(); editor.reset(); syncRail(); buildToolOptions(); state.emit('doc');
}
function redo(): void {
  const d = history.redo(state.doc);
  if (!d) return;
  state.doc = d; ensureActiveLayer(); editor.reset(); syncRail(); buildToolOptions(); state.emit('doc');
}
function clearLayer(): void {
  const id = state.activeLayer().id;
  if (!state.activeLayer().ops.length) return;
  replaceDoc(() => { state.doc = { ...state.doc, layers: state.doc.layers.map((l) => (l.id === id ? { ...l, ops: [] } : l)) }; });
}
function ensureActiveLayer(): void {
  if (!state.doc.layers.some((l) => l.id === state.activeLayerId)) state.activeLayerId = state.doc.layers[state.doc.layers.length - 1].id;
}

// ─── Viewport toolbar ────────────────────────────────────────────────────────
function buildViewToolbar(): void {
  const host = $('#view-toolbar');
  const views: [ViewName, string][] = [['front', 'Front'], ['back', 'Back'], ['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['bottom', 'Bottom'], ['iso', 'Reset']];
  const modes: [DisplayMode, string][] = [['texture', 'Texture'], ['solid', 'Solid'], ['wireframe', 'Wire'], ['collision', 'Collision'],
    ['parts', 'Parts'], ['volumes', 'Volumes'], ['joints', 'Joints'], ['exploded', 'Exploded']];
  const poses: [PoseName, string, string][] = [['rest', 'Rest', 'rest'], ['head', 'Head turn', 'head'], ['tail', 'Tail wag', 'tail'], ['legs', 'Leg swing', 'legs'], ['ears', 'Ear flick', 'ears'], ['play', '▶ All', 'play']];
  host.innerHTML = `
    <div class="seg" data-testid="projection"><button data-proj="perspective" aria-pressed="true">Persp</button><button data-proj="orthographic" aria-pressed="false">Ortho</button></div>
    <div class="seg">${views.map(([v, t]) => `<button data-view="${v}" data-testid="view-${v}">${t}</button>`).join('')}</div>
    <div class="seg" data-testid="display-mode">${modes.map(([m, t]) => `<button data-mode="${m}" data-testid="mode-${m}" aria-pressed="${m === 'texture'}">${t}</button>`).join('')}</div>
    <div class="seg" data-testid="pose-controls" hidden title="Pose preview: animates the rig within its joint limits">${poses.map(([p, t, id]) => `<button data-pose="${p}" data-testid="pose-${id}" aria-pressed="${p === 'rest'}">${t}</button>`).join('')}</div>
    <label class="check"><input type="checkbox" data-vt="com" checked> COM</label>
    <label class="check"><input type="checkbox" data-vt="grid" checked> Grid</label>
    <label class="check" title="Light">☀<input type="range" min="0.2" max="2" step="0.1" value="1" data-vt="light"></label>`;
  host.querySelectorAll<HTMLButtonElement>('[data-proj]').forEach((b) => b.addEventListener('click', () => {
    viewport.setProjection(b.dataset.proj as 'perspective' | 'orthographic');
    host.querySelectorAll('[data-proj]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  host.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => b.addEventListener('click', () => {
    const view = b.dataset.view as ViewName;
    if (view === 'front') {
      viewport.setProjection('orthographic');
      host.querySelectorAll<HTMLButtonElement>('[data-proj]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.proj === 'orthographic')));
    }
    viewport.setView(view);
  }));
  host.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    viewport.setMode(b.dataset.mode as DisplayMode);
    host.querySelectorAll('[data-mode]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  host.querySelectorAll<HTMLButtonElement>('[data-pose]').forEach((b) => b.addEventListener('click', () => {
    viewport.setPose(b.dataset.pose as PoseName);
    host.querySelectorAll('[data-pose]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  host.querySelector<HTMLInputElement>('[data-vt=com]')!.addEventListener('change', (e) => viewport.setCom((e.target as HTMLInputElement).checked));
  host.querySelector<HTMLInputElement>('[data-vt=grid]')!.addEventListener('change', (e) => viewport.setGrid((e.target as HTMLInputElement).checked));
  host.querySelector<HTMLInputElement>('[data-vt=light]')!.addEventListener('input', (e) => viewport.setLight(Number((e.target as HTMLInputElement).value)));
}

/** Pose buttons only for anatomical results; a new result starts at rest. */
function syncPoseControls(): void {
  const seg = document.querySelector<HTMLElement>('[data-testid=pose-controls]');
  if (!seg) return;
  seg.hidden = !state.result?.anatomy;
  viewport.setPose('rest');
  seg.querySelectorAll('[data-pose]').forEach((x) => x.setAttribute('aria-pressed', String((x as HTMLElement).dataset.pose === 'rest')));
}

viewport.onStats = (s) => {
  const r = state.result;
  $('#viewport-stats').textContent = `${s.fps} fps · ${s.drawCalls} draw calls · ${s.triangles.toLocaleString()} tris${r?.ok ? ` · ${r.parts.length} part${r.parts.length === 1 ? '' : 's'}` : ''}`;
  if (!$('#debug-body').hidden) updateDebug($('#debug-body'), state.result, s);
};

// ─── Side tabs ───────────────────────────────────────────────────────────────
document.querySelectorAll<HTMLButtonElement>('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs [data-tab]').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll<HTMLElement>('.tab-body').forEach((body) => { body.hidden = body.dataset.body !== b.dataset.tab; });
  if (b.dataset.tab === 'debug') updateDebug($('#debug-body'), state.result, viewport.stats);
}));

function settingsChanged(): void { state.emit('settings'); scheduleConvert(); }

const objectHooks: ObjectHooks = {
  pickCategory: (id) => { state.recon.category = id; state.recon.selection = 'auto'; rerenderSettings(); void convertNow(); },
  compare: () => { void compareMethods(); },
  fineTune: () => { fineTune(); },
};
function rerenderSettings(): void { renderSettings($('#settings-body'), state, settingsChanged, objectHooks); }
function refreshObjectPanel(): void { updateObjectPanel($('#settings-body'), state, objectHooks); }

/** The settings the automatic result used (method, category parameters, fill, density). */
function settingsUsed(base: ConversionSettings, method: ConversionMethod, categoryId: string | null): ConversionSettings {
  const s = settingsFor(base, method, categoryId, [], state.recon.style);
  const cat = categoryId ? registry.categories.get(categoryId) : undefined;
  if (cat && FAMILIES[cat.family].fillOutline && base.preset !== 'faithful') s.repairs = { ...s.repairs, fillEnclosedRegions: true };
  if (cat?.densityKgPerM3) s.material = { ...s.material, densityKgPerM3: cat.densityKgPerM3 };
  return s;
}

/** Switch to manual, starting from exactly what the automatic result used. */
function fineTune(): void {
  const info = state.result?.reconstruction;
  if (info && state.recon.selection === 'auto') state.settings = settingsUsed(state.settings, info.usedMethod, info.category);
  state.recon.selection = 'manual';
  rerenderSettings();
  settingsChanged();
}

/** Converts the same drawing with several methods and shows them side by side. */
async function compareMethods(): Promise<{ method: string; ok: boolean; triangles: number }[]> {
  const info = state.result?.reconstruction;
  const cat = state.recon.selection === 'auto' ? info?.category ?? state.recon.category : null;
  const methods: ConversionMethod[] = ['extrude', 'bevel', 'inflate'];
  if (info && !methods.includes(info.usedMethod)) methods.push(info.usedMethod);
  if (state.recon.selection === 'manual' && !methods.includes(state.settings.method.method)) methods.push(state.settings.method.method);
  setStatus('Comparing…', 'busy');
  const runner = new ConversionClient();
  const items: { label: string; result: ConversionResult }[] = [];
  try {
    for (const m of methods) {
      const r = await runner.convert({ drawing: state.doc, assets: state.assets, settings: settingsUsed(state.settings, m, cat ?? null) });
      if (!('cancelled' in r)) items.push({ label: methodName(m), result: r });
    }
  } finally { runner.dispose(); }
  viewport.setCompare(items);
  $('#viewport-message').hidden = true;
  const failed = items.filter((x) => !x.result.ok).map((x) => x.label);
  setStatus(`Comparing ${items.length - failed.length}`, 'ok');
  toast(`Side by side: ${items.filter((x) => x.result.ok).map((x) => x.label).join(', ')}.${failed.length ? ` Not possible: ${failed.join(', ')}.` : ''} Draw or press Convert to go back.`);
  return items.map((x) => ({ method: x.result.method, ok: x.result.ok, triangles: x.result.diagnostics.stats.triangles }));
}

// ─── Gallery ─────────────────────────────────────────────────────────────────
async function loadGallery(id: string): Promise<void> {
  const g = gallery.find((x) => x.id === id);
  if (!g) return;
  history.push(state.doc);
  const doc = structuredClone(g.document);
  state.assets = { ...state.assets, ...(g.assets ?? {}) }; // cumulative so undo never loses decoded images
  for (const [aid, r] of Object.entries(state.assets)) doc.assets[aid] = makeAssetRef(aid, rasterToDataUrl(r), r);
  state.doc = doc;
  state.activeLayerId = doc.layers[0].id;
  state.settings = settingsForItem(g);
  state.selectCorrectionRegion(null);
  // Category items demonstrate automatic reconstruction; the others are plain conversion regression cases.
  state.recon = g.category ? { selection: 'auto', recognize: true, category: g.category, style: state.recon.style } :
    { selection: 'manual', recognize: true, category: null, style: state.recon.style };
  editor.reset(); syncRail(); buildToolOptions(); rerenderSettings();
  state.emit('doc');
  await convertNow();
}
function settingsForItem(g: GalleryItem) { const s = defaultSettings(g.preset); return g.configure ? g.configure(s) : s; }

async function runGallery(): Promise<{ id: string; pass: boolean }[]> {
  const out = $('#gallery-results');
  out.innerHTML = '<p class="note">Running…</p>';
  const runner = new ConversionClient();
  const rows: { id: string; pass: boolean; html: string }[] = [];
  try {
    for (const g of gallery) {
      const req = { drawing: g.document, assets: g.assets, settings: settingsForItem(g) };
      const r = await (g.category ? runner.reconstruct({ ...req, category: g.category }) : runner.convert(req));
      if ('cancelled' in r) continue;
      const e = g.expect, st = r.diagnostics.stats;
      const problems: string[] = [];
      if (r.ok !== e.ok) problems.push(`ok=${r.ok}`);
      if (e.components !== undefined && st.components !== e.components) problems.push(`parts ${st.components}≠${e.components}`);
      if (e.holes !== undefined && st.holes !== e.holes) problems.push(`holes ${st.holes}≠${e.holes}`);
      for (const c of e.codes ?? []) if (!r.diagnostics.messages.some((m) => m.code === c)) problems.push(`missing ${c}`);
      if (e.closed && !r.parts.every((p) => p.validation.closed && p.validation.manifold && p.validation.outwardOriented)) problems.push('not closed');
      if (e.method && r.reconstruction?.usedMethod !== e.method) problems.push(`used ${r.reconstruction?.usedMethod ?? r.method}≠${e.method}`);
      if (e.hollow !== undefined && r.reconstruction?.capabilities.hollow !== e.hollow) problems.push(e.hollow ? 'not hollow' : 'hollow');
      const pass = problems.length === 0;
      rows.push({ id: g.id, pass, html: `<tr><td>${g.id}</td><td class="${pass ? 'pass' : 'fail'}">${pass ? 'pass' : escapeHtml(problems.join(', '))}</td><td>${st.triangles}</td><td>${r.diagnostics.totalMs.toFixed(0)} ms</td></tr>` });
    }
  } finally { runner.dispose(); }
  const passed = rows.filter((r) => r.pass).length;
  out.innerHTML = `<p><b>${passed} / ${rows.length} passed</b></p><table class="gallery"><tr><th>Drawing</th><th>Result</th><th>Tris</th><th>Time</th></tr>${rows.map((r) => r.html).join('')}</table>`;
  return rows.map(({ id, pass }) => ({ id, pass }));
}

// ─── File actions ────────────────────────────────────────────────────────────
async function openProject(text: string): Promise<boolean> {
  const p = parseProject(text);
  if (!p.ok) { toast(p.error); return false; }
  const { assets, failed } = await decodeAssets(p.project.document);
  history.push(state.doc);
  state.doc = p.project.document;
  state.assets = { ...state.assets, ...assets };
  state.settings = p.project.settings;
  state.activeLayerId = state.doc.layers[0]?.id ?? 'layer-1';
  state.selectCorrectionRegion(null);
  editor.reset(); syncRail(); buildToolOptions(); rerenderSettings();
  if (failed.length) toast(`${failed.length} image(s) in this project could not be decoded.`);
  state.emit('doc');
  await convertNow();
  return true;
}

async function importImage(file: File): Promise<void> {
  const dataUrl = await readFileDataUrl(file);
  let r;
  try { r = await decodeDataUrl(dataUrl); } catch { toast('That image could not be read.'); return; }
  const id = `img-${Date.now().toString(36)}`;
  const { width: W, height: H } = state.doc;
  const s = Math.min(W / r.width, H / r.height) * 0.9;
  const w = r.width * s, h = r.height * s;
  state.assets[id] = r;
  const layerId = `layer-${Date.now().toString(36)}`;
  replaceDoc(() => {
    state.doc = {
      ...state.doc,
      assets: { ...state.doc.assets, [id]: makeAssetRef(id, dataUrl, r) },
      layers: [...state.doc.layers, { id: layerId, name: file.name.slice(0, 24) || 'Image', visible: true, opacity: 1, ops: [{ id: `op-${id}`, kind: 'image', assetId: id, x: (W - w) / 2, y: (H - h) / 2, w, h }] }],
    };
    state.activeLayerId = layerId;
  });
  if (opaqueCorners(r)) {
    state.settings.extraction.backgroundKey = { color: cornerColor(r), tolerance: 40, connectedToBorderOnly: true };
    rerenderSettings();
    toast('The image has a solid background, so "Remove background colour" was turned on (Settings → Outline extraction).');
    settingsChanged();
  }
}

async function doExportGLB(): Promise<number> {
  syncPoseControls(); // the viewport shares vertex arrays with the result: export the rest pose
  const obj = viewport.object;
  if (!obj || !state.result?.ok) { toast('Convert the drawing first.'); return 0; }
  const buf = await exportGLB(obj);
  download('drawing.glb', buf, 'model/gltf-binary');
  return buf.byteLength;
}

function doExportEngine(): string {
  syncPoseControls();
  if (!state.result?.ok) { toast('Convert the drawing first.'); return ''; }
  const json = JSON.stringify(toEngineData(state.result));
  download('drawing.engine.json', json, 'application/json');
  return json;
}

document.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((b) => b.addEventListener('click', async () => {
  switch (b.dataset.action) {
    case 'new': replaceDoc(() => {
      state.doc = createDocument(state.doc.width, state.doc.height);
      state.activeLayerId = 'layer-1';
      delete state.settings.anatomyOverrides;
      state.selectCorrectionRegion(null);
    }); break;
    case 'open': $<HTMLInputElement>('#file-open').click(); break;
    case 'save': download('drawing.draw3d.json', serializeProject(state.doc, state.settings), 'application/json'); break;
    case 'import': $<HTMLInputElement>('#file-import').click(); break;
    case 'export-glb': await doExportGLB(); break;
    case 'export-engine': doExportEngine(); break;
    case 'convert': await convertNow(); break;
  }
}));
$<HTMLInputElement>('#file-open').addEventListener('change', async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (f) await openProject(await f.text());
});
$<HTMLInputElement>('#file-import').addEventListener('change', async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (f) await importImage(f);
});
$<HTMLInputElement>('#auto-convert').addEventListener('change', (e) => {
  state.autoConvert = (e.target as HTMLInputElement).checked;
  if (state.autoConvert) scheduleConvert();
});

// ─── Keyboard ────────────────────────────────────────────────────────────────
window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
  if (editor.handleKey(e)) { e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tool = TOOLS.find(([, , k]) => k === e.key.toLowerCase());
  if (tool) setTool(tool[0]);
});

// ─── Boot ────────────────────────────────────────────────────────────────────
state.on('doc', () => scheduleConvert());
state.on('result', () => {
  renderResults($('#results-body'), state);
  refreshObjectPanel();
  updateDebug($('#debug-body'), state.result, viewport.stats);
});
buildRail();
buildToolOptions();
buildViewToolbar();
rerenderSettings();
buildDebug($('#debug-body'), state, {
  galleryIds: gallery.map((g) => ({ id: g.id, name: g.name })),
  loadGallery: (id) => { void loadGallery(id); },
  runGallery: () => { void runGallery(); },
  setNormals: (on) => viewport.setNormals(on),
  setBounds: (on) => viewport.setBounds(on),
  setOriginalTexture: (on) => viewport.setOriginalTexture(on),
  settingsChanged,
});
renderResults($('#results-body'), state);
editor.reset();
setStatus('Draw something', '');

// Test/automation hooks (used by Playwright; harmless in normal use).
Object.assign(window, {
  __lab: {
    state, editor, viewport, history,
    convertNow: async () => { await convertNow(); return summary(); },
    settle: async () => { clearTimeout(pendingTimer); await convertNow(); return summary(); },
    loadGallery: async (id: string) => { await loadGallery(id); return summary(); },
    runGallery,
    compareMethods,
    pickCategory: async (id: string | null) => { state.recon.category = id; state.recon.selection = 'auto'; rerenderSettings(); await convertNow(); return summary(); },
    setSelection: async (sel: 'auto' | 'manual', method?: ConversionMethod) => {
      state.recon.selection = sel;
      if (method) state.settings = { ...state.settings, method: settingsFor(state.settings, method, null).method };
      rerenderSettings(); await convertNow(); return summary();
    },
    recognition: () => state.recognition,
    recognizerReady: () => state.recognizerStatus,
    exportGLB: doExportGLB,
    exportEngine: () => doExportEngine().length,
    saveProject: () => serializeProject(state.doc, state.settings),
    openProject,
    galleryIds: () => gallery.map((g) => g.id),
    lastConvert: () => lastConvertDone,
  },
});
function summary() {
  const r = state.result;
  if (!r) return null;
  return {
    ok: r.ok, parts: r.parts.length, holes: r.diagnostics.stats.holes, triangles: r.diagnostics.stats.triangles,
    codes: r.diagnostics.messages.map((m) => m.code), ms: r.diagnostics.totalMs,
    timings: r.diagnostics.timings,
    repairs: r.diagnostics.repairs.map((x) => x.kind),
    closed: r.parts.every((p) => p.validation.closed && p.validation.manifold && p.validation.outwardOriented),
    dims: r.properties?.dimensions ?? null,
    mass: r.properties?.mass.available ? r.properties.mass.value : null,
    method: r.method,
    reconstruction: r.reconstruction ?? null,
    collision: (r.collision ?? []).map((c) => c.kind),
    spines: r.spines?.length ?? 0,
  };
}
