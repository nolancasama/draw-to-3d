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

## 2026-12-09 — Category-aware reconstruction (plan review and implementation)

The "Category-Aware 3D Reconstruction Upgrade" plan was reviewed before it was
built. It was accepted with changes. Claude implemented it directly; the user
asked for no Codex.

**Accepted.**
- Recognition is optional and only advises.
- A data-only category registry.
- A planner with ordered fallbacks and honest diagnostics.
- Families: sphere, ellipsoid, bevel, rotational (lathe), hollow container,
  organic inflation and tube.
- An expanded gallery that includes real player drawings.

**Modified.**
- **Recognition reuses the magic-stationery Quick, Draw! CNN** (138 labels, int8,
  414 KB) rather than training a new model.
  - It is vendored as `src/recognition/` with a provenance header (from
    commit 30c7ac2), plus `public/models/sketch-model.bin`.
  - A parity test checks the vendored forward pass against the PyTorch
    reference logits, and a registry test checks that every registry label
    exists in the model.
- **Confidence threshold `AUTO_CONFIDENCE = 0.5`, calibrated on held-out real
  drawings.** `tools/calibrate-recognition.ts` measured 9,120 Quick, Draw!
  drawings across the 76 registry labels:

  | Threshold | Auto-accepted | Correct | Wrong category | Wrong family |
  |---|---|---|---|---|
  | 0.5 | 77.6% | 88.5% | 9.0% | 2.9% |
  | 0.6 | 71.7% | 91.0% | 6.5% | 2.1% |
  | 0.8 | 58.3% | 95.1% | 2.8% | 1.0% |

  Top-1 accuracy is 78.3%. 0.5 was kept because a wrong category usually still
  has the right family (2.9% wrong family), and the alternatives are offered as
  one-click chips. Below the threshold the result is flagged
  NEEDS_CONFIRMATION, not guessed.
- **Texture is projected orthographically front/back for every volumetric
  family**, not spherically or cylindrically: the drawing is only ever seen from
  the front.
  - Rejected: spherical/cylindrical UVs, which invent a back that was never
    drawn and distort what was drawn.
- **Outline ink is skipped on volumetric surfaces.**
  - Each part measures its drawn outline width: walking inward from evenly
    spaced points on the outline, the depth at which the colour changes. The
    result is the median of the samples that find a change, and it counts only
    if at least 30% of the edge has an outline.
  - UVs are sampled that far inside: radially (sphere), across the wall with a
    slope correction (lathe), back from the axis ends and tube tips, and with a
    smooth `w + d/2` remap within `2w` of the edge (height fields).
  - Why: on round surfaces the band next to the silhouette is seen edge-on, so
    a 6 px outline stretched into a wide black stripe (seen in renders of the
    bottle, cup and mug). The silhouette itself now shows the outline.
- **"Fidelity modes" are the existing Assisted/Faithful cleanup plus
  Auto/Manual method choice.** The ellipsoid `fitted` profile covers
  "stylized".
- **Contract version is 2.** `ConversionResult` gained `collision`, `spines` and
  `reconstruction`, which are carried into engine data. `defaultSettings()` still
  returns `method: ExtrudeSettings` for existing callers.

**Deferred** (no placeholders, apart from registry metadata):
- **Multipart and anatomy reconstruction.** Categories carry `anatomy` metadata,
  and the planner reports ANATOMY_NOT_AVAILABLE.
- **Skinning and the full Draw-to-Life contract.** Only the tube spine and
  `animationReadiness: 'static' | 'spine'` are implemented.
- **A Godot port of the new methods.** The profile-solid port is unchanged.
- **N100 Chromebook measurement.**

**Shape rules.**
- **Sphere acceptance.**
  - Circularity ≥ 0.55 and aspect ≤ 1.5. These are looser than first planned,
    because real player balls are rough.
  - Below 0.85 circularity, SHAPE_CORRECTED says the outline was rounded.
- **Lathe axis.**
  - The axis is the median midline of the narrowest 30% of rows, ignoring tips
    under 25% of the width, weighted by length along the axis. A handle or
    spout only widens rows, so it cannot move the axis.
  - Each row blends from the average of both sides (≤ 5% asymmetry) to the near
    side's radius (≥ 20%). The earlier hard 50% cut-off left the rows where a
    handle joins the body as flanges.
- **Revolved shapes must keep at least half the drawing**
  (`MIN_REVOLVED_FRACTION = 0.5`). Otherwise ellipsoid and lathe report
  METHOD_UNSUITABLE and the planner falls back. A perspective Quick, Draw! cup
  kept only 44% as a sliver, and it now becomes an inflated cup. Smaller losses
  (a mug handle, 20%) build and report FEATURES_NOT_REVOLVED.
