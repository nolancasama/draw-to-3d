import type { AnatomyReference, ConversionResult, Measured, PhysicalProperties, Vec3 } from '../engine';
import type { ViewportStats } from './viewport';
import type { LabState } from './state';
import { DEPTH_OVERLAY_COLORS } from './depthOverlay';
import { buildCorrections } from './corrections';
import { REFERENCE_OVERLAY_COLORS } from './referenceOverlay';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const m = (v: number) => (Math.abs(v) >= 1 ? `${v.toFixed(3)} m` : `${(v * 100).toFixed(1)} cm`);
const vec = (v: Vec3, f: (n: number) => string) => v.map(f).join(' × ');
function measured<T>(x: Measured<T>, f: (v: T) => string): string {
  return x.available ? esc(f(x.value)) : `<span class="na" title="${esc(x.reason)}">not available</span>`;
}

/** v10: the reference body plan fitted to the drawing, for the Reconstruction panel. */
function referenceRows(ref: AnatomyReference): [string, string][] {
  const pct = (p: number) => `${Math.round(p * 100)} %`;
  const source = ref.source === 'override' ? ' (set by hand)' : ref.source === 'view-override' ? ' (from the view correction)' : '';
  const alts = ref.alternatives.slice(1).filter((a) => a.probability >= 0.01).map((a) => `${esc(a.label)} ${pct(a.probability)}`).join(' · ');
  const proportions = Object.entries(ref.proportions).map(([k, v]) => `${esc(k)} ${v}`).join(', ');
  return [
    ['Body plan', `<span data-testid="reference-plan">${esc(ref.plan)}</span>`],
    ['Viewpoint', `<span data-testid="reference-view">${esc(ref.view.label)} · ${pct(ref.confidence)}${source}</span> · fit error ${ref.fitError.toFixed(1)}${ref.fitError > 8 ? ' <span class="fail">poor</span>' : ''}${ref.ambiguous ? ' <span class="fail">ambiguous</span>' : ''}${alts ? `<br><small>also: ${alts}</small>` : ''}`],
    ['Pose', `<span data-testid="reference-pose">${esc(ref.pose.kind)}</span> · ${pct(ref.pose.confidence)}<br><small>${ref.pose.evidence.map(esc).join(' ')}</small>`],
    ['Proportions', `<small title="Measured from the drawing, in torso heights">${proportions}</small>`],
    ['Reference guidance', `<span data-testid="reference-applied">${pct(ref.guidance)}${ref.applied.length ? `: ${ref.applied.map(esc).join(' ')}` : ': nothing changed'}</span>`],
  ];
}

function propertiesTable(p: PhysicalProperties, density: number): string {
  const rows: [string, string][] = [
    ['Size (W × H × D)', esc(vec(p.dimensions, m))],
    ['Surface area', esc(`${(p.surfaceArea * 1e4).toFixed(1)} cm²`)],
    ['Volume', measured(p.volume, (v) => `${(v * 1e6).toFixed(1)} cm³`)],
    ['Mass', measured(p.mass, (v) => (v >= 1 ? `${v.toFixed(3)} kg` : `${(v * 1000).toFixed(1)} g`) + ` @ ${density} kg/m³`)],
    ['Centre of mass', measured(p.centerOfMass, (v) => v.map((n) => (n * 100).toFixed(1)).join(', ') + ' cm')],
    ['Inertia (Ixx, Iyy, Izz)', measured(p.inertiaTensor, (v) => [v[0], v[4], v[8]].map((n) => n.toExponential(2)).join(', ') + ' kg·m²')],
    ['Bounds min', esc(vec(p.bounds.min, (n) => (n * 100).toFixed(1)) + ' cm')],
    ['Bounds max', esc(vec(p.bounds.max, (n) => (n * 100).toFixed(1)) + ' cm')],
  ];
  return `<table class="kv" data-testid="properties">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`;
}

