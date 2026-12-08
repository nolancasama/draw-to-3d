# Design Decisions

Records why the project is the way it is. Git holds the detailed history.
Format: date — decision. Why. Rejected alternatives.

## 2026-12-06 — Review of the original project plan

The original brief (universal procedural 2D-to-3D engine, six phases) was accepted
in its goals and phasing, with these changes:

**Accepted as written:** standalone pure-TS engine with Three.js only as an adapter;
deterministic, local, no AI; Phase 1 first; assisted vs faithful presets with all
corrections disclosed; separate appearance from physics; "unavailable" instead of
misleading measurements; structured diagnostics; gallery-driven regression tests.

**Modified:**

1. **One raster-first pipeline.** Every input (freehand, vector shapes, fill, PNG)
   is rasterized, then contours are extracted from the mask by marching squares.
   Why: marching squares can't produce self-intersecting rings, and it handles
   overlapping strokes, open outlines and imported images with one code path.
   Rejected: a separate exact vector-contour path, which needs polygon boolean
   operations to merge overlapping shapes and has two sets of edge cases.
   Cost: precision is limited by analysis resolution (≤ 1 analysis px, sub-pixel
   interpolated), which is far below drawing noise.
2. **The drawing document is an op list replayed by the engine's own
   deterministic rasterizer**, not Canvas2D. Why: the same project file gives the
   same pixels, and therefore the same mesh, in Node tests, in a worker and in any
   browser. That makes the plan's determinism requirement testable. Canvas2D
   anti-aliasing differs between browsers and GPUs. Ops also keep vector shapes
   editable and make undo trivial.
3. **Phase 1 drawing tools trimmed.** In: brush, width, eraser, line, rectangle,
   ellipse, polygon, fill, colour, undo/redo, clear, grid + snap, mirror symmetry,
   PNG import, basic layers (add, hide, select, delete). Deferred to a Phase 1b:
   the selection tool and move/resize/rotate. Why: they need hit-testing and
   transform handles over raster ops, which is a project of its own and adds no
   conversion capability. Op ids are in the format so selection can come later
   without a format change.
4. **Symmetry correction (assisted mode) deferred.** It materially changes the
   design and needs an axis-detection method. It belongs with Phase 2 repairs.
5. **Open outlines get an explicit "Fill enclosed regions" repair, not automatic
   filling.** A child's outline drawing would otherwise become a thin wire band.
   Filling automatically would also fill a deliberate hole (an outlined donut is
   indistinguishable from an outlined plate). So the engine detects outline-only
   drawings (`OUTLINE_ONLY`) and suggests the toggle. It is off in both presets;
   a host game can turn it on.
6. **Coordinate convention fixed now:** meters, +Y up, +Z front, bottom-centre
   pivot, glTF UVs. Why: export, physics and a future Godot adapter all depend on
   it, and changing it later breaks saved projects.
7. **Pulled forward from Phase 6 into Phase 1:** project JSON save/load (with
   format version), engine-data JSON export and a basic GLB export. Why: the
   format must be versioned from the first saved file, and GLB through the Three
   adapter is small. Mass properties (volume, centre of mass, inertia) are also
   computed in Phase 1 because they're cheap on closed meshes and they exercise
   the watertightness check. Rapier stays in Phase 5.
8. **Colour rules for unseen surfaces:** front shows the drawing. Back defaults to
   the drawing "seen through" (mirrored, like a cut-out), with a flat colour as the
   alternative. Sides default to the colour at the nearest edge of the drawing,
   constant along depth, with a flat colour as the alternative. The texture is
   bled into transparent pixels so edges never sample black.
9. **Cancellation means worker termination.** Synchronous geometry code can't be
   interrupted cooperatively without SharedArrayBuffer (which needs COOP/COEP
   headers that host games may not set). Latest request wins. Stale results are
   dropped, and a worker past its budget is terminated and respawned.

**Added:** stable diagnostic codes; `Measured<T>` so a missing measurement can't be
shown as a number; disclosure of every repair as `requested` or `numerical`; gallery
drawings defined as code (DrawingDocuments) rather than PNGs, so they're exact and
reviewable.

**Not done (as the plan says):** no fake placeholders for bevel, inflation, lathe,
multi-view or multipart. The method registry lists only methods that work.

## 2026-12-06: Engine implementation choices (Phase 1)

- **Saddle cells always join foreground.** This replaces the planned cell-centre
  average. Why: it matches 8-connected component labelling exactly, so every
  component has one outer ring and rings can be assigned to components without
  geometric tests. The cell-centre rule can split one labelled component into two
  rings.
- **Smoothing runs before simplification**, as Laplacian smoothing (0–3 iterations).
  Why: smoothing the dense raw contour is meaningful. Smoothing a simplified
  polygon only rounds its corners.
