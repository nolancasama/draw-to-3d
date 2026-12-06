import { applyQuality, defaultSettings, listMethods, type ConversionSettings, type QualityPreset } from '../engine';
import { hexToRgba, rgbaToHex, type LabState } from './state';

type S = ConversionSettings;
type Touch = 'preset' | 'quality' | null;

interface RangeField { kind: 'range'; key: string; label: string; min: number; max: number; step: number; get: (s: S) => number; set: (s: S, v: number) => void; fmt: (v: number) => string; touches?: Touch; hint?: string }
interface SelectField { kind: 'select'; key: string; label: string; options: [string, string][]; get: (s: S) => string; set: (s: S, v: string) => void; touches?: Touch; hint?: string }
interface CheckField { kind: 'check'; key: string; label: string; get: (s: S) => boolean; set: (s: S, v: boolean) => void; touches?: Touch; hint?: string }
interface ColorField { kind: 'color'; key: string; label: string; get: (s: S) => string; set: (s: S, v: string) => void; show?: (s: S) => boolean }
type Field = (RangeField | SelectField | CheckField | ColorField) & { show?: (s: S) => boolean };

interface Section { id: string; title: string; fields: Field[]; reset: (s: S, d: S) => void; note?: string; show?: (s: S) => boolean }

const DENSITIES: [string, number][] = [['Foam', 50], ['Wood (pine)', 500], ['Wood (oak)', 700], ['Water', 1000], ['Plastic (ABS)', 1050], ['Aluminium', 2700], ['Steel', 7850]];

