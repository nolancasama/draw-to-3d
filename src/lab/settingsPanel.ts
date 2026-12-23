import { anatomyControls, applyQuality, createRegistry, DEFAULT_ANATOMY_CONTROLS, defaultSettings, listMethods, withMethod, type AnatomyControls, type ConversionMethod, type ConversionSettings, type QualityPreset } from '../engine';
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

const M = (s: S) => s.method as unknown as Record<string, any>;
const is = (...ids: ConversionMethod[]) => (s: S) => ids.includes(s.method.method);
const AXES: [string, string][] = [['vertical', 'Vertical'], ['horizontal', 'Horizontal'], ['principal', 'Long axis of the drawing']];

function sections(state: LabState): Section[] {
  const docW = () => state.doc.width;
  const manual = () => state.recon.selection === 'manual';
  const scale: RangeField = { kind: 'range', key: 'scale', label: 'Canvas width in the world', min: 0.1, max: 5, step: 0.05, get: (s) => s.metersPerPixel * docW(), set: (s, v) => { s.metersPerPixel = v / docW(); }, fmt: (v) => `${v.toFixed(2)} m`, hint: 'Sets the real-world size of the drawing.' };
  const resetMethod = (s: S, d: S) => { const keep = s.method.method; s.method = withMethod(d, keep).method; s.metersPerPixel = d.metersPerPixel; };
  const seg = (key: string, label: string, min: number, max: number, step = 2): RangeField => ({ kind: 'range', key, label, min, max, step, get: (s) => M(s)[key], set: (s, v) => { M(s)[key] = v; }, fmt: (v) => String(v) });
  const ratio = (key: string, label: string, hint?: string): RangeField => ({ kind: 'range', key, label, min: 0.1, max: 2, step: 0.05, get: (s) => M(s)[key], set: (s, v) => { M(s)[key] = v; }, fmt: (v) => `${v.toFixed(2)}×`, hint });
  // Anatomy controls, 0-100 %. Moving one reruns only what it changes (the engine caches the rest).
  const control = (key: keyof AnatomyControls, label: string, hint: string): RangeField => ({
    kind: 'range', key: `anatomy-${key}`, label, min: 0, max: 100, step: 1, hint,
    get: (s) => Math.round(anatomyControls(s)[key] * 100),
    set: (s, v) => { s.anatomy = { ...anatomyControls(s), [key]: v / 100 }; },
    fmt: (v) => `${Math.round(v)} %`,
  });
  return [
    {
      id: 'anatomy', title: 'Anatomy', reset: (s) => { s.anatomy = { ...DEFAULT_ANATOMY_CONTROLS }; },
      note: 'For animals built as separate body parts. Changes rebuild from the same drawing.',
      fields: [
        control('inkRemoval', 'Construction ink removal', '0 = keep the drawn lines between parts and the outline; 100 = paint them out. Eyes, stripes and other marks always stay.'),
        control('partOverlap', 'Part overlap', 'How deeply legs, ears and the tail sink into the part they hang from. Low = barely touching, high = deeply embedded.'),
        control('jointBlend', 'Joint blending', 'Shape only (not the skeleton). 0 = separate rounded volumes with a crease; 100 = smooth transitions.'),
        control('earInflation', 'Ear thickness', 'Low = thin, flat ears; high = thick, rounded ears. Always tapered towards the tip.'),
        control('hiddenCompletion', 'Hidden contour completion', 'How much of a head or body is rebuilt behind the part in front of it. 0 = only what is drawn.'),
        control('normalSmoothing', 'Joint shading smoothness', 'Lighting only, geometry unchanged. Low = a distinct shadow line where parts meet; high = smooth light across.'),
        control('headBlend', 'Head joint blending', 'Head to body only (replaces Joint blending there). 0 = two round volumes pressed together with a crease; 100 = a stronger local fillet. Never a collar.'),
        control('headForward', 'Head forward offset', 'Front views: how far the head sits in front of the body, as a share of the safe range (it never floats). Side views: no effect, since forward is along the drawing there.'),
        control('headOverlap', 'Head-body overlap', 'How far head and body continue into each other behind the join, and how deeply a forward head stays pressed in.'),
        control('poissonInflation', 'Poisson inflation (experimental)', 'Higher values blend towards Monster Mash-style inflation for a smoother depth profile across each part.'),
        control('referenceGuidance', 'Reference guidance', 'How far the fitted quadruped body plan places what the drawing cannot show: hidden hind legs in front views, and head, leg and rump depth in three-quarter views. 0 = drawing only. Never changes the drawn outline.'),
      ],
    },
    {
      id: 'shape', title: 'Shape: flat extrusion', show: (s) => manual() && s.method.method === 'extrude', reset: resetMethod,
      fields: [
        { kind: 'range', key: 'depth', label: 'Thickness', min: 0.005, max: 0.5, step: 0.005, get: (s) => M(s).depth, set: (s, v) => { M(s).depth = v; }, fmt: (v) => `${(v * 100).toFixed(1)} cm` },
        scale,
      ],
    },
    {
      id: 'shape-bevel', title: 'Shape: beveled extrusion', show: (s) => manual() && s.method.method === 'bevel', reset: resetMethod,
      fields: [
        { kind: 'range', key: 'depth', label: 'Thickness', min: 0.005, max: 0.5, step: 0.005, get: (s) => M(s).depth, set: (s, v) => { M(s).depth = v; }, fmt: (v) => `${(v * 100).toFixed(1)} cm` },
        { kind: 'range', key: 'bevelSize', label: 'Bevel size', min: 0.001, max: 0.1, step: 0.001, get: (s) => M(s).bevelSize, set: (s, v) => { M(s).bevelSize = v; }, fmt: (v) => `${(v * 100).toFixed(1)} cm`, hint: 'Never more than half the thickness; narrow parts get less.' },
        seg('bevelSegments', 'Bevel steps', 1, 8, 1),
        scale,
      ],
    },
    {
      id: 'shape-sphere', title: 'Shape: sphere', show: (s) => manual() && s.method.method === 'sphere', reset: resetMethod,
      note: 'A perfect sphere with the outline\'s average radius. Needs a roundish outline.',
      fields: [seg('segments', 'Segments', 16, 128, 4), scale],
    },
    {
      id: 'shape-ellipsoid', title: 'Shape: ellipsoid / egg', show: (s) => manual() && s.method.method === 'ellipsoid', reset: resetMethod,
      fields: [
        { kind: 'select', key: 'profile', label: 'Profile', options: [['drawn', 'Follow the drawing'], ['fitted', 'Perfect ellipse (stylized)']], get: (s) => M(s).profile, set: (s, v) => { M(s).profile = v; } },
        { kind: 'select', key: 'axis', label: 'Axis', options: AXES, get: (s) => M(s).axis, set: (s, v) => { M(s).axis = v; } },
        ratio('depthRatio', 'Depth', 'Depth of the cross-section relative to its drawn width (1 = round).'),
        seg('segments', 'Segments', 16, 128, 4), scale,
      ],
    },
    {
      id: 'shape-lathe', title: 'Shape: rotational', show: (s) => manual() && s.method.method === 'lathe', reset: resetMethod,
      fields: [
        { kind: 'select', key: 'axis', label: 'Axis', options: AXES, get: (s) => M(s).axis, set: (s, v) => { M(s).axis = v; } },
        { kind: 'check', key: 'hollow', label: 'Hollow container (cup, bowl)', get: (s) => M(s).hollow, set: (s, v) => { M(s).hollow = v; } },
        { kind: 'range', key: 'wall', label: 'Wall thickness', min: 0.002, max: 0.05, step: 0.001, get: (s) => M(s).wallThickness, set: (s, v) => { M(s).wallThickness = v; }, fmt: (v) => `${(v * 1000).toFixed(0)} mm`, show: (s) => !!M(s).hollow },
        { kind: 'select', key: 'openEnd', label: 'Opening', options: [['top', 'Top'], ['bottom', 'Bottom']], get: (s) => M(s).openEnd, set: (s, v) => { M(s).openEnd = v; }, show: (s) => !!M(s).hollow },
        ratio('depthRatio', 'Depth', '1 = round. A container is only truly hollow when round.'),
        seg('segments', 'Segments', 16, 128, 4), scale,
      ],
    },
    {
      id: 'shape-inflate', title: 'Shape: organic inflation', show: (s) => manual() && s.method.method === 'inflate', reset: resetMethod,
      note: 'Thick in the middle, thin at the edge. Works on any outline.',
      fields: [
        ratio('thickness', 'Thickness', 'At the widest point, relative to the widest width (1 = as thick as wide).'),
        { kind: 'range', key: 'roundness', label: 'Roundness', min: 0, max: 1, step: 0.05, get: (s) => M(s).roundness, set: (s, v) => { M(s).roundness = v; }, fmt: (v) => v.toFixed(2), hint: '1 = round edges, 0 = pointed (cone) edges.' },
        seg('resolution', 'Detail', 12, 120, 4), scale,
      ],
    },
    {
      id: 'shape-tube', title: 'Shape: curved tube', show: (s) => manual() && s.method.method === 'tube', reset: resetMethod,
      note: 'Follows the centre line of long, thin drawings (snake, worm, rope).',
      fields: [ratio('depthRatio', 'Depth', '1 = round cross-section.'), seg('segments', 'Segments', 8, 48, 2), scale],
    },
    {
      id: 'colours', title: 'Colours on hidden sides', show: () => manual(),
      reset: (s, d) => { Object.assign(M(s), { sideColor: M(d).sideColor, sideColoring: M(d).sideColoring, backFace: d.method.backFace, backColor: d.method.backColor }); },
      fields: [
        { kind: 'select', key: 'sideColoring', label: 'Sides', options: [['edge-sample', 'Colour at the edge'], ['solid', 'One colour']], get: (s) => M(s).sideColoring, set: (s, v) => { M(s).sideColoring = v; }, show: is('extrude', 'bevel') },
        { kind: 'color', key: 'sideColor', label: 'Side colour', get: (s) => rgbaToHex(M(s).sideColor), set: (s, v) => { M(s).sideColor = hexToRgba(v); }, show: (s) => is('extrude', 'bevel')(s) && M(s).sideColoring === 'solid' },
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

export interface ObjectHooks {
  /** The player picked (or cleared) what the drawing is. */
  pickCategory: (id: string | null) => void;
  compare: () => void;
  /** Switch to manual with the settings the automatic result used. */
  fineTune: () => void;
}

const REGISTRY = createRegistry();
const CATEGORY_OPTIONS = [...REGISTRY.categories.values()].sort((a, b) => a.name.localeCompare(b.name));

/** "What is it?": automatic (category -> method) or manual method choice. */
function buildObject(state: LabState, changed: () => void, hooks: ObjectHooks): HTMLElement {
  const box = el('div', 'section');
  box.dataset.section = 'object';
  box.append(head('What is it?', () => { state.recon = { selection: 'auto', recognize: true, category: null, style: 'drawing' }; changed(); }, 'Reset'));
  const r = state.recon;
  box.append(segField('Method', [['auto', 'Automatic'], ['manual', 'Manual']], r.selection, (v) => {
    if (v === 'manual') { hooks.fineTune(); return; }
    state.recon.selection = 'auto'; changed();
  }, 'recon'));
  if (r.selection === 'auto') {
    box.append(selectRow('3D style', [['drawing', 'Faithful 3D (keep drawing)'], ['standardized', 'Standardized 3D (fit shape)']], r.style, (v) => {
      state.recon.style = v === 'standardized' ? 'standardized' : 'drawing'; changed();
    }, 'reconstruction-style'));
    const row = el('div', 'field');
    const l = el('label'); l.textContent = 'Object';
    const sel = document.createElement('select');
    sel.dataset.testid = 'category-select';
    sel.append(new Option(r.recognize ? 'Let the lab guess' : 'Not set (generic)', ''));
    for (const c of CATEGORY_OPTIONS) sel.append(new Option(c.name, c.id));
    sel.value = r.category ?? '';
    sel.addEventListener('change', () => hooks.pickCategory(sel.value || null));
    row.append(l, sel);
    box.append(row);
    const lab = el('label', 'check full') as HTMLLabelElement;
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = r.recognize; cb.dataset.testid = 'recognize';
    cb.addEventListener('change', () => { state.recon.recognize = cb.checked; changed(); });
    lab.append(cb, document.createTextNode('Recognise the drawing (Quick, Draw! model, runs on this device)'));
    const crow = el('div', 'field'); crow.append(lab); box.append(crow);
    const rec = el('div', 'recog'); rec.id = 'recog-box'; rec.dataset.testid = 'recognition';
    box.append(rec);
    box.append(note('Faithful 3D keeps organic silhouettes, infers depth and preserves front colours. Standardized 3D fits regular shapes. The repair preset is separate.'));
  } else {
    box.append(selectRow('Method', listMethods().map((m) => [m.id, m.label]), state.settings.method.method, (v) => {
      state.settings = withMethod(state.settings, v as ConversionMethod); changed();
    }, 'method'));
  }
  const actions = el('div', 'row-actions');
  const cmp = document.createElement('button');
  cmp.textContent = 'Compare methods'; cmp.dataset.testid = 'compare'; cmp.title = 'Convert this drawing with several methods side by side';
  cmp.addEventListener('click', () => hooks.compare());
  actions.append(cmp);
  if (r.selection === 'auto') {
    const ft = document.createElement('button');
    ft.textContent = 'Fine-tune…'; ft.dataset.testid = 'fine-tune'; ft.title = 'Switch to manual with the method and settings used now';
    ft.addEventListener('click', () => hooks.fineTune());
    actions.append(ft);
  }
  box.append(actions);
  return box;
}

const pct = (p: number) => `${Math.round(p * 100)}%`;

/** Refreshes the recognition readout after each conversion (no full re-render, so sliders keep focus). */
export function updateObjectPanel(host: HTMLElement, state: LabState, hooks: ObjectHooks): void {
  const box = host.querySelector<HTMLElement>('#recog-box');
  if (!box) return;
  const rec = state.recognition;
  const info = state.result?.reconstruction;
  const usedLabel = info && state.result?.diagnostics.messages.some(m => m.code === 'MULTIPART_RECONSTRUCTION') ? 'Multipart reconstruction' : info ? methodName(info.usedMethod) : '';
  const lines: string[] = [];
  const escTxt = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  if (state.recon.category) {
    const c = REGISTRY.categories.get(state.recon.category);
    lines.push(`<div class="recog-main">Chosen: <b>${escTxt(c?.name ?? state.recon.category)}</b>${info ? ` → ${escTxt(usedLabel)}` : ''}</div>`);
  } else if (!state.recon.recognize) {
    lines.push('<div class="recog-main">Recognition is off: pick what the drawing is, or use the generic method.</div>');
  } else if (state.recognizerStatus === 'loading') {
    lines.push('<div class="recog-main">Loading the recognition model…</div>');
  } else if (state.recognizerStatus === 'unavailable') {
    lines.push('<div class="recog-main">The recognition model could not be loaded. Pick what the drawing is.</div>');
  } else if (rec?.skipped === 'too-little') {
    lines.push('<div class="recog-main">Keep drawing: too little to recognise yet.</div>');
  } else if (rec?.skipped === 'no-strokes') {
    lines.push('<div class="recog-main">No pen strokes to recognise (imported image). Pick what it is.</div>');
  } else if (info && info.source === 'recognized') {
    lines.push(`<div class="recog-main">Looks like <b>${escTxt(info.categoryName ?? '')}</b> (${pct(info.confidence ?? 0)}) → ${escTxt(usedLabel)}</div>`);
  } else if (info && info.needsConfirmation) {
    lines.push(`<div class="recog-main">Not sure what this is: used ${escTxt(methodName(info.usedMethod))}. Is it…</div>`);
  }
  const alts = info?.alternatives ?? [];
  if (!state.recon.category && alts.length) {
    lines.push(`<div class="chips">${alts.slice(0, 5).map((a) => `<button class="chip" data-cat="${a.category}" data-testid="chip-${a.category}" title="Use ${escTxt(a.name)}">${escTxt(a.name)} <span>${pct(a.p)}</span></button>`).join('')}</div>`);
  }
  if (rec && !rec.skipped && !state.recon.category) {
    const top = rec.ranked.slice(0, 3).map((x) => `${x.label} ${pct(x.p)}`).join(', ');
    lines.push(`<div class="hint">Model: ${escTxt(top)} · ${escTxt(rec.classifier)} · ${(rec.ms ?? 0).toFixed(0)} ms</div>`);
  }
  box.innerHTML = lines.join('');
  box.querySelectorAll<HTMLButtonElement>('[data-cat]').forEach((b) => b.addEventListener('click', () => hooks.pickCategory(b.dataset.cat!)));
}

export function methodName(id: ConversionMethod): string {
  return listMethods().find((m) => m.id === id)?.label ?? id;
}

/** Renders the settings tab. `onChange` is called after every edit. */
export function renderSettings(host: HTMLElement, state: LabState, onChange: () => void, hooks: ObjectHooks): void {
  const s = state.settings;
  host.innerHTML = '';
  const base = () => defaultSettings(s.preset === 'faithful' ? 'faithful' : 'assisted', s.quality === 'custom' ? 'medium' : s.quality);
  let conv: HTMLElement;
  // full re-render for structural changes; header-only refresh when a slider marks preset/quality custom
  const changed = (rerender = false) => { onChange(); if (rerender) renderSettings(host, state, onChange, hooks); };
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
  return conv;
  };
  host.append(buildObject(state, () => changed(true), hooks));
  conv = buildConv();
  host.append(conv);
  updateObjectPanel(host, state, hooks);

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
    val.dataset.testid = `value-${f.key}`;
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
