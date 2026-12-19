import type { ConversionResult, ConversionSettings, DrawingDocument, EngineDataFile, ProjectFile } from '../types';
import { ENGINE_FORMAT_VERSION, PROJECT_FORMAT_VERSION } from '../types';
import { defaultSettings, mergeSettings } from '../settings';

export function serializeProject(document: DrawingDocument, settings: ConversionSettings, savedAt = new Date().toISOString()): string {
  const file: ProjectFile = { format: 'draw-to-3d-project', formatVersion: PROJECT_FORMAT_VERSION, savedAt, document, settings };
  return JSON.stringify(file);
}

const OP_KINDS = new Set(['stroke', 'erase', 'line', 'rect', 'ellipse', 'polygon', 'fill', 'image']);
const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

/** Upgrades older project files in place. Add one step per format version bump. */
function migrate(file: Record<string, any>): Record<string, any> {
  // v1 is the first version; nothing to migrate yet.
  return file;
}

function checkDocument(d: unknown): string | null {
  if (!isObj(d)) return 'the drawing is missing';
  if (!isNum(d.width) || !isNum(d.height) || d.width < 1 || d.height < 1) return 'the drawing size is invalid';
  if (!Array.isArray(d.layers)) return 'the drawing has no layers';
  for (const [li, layer] of d.layers.entries()) {
    if (!isObj(layer) || typeof layer.id !== 'string' || !Array.isArray(layer.ops)) return `layer ${li + 1} is invalid`;
    for (const [oi, op] of layer.ops.entries()) {
      if (!isObj(op) || !OP_KINDS.has(op.kind)) return `layer ${li + 1}, operation ${oi + 1} has an unknown type`;
    }
  }
  if (d.assets !== undefined && !isObj(d.assets)) return 'the image list is invalid';
  return null;
}

export function parseProject(json: string): { ok: true; project: ProjectFile } | { ok: false; error: string } {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return { ok: false, error: 'This file is not valid JSON.' }; }
  if (!isObj(raw) || raw.format !== 'draw-to-3d-project') return { ok: false, error: 'This is not a draw-to-3d project file.' };
  if (!isNum(raw.formatVersion) || raw.formatVersion < 1) return { ok: false, error: 'The project file version is missing.' };
  if (raw.formatVersion > PROJECT_FORMAT_VERSION) {
    return { ok: false, error: `This project was saved by a newer version (format ${raw.formatVersion}); this version reads up to ${PROJECT_FORMAT_VERSION}.` };
  }
  const file = migrate(raw);
  const problem = checkDocument(file.document);
  if (problem) return { ok: false, error: `The project can't be opened: ${problem}.` };
  const doc = file.document as DrawingDocument;
  if (!doc.assets) doc.assets = {};
  if (!Array.isArray(doc.paper) || doc.paper.length !== 4) doc.paper = [255, 255, 255, 255];
  const preset = isObj(file.settings) && file.settings.preset === 'faithful' ? 'faithful' : 'assisted';
  const settings = mergeSettings(defaultSettings(preset), file.settings);
  return {
    ok: true,
    project: { format: 'draw-to-3d-project', formatVersion: PROJECT_FORMAT_VERSION, savedAt: String(file.savedAt ?? ''), document: doc, settings },
  };
}

/** Engine-data export: plain arrays plus everything another engine needs. */
export function toEngineData(result: ConversionResult): EngineDataFile {
  const { stages: _stages, ...diagnostics } = result.diagnostics;
  return {
    format: 'draw-to-3d-engine-data',
    formatVersion: ENGINE_FORMAT_VERSION,
    units: 'meters',
    upAxis: '+Y',
    frontAxis: '+Z',
    method: result.method,
    parts: result.parts.map((p) => ({
      id: p.id, componentIndex: p.componentIndex,
      positions: Array.from(p.positions), normals: Array.from(p.normals), uvs: Array.from(p.uvs), indices: Array.from(p.indices),
      groups: p.groups, validation: p.validation, properties: p.properties,
      ...(p.anatomyId ? { anatomyId: p.anatomyId } : {}),
      ...(p.skin ? { skin: { joints: Array.from(p.skin.joints), weights: Array.from(p.skin.weights) } } : {}),
    })),
    materials: result.materials,
    properties: result.properties,
    collision: result.collision
      ? result.collision.map((c) => (c.kind === 'triangle-mesh'
        ? { ...c, convex: isConvexPart(result.parts.find((p) => p.id === c.partId)!.positions, result.parts.find((p) => p.id === c.partId)!.indices) }
        : c))
      : result.parts.map((p) => ({ partId: p.id, kind: 'triangle-mesh' as const, convex: isConvexPart(p.positions, p.indices) })),
    ...(result.spines ? { spines: result.spines } : {}),
    ...(result.reconstruction ? { reconstruction: result.reconstruction } : {}),
    ...(result.anatomy ? { anatomy: result.anatomy } : {}),
    diagnostics,
  };
}

/** A closed mesh is convex iff every vertex lies on or behind every face plane. */
function isConvexPart(pos: Float32Array, idx: Uint32Array): boolean {
  const n = pos.length / 3;
  if (n === 0) return false;
  // Conservative on very large meshes: "not convex" only means "use the triangle mesh".
  if ((idx.length / 3) * n > 2e8) return false;
  let ext = 0;
  for (let i = 0; i < pos.length; i++) ext = Math.max(ext, Math.abs(pos[i]));
  const eps = 1e-5 * Math.max(1e-6, ext);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-20) continue;
    nx /= len; ny /= len; nz /= len;
    for (let i = 0; i < n; i++) {
      const d = (pos[3 * i] - pos[a]) * nx + (pos[3 * i + 1] - pos[a + 1]) * ny + (pos[3 * i + 2] - pos[a + 2]) * nz;
      if (d > eps) return false;
    }
  }
  return true;
}