export function renderResults(host: HTMLElement, state: LabState): void {
  const r = state.result;
  if (!r) { host.innerHTML = '<p class="note">Convert a drawing to see its measurements and any problems found.</p>'; return; }
  const d = r.diagnostics;
  const parts: string[] = [];
  parts.push(`<div class="section"><div class="section-head"><h4>Outcome</h4></div>`);
  parts.push(r.ok
    ? `<div class="msg info" data-testid="outcome">Converted ${r.parts.length} part${r.parts.length === 1 ? '' : 's'}, ${d.stats.holes} hole${d.stats.holes === 1 ? '' : 's'}, ${d.stats.triangles.toLocaleString()} triangles in ${d.totalMs.toFixed(0)} ms.</div>`
    : `<div class="msg error" data-testid="outcome">The drawing could not be converted. It has not been changed.</div>`);
  for (const msg of d.messages) {
    parts.push(`<div class="msg ${msg.severity}" data-code="${esc(msg.code)}"><div>${esc(msg.message)}</div>${msg.suggestion ? `<div class="suggest">→ ${esc(msg.suggestion)}</div>` : ''}<div class="code">${esc(msg.code)}</div></div>`);
  }
  parts.push('</div>');
  const rc = r.reconstruction;
  if (rc) {
    const src: Record<string, string> = { manual: 'chosen by hand', external: 'object chosen', recognized: 'recognised', unrecognized: 'not recognised' };
    const orientation = r.anatomy?.orientation, depthOrder = r.anatomy?.depthOrder;
    const silhouette = d.stages?.anatomy?.silhouette;
    const rows: [string, string][] = [
      ['Object', rc.categoryName ? `${esc(rc.categoryName)} (${src[rc.source]}${rc.source === 'recognized' && rc.confidence !== null ? `, ${Math.round(rc.confidence * 100)}%` : ''})` : esc(src[rc.source])],
      ['Method', d.messages.some(m => m.code === 'MULTIPART_RECONSTRUCTION') ? 'Multipart reconstruction' : rc.requestedMethod === rc.usedMethod ? esc(rc.usedMethod) : `${esc(rc.usedMethod)} <span class="fail">(wanted ${esc(rc.requestedMethod)})</span>`],
      ['Hollow', rc.capabilities.hollow ? `yes, holds ${((rc.capabilities.capacityM3 ?? 0) * 1e6).toFixed(0)} ml` : 'no'],
      ['Animation', rc.animationReadiness === 'rig' ? 'rig (parts with joints)' : rc.animationReadiness === 'spine' ? 'spine (segment chain)' : 'static (no skeleton)'],
      ...(rc.anatomy ? [['Anatomy', anatomySummary(r)] as [string, string]] : []),
      ['Triangles', `<span data-testid="recon-triangles">${d.stats.triangles.toLocaleString()}</span> (limit ${state.settings.limits.maxTriangles.toLocaleString()})`],
      ['Time', `<span data-testid="recon-ms">${d.totalMs.toFixed(0)}</span> ms`],
      ...(r.anatomy ? [['Body parts', `<span data-testid="recon-parts">${r.anatomy.parts.length}</span>`] as [string, string]] : []),
      ...(orientation ? [['Orientation', `<span data-testid="anatomy-orientation">Yaw ${orientation.viewYawDeg > 0 ? '+' : ''}${orientation.viewYawDeg}° · ${Math.round(orientation.confidence * 100)}% sure<br>Forward (${orientation.forward.map((v) => v.toFixed(2)).join(', ')})</span>`] as [string, string]] : []),
      ...(r.anatomy?.reference ? referenceRows(r.anatomy.reference) : []),
      ...(depthOrder?.length ? [['Depth order', `<span data-testid="anatomy-depth-order" title="Nearest first">${depthOrder.map((id, i) => `${i} ${esc(id)}`).join(' → ')}</span>`] as [string, string]] : []),
      ...(silhouette ? [['Silhouette IoU', `<span data-testid="anatomy-silhouette-iou" title="Intersection over union of the projected mesh and drawn silhouette">${(silhouette.iou * 100).toFixed(1)}%</span> · ${silhouette.missingPx.toLocaleString()} missing px · ${silhouette.extraPx.toLocaleString()} extra px`] as [string, string]] : []),
      ...(r.anatomy && d.stages?.anatomy?.volumes?.length ? [['Part thickness', `<span data-testid="part-depths">${d.stages.anatomy.volumes
        .map((v) => `${esc(v.partId)} ${v.halfDepthM !== undefined ? (2 * v.halfDepthM * 1000).toFixed(0) + ' mm' : '?'}`).join(', ')}</span>`] as [string, string]] : []),
      ['Collision', esc(summarizeCollision(r))],
    ];
    parts.push(`<div class="section" data-testid="reconstruction"><div class="section-head"><h4>Reconstruction</h4></div><table class="kv">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`);
    if (rc.fallbacks.length) parts.push(`<ul class="plain">${rc.fallbacks.map((f) => `<li><b>Tried ${esc(f.method)}:</b> ${esc(f.reason)}</li>`).join('')}</ul>`);
    if (rc.inferred.length) parts.push(`<div class="note"><b>Inferred, not drawn:</b></div><ul class="plain" data-testid="inferred">${rc.inferred.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`);
    parts.push('</div>');
  }
  if (r.properties) {
    parts.push(`<div class="section"><div class="section-head"><h4>Whole object</h4></div>${propertiesTable(r.properties, state.settings.material.densityKgPerM3)}</div>`);
  }
  if (r.parts.length > 1) {
    parts.push(`<div class="section"><div class="section-head"><h4>Parts</h4></div><table class="kv">`);
    for (const p of r.parts) {
      const v = p.validation;
      const solid = v.closed && v.manifold && v.consistentWinding && v.outwardOriented;
      parts.push(`<tr><td>${esc(p.id)} ${solid ? '<span class="pass">✓ solid</span>' : '<span class="fail">open</span>'}</td><td>${measured(p.properties.mass, (x) => `${(x * 1000).toFixed(1)} g`)}</td></tr>`);
    }
    parts.push('</table></div>');
  }
  parts.push(`<div class="section"><div class="section-head"><h4>Changes made to the drawing</h4></div>`);
  if (!d.repairs.length && !d.fallbacks.length) parts.push('<p class="note" data-testid="no-repairs">None. The geometry follows the drawing exactly.</p>');
  else {
    parts.push('<ul class="plain" data-testid="repairs">');
    for (const x of d.repairs) parts.push(`<li><b>${x.origin === 'numerical' ? 'Numerical fix' : 'Correction'}:</b> ${esc(x.description)}</li>`);
    for (const f of d.fallbacks) parts.push(`<li><b>Fallback:</b> ${esc(f)}</li>`);
    parts.push('</ul>');
  }
  parts.push('</div>');
  host.innerHTML = parts.join('');
}

