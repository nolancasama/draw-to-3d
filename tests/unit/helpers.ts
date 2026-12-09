import { buildGallery, convert, defaultSettings, reconstruct, type ConversionResult, type GalleryItem } from '../../src/engine';

export function settingsFor(g: GalleryItem, quality: 'low' | 'medium' | 'high' = 'medium') {
  const s = defaultSettings(g.preset, quality);
  return g.configure ? g.configure(s) : s;
}

export function convertItem(g: GalleryItem, opts: { debug?: boolean; quality?: 'low' | 'medium' | 'high' } = {}): ConversionResult {
  const req = { drawing: g.document, assets: g.assets, settings: settingsFor(g, opts.quality), debug: opts.debug };
  return g.category ? reconstruct({ ...req, category: g.category }) : convert(req);
}

export function item(id: string): GalleryItem {
  const g = buildGallery().find((x) => x.id === id);
  if (!g) throw new Error(`no gallery item ${id}`);
  return g;
}

export function sameBytes(a: ArrayBufferView, b: ArrayBufferView): boolean {
  const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength), y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

export const codes = (r: ConversionResult) => r.diagnostics.messages.map((m) => m.code);