function sections(state: LabState): Section[] {
  const docW = () => state.doc.width;
  return [
    {
      id: 'shape', title: 'Shape: flat extrusion', show: (s) => s.method.method === 'extrude',
      reset: (s, d) => { s.method.depth = d.method.depth; s.metersPerPixel = d.metersPerPixel; },
      fields: [
        { kind: 'range', key: 'depth', label: 'Thickness', min: 0.005, max: 0.5, step: 0.005, get: (s) => s.method.depth, set: (s, v) => { s.method.depth = v; }, fmt: (v) => `${(v * 100).toFixed(1)} cm` },
        { kind: 'range', key: 'scale', label: 'Canvas width in the world', min: 0.1, max: 5, step: 0.05, get: (s) => s.metersPerPixel * docW(), set: (s, v) => { s.metersPerPixel = v / docW(); }, fmt: (v) => `${v.toFixed(2)} m`, hint: 'Sets the real-world size of the drawing.' },
      ],
    },
    {
      id: 'colours', title: 'Colours on hidden sides',
      reset: (s, d) => { s.method = { ...s.method, sideColoring: d.method.sideColoring, sideColor: d.method.sideColor, backFace: d.method.backFace, backColor: d.method.backColor }; },
      fields: [
        { kind: 'select', key: 'sideColoring', label: 'Sides', options: [['edge-sample', 'Colour at the edge'], ['solid', 'One colour']], get: (s) => s.method.sideColoring, set: (s, v) => { s.method.sideColoring = v as S['method']['sideColoring']; } },
        { kind: 'color', key: 'sideColor', label: 'Side colour', get: (s) => rgbaToHex(s.method.sideColor), set: (s, v) => { s.method.sideColor = hexToRgba(v); }, show: (s) => s.method.sideColoring === 'solid' },
        { kind: 'select', key: 'backFace', label: 'Back', options: [['through', 'Drawing seen through'], ['solid', 'One colour']], get: (s) => s.method.backFace, set: (s, v) => { s.method.backFace = v as S['method']['backFace']; } },
        { kind: 'color', key: 'backColor', label: 'Back colour', get: (s) => rgbaToHex(s.method.backColor), set: (s, v) => { s.method.backColor = hexToRgba(v); }, show: (s) => s.method.backFace === 'solid' },
      ],
    },
    {
      id: 'outline', title: 'Outline extraction',
      reset: (s, d) => { s.extraction = { ...d.extraction, analysisResolution: s.extraction.analysisResolution, backgroundKey: s.extraction.backgroundKey }; },
      fields: [
        { kind: 'range', key: 'simplify', label: 'Contour simplification', min: 0, max: 5, step: 0.1, get: (s) => s.extraction.simplifyTolerance, set: (s, v) => { s.extraction.simplifyTolerance = v; }, fmt: (v) => `${v.toFixed(1)} px`, touches: 'preset' },
        { kind: 'range', key: 'smoothing', label: 'Smoothing', min: 0, max: 1, step: 0.05, get: (s) => s.extraction.smoothing, set: (s, v) => { s.extraction.smoothing = v; }, fmt: (v) => v.toFixed(2), touches: 'preset' },
        { kind: 'range', key: 'alpha', label: 'Ink threshold (alpha)', min: 1, max: 255, step: 1, get: (s) => s.extraction.alphaThreshold, set: (s, v) => { s.extraction.alphaThreshold = v; }, fmt: (v) => String(v), touches: 'preset' },
        { kind: 'select', key: 'res', label: 'Mesh resolution', options: [['256', '256 px'], ['512', '512 px'], ['1024', '1024 px'], ['2048', '2048 px']], get: (s) => String(s.extraction.analysisResolution), set: (s, v) => { s.extraction.analysisResolution = Number(v); }, touches: 'quality', hint: 'Analysis grid used to trace outlines. The texture keeps full resolution.' },
        { kind: 'check', key: 'bgkey', label: 'Remove background colour', get: (s) => !!s.extraction.backgroundKey, set: (s, v) => { s.extraction.backgroundKey = v ? { color: [255, 255, 255, 255], tolerance: 30, connectedToBorderOnly: true } : null; }, hint: 'For imported photos or scans with a plain background.' },
        { kind: 'color', key: 'bgcolor', label: 'Background colour', get: (s) => rgbaToHex(s.extraction.backgroundKey?.color ?? [255, 255, 255, 255]), set: (s, v) => { if (s.extraction.backgroundKey) s.extraction.backgroundKey.color = hexToRgba(v); }, show: (s) => !!s.extraction.backgroundKey },
        { kind: 'range', key: 'bgtol', label: 'Background tolerance', min: 0, max: 128, step: 1, get: (s) => s.extraction.backgroundKey?.tolerance ?? 30, set: (s, v) => { if (s.extraction.backgroundKey) s.extraction.backgroundKey.tolerance = v; }, fmt: (v) => String(v), show: (s) => !!s.extraction.backgroundKey },
        { kind: 'check', key: 'bgborder', label: 'Only background touching the edge', get: (s) => s.extraction.backgroundKey?.connectedToBorderOnly ?? true, set: (s, v) => { if (s.extraction.backgroundKey) s.extraction.backgroundKey.connectedToBorderOnly = v; }, show: (s) => !!s.extraction.backgroundKey },
      ],
    },
    {
      id: 'repairs', title: 'Corrections', note: 'Every correction is listed under Results. Faithful mode turns them all off.',
      reset: (s, d) => { s.repairs = { ...d.repairs }; },
      fields: [
        { kind: 'range', key: 'gaps', label: 'Close gaps up to', min: 0, max: 20, step: 1, get: (s) => s.repairs.closeGapsRadius, set: (s, v) => { s.repairs.closeGapsRadius = v; }, fmt: (v) => (v ? `${v} px` : 'off'), touches: 'preset' },
        { kind: 'range', key: 'specks', label: 'Remove specks under', min: 0, max: 400, step: 5, get: (s) => s.repairs.removeSpecksBelowArea, set: (s, v) => { s.repairs.removeSpecksBelowArea = v; }, fmt: (v) => (v ? `${v} px²` : 'off'), touches: 'preset' },
        { kind: 'range', key: 'holes', label: 'Fill holes under', min: 0, max: 400, step: 5, get: (s) => s.repairs.fillHolesBelowArea, set: (s, v) => { s.repairs.fillHolesBelowArea = v; }, fmt: (v) => (v ? `${v} px²` : 'off'), touches: 'preset' },
        { kind: 'check', key: 'enclosed', label: 'Fill enclosed regions (outline → solid)', get: (s) => s.repairs.fillEnclosedRegions, set: (s, v) => { s.repairs.fillEnclosedRegions = v; }, touches: 'preset' },
      ],
    },
    {
      id: 'appearance', title: 'Appearance', note: 'Appearance never changes physics: a silver colour does not make an object heavier.',
      reset: (s, d) => { s.material = { ...s.material, roughness: d.material.roughness, metalness: d.material.metalness, opacity: d.material.opacity }; },
      fields: [
        { kind: 'range', key: 'rough', label: 'Roughness', min: 0, max: 1, step: 0.05, get: (s) => s.material.roughness, set: (s, v) => { s.material.roughness = v; }, fmt: (v) => v.toFixed(2) },
        { kind: 'range', key: 'metal', label: 'Metallic', min: 0, max: 1, step: 0.05, get: (s) => s.material.metalness, set: (s, v) => { s.material.metalness = v; }, fmt: (v) => v.toFixed(2) },
        { kind: 'range', key: 'opacity', label: 'Opacity', min: 0.1, max: 1, step: 0.05, get: (s) => s.material.opacity, set: (s, v) => { s.material.opacity = v; }, fmt: (v) => v.toFixed(2) },
      ],
    },
    {
      id: 'physics', title: 'Physical material',
      reset: (s, d) => { s.material.densityKgPerM3 = d.material.densityKgPerM3; },
      fields: [
        { kind: 'select', key: 'densityPreset', label: 'Material', options: [['', 'Custom'], ...DENSITIES.map(([n, v]) => [String(v), n] as [string, string])], get: (s) => (DENSITIES.some(([, v]) => v === s.material.densityKgPerM3) ? String(s.material.densityKgPerM3) : ''), set: (s, v) => { if (v) s.material.densityKgPerM3 = Number(v); } },
        { kind: 'range', key: 'density', label: 'Density', min: 10, max: 8000, step: 10, get: (s) => s.material.densityKgPerM3, set: (s, v) => { s.material.densityKgPerM3 = v; }, fmt: (v) => `${v} kg/m³` },
      ],
    },
    {
      id: 'limits', title: 'Processing limits',
      reset: (s, d) => { s.limits = { ...d.limits }; },
      fields: [
        { kind: 'range', key: 'maxTris', label: 'Max triangles', min: 1000, max: 250000, step: 1000, get: (s) => s.limits.maxTriangles, set: (s, v) => { s.limits.maxTriangles = v; }, fmt: (v) => v.toLocaleString(), touches: 'quality' },
        { kind: 'range', key: 'timeout', label: 'Time limit', min: 1000, max: 30000, step: 500, get: (s) => s.limits.timeoutMs, set: (s, v) => { s.limits.timeoutMs = v; }, fmt: (v) => `${(v / 1000).toFixed(1)} s`, touches: 'quality' },
      ],
    },
  ];
}