export interface DebugHooks {
  loadGallery: (id: string) => void;
  runGallery: () => void;
  galleryIds: { id: string; name: string }[];
  setNormals: (on: boolean) => void;
  setBounds: (on: boolean) => void;
  setOriginalTexture: (on: boolean) => void;
  settingsChanged: () => void;
}

/** Static controls are built once; dynamic readouts refresh via updateDebug. */
/** One line for the Reconstruction table: what the anatomy step did, how sure it was, and why not. */
function anatomySummary(r: ConversionResult): string {
  const rc = r.reconstruction!, a = r.anatomy;
  if (rc.anatomy === 'built' && a) {
    const view: Record<string, string> = { 'side-left': 'side view, facing left', 'side-right': 'side view, facing right', front: 'front view', unknown: 'view unclear' };
    const drawn = a.parts.filter((p) => p.source === 'drawn').length, added = a.parts.length - drawn;
    return `<span data-testid="anatomy-status">${a.status === 'full' ? 'built' : 'built (partial)'}</span>, ${view[a.view]}, ${Math.round(a.confidence * 100)}% sure: `
      + `${drawn} drawn part${drawn === 1 ? '' : 's'}${added ? ` + ${added} inferred` : ''} (${a.parts.map((p) => esc(p.id)).join(', ')})`;
  }
  const why = r.diagnostics.messages.find((m) => m.code === 'ANATOMY_FALLBACK' || m.code === 'ANATOMY_NOT_AVAILABLE');
  const label: Record<string, string> = { fallback: 'not used (one rounded body)', unsupported: 'not available for this animal yet', off: 'turned off' };
  return `<span data-testid="anatomy-status">${label[rc.anatomy!] ?? esc(String(rc.anatomy))}</span>${why && rc.anatomy === 'fallback' ? `: ${esc(why.message.replace(/^Built as one rounded body instead of separate body parts\. /, ''))}` : ''}`;
}

