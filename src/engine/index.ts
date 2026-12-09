// Public engine API. Pure TypeScript: usable in Node, a Worker or the browser main thread.
// The worker-backed ConversionClient is in ./worker/client (browser only).
export * from './types';
export { defaultSettings, defaultMethodSettings, withMethod, applyQuality, mergeSettings, validateSettings } from './settings';
export { createDocument, createRaster, renderDocument, renderLayer, applyOp, compositeOver, missingAssets } from './raster/rasterize';
export type { DirtyRect } from './raster/rasterize';
export { convert } from './convert';
export { listMethods } from './methods/registry';
export { validateMesh } from './mesh/validate';
export { computeProperties } from './mesh/properties';
export { serializeProject, parseProject, toEngineData } from './io/project';
export { buildGallery } from './gallery';
export type { GalleryItem, GalleryExpectation } from './gallery';
// Vector profile solids (additive API, own format version).
export * from './profile';
// Category-aware reconstruction (registry + planner). Recognition itself lives in src/recognition/.
export * from './reconstruct';
