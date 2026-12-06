# Architecture (Phase 1)

The data contract is `src/engine/types.ts` (frozen). This document specifies module
boundaries, the public API, and the conversion pipeline. Decisions and their reasons
are in `DESIGN_DECISIONS.md`.

## Module layout

```
src/
  engine/                 pure TypeScript. No DOM, no three, no rapier.
    types.ts              frozen contract
    index.ts              public API (re-exports below)
    settings.ts           defaultSettings(preset, quality), mergeSettings, validateSettings
    raster/               deterministic rasterizer: DrawingDocument -> RasterImage
    pipeline/             mask, repairs, contours, simplify, regions, triangulate
    methods/              one module per conversion method, shared interface
      extrude.ts
      registry.ts         method id -> implementation; UI lists only registered methods
    mesh/                 validation, normals, mass properties
    io/                   project + engine-data (de)serialization, format migration hook
    gallery/              debug test drawings as DrawingDocuments (code, not PNGs)
    worker/               worker entry + ConversionClient (latest-wins, timeout, terminate)
  adapters/
    three/                EngineResult -> THREE.Group, materials, disposal, GLB export
  lab/                    laboratory UI (drawing editor, viewport, settings, debug panel)
  main.ts
tests/
  unit/                   vitest, node environment, engine only
  bench/                  vitest timing runs over the gallery (reports, never asserts FPS)
  e2e/ visual/ perf/      Playwright tiers (see AGENTS.md)
```

Dependency direction: `lab -> adapters/three -> engine`. `engine` imports nothing from
the other two. `earcut` is the only runtime dependency the engine may use.

## Public engine API (`src/engine/index.ts`)

```ts
// Settings
defaultSettings(preset: 'assisted' | 'faithful', quality?: QualityPreset): ConversionSettings
validateSettings(s: ConversionSettings): Diagnostic[]           // range checks, never throws

// Drawing
createDocument(width: number, height: number): DrawingDocument
renderDocument(doc, assets?): RasterImage                        // full deterministic replay
renderLayer(layer, width, height, assets?): RasterImage
applyOp(target: RasterImage, op: DrawOp, assets?): DirtyRect | null   // incremental, for the editor

// Conversion (synchronous, pure, deterministic; never throws on bad drawings)
convert(req: ConvertRequest): ConversionResult
listMethods(): { id: ConversionMethod; label: string }[]

// Geometry utilities usable on any mesh part
validateMesh(positions, indices): MeshValidation
computeProperties(positions, indices, densityKgPerM3, closed: boolean): PhysicalProperties

// IO
serializeProject(doc, settings): string     // ProjectFile JSON
parseProject(json: string): { ok: true; project: ProjectFile } | { ok: false; error: string }
toEngineData(result: ConversionResult): EngineDataFile

// Async, worker-backed (browser only, in engine/worker/)
class ConversionClient {
  convert(req): Promise<ConversionResult | { cancelled: true }>  // newer call supersedes older
  cancel(): void
  dispose(): void
}
```

`convert` must never throw for any drawing input. Programming errors inside the
pipeline are caught at the top level and returned as `ok: false` with an `INTERNAL_ERROR`
diagnostic, never as a crash.

## Rasterizer (`engine/raster/`)

- Pure TS, deterministic, same pixels everywhere. Fixed iteration order, no
  `Math.random`, no platform-dependent APIs.
- Strokes/lines: capsule coverage by distance to segment (round caps and joins),
  anti-aliased over ~1 px. Freehand points are used as given (no smoothing).
- rect/ellipse/polygon fill: coverage by 4×4 supersampling; polygon uses non-zero rule.
  Rotation in radians about the shape centre.
- Compositing: straight-alpha source-over within a layer; layers composited in order
  with layer opacity; invisible layers skipped. `erase` multiplies alpha down.
- `fill`: 4-connected flood fill on the layer's current pixels from (x,y); a pixel
  joins if its RGBA distance (max channel delta) from the seed pixel <= tolerance.
  Filled pixels get the colour at full alpha. Anti-aliased stroke edge pixels that
  are within tolerance are included, which avoids halos at the default tolerance.
- `image`: bilinear-scaled asset into rect. Missing asset -> op skipped, and
  `convert` emits a `MISSING_ASSET` warning.
- Paper colour is never rendered into the image: background stays alpha 0.

## Conversion pipeline (`convert`)

Each stage is timed (`diagnostics.timings`) and checks limits. Stages:

1. **Input**: render document (or accept raster). Validate size against
   `maxInputPixels`; empty/zero-size -> `EMPTY_DRAWING` error.
2. **Mask**: foreground = alpha >= alphaThreshold and not background-keyed.
   Downsample to `analysisResolution` (long side) by area coverage, then threshold at
   0.5, keeping a float coverage field for sub-pixel contouring.
3. **Repairs** (only those enabled; each logged as `RepairRecord{origin:'requested'}`
   with pixel counts): close gaps (dilate then erode, disk radius), remove specks,
   fill small holes, fill enclosed regions (flood background from the border; unreached
   background becomes foreground; the texture for those pixels uses the paper colour —
   see "Texture").
4. **Components**: 8-connected foreground labelling. Each component becomes one
   `MeshPart`. Components are ordered by (top, left) of their bounding box for
   stable ids.