export function buildDebug(host: HTMLElement, state: LabState, hooks: DebugHooks): void {
  host.innerHTML = `
    <div class="section"><div class="section-head"><h4>Test gallery</h4></div>
      <div class="field"><select class="full" data-testid="gallery-select">${hooks.galleryIds.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
      <div style="display:flex;gap:6px"><button data-testid="gallery-load">Load drawing</button><button data-testid="gallery-run">Run all gallery tests</button></div>
      <div id="gallery-results" data-testid="gallery-results"></div>
    </div>
    <div class="section"><div class="section-head"><h4>Show on drawing</h4></div>
      <label class="check"><input type="checkbox" data-ov="mask"> Foreground mask (green added, red removed)</label><br>
      <label class="check"><input type="checkbox" data-ov="rawContours"> Raw contours</label><br>
      <label class="check"><input type="checkbox" data-ov="simplified" data-testid="ov-simplified"> Simplified contours (blue = holes)</label><br>
      <label class="check"><input type="checkbox" data-ov="triangulation"> Cap triangulation</label><br>
      <label class="check"><input type="checkbox" data-ov="anatomy" data-testid="ov-anatomy"> Body parts (colour per part, white boxes = surface marks)</label>
      <label class="check"><input type="checkbox" data-ov="volumes" data-testid="ov-volumes"> Hidden contours &amp; joints (dashed = inferred, yellow = blend region)</label><br>
      <label class="check"><input type="checkbox" data-ov="inkClasses" data-testid="ov-inkClasses"> Ink: <span style="color:#d01010">removed lines</span>, <span style="color:#00a040">kept marks</span>, <span style="color:#b89600">unsure</span></label><br>
      <label class="check"><input type="checkbox" data-ov="zones" data-testid="ov-zones"> Volume zones: <span style="color:#286eff">hidden completion</span>, <span style="color:#e07a00">buried overlap</span>, <span style="color:#9640dc">joint fillet</span></label><br>
      <label class="check"><input type="checkbox" data-ov="attachment" data-testid="ov-attachment"> Head attachment: <span style="color:#00a0b0">head–body overlap</span>, pivot, forward offset</label><br>
      <label class="check"><input type="checkbox" data-ov="depthOrder" data-testid="ov-depthOrder"> Depth order</label>
      <p class="note">0 = nearest. <span style="color:${DEPTH_OVERLAY_COLORS.contour}">Contour</span>, <span style="color:${DEPTH_OVERLAY_COLORS.anatomy}">anatomy</span> and <span style="color:${DEPTH_OVERLAY_COLORS.override}">correction</span> arrows run front to back. Dashed arrows were removed.</p>
      <label class="check"><input type="checkbox" data-ov="reference" data-testid="ov-reference"> Reference anatomy</label>
      <p class="note">The fitted body plan: <span style="color:${REFERENCE_OVERLAY_COLORS.near}">near/left</span>, <span style="color:${REFERENCE_OVERLAY_COLORS.far}">far/right</span> and <span style="color:${REFERENCE_OVERLAY_COLORS.center}">midline</span> bones (solid = drawn, dashed = not drawn, <span style="color:${REFERENCE_OVERLAY_COLORS.inferred}">magenta = added</span>), <span style="color:${REFERENCE_OVERLAY_COLORS.anchor}">anchors</span> with their drawn joins, and the <span style="color:${REFERENCE_OVERLAY_COLORS.forward}">rump → head</span> arrow.</p>
      <label class="check"><input type="checkbox" data-ov="missing" data-testid="ov-missing"> Missing silhouette (magenta)</label><br>
      <label class="check"><input type="checkbox" data-ov="silhouette" data-testid="ov-silhouette"> Silhouette match <span style="color:#d01010">missing</span> / <span style="color:#1464ef">extra</span></label>
    </div>
    <div class="section" data-testid="corrections"></div>
    <div class="section"><div class="section-head"><h4>Show in 3D</h4></div>
      <label class="check"><input type="checkbox" data-v3="normals"> Vertex normals</label><br>
      <label class="check"><input type="checkbox" data-v3="bounds"> Bounding box</label><br>
      <label class="check"><input type="checkbox" data-v3="original" data-testid="v3-original"> Original texture (before ink removal)</label>
    </div>
    <div class="section"><div class="section-head"><h4>Stage timings</h4></div><div id="dbg-timings" data-testid="timings"></div></div>
    <div class="section"><div class="section-head"><h4>Statistics</h4></div><div id="dbg-stats" data-testid="debug-stats"></div></div>
    <div class="section"><div class="section-head"><h4>Mesh validation</h4></div><div id="dbg-valid"></div></div>`;
  const sel = host.querySelector<HTMLSelectElement>('[data-testid=gallery-select]')!;
  host.querySelector('[data-testid=gallery-load]')!.addEventListener('click', () => hooks.loadGallery(sel.value));
  host.querySelector('[data-testid=gallery-run]')!.addEventListener('click', () => hooks.runGallery());
  host.querySelectorAll<HTMLInputElement>('[data-ov]').forEach((cb) => {
    cb.addEventListener('change', () => { (state.overlays as unknown as Record<string, boolean>)[cb.dataset.ov!] = cb.checked; state.emit('overlays'); });
  });
  host.querySelectorAll<HTMLInputElement>('[data-v3]').forEach((cb) => {
    cb.addEventListener('change', () => (cb.dataset.v3 === 'normals' ? hooks.setNormals(cb.checked) : cb.dataset.v3 === 'original' ? hooks.setOriginalTexture(cb.checked) : hooks.setBounds(cb.checked)));
  });
  buildCorrections(host.querySelector<HTMLElement>('[data-testid=corrections]')!, state, hooks.settingsChanged);
}