const PRESET_TEXT: Record<string, string> = {
  assisted: 'Assisted: closes small gaps, removes stray marks and smooths outlines. All changes are listed.',
  faithful: 'Faithful: keeps the drawing exactly, including crooked or broken parts. Problems are flagged, not fixed.',
  custom: 'Custom: you have changed preset values.',
};

/** Renders the settings tab. `onChange` is called after every edit. */
export function renderSettings(host: HTMLElement, state: LabState, onChange: () => void): void {
  const s = state.settings;
  host.innerHTML = '';
  const base = () => defaultSettings(s.preset === 'faithful' ? 'faithful' : 'assisted', s.quality === 'custom' ? 'medium' : s.quality);
  let conv: HTMLElement;
  // full re-render for structural changes; header-only refresh when a slider marks preset/quality custom
  const changed = (rerender = false) => { onChange(); if (rerender) renderSettings(host, state, onChange); };
  const fieldChanged = (touched = false) => { onChange(); if (touched) { const n = buildConv(); conv.replaceWith(n); conv = n; } };

  const buildConv = (): HTMLElement => {
  const s = state.settings;
  const conv = el('div', 'section');
  conv.append(head('Conversion', () => { state.settings = defaultSettings('assisted'); state.emit('settings'); changed(true); }, 'Reset all'));
  conv.append(segField('Mode', [['assisted', 'Assisted'], ['faithful', 'Faithful']], s.preset, (v) => {
    const d = defaultSettings(v as 'assisted' | 'faithful', s.quality === 'custom' ? 'medium' : s.quality);
    state.settings = { ...s, preset: d.preset, extraction: { ...d.extraction, analysisResolution: s.extraction.analysisResolution, backgroundKey: s.extraction.backgroundKey }, repairs: d.repairs };
    changed(true);
  }, 'preset'));
  conv.append(note(PRESET_TEXT[s.preset]));
  conv.append(segField('Quality', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], s.quality, (v) => {
    state.settings = applyQuality(s, v as QualityPreset);
    changed(true);
  }, 'quality'));
  if (s.quality === 'custom') conv.append(note('Quality: custom resolution or limits.'));
  const methods = listMethods();
  conv.append(selectRow('Method', methods.map((m) => [m.id, m.label]), s.method.method, () => { /* only one method in Phase 1 */ }, 'method'));
  conv.append(note('More methods (bevel, inflation, rotation, multi-view) arrive in later phases.'));
  return conv;
  };
  conv = buildConv();
  host.append(conv);

  for (const sec of sections(state)) {
    if (sec.show && !sec.show(s)) continue;
    const box = el('div', 'section');
    box.dataset.section = sec.id;
    box.append(head(sec.title, () => { sec.reset(state.settings, base()); changed(true); }, 'Reset'));
    if (sec.note) box.append(note(sec.note));
    for (const f of sec.fields) {
      if (f.show && !f.show(s)) continue;
      box.append(fieldRow(f, state, changed, fieldChanged));
    }
    host.append(box);
  }
}

