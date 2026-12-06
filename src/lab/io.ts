import type { AssetRef, DrawingDocument, RasterImage } from '../engine';

export function download(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function readFileText(file: File): Promise<string> { return file.text(); }

export function readFileDataUrl(file: File): Promise<string> {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(file);
  });
}

/** Decodes an image data URL to straight-alpha RGBA pixels at its natural size. */
export async function decodeDataUrl(dataUrl: string, maxSide = 4096): Promise<RasterImage> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * s)), h = Math.max(1, Math.round(img.naturalHeight * s));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h);
  return { width: w, height: h, data: new Uint8ClampedArray(d.data) };
}

export async function decodeAssets(doc: DrawingDocument): Promise<{ assets: Record<string, RasterImage>; failed: string[] }> {
  const assets: Record<string, RasterImage> = {};
  const failed: string[] = [];
  for (const [id, ref] of Object.entries(doc.assets ?? {})) {
    try { assets[id] = await decodeDataUrl(ref.dataUrl); } catch { failed.push(id); }
  }
  return { assets, failed };
}

/** Encodes a raster as a PNG data URL (used for gallery assets that only exist as pixels). */
export function rasterToDataUrl(r: RasterImage): string {
  const c = document.createElement('canvas');
  c.width = r.width; c.height = r.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(r.data), r.width, r.height), 0, 0);
  return c.toDataURL('image/png');
}

export function makeAssetRef(id: string, dataUrl: string, r: RasterImage): AssetRef {
  const mime = dataUrl.startsWith('data:image/jpeg') ? 'image/jpeg' : 'image/png';
  return { id, mime, dataUrl, width: r.width, height: r.height };
}

/** True if the image has no transparency at its corners (a photo/scan with a background). */
export function opaqueCorners(r: RasterImage): boolean {
  const at = (x: number, y: number) => r.data[(y * r.width + x) * 4 + 3];
  return at(0, 0) === 255 && at(r.width - 1, 0) === 255 && at(0, r.height - 1) === 255 && at(r.width - 1, r.height - 1) === 255;
}

/** Median colour of the four image corners. */
export function cornerColor(r: RasterImage): [number, number, number, number] {
  const px = [[0, 0], [r.width - 1, 0], [0, r.height - 1], [r.width - 1, r.height - 1]].map(([x, y]) => (y * r.width + x) * 4);
  const ch = (k: number) => px.map((p) => r.data[p + k]).sort((a, b) => a - b);
  return [0, 1, 2].map((k) => Math.round((ch(k)[1] + ch(k)[2]) / 2)).concat(255) as [number, number, number, number];
}