export function updateDebug(host: HTMLElement, r: ConversionResult | null, vs: ViewportStats | null): void {
  const t = host.querySelector('#dbg-timings');
  const st = host.querySelector('#dbg-stats');
  const va = host.querySelector('#dbg-valid');
  if (t && r) {
    const max = Math.max(1, ...r.diagnostics.timings.map((x) => x.ms));
    t.innerHTML = `<table class="timings">${r.diagnostics.timings.map((x) => `<tr><td>${x.stage}</td><td><div class="bar" style="width:${(x.ms / max) * 100}%"></div></td><td>${x.ms.toFixed(1)} ms</td></tr>`).join('')}<tr><td><b>total</b></td><td></td><td><b>${r.diagnostics.totalMs.toFixed(1)} ms</b></td></tr></table>`;
  }
  if (st) {
    const s = r?.diagnostics.stats;
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    const rows: [string, string][] = [];
    if (s) {
      rows.push(['Components', String(s.components)], ['Holes', String(s.holes)], ['Contour points (raw → simplified)', `${s.contourPointsRaw} → ${s.contourPointsSimplified}`],
        ['Vertices', s.vertices.toLocaleString()], ['Triangles', s.triangles.toLocaleString()], ['Texture', `${s.textureWidth} × ${s.textureHeight}`],
        ['Foreground area', `${s.foregroundPixels.toLocaleString()} px²`]);
    }
    if (vs) rows.push(['FPS', String(vs.fps)], ['Draw calls', String(vs.drawCalls)], ['GPU geometries / textures', `${vs.geometries} / ${vs.textures}`], ['Renderer', vs.renderer]);
    rows.push(['JS heap', mem ? `${(mem.usedJSHeapSize / 1048576).toFixed(1)} MB` : 'not measurable in this browser']);
    st.innerHTML = `<table class="kv">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${esc(v)}</td></tr>`).join('')}</table>`;
  }
  if (va && r) {
    va.innerHTML = r.parts.length ? `<table class="kv">${r.parts.map((p) => {
      const v = p.validation;
      const flags = [v.closed ? 'closed' : `${v.boundaryEdges} open edges`, v.manifold ? 'manifold' : `${v.nonManifoldEdges} non-manifold`, v.consistentWinding ? 'winding ok' : 'winding mixed', v.outwardOriented ? 'outward' : 'inverted', `${v.degenerateTriangles} degenerate`, `${v.nonFiniteValues} NaN`];
      const good = v.closed && v.manifold && v.consistentWinding && v.outwardOriented && !v.degenerateTriangles && !v.nonFiniteValues;
      return `<tr><td>${p.id}</td><td class="${good ? 'pass' : 'fail'}">${flags.join(', ')}</td></tr>`;
    }).join('')}</table>` : '<p class="note">No mesh.</p>';
  }
}

function summarizeCollision(r: ConversionResult): string {
  if (!r.collision) return 'triangle mesh per part';
  const n: Record<string, number> = {};
  for (const c of r.collision) n[c.kind] = (n[c.kind] ?? 0) + 1;
  return Object.entries(n).map(([k, v]) => `${v} ${k}${v === 1 ? '' : 's'}`).join(', ');
}
