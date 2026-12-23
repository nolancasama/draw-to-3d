# Architecture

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
      extrude.ts          flat extrusion (Phase 1)
      shared.ts           MeshBuilder, projected UVs, outline-ink measure, EdgeIndex
      sphere.ts           fitted sphere
      revolve.ts          ellipsoid and lathe (solid or hollow container)
      heightfield.ts      bevel and organic inflation (exact distance field + Steiner triangulation)
      tube.ts             centreline (thinning + longest path) swept with round caps; spine
      registry.ts         method id -> implementation; UI lists only registered methods
    mesh/                 validation, normals, mass properties
    io/                   project + engine-data (de)serialization, format migration hook
    gallery/              debug test drawings as DrawingDocuments (code, not PNGs)
    worker/               worker entry + ConversionClient (latest-wins, timeout, terminate)
    reconstruct/          category registry (data) + planner: category -> family -> method chain
    anatomy/              quadruped region analysis and independent skinned volumes
      depth.ts            T-junction evidence, anatomical sides and acyclic depth order
      anchors.ts          rump placement, depth shear and collar displacement bound
      reference/          v10 reference body plans: plan.ts (generic skeleton, views, projection),
                          quadruped.ts (the deformable plan, anchors, joint limits), pose.ts,
                          fit.ts (viewpoint/pose/proportion fit against the drawn parts)
  recognition/            vendored Quick, Draw! CNN (magic-stationery) + SketchRecognizer; optional, main thread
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
reconstruct(req: ReconstructRequest): ConversionResult   // category-aware: picks the method, falls back, explains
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
  reconstruct(req): Promise<ConversionResult | { cancelled: true }>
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

## Category-aware reconstruction (added 2026-12-09)

- **Methods** (`settings.method.method`): `extrude`, `bevel`, `sphere`, `ellipsoid`,
  `lathe` (`hollow` makes a container with `capacity`), `inflate` and `tube`. Each
  implements `ConversionMethodImpl`, with an optional `check()` (returns
  METHOD_UNSUITABLE) and `singleComponent`. `defaultMethodSettings(id)` and
  `withMethod(s, id)` build the settings.
- **Results** (contract version 2): `collision` (sphere, capsule, convex-hull,
  triangle-mesh), `spines` (tube centreline and radii) and `reconstruction`
  (`ReconstructionInfo`: source, category, confidence, alternatives,
  needsConfirmation, family, requested/used method, fallbacks, inferred,
  capabilities, animationReadiness, registry and classifier versions).
- **Registry** (`reconstruct/registry.ts`): about 90 categories, each with an id,
  name, family, Quick, Draw! labels, method params, density, typical size,
  material and anatomy. `createRegistry(extra)` adds or overrides categories.
  Families map to method chains, e.g. container = lathe hollow → lathe →
  inflate → extrude.
- **Planner** (`reconstruct/planner.ts`): category from the request, else from
  `recognition` (summed label probabilities at or above `AUTO_CONFIDENCE` 0.5).
  It tries the chain and retries only on METHOD_UNSUITABLE, LIMIT_TRIANGLES,
  COMPONENT_FAILED or INTERNAL_ERROR. Manual selection uses the settings as
  given.
- **Recognition** (`src/recognition/`) is outside the engine: the host
  recognizes, then passes `recognition` in. MIN_INK and MIN_SIZE skip scribbles.
- **Diagnostic codes added:** METHOD_UNSUITABLE, METHOD_FALLBACK,
  CAPABILITY_LOST, ANATOMY_NOT_AVAILABLE, NEEDS_CONFIRMATION,
  FEATURES_NOT_REVOLVED, RIM_TRIMMED, SHAPE_CORRECTED, BEVEL_REDUCED. Added
  repair kind: `method-main-part`.

## Semantic multipart reconstruction (2026-12-19)

`reconstruct/parts.ts` detects supported semantic parts before the normal method
chain; `reconstruct/multipart.ts` crops each detected part, runs `convert()` on
each with the appropriate method, attaches the results in world space, then merges
mesh parts, collision shapes, diagnostics and padded texture atlas. The standard
conversion result still works with the Three adapter, export and Worker. Debug
contours are mapped back to document coordinates. This runs in auto non-faithful
mode only; ambiguous drawings and failed parts fall back to the old chain.

The registry's optional `structure` selects fruit/root top attachments, cap/stalk
or stacked rounded bodies. Each part has a valid individual measurement; combined
mass and volume are unavailable because attachments overlap at their joints.
No rigging or hidden anatomy is generated. See DESIGN_DECISIONS for limitations.

## Quadruped occlusion and anchors (contract v8)

`anatomy/analyze.ts` assigns part roles and attachments, then `depth.ts` reads
the labelled region boundaries. The depth pass compares the three boundary
arms at each candidate T-junction and uses confident relative evidence to
assign sides within existing leg and ear pairs. It combines the contour cues
with view priors, cuts contradictions, and gives the remaining graph a stable
nearest-first order. The attachment hierarchy comes from the region analysis.