- **Simplification fallback per ring:** if a simplified ring crosses itself or a
  sibling, that ring is retried with half the tolerance, then with 0, then raw. Raw
  marching-squares rings are valid by construction, so the fallback always ends.
  Each step is logged in `diagnostics.fallbacks`.
- **Analysis downsampling uses an integer factor** k = ceil(longSide / resolution).
  Why: it is exact and deterministic. A 600 px document at medium quality (512) is
  analysed at k = 2.
- **OUTLINE_ONLY heuristic:** enclosed background area > 2× foreground area. A
  filled donut does not trigger it. A 7 px outline around an ellipse does.
- **THIN_FEATURES:** any component whose deepest pixel is ≤ √2 analysis px from
  the background.
- **Flood fill paints behind translucent pixels** up to 2 px past the filled region,
  but never into fully transparent pixels. Why: without this, the anti-aliased
  inner edge of an outline left a semi-transparent crack between the outline and
  the fill. The crack read as background and produced a spurious thin hole.
- **Texture bleed is nearest-seed BFS**, not neighbour averaging. Why: it is O(N)
  with typed arrays (3× faster) and edge colours stay crisp.
- **Convex rect/ellipse coverage fast path:** a pixel with all four corners inside is
  fully covered. The output is identical to full supersampling, and much faster.

## 2026-12-06: Lab and texture decisions (Phase 1)

- **Edge-sampled side colour uses a 3 px inset**, not 1.5 px. Why: visual review of
  an upscaled imported photo showed whitish streaks on the sides. At 1.5 px the
  sample landed in the bilinear fringe where object and paper blend.
- **Background-keyed pixels are empty for the texture.** Object colours bleed into
  them, so paper colour never reaches the sides or the front edge.
- **The lab always sends the DrawingDocument to the worker, not the displayed
  pixels.** This keeps the project file the single source of truth, at about 10 ms
  of re-rasterization per conversion. Sending the cached raster is the first
  optimization to try if Chromebook timing needs it.
- **A failed conversion clears the 3D view and shows the error with its
  suggestion.** It never leaves the previous model in place, which would look like
  a successful result.
- **Importing an image with opaque corners turns on background removal**, using
  the corner colour. The lab says so in a message, and the setting stays visible
  and can be undone.
- **Back fill light:** a weak light from behind, so the back face, which shows the
  drawing "seen through", can be inspected.
- **Playwright pinned to 1.63.0**, the version whose Chromium build is installed
  on this machine. This matches magic-stationery.

## 2026-12-08: Profile solids API and the Godot port (for drawn-expedition 3D)

- **Additive vector API, `buildProfileSolid`** (`src/engine/profile/`, own
  `PROFILE_FORMAT_VERSION = 1`). It takes a closed outline in metres (+ holes),
  a depth and a construction type: solid, shell, open, panel. It returns a
  render mesh, convex collision pieces and construction-aware mass properties.
  `convert()` and the frozen `types.ts` contract are unchanged, so existing
  consumers are unaffected.
  - Why: the vehicle game's editor already produces vector polygons.
    Rasterizing them only to re-contour would lose precision. The game also
    needed hollow shells, open containers, compound collision and shell mass,
    which the raster pipeline didn't have.
  - Rejected: adding a vector branch inside `convert()`, which would have mixed
    two input models in one result type.
- **Construction types.**
  - shell = mitred wall slabs along every ring plus two side plates.
  - open = shell minus outer walls whose outward normal is within
    `openAngleDeg` (45°) of +Y.
  - panel = solid whose depth is its thickness.
  - Mass comes from the material pieces, never from enclosed volume.
  - A wall too thick for the shape falls back to solid with `WALL_TOO_THICK`.
- **Collision is convex compound by construction.** Ear clipping is followed by
  Hertel–Mehlhorn merging, and each piece is extruded. Holes and concave
  cavities stay empty. Mass properties are integrated exactly over those prisms
  (closed-form polygon moments), and unit tests cross-check them against the
  existing mesh integrator.
- **No recentring:** profile coordinates are kept as given, so a host can place
  many profiles in one frame. (`convert()` still centres its result.)
- **Godot runtime port, not an embedded JS runtime.** `godot/addons/draw_to_3d/`
  is a line-for-line GDScript port. Shared fixtures in `conformance/profile`
  (written by the TS tests) are checked by `npm run test:godot` at 1e-9 relative
  tolerance; all 21 cases currently match. The TS code uses `sqrt(x*x+y*y)` and
  explicit products instead of `Math.hypot`/`**`, so both languages do the same
  float64 arithmetic.
  - Rejected: a QuickJS/V8 GDExtension, which needs native binaries per
    platform and breaks single-threaded Web exports.
  - Rejected: Web-only `JavaScriptBridge`, which doesn't work on desktop.
  - Rejected: a geometry engine inside the game, which would be a redundant
    second engine.
  - Not ported: the raster pipeline. Port it the same way if a Godot game needs
    freehand pixel input.