function markTouched(state: LabState, t: Touch | undefined): boolean {
  if (t === 'preset' && state.settings.preset !== 'custom') { state.settings.preset = 'custom'; return true; }
  if (t === 'quality' && state.settings.quality !== 'custom') { state.settings.quality = 'custom'; return true; }
  return false;
}

function fieldRow(f: Field, state: LabState, changed: (rerender?: boolean) => void, sliderChanged: (touched?: boolean) => void): HTMLElement {
  const row = el('div', 'field');
  row.dataset.field = f.key;
  const label = el('label');
  label.textContent = f.label;
  const s = state.settings;
  if (f.kind === 'range') {
    const val = el('span', 'value');
    val.textContent = f.fmt(f.get(s));
    const input = document.createElement('input');
    input.type = 'range'; input.min = String(f.min); input.max = String(f.max); input.step = String(f.step);
    input.value = String(f.get(s));
    input.dataset.testid = `setting-${f.key}`;
    input.addEventListener('input', () => {
      f.set(state.settings, Number(input.value));
      val.textContent = f.fmt(Number(input.value));
      sliderChanged(markTouched(state, f.touches));
    });
    row.append(label, val, input);
  } else if (f.kind === 'select') {
    const sel = document.createElement('select');
    sel.dataset.testid = `setting-${f.key}`;
    for (const [v, t] of f.options) sel.append(new Option(t, v));
    sel.value = f.get(s);
    sel.addEventListener('change', () => { f.set(state.settings, sel.value); markTouched(state, f.touches); changed(true); });
    row.append(label, sel);
  } else if (f.kind === 'check') {
    const lab = el('label', 'check full') as HTMLLabelElement;
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = f.get(s);
    cb.dataset.testid = `setting-${f.key}`;
    cb.addEventListener('change', () => { f.set(state.settings, cb.checked); markTouched(state, f.touches); changed(true); });
    lab.append(cb, document.createTextNode(f.label));
    row.append(lab);
  } else {
    const inp = document.createElement('input');
    inp.type = 'color'; inp.value = f.get(s);
    inp.addEventListener('input', () => { f.set(state.settings, inp.value); changed(); });
    row.append(label, inp);
  }
  if ('hint' in f && f.hint) { const h = el('div', 'hint'); h.textContent = f.hint; row.append(h); }
  return row;
}

function el(tag: string, cls?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}
function note(text: string): HTMLElement { const n = el('div', 'note'); n.textContent = text; return n; }
function head(title: string, onReset: () => void, resetLabel: string): HTMLElement {
  const h = el('div', 'section-head');
  const t = el('h4'); t.textContent = title;
  const b = document.createElement('button'); b.textContent = resetLabel; b.title = 'Restore defaults'; b.addEventListener('click', onReset);
  h.append(t, b);
  return h;
}
function segField(label: string, options: [string, string][], value: string, onPick: (v: string) => void, testid: string): HTMLElement {
  const row = el('div', 'field');
  const l = el('label'); l.textContent = label;
  const seg = el('div', 'seg-row full');
  for (const [v, t] of options) {
    const b = document.createElement('button');
    b.textContent = t;
    b.dataset.testid = `${testid}-${v}`;
    b.setAttribute('aria-pressed', String(v === value));
    b.addEventListener('click', () => onPick(v));
    seg.append(b);
  }
  row.append(l, seg);
  return row;
}
function selectRow(label: string, options: [string, string][], value: string, onPick: (v: string) => void, testid: string): HTMLElement {
  const row = el('div', 'field');
  const l = el('label'); l.textContent = label;
  const sel = document.createElement('select');
  sel.dataset.testid = `setting-${testid}`;
  for (const [v, t] of options) sel.append(new Option(t, v));
  sel.value = value;
  sel.addEventListener('change', () => onPick(sel.value));
  row.append(l, sel);
  return row;
}