`anatomy/build.ts` uses those sides to place the independent volumes in depth
and adds any inferred far legs behind the torso in the order. `anchors.ts`
estimates a rump position for tail roots and shears only Z when the parent
surface can still support the collar. Orientation, depth ranks, and anchor
names travel with the rig. The lab's Depth order overlay uses the relations,
cuts, representative junctions, and pivots in the anatomy debug payload.

## Reference-guided anatomy (contract v10)

`anatomy/reference/` holds deformable 3D body plans. A plan is a skeleton of joints, bones, attachment
anchors (shoulders, hips, rump, neck base, head top, face), eye normals and two ellipsoids (torso, head),
in an animal frame (+x forward, +y up, +z left, torso height = 1). Proportions are parameters with wide
ranges, so a horse, a cat and a dachshund are one plan. Only `quadruped` exists; `BodyPlan` is generic.

`fit.ts` runs at the end of the analysis (and once before near/far naming). It measures the drawing's
own proportions, instantiates the plan with them for each of 13 candidate viewpoints (front, side,
three-quarter front and rear, rear, and three elevated variants), projects it analytically, and scores
the projection against the drawn parts: head position and overlap with the torso, eye pair, ear
spacing, muzzle, leg spread, foot stagger and tail root, plus a weak proportion prior and a view prior.
Probabilities come from the costs. It reports the best viewpoint, alternatives, ambiguity, the
residual (fit error), the pose (`pose.ts`) and the plan projected into the drawing for the lab.

The build uses the fit by `AnatomyControls.referenceGuidance` (default 1): hidden hind legs at the hips
in front views; and, only for a confident, unambiguous, well-fitting three-quarter view that agrees with
the layout's facing, head, leg and rump depth from the plan, inside the same attachment-safe ranges as
before. Plain side and front views are otherwise unchanged. The drawing-view silhouette never changes
from the reference. Joint limits and rump constants are read from the plan (no duplicate tables).

## Extension points (not implemented)

New conversion methods register in `methods/registry.ts` and add a member to the
`MethodSettings` union. Still to come: general multipart and anatomy reconstruction
(`components` in `ProjectFile`/`EngineDataFile` with a format version bump and a
migration in `io/`), and skinning on top of the tube spine.

## Profile solids (`engine/profile/`, added 2026-12-08)

`buildProfileSolid(req: ProfileRequest): ProfileResult` builds a solid from a
vector outline (metres, +Y up, CCW after cleaning) extruded along Z (centred on
z = 0). Coordinates are not recentred. Pipeline:

1. Clean each ring: drop duplicate, collinear and spike points, then optionally
   simplify with closed-ring Douglas–Peucker. Simplification is skipped if it
   would make the ring invalid.
2. Check the outer ring for crossings (`SELF_INTERSECTING`) and area
   (`TOO_SMALL`), then orient it CCW. Holes must be simple, inside the outline
   and disjoint from each other, else `HOLE_DROPPED`. They are oriented CW.
3. Triangulate by ear clipping, with holes bridged to the nearest visible vertex
   (bridges reuse indices). Then merge with Hertel–Mehlhorn into convex
   polygons.
4. Build prisms. solid/panel: each convex piece through the full depth.
   shell/open: both side plates are the convex pieces at `wall` thickness, and
   each edge gets a mitred wall quad (square-ended fallback at very sharp
   corners) between the plates. open skips the upward-facing outer edges.
5. Integrate mass properties exactly over the prisms (closed-form polygon
   moments).
6. Build the render mesh. solid/panel: caps plus side quads, smoothed across
   corners flatter than `smoothAngleDeg`. shell/open: every prism, so the
   cavity is visible.

Diagnostics: `INVALID_PARAMETERS`, `NON_FINITE`, `TOO_FEW_POINTS`, `TOO_SMALL`,
`SELF_INTERSECTING`, `LIMIT_POINTS`, `LIMIT_PIECES`, `HOLE_DROPPED`,
`TRIANGULATION_FALLBACK`, `WALL_TOO_THICK`, `NO_OPENING`, `SIMPLIFY_SKIPPED`,
`WALL_MITER_FALLBACK`, `INTERNAL_ERROR`. Never throws.

### Godot port

`godot/addons/draw_to_3d/`:

- `profile_polygon.gd` and `profile_builder.gd` (`DrawTo3DProfile.build`) are
  line-for-line ports.
- `godot_adapter.gd` (`DrawTo3DGodot`) produces an ArrayMesh with its winding
  flipped for Godot, a ConvexPolygonShape3D per piece, and the COM and
  inertia diagonal.
- `godot/project.godot` + `godot/tests/conformance.gd` compare the port against
  `conformance/profile/expected.json`.

Games vendor the addon folder and don't edit the copy.