5. **Contours**: marching squares (iso 0.5) on the coverage field, where pixels
   changed by a repair are set to exactly 0 or 1 and all others keep their
   coverage. The field is padded by one empty
   pixel so every contour closes. Saddle cells always join the two foreground
   corners (foreground 8-connected, background 4-connected), so each component has
   exactly one outer ring and rings never cross. Rings are traced with the solid on
   their left: outer rings CCW, holes CW (Y-up). Each ring knows its component from
   the labelling; nesting by containment gives parent/depth for debug output. An
   island inside a hole is its own component.
6. **Simplify**: optional Laplacian smoothing first (`smoothing` 0..1 → 0–3
   iterations at λ 0.5), then closed-ring Douglas–Peucker anchored at point 0 and
   the point farthest from it. After
   simplification each ring must remain simple and must not cross its sibling or
   parent rings; if it does, retry that ring with half the tolerance down to 0 and
   log a fallback. Rings with < 3 points or area < 0.5 px² are dropped with a
   `numerical` repair record.
7. **Triangulate caps**: earcut per component (outer + its holes). Verify the
   triangle-area sum equals the polygon area within 1e-6 relative; mismatch ->
   `TRIANGULATION_MISMATCH` warning and that component's validation will show it.
8. **Method**: extrude builds front cap (z = +d/2, normal +Z), back cap (z = -d/2,
   reversed winding), and side quads per ring edge. Side normals are per-edge (flat)
   where the angle between neighbouring edges exceeds 30°, otherwise averaged
   (smooth), with vertices split accordingly. Vertices are shared only within a face
   group, so the mesh is closed topologically via the validation's position-welded
   edge check.
9. **UVs and materials**: caps use u = x/docW, v = y/docH (document coords). Back
   cap uses the same UVs ('through': mirrored when viewed from behind) or flat
   `backColor`. Side faces: 'edge-sample' uses the UV of the ring point moved 1.5 px
   inward along the inward normal (so the colour is the drawing's edge colour,
   constant along depth); 'solid' uses `sideColor`.
10. **Texture**: full-resolution document raster; transparent pixels take the colour
    of the nearest drawn pixel (multi-source BFS bleed), alpha forced to 255. Pixels
    added by `fillEnclosedRegions` take the paper colour.
11. **Validate**: per part `validateMesh` on positions welded by exact equality:
    boundary edges, non-manifold edges, winding consistency, signed volume,
    degenerate triangles (area < 1e-12 m²), non-finite values.
12. **Properties**: bounds, dimensions, surface area always. Volume, mass, centre of
    mass and inertia tensor only when the part is closed, manifold and outward
    oriented (divergence-theorem tetrahedron sums); otherwise
    `{available:false, reason}`. Aggregate over parts only when every part qualifies.
13. **Limits**: exceeding maxContourPoints or maxTriangles -> error diagnostic
    `LIMIT_*` with a suggestion (raise simplification / lower resolution); no
    partial mesh pretending to be complete.

### Diagnostic codes (Phase 1)

`EMPTY_DRAWING`, `TOO_SMALL` (foreground below 4 px²), `OUTLINE_ONLY` (foreground is
mostly thin strokes enclosing empty regions; suggest Fill enclosed regions or the
Fill tool), `THIN_FEATURES` (parts narrower than 2 analysis px), `MISSING_ASSET`,
`LIMIT_INPUT_PIXELS`, `LIMIT_CONTOUR_POINTS`, `LIMIT_TRIANGLES`,
`TRIANGULATION_MISMATCH`, `MESH_NOT_CLOSED`, `INVALID_SETTINGS`, `INTERNAL_ERROR`,
`TIMEOUT` (client side).

## Presets

| Setting | assisted | faithful |
|---|---|---|
| closeGapsRadius | 3 px | 0 |
| removeSpecksBelowArea | 30 px² | 0 |
| fillHolesBelowArea | 20 px² | 0 |
| fillEnclosedRegions | false (suggested via OUTLINE_ONLY) | false |
| smoothing | 0.3 | 0 |
| simplifyTolerance | 1.0 px | 0.5 px |

Quality presets set `analysisResolution` (low 256, medium 512, high 1024) and limits.
Faithful mode never alters geometry except `numerical` repairs, which are disclosed.

## Worker and cancellation

`ConversionClient` owns one module worker. Latest call wins: a newer `convert`
resolves the older promise with `{cancelled:true}`; if the worker is busy past a short
grace period, it is terminated and respawned (JS cannot interrupt synchronous work any
other way). Jobs past `timeoutMs` are terminated and return `ok:false` with `TIMEOUT`.
Typed arrays are transferred, not copied, on the way back.

## Three adapter (`adapters/three/`)

`buildObject(result): THREE.Group` (one Mesh per part, one shared texture, materials per
face group, texture.flipY = false, colorSpace sRGB), `disposeObject(group)` which
disposes geometries, materials and textures, and `exportGLB(group): Promise<ArrayBuffer>`.
Repeated conversions must not grow `renderer.info.memory`.

## Extension points (not implemented)

New conversion methods register in `methods/registry.ts` and add a member to the
`MethodSettings` union. Later phases add `components` (multipart) and `collision`
richer than triangle meshes to `ProjectFile`/`EngineDataFile` with a format version
bump and a migration in `io/`.