- **Hollow containers.**
  - A rim drawn in perspective that closes over the opening is trimmed at the
    widest point near the top (RIM_TRIMMED).
  - The wall is offset by `wall·sqrt(1+slope²)`.
  - Capacity is the sum of the inner frustums.
  - Collision is a base hull plus 6×12 wall hulls, so the cavity stays open.
- **Single-object methods** (sphere, ellipsoid, lathe, tube) use the main part
  when it is at least 80% of the area. Small marks that are dropped are
  disclosed as a `method-main-part` repair. Otherwise METHOD_UNSUITABLE.

## 2026-12-19 — Semantic multipart reconstruction, first increment

- Add optional registry `structure` (registry version 2) and try the structural
  planner before the existing family chain, only in automatic, non-faithful mode.
  Manual `convert()` and faithful reconstruction are unchanged. This is not a new
  primitive or a predefined model: each detected part is converted from its own
  source pixels by the existing methods. Missing/ambiguous parts or a failed
  sub-conversion fall back atomically to the original chain with a diagnostic.
- Structures: fruit/root with top attachments (apple, pear, orange, strawberry,
  carrot); cap/stalk (mushroom); stacked rounded volumes (snowman). Use colour
  components plus position/size/protrusion evidence for stems/leaves, and stable
  silhouette width changes for caps and stacked volumes. Marks inside a body remain
  paint. No missing appendages are invented. Dark/brown components are detected
  independently so an outlined apple does not absorb a connected brown stem.
- Each part gets its own cropped raster, geometry and texture. Their textures are
  packed into one padded atlas and UVs remapped. The existing v2 serialized shape
  is unchanged: texture size is independently encoded and UVs already address it.
  Clarify texture and component-index comments in the frozen contract; no format
  migration needed. Per-part methods/roles are disclosed in `reconstruction.inferred`;
  `method`/`usedMethod` refer to the primary part. The lab labels multipart results.
- Assemble in the existing world coordinates (+Y up, Z=0 centre plane); attach
  a detected stem at the body's top centre, preserve stem lean, attach drawn leaves,
  stack rounded volumes/cap above the supporting part. Re-centre and ground the
  entire assembly. Final meshes are revalidated, collision IDs remapped, and the
  aggregate triangle/contour/atlas budgets checked. Internal stem spines are not
  advertised as a whole-object animation rig.
- The small overlaps at joints keep parts connected but are not a Boolean union.
  Part measurements remain valid; aggregate volume/mass/COM/inertia are explicitly
  unavailable rather than double-counted. Surface area is the sum of mesh areas,
  including joints. No change to the profile API or Godot port.
- Intentionally conservative first increment: colour/position heuristics do not
  infer arbitrary monochrome stems or same-coloured/occluded attachments. Large
  inputs (long side > 1600 px), low-confidence recognition, failed budgets and
  ambiguous silhouettes use the old pipeline. Anatomy, hidden limbs, handles,
  cluster/topology reconstruction, and rigging are still future work.

## 2026-12-19 — Drawing-preserving reconstruction style

- Automatic reconstruction defaults to `ReconstructRequest.style = 'drawing'`
  (lab: **Faithful 3D**). Fruit/root structures, potatoes and existing organic
  categories use a contour-constrained inflated body. Fruit depths are chosen
  by category; thin leaves, fins and stems retain their own local thickness.
  `style: 'standardized'` selects the preceding family/multipart pipeline.
  True spheres, hollow containers, tubes, manufactured shapes, mushroom and
  stacked-snowman assemblies retain their prior methods.
- Style is independent of the existing extraction/repair preset. Manual
  conversion and the strict `faithful` repair preset retain their previous
  behaviour (no semantic assembly). The new request field is optional and only
  applies to automatic category reconstruction. No persisted contract or format
  version changes: the new style is a runtime planner option, not a project
  setting. The registry data format itself is unchanged.
- The internal optional conversion flag supplies the built texture to the
  inflation method: front UVs sample the drawing projection directly except
  for detected outer-outline ink at the steep rim. It is sampled inward
  so the ink does not stretch into a black belt when the model rotates.
  Interior paint stays in its original location. Back-facing geometry samples a representative
  interior texel (or the explicit solid back colour). Duplicate rim vertices
  permit a UV seam but are welded for mesh validation. Unseen colour patterns
  are not inferred as fact; switch to Standardized for mirrored back textures.
- For recognized fruit parts, stems are inflated from their own curved outline
  and attached at the drawn lateral position to the highest actual mesh
  surface at that x, at inferred centre-plane depth. Keep the slight joint
  overlap; leaves attach to the stem or local body surface. Fallbacks remain
  available and no new parts are invented.
- Front view switches the lab to orthographic projection for a fair silhouette
  comparison; softened preview lighting retains more of the drawn colours.
  Regression tests measure orthographic overlap with an asymmetric apple,
  confirm its paint and off-centre stem, verify depth, back texture, closed
  solids and standardized compatibility. Exact unseen anatomy, a truly
  spherical side profile for every fruit, and hidden details are not guaranteed.
