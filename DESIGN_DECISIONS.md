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

## 2026-12-19 — Anatomical multipart reconstruction (plan review)

The "Animal anatomy reconstruction" plan was reviewed before it was built and
accepted with changes. Not integrated into Magic Stationery.

**Accepted.**
- Deterministic geometric analysis, no new AI model. Categories come from the
  existing registry (host, player, or the bundled classifier).
- Templates are structural guidance, never geometry: every part's shape comes
  from its drawn region, so oversized heads and stubby legs survive.
- Part-specific geometry reuses the existing builders: inflation for torso,
  head, ears and muzzle; tube sweeps for legs and tail.
- Rig metadata per part (id, parent, pivot, attach point, rest rotation, length,
  joint limits), all debug views, and fallback to organic inflation.

**Modified.**
- **Only the quadruped family is built in this phase** (dog and cat first; the
  other registry quadrupeds inherit it). The other six families (bird, fish,
  serpentine, upright, elephant, insect) are named in the contract and report
  ANATOMY_NOT_AVAILABLE. Why: the plan itself says to extend after the
  architecture is validated. Seven half-tested templates would hide whether the
  pipeline works. The registry's `anatomy` field moves to these family names.
- **Segmentation cues, in order.**
  1. Ink-enclosed regions: background areas inside the outline that are closed
     off by drawn lines. A head circle touching a body circle gives two such
     regions, which is exactly the "line across the surface" case.
  2. Silhouette constrictions: necks in the distance field, which separate legs,
     tail and head on a continuous filled silhouette.
  Colour is used only to classify decoration (small marks inside one region),
  never as a part boundary. Why: children colour across parts and stripe
  bodies.
- **Joins are overlapping closed parts, not one blended mesh.** A part's
  thickness ignores its cut edge, so it does not pinch to zero there, and it
  extends into its parent by an overlap. Rejected: an SDF smooth union with
  marching cubes. It costs too much on an N100 Chromebook and fuses the parts,
  which the planned animation needs to keep separate.
- **Hidden legs.** Far-side legs are added only for a side view that shows two
  or fewer legs. They are placed behind the near legs in depth, tagged
  `source: 'inferred'`, listed in `inferred`, and can be turned off. A front view
  never gets duplicated legs.
- **Fallback.** Overall confidence below 0.5 (`ANATOMY_MIN_CONFIDENCE`) falls back
  to the single-body chain (ANATOMY_FALLBACK, with the reason). Partially
  recognised anatomy (for example legs found but no head) builds what it found
  and keeps the rest in the torso (`status: 'partial'`).
- **Contract version 3, additive.** It adds `ConversionResult.anatomy`,
  `MeshPart.anatomyId`, `DebugStages.anatomy`, `articulated: boolean`,
  `animationReadiness: 'rig'` and `ReconstructionInfo.anatomy`. The seam between
  2D analysis and 3D building is `src/engine/anatomy/layout.ts`.

**2D analyzer implementation choices (this slice).**
- `prepareAnatomyInput()` replays rasterization, integer downsampling, closing
  and speck removal using the existing pipeline helpers. It retains the mask
  before either hole fill, then fills enclosures on an independent analysis
  copy. It supplies an alpha-weighted analysis-resolution image and paper
  colour. It does not alter `convert()` or its settings/output.
- Ink enclosures must have at least max(6, 0.1% of silhouette area) pixels and
  exterior exposure of max(4, 0.22 times the square root of their area). Internal
  spots and overlap lenses do not become parts. A lens is absorbed into its
  smallest adjacent exposed region, normally the head, so the cut follows
  existing ink rather than the middle of the lens.
- Filled silhouettes use distance-field opening at 36% of maximum radius;
  46%, 56% and 64% are tried for a second substantial lobe. Surviving lobes
  must peak at least 1.2 times above the erosion radius. Residual branches
  must extend at least max(2 pixels, 45% of that radius) past the opening and
  have area at least max(6 pixels, 3.5% of maximum squared radius). These are
  conservative geometric cues, not fitted animal shapes.
- Torso selection weights area by the number of smaller downward attachments,
  permitting a head larger than the torso. Head/leg/ear/muzzle/tail labels use
  contact, relative position and proportions; unrecognised regions are retained
  in an adjacent recognised region. Centred heads require symmetric legs for a
  front view. (Superseded below: separate pieces no longer return null.)
- Cuts are exact shared raster edges, with the pivot halfway along the longest
  connected cut. Leg/tail centre lines are traced geodesically through the
  part's own region from the pivot (`geometry.ts`), with the tube helper's
  smoothing and arc-length sampling; widths are drawn diameters. Rings use
  marching squares without fitting or resizing. Debug area is in document
  pixels squared; `boundaryInkPx` counts analysis pixels.
- Colour cannot seed or split a region. It is used after segmentation to list
  interior decorations and to identify existing exterior-outline-coloured ink along geometric cuts
  in opaque filled drawings. Boundary ink is limited to the measured outline
  width around a cut. Fully enclosed small marks never supply cuts.
- Full template matches start at confidence 0.88 for ink regions or 0.70 for
  constrictions, reduced by absorbed area. Incomplete matches are capped at
  0.45; an undivided blob is a partial `body` at 0.20. These heuristic scores
  are not calibrated probabilities. Exact fixture counts, real-drawing outcomes
  and the timing target still require runtime validation.

**Tuned on real drawings (Claude, after the first pass).** The first pass built
1 of 24 real whole-animal drawings. Codex's sandbox cannot start vitest
(esbuild), so it never saw runtime results. Two tools were added: an
esbuild-free probe, `npm run anatomy:probe` (tsc to CommonJS, then plain
Node), and 43 held-out Quick, Draw! dogs, cats and horses in
`tests/fixtures/quickdraw-animals.json`. Claude labelled the held-out drawings
by eye as body (24), face (17) or fragment (2). Real whole animals are almost
always one continuous outline, often left open. That drove these rules:
- **Open outlines.** Before analysis, open stroke ends are extended to the ink
  they head toward (`bridge.ts`):
  - reach is up to 12% of the long side;
  - a bridge may turn at most 60° from the stroke's end direction, so a free
    leg end is never tied to the next leg;
  - this applies to the analysis copy only.

  If the outline still encloses less than 2× its ink area, gap closing is
  retried at 1.5%, 2.5% and 3.5% of the long side.
  - Rejected: one large closing radius. It merges neighbouring legs.
- **Main piece.** The largest piece must hold at least 80% of the ink. Smaller
  separate pieces (eye dots, whiskers, a mane scribble) are surface marks.
  Otherwise the result is "several separate pieces".
- **Enclosures need constrictions too.** Ink-enclosed regions are used only
  when at least two of them are larger than 4% of the area. Each region is then
  split again at its own constrictions, so legs drawn as part of the body
  outline become parts.
- **Width-profile neck** (`neck.ts`). This runs when no head is found on a
  torso wider than tall. A narrowing of at most 0.85× the body's middle
  thickness, followed by a mass of 6–45% of the torso that bulges by at least
  1.15× or rises above the back, is a head. Head pixels stay above the belly
  line, and the torso is split again afterwards, so a front leg under the neck
  stays a leg.
- **Legs and tails.**
  - A region reaching well below the torso's bottom is a leg wherever its
    centroid is (a hind leg with its thigh).
  - A stubby leg hanging below the torso may be twice as wide as tall.
  - Nothing hanging below the belly is a tail.
- **Failures are reasons, not nulls.** `analyzeAnatomyDetailed` returns why
  it gave up, and a part whose centre line fails gets a straight one instead
  of discarding the animal.

**Result (NolanPC, i7-6700K, warmed medians).**
- Bodies: 13/24 build.
- Faces: 0/17 get legs.
- Synthetic fixtures: 8/8.
- Every miss falls back to organic inflation with a stated reason.
- `tests/unit/anatomy-heldout.test.ts` enforces a floor of 13 bodies and zero
  faces with legs.
- Analysis takes about 33 ms median and 58 ms at most, above the 25 ms hoped
  for. The heaviest stage is repeated constriction splitting, which is the
  first thing to optimise if N100 measurements need it.
- The remaining misses are mostly outlines still open after bridging, legs
  drawn merged together, or very sketchy horses. They fall back honestly.

**3D build and rig (`anatomy/build.ts`; Claude, directly, after Codex hit its
usage limit).**
- **Builders.** `reconstruct()` first runs the organic chain as before. For an
  implemented family it then replaces that single body with the anatomical
  parts. It keeps the chain's texture, materials and diagnostics, so the
  fallback is exactly the previous result.
- **Join method.** No builder was changed for joins. A child's region is grown
  into its parent by 0.9× its own inscribed radius, so the edge where its
  inflation thins out sits inside the parent. A leg or tail tube starts
  1.6 radii back inside the parent along its axis.
- **Thickness by role**, relative to the part's widest inscribed diameter:
  - torso 0.8;
  - head 0.9, so a head drawn as a circle comes out nearly round;
  - muzzle 0.75;
  - ear 0.3.

  Each part's sampling resolution scales with its size, which keeps mesh
  density uniform.
- **Depth placement.**
  - Side view: near legs and ears are placed toward the viewer and far ones
    away from it, at up to 0.5× the torso's half-depth. This is clamped to the
    torso's measured local thickness at the attach point, so a leg never floats
    beside a thin belly edge.
  - Front view: legs are moved forward.
  - Single-line legs and tails get a radius of at least 0.16× the torso's
    inscribed radius.
- **Hidden far legs.** These are added only when the layout says
  `hiddenLegsLikely` (a side view showing two or fewer legs) and no far leg was
  drawn. Each is a mirror copy behind its near leg, with the same texture. They
  are listed in `inferred`, can be turned off with `inferHiddenLegs: false`,
  and are never added to a front view.
- **Joint limits** (rest pose, in the part's local frame):

  | Part | Joint | Limits |
  |---|---|---|
  | head | ball | swing 40°, twist 30° |
  | leg, side view | hinge about z | ±60° |
  | leg, front view | hinge about x | ±30° |
  | tail | ball | swing 70°, twist 20° |
  | ear | hinge | ±20° |
  | muzzle, torso | fixed | – |

  Local +Y runs from the pivot along the part, and +Z is the viewer
  direction. The pivot and attach point are the cut midpoint.
- **Texture.** Boundary ink is removed by filling it from the nearest pixel
  that is not boundary ink. Eyes and stripes are never in that mask.
- **Totals.** Total volume and mass count the small overlaps at the joints
  twice. This is said in ANATOMY_BUILT.
  - Rejected: subtracting the overlaps with CSG, which is too costly for a few
    percent.
- **Collision.** Legs and tails are capsules; other parts use their triangle
  mesh.
- **Measured (NolanPC).**
  - No anatomical part fails mesh validation, across 57 animal drawings.
  - Built: 22 of 57, which is all 8 synthetic, 1 gallery horse and 13 of the
    held-out drawings.
  - `reconstruct()` takes 262 ms median and 758 ms at most for animals, about
    2.5× single-body inflation. This is above the ~2× hoped for. The cost is
    the second rasterization for bridging, plus per-part full-grid distance
    transforms; it should be measured on an N100 before optimising.

**Lab debug views.**
- Three display modes:
  - **Parts**: a flat colour per part.
  - **Joints**: the textured model with pivots (orange drawn, purple
    inferred), rest axes (cyan) and parent links (grey).
  - **Exploded**: parts pushed away from the torso.
- A **Body parts** overlay on the drawing (Debug tab) uses the same colours,
  with part names and white boxes around surface marks.
- An Anatomy row in the Reconstruction table gives the status, view,
  confidence, drawn and inferred parts, or the fallback reason.
- The original drawing and contours already had views.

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

## 2026-12-19 — Anatomy build: fixes after the first live review

The user reported that a cat looked wrong: its face appeared on both sides of
the head, the head and neck neither overlapped nor separated properly, and the
limbs looked strange. Three causes were found in the 3D build.

- **Joins were inverted.** Growing a child into its parent measured distance to
  the child's background instead of to the child itself, so the whole parent
  was taken in. The head mesh contained the torso, and each ear contained the
  whole head (seen as rings around it). The fix grows the child by its own
  radius only. A unit test fails if any child's box covers 60% or more of its
  parent's box.
- **Unseen backs.** The anatomy build now uses the drawing-fidelity rule.
  Inflated parts get the drawing texture, so their backs take a representative
  interior colour instead of a mirrored face, and the rim samples inward.
  *Rejected:* mirroring the drawn side onto the far side. It is plausible for a
  profile, but wrong for the front-facing faces children often draw on
  side-view bodies.
- **Limb stripes.** Leg and tail tubes sample their texture inside the measured
  outline width, as the plain tube method does. Previously the outline wrapped
  around the tubes as dark stripes.

## 2026-12-19 — Animals are one continuous skinned body, not assembled parts

The user's review said the separate-part model looked like two shapes put
together: the head and the body, and likewise the limbs. The limbs pinched at
their ends, and the profile did not resemble the 2D drawing.

**Decision.** The anatomy layout no longer builds geometry per part.
- The drawn outline is inflated once by `convert()`, with a per-point depth
  (`anatomy/thickness.ts`):
  - **Local thickness:** the radius of the largest inscribed disc covering the
    point. With a circular profile this gives every limb, the head and the
    torso a round section at its own drawn width.
  - **Role depth:** torso 0.78, head 0.9, legs 0.95, ears 0.3.
  - Both are blurred across part boundaries (about 0.3 × the torso radius), so
    a leg widens into the body as a fillet.
- The parts survive as per-vertex skin weights (`MeshPart.skin`, contract v4)
  and the existing rig. Near/far legs and ears are offset in depth by weight.
  Inferred far legs are the only separate meshes.
- The outer outline and the join lines are recoloured with the neighbouring
  interior colour, so they no longer wrap the 3D surface as dark bands.
  - A join line is an outline-coloured stroke connected to the outline, near a
    cut. Eyes and markings are separate, so they stay.
- Each part's unseen side takes its own representative colour.

**Why.**
- The silhouette is the drawing by construction (a unit test compares it
  with the single-body result).
- Joins are seamless.
- Limbs keep their drawn width to the end (a unit test checks foot depth
  against mid-leg depth).
- One skinned mesh is the standard animation form.
- It is faster: 183 ms median, against 262 ms.

**Rejected.**
- **Separate meshes blended with an SDF and marching cubes:** heavier on
  Chromebooks, and it loses the exact drawn silhouette.
- **Keeping tube limbs with flat feet:** that still rebuilds limbs from a
  centre line instead of the drawing.

**Known limits.**
- Legs drawn as single lines stay line-thin.
- Depth offsets shear the body slightly at leg joins.
- GLB export does not carry the skin yet.

## 2026-12-20 — Independent anatomical volumes with local joints (plan review)

The user's review of the one-body build: the head and torso look fused into
one volume. The "Independent anatomical volumes and natural joints" plan was
reviewed and accepted with changes. Not integrated into Magic Stationery.

This decision supersedes the previous one, which built animals as one
continuous skinned body. Both earlier builds failed for a reason this design
has to avoid:
- The first parts build (4eb28f2) looked like "two shapes put together".
  Parts were cut flat at the analysis boundary, legs were tubes that pinched,
  and the outline drifted from the drawing.
- The one-body build (94cde86) lost the separate volumes.

**Accepted.**
- Each recognised part (torso, head, neck, legs, ears, tail, muzzle) is its
  own closed mesh, with its own depth field, its own centre in depth, and its
  own rig bone.
- Hidden contours are completed where parts overlap.
- Joints are local. There is no global smoothing.
- Semantic texture, the debug views, and cat/dog acceptance in front and side
  views.

**Modified.**
- **The silhouette stays the drawing.** Hidden-contour completion closes each
  cut with a smooth curve. The curve is a cubic Hermite between the cut's two
  outline endpoints, along the outline's tangents, with a convexity bias for
  head and torso. It is clipped to the drawn silhouette.
  - Completed pixels lie behind a neighbouring part. From the drawing's own
    view, the outline of the assembly is exactly the drawn outline.
  - The area added to one part is capped at 35% of its drawn area. Past the
    cap, completion falls back to the plain buried overlap.
  - The template is used only for the role-based convexity bias and depth.
    It never adds shape.
  - *Rejected:* fitting an ellipse or template to each head or torso. It
    overrides children's proportions and fails on non-oval shapes.
- **Which parts are completed.**
  - Head and torso are completed. A neck, if found, is completed at both ends.
  - Legs, tail, ears and muzzle keep their drawn region. They are extended
    into their parent by a buried overlap of about 1.5 times their own
    inscribed radius, as the hidden far legs already are.
  - Depth is measured from the part's own boundary. For a completed part,
    the completed curve counts as boundary, so the head is round all the way
    round. For an extended part, the buried edge does not count as boundary,
    so a limb reaches the body at full thickness.
- **Joints are flare collars, not a merged mesh.**
  - Within a blend radius of the joint (about 0.35 times the child's
    inscribed radius, at least 2 analysis px), the child's mask is widened
    and its height is raised, fading to nothing at the blend radius. This
    makes a rounded shoulder, hip, tail base or ear base.
  - In the same zone, skin weights blend from the child's bone to the parent's.
    The collar therefore stays attached when the part rotates.
  - Everywhere else, each vertex is weighted 1 to its own part.
  - The head joins the torso through the neck part if one exists. Otherwise
    it joins through a controlled overlap: in a front view the head sits
    forward of the torso by about 0.35 of the torso's half-depth, so it reads
    as in front.
  - *Rejected again:* SDF smooth union with marching cubes (Chromebook cost,
    loses the exact drawn outline). Also rejected: blending one mesh's
    surface onto another's. Coincident surfaces z-fight.
- **Overlap versus decoration.** No new classifier. The analysis already
  decides what is a part and what is a mark (enclosure size and exposure
  rules). Completion happens only across cuts between parts, never across a
  decoration.
- **Muzzle and species features.** Built only when the analysis labels them.
  Nothing is synthesised.
- **Texture.**
  - Each part samples the drawing at its own front.
  - A completed (hidden) area takes its part's representative colour on both
    sides, never the overlapping part's drawing. Without this, the torso
    hidden behind the head would show the head's face.
  - Backs keep the per-part representative colour, so faces are never
    mirrored.
  - Outline and join-ink removal (eraseOutlineInk, eraseBoundaryInk) is kept.
- **Animation readiness.** There was no animation, only rig data. A lab pose
  preview is added: head turn, tail wag, leg swing and ear flick. It runs
  within joint limits and skins vertices on the CPU from MeshPart.skin.
  Acceptance poses each joint to its limit and checks that each child stays
  attached to its parent.
- **Contract version 5, additive.**
  - AnatomyDebug gains completed contours (with the inferred segments marked)
    and joint blend regions.
  - The skin keeps its v4 form. Each part mesh carries a skin whose
    influences are its own bone and, in the collar, its parent.
- **Budget.** Median animal `reconstruct()` must stay at most 260 ms in
  `anatomy:build-probe` on NolanPC. That is the first parts build's figure;
  the one-body build is 183 ms. Per-part fields are computed on each part's
  bounding box, not on the whole grid.

**Implementation notes (2026-12-20).** Codex (chain 1f3d9fbc) built
`volumes.ts`, `joints.ts`, the per-part builder and the tests. It then
stopped on a usage limit. Claude finished the work as the user instructed and
corrected the following:
- **Completion runs only between major volumes.** A cap is added only across a
  cut whose other side is a head, torso or neck. Before this, the torso was
  "completed" into each leg and the tail, which used up the 35% budget, so
  head and torso always fell back to extended mode.
- **Tangent length of the hidden curve.** The length is the exact cubic fit of
  a circular arc that turns by the angle between the two outline tangents:
  |m| = chord · 2·tan(θ/4) / sin(θ/2). A flat cap gets 1 × chord, a half
  circle 2 × chord.
  - *Rejected:* a fixed 1.6 × chord plus an outward bias. On a round head it
    doubled the hidden cap's area.
- **The joint collar is outside the completion budget.** It is a fillet, not
  a guessed contour.
- **Smooth outlines.** Each part's outline is traced at the 0.5 level of its
  mask after two 3×3 box blurs. This gives a sub-pixel outline at the same
  place. A pixel staircase showed as facets on large heads.
- **Placement.** The assembled animal is re-placed as a whole: lowest point on
  y = 0, centred in x and z. The rig moves with it. Depth offsets had moved
  the bounds away from the gallery's placement convention.
- **Lab.**
  - A "Volumes" mode shows each part see-through in its own colour.
  - The Joints view draws each joint's blend sphere.
  - Exploded moves v5 part meshes rigidly and keeps per-vertex movement only
    for a v4 body.
  - A "Hidden contours & joints" overlay draws inferred segments dashed and
    the blend radii in yellow.
  - The pose preview offers head turn, tail wag, leg swing, ear flick and all
    together. It uses CPU linear-blend skinning within the joint limits. Ball
    joints swing about the world vertical; hinges use their own axis.
  - The Three adapter shares vertex arrays with the result. Posing therefore
    restores the rest pose before any export, and tests compare against a
    snapshot.

## 2026-12-20 — Construction-ink cleanup, independent ears, pressed contacts, 11k triangle budget

Plan review of a user brief (accepted with changes); implemented by Claude
directly at the user's request ("do yourself, no codex").

**Drawn part lines drive segmentation in coloured drawings.** The paper-hole
enclosure test finds nothing in a coloured-in animal, so its parts were cut at
silhouette constrictions: an ear was cut well above its drawn base and its
lower half (inner-ear pink included) became head. When the paper test fails,
the dark drawn lines (luminance < 85) are now the enclosure ink
(`analyze.ts` `darkLines`). Uncoloured stroke drawings still take the paper
path first; the held-out score is unchanged (13/24 bodies, 0/17 faces).
- *Rejected:* moving the cut to the nearest line after constriction
  splitting. It cannot recover a region the constriction stage never made.

**Ears.** Front-view ears may droop beside the head (ears touching the head
more than the torso, off-centre, not below it); candidates are taken largest
first. Each ear is its own closed volume whose depth tapers from root
(min of 0.5 × root half-width, 0.75 × inscribed radius, 0.35 × length) to
30% at the tip, with a round cross-section. Side-view near/far ears stand at
±0.45 of the head's depth read inside the root, and are sunk along their axis
until the root is inside the curved head. The buried root narrows and keeps
clear of the head's thin outline, so it never pokes out of the side.
- *Rejected:* the old uniform 0.3 depth ratio (paper-thin sheets) and a
  sphere-like inflation from the inscribed radius alone (too thick).

**Contacts are pressed volumes, not fillets.** The geometric flare is 0.12 of
the blend radius (was 0.5) and ears have no widened collar. Parts keep their
own curvature; the intersection of two rounded volumes gives the crease. The
skin collar (articulation weights) is unchanged.

**Construction-ink cleanup (`eraseBoundaryInk`).** Rewritten at texture
resolution. The seams say where join lines can be; colour says which pixels
are line: pixels on the ramp from the part's fill to the measured line colour,
seeded on the cut and where a join line meets the outline, grown along the
stroke up to (2 × line + 4) px from the seam, plus the anti-aliased fringe. A
stroke continuing removed join ink at two far-apart ends (a body outline drawn
through an overlapping head) is removed whole. Marks within that reach of a
seam are treated as line; other marks are kept. Erased pixels are filled from
the nearest clean pixel of their own part, never from a detected mark, so
nothing crosses a join and no whisker or stripe is smeared.
- *Rejected:* filling from the part's dominant colour. In a cat ear that is the
  pink inner ear, which flooded the orange rim.

**UV fixes behind visible "ink".** Dashes on the sides of heads were not ink:
rim vertices half a pixel outside the drawn region took the part's far-away
representative UV, so their triangles swept across the face texture. Rim
vertices within 1.5 analysis px count as drawn, and hidden (completed or
buried) front vertices take the UV of the nearest drawn pixel of the same part
and colour. That pixel is local, so nothing sweeps, and it is never an eye or
a neighbour's colour.

**Default triangle budget: 11,000 (medium; user decision).** Low and high
are unchanged (30,000 and 250,000). Low now allows more triangles than medium;
see CURRENT_STATE. Over the budget, builds coarsen instead of failing:
- `convert` lowers the inflate resolution or the sphere/ellipsoid/lathe/tube
  segments, and records a `triangle-budget` repair. Tubes keep a multiple of 4
  segments, because other counts leave the caps open.
- Anatomy steps the per-part resolution down from 14 until a calibrated
  estimate (×1.25) fits. Separate small marks are taken out of its budget
  first. A rebuild remains as a fallback.
- Multipart rebuilds each part at its own count scaled by a single ratio.
- *Rejected:* an area-proportional share, which starved small leaves and stems.
- Every gallery item now builds at or under 11,000 triangles. The fallbacks
  match those before the change.

**Speed.** On `anatomy:build-probe` (NolanPC, desktop), the median for built
animals is about 370 ms, against about 345 ms before. The 260 ms budget above
was already exceeded before this change.

## 2026-12-20 — Anatomy controls, ink classes, crease fillet, stage cache

**Six anatomy controls (contract v6, `ConversionSettings.anatomy`, each 0..1).**
They are lab experiments with calibrated defaults, not fixed product values.
None changes the 2D analysis or the triangle budget. Each maps to a real
mechanism (`volumeParameters` in `anatomy/volumes.ts`):

| Control | Default | Mechanism |
|---|---|---|
| inkRemoval | 1 | Texture only: blend from the drawing to the cleaned texture. |
| partOverlap | 0.25 | Buried-extension reach, 0.8 + 2.8 × v inscribed radii (1.5 at the default, as before). Depth tuck of legs, ears and a front-view head, × (1.25 − v). Ear sink, min(1, 2v) × ear depth. |
| jointBlend | 0 | Geometric fillet only. Radius (0.5 + 2v) × the skin blend radius, active when v > 0. |
| earInflation | 0.65 | Ear root depth × (0.16 + 1.292 v), so 1× at the default. Still tapered, capped at 0.9 × the local radius. |
| hiddenCompletion | 0.85 | Hermite cap tangents × v/0.85; added-area cap 0.1 + 0.3 v (0.355 at the default, as before); none at 0. |
| normalSmoothing | 0.15 | Normals only: near the parent's surface, a child's normals lean towards the parent's smooth normals. |

- `partOverlap` 1 at 4.2 radii pushed 9 parts past 11,000 triangles, so the
  range was compressed to 3.6.
- *Rejected:* changing the triangle budget per control. The budget is the
  user's setting.

**Joint blending: the old "plaster collar" explained, and replaced by a crease fillet.**
- The old fillet (CONTACT_FLARE 0.5, then 0.12) widened the child's mask into
  the parent and added constant bulk there. Where the parent is thinner than
  that rim, as at a front-view head over the torso top or at leg tops along
  the torso edge, the widened rim showed as a shelf or fins.
- At ≤ 11,000 triangles these artifacts "disappeared" in commit 78c5087
  because 7 of 8 anatomy fixtures failed its hard triangle limit and fell back
  to one body: there were no limbs at all. This was verified by building
  78c5087 at 80k, 20k, 11k and 8k. Tessellation density was not the cause.
- Now there is no mask widening at all. The fillet blurs the union of the
  child's surface and the parent's local surface (radius 0.5 × fillet), then
  moves the child towards it. It rises into concave creases, and slopes down
  where the child stands proud next to the contact. It fades out within two
  fillet radii of the animal's silhouette and closes at the rim inside the
  parent.
- Ears keep no fillet: they are separate pointed volumes.
- Default 0 = pressed volumes with a crease.
- Limitation: a front-view head standing in front of a thin torso top meets
  it at an occluding edge, not a crease. Blending changes that join only
  slightly.
- *Rejected:*
  - a one-sided smooth-max bump, which left a lip on the child side;
  - keeping the mask widening, which produced the fins.

**Ink classes.** `eraseBoundaryInk` and `eraseOutlineInk` record what they did per texture pixel (`AnatomyDebug.ink`):
- 1 = construction line, removed;
- 2 = outline, removed, including any mark pixel the outline band recolours;
- 3 = kept detail;
- 4 = ink-coloured near a join, kept (ambiguous).

The cleanup remains colour- and seam-driven: segmentation already uses the
drawn lines (paper holes, dark lines), and its seams seed the removal.
- *Rejected:* a second, separate ink-tracing pass through segmentation. It
  would duplicate the seam logic without new information.

**Stage cache (planner).** reconstruct() keeps the last request's
slider-independent stages, keyed on the request minus `settings.anatomy` (a
JSON key with typed arrays hashed):
- the single-body build;
- segmentation;
- the original and cleaned textures;
- the last volume build, keyed by the four geometry controls.

Ink and shading changes therefore skip the volumes: about 20 ms instead of
about 350 ms on NolanPC. UVs are always chosen on the fully cleaned texture,
so ink removal never moves geometry or UVs. Results are deep copies (the
worker transfers their buffers).
- Cost: a cold build is about 6% slower (6 animals: 2,230 ms against
  2,094 ms, desktop).

**Lab.**
- An Anatomy section in Settings: six 0–100 % sliders with live values,
  one-line tooltips and Reset. It uses the existing 250 ms debounced convert.
- Debug overlays: ink classes (red removed, lighter red outline, green kept,
  yellow ambiguous), volume zones (blue hidden completion, orange buried
  overlap) and missing silhouette (magenta).
- An "Original texture" 3D toggle.
- Triangles, time, body-part count and per-part thickness in Results.
- *Rejected:* converting on every slider input event.

## 2026-12-20 — Resolution-independent ink removal and head attachment

Plan review of "Independent anatomical volumes and resolution-independent ink
removal". Accepted with the changes below. Measured with the new
`npm run ink:probe` (`tools/ink-budget-probe.ts`): each anatomy fixture and
held-out drawing built at several budgets, software-rendered through its UVs
from several angles, with the visible dark-ink share printed and contact
sheets written to `.tmp/ink-probe/`.

**The cause of "ink is removed better at higher triangle counts".**
- The cleaned texture was already computed once per drawing, before any
  triangle-dependent step. Ink removal itself never depended on the budget.
- What did depend on it: the anatomical build failed below about 7–9k
  triangles. Examples: the lined cat failed at 8k, the lined dog at 7k, the
  front cat at 6k. Those builds then fell back to the one-body model, and the
  one-body model has no segmentation, so it keeps every drawn line.
- That failure had two causes:
  - every part's inflate grid was floored at resolution 8 relative to its own
    size, so an ear cost as many triangles as the torso;
  - part outlines are pixel-dense traces, and the inflation only ever adds
    outline points. The outlines alone set a triangle floor that no budget
    could go below.
- Second ink failure found by the probe, independent of the budget: in 7 of
  13 real held-out drawings that build anatomically, whole parts were black.
  These are open outlines. The anatomy analysis closes them (bridging, wider
  gap closing), but conversion does not. The unpainted interior was filled by
  the texture's colour bleed with the nearest colour, which is the ink.
- *Rejected:* raising the default budget, or tuning ink removal per budget.

**Decoupling.**
- Per-part resolution: head, torso and neck take the full resolution. Other
  parts take √(own size / torso size) of it, between ½ and 1. The floor is
  `ANATOMY_MIN_RESOLUTION` = 4 (the inflate method accepts 4; user settings
  are still validated at 8 or more). The maximum is 48. The budget picks the
  highest resolution whose calibrated estimate fits.
  - `ANATOMY_ESTIMATE_SCALE` 0.7: built/estimate measured 0.55 at resolution
    8 to 0.71 at 40.
- Outlines are simplified (Douglas–Peucker) at 0.05 × the part's grid cell
  before inflation: under 2 px on a large torso at the default.
- Result on the lined cat: 3.7k / 9.2k / 17.9k / 36k triangles at budgets of
  5k / 11k / 30k / 80k, all anatomical. Before, these were the one-body build
  / 10k / 14k / 14k. All anatomy fixtures and real drawings build at 3k.
- `anatomy:build-probe` is faster: median 176 ms against 203 ms, max 817
  against 879 (NolanPC, i7-6700K). The score is unchanged at 24/59.
- The cleaned texture and ink classes have their own cache, keyed on the
  request without `limits.maxTriangles` and without the preset name. Changing
  only the triangle count reuses them and rebuilds only geometry.
- Unit tests assert that texture and ink map bytes are identical at 5k, 11k,
  30k and 80k, and that the rendered dark share agrees within 0.4 points.
- Paper for unpainted interiors: inside a part region that is at least 40%
  unpainted (`OUTLINE_ONLY_SHARE`), transparent or keyed source pixels become
  the paper colour. This happens before ink classification, in both the
  original and the cleaned texture: it is the drawing's state, not ink.
  - Coloured regions keep the bled body colour in small unpainted crevices.
    A first version without the 40% rule put a white wedge at the lined cat's
    chin.
- UV rule: only a vertex over its own part's drawn pixels samples the
  drawing where it is. Everything else, the half-pixel traced rim included,
  takes the nearest clean pixel of its own part.
  - The old 1.5 px rim tolerance let a torso vertex beside the head sample
    the head's eye or the drawn join line. The new grid exposed this in the
    unit fixture.

**Drawn seams vs geometric seams.**
- Drawn seams are ink and are removed from the texture.
- Geometric seams are the creases where independent volumes meet. They come
  from geometry and lighting only: nothing dark is ever painted to imitate
  one.

**Head attachment (contract v7, three controls, defaults from the plan).**

| Control | Default | Mechanism |
|---|---|---|
| headBlend | 0.1 | The head's joint (to the torso or neck) uses this in place of jointBlend: the existing crease fillet (inside the head's own outline, no mask widening, so no collar). 0.1 → radius 0.7 × blend radius. |
| headForward | 0.25 | Front views: a rigid depth offset towards the viewer = v × safe range. Safe range = 75th percentile, over the pixels where head and parent outlines overlap, of (parent half-depth + head half-depth) − minimum penetration. At 1 the head still stays pressed in. Side views: 0. |
| headOverlap | 0.5 | Hidden contour completion between head and parent × (0.4 + 1.2 v), so 1× at the default. Also the minimum front-view penetration, (0.15 + 0.35 v) × the thinner half-depth. |

- Side views get no forward offset. There the animal's forward direction
  lies in the drawing plane, and moving the head along it would change the
  drawn silhouette. A depth offset would make a side-view animal lopsided
  seen from the front. The lab hint says so.
  - *Rejected:* a fixed world-axis offset, and an in-plane push.
- A completion cap that exceeds the area limit is now retried flatter
  (tangent × 1, 0.7, 0.5, 0.35) before falling back to buried overlap.
  Buried overlap is the mode that fuses a head into its torso. No current
  fixture hit it, but high head overlap could.
- Connection table, as built:
  - head to torso: pressed, with a crease and a small fillet (headBlend);
  - head to neck: the same, slight;
  - neck to torso: at least a moderate fillet (`NECK_BLEND` 0.3, or
    jointBlend if higher);
  - ears: unchanged (independent, buried roots, no fillet);
  - legs: pressed, with the fillet from jointBlend (default 0);
  - tail: a buried extension, which is the small blended attachment;
  - muzzle: unchanged (a distinct volume).
- `jointBlend` no longer reaches the head. The head controls take precedence
  for the head joint, and global controls apply everywhere else.
- No visible neck is invented. A detected neck is its own volume.

**Debugging.**
- `AnatomyDebug.attachments` per head joint: treatment, pivot, forward offset
  and direction, fillet radius, overlap pixels, minimum penetration.
- Volume zone 4 (the fillet region) is now filled.
- In the lab:
  - a "Head attachment" overlay: teal overlap (each volume's completion
    behind the other), the fillet radius, the pivot, and the offset as text;
  - the Joints view draws the head's displacement arrow from its natural
    attachment to its pivot.
- To tell a texture artifact from a geometry problem: Solid mode or the probe's
  `--shade` render (geometry only), against Texture mode and the Ink overlay.

**Remaining limitations.**
- Legs drawn as single pen lines are ink, so they stay dark (horse 12). The
  probe still reports them.
- Head blending at 100% visibly rounds the join into one smooth form. This is
  the top of a user slider, not a default.
- Ink lines drawn across a body (horse 4) that segmentation does not use as
  part boundaries stay, as before (ambiguous class).

## 2026-12-22 — Monster Mash integration (plan review)

**Request.** A 13-phase plan: semantic creature structure, depth order from
overlap, anatomical attachment, Monster Mash (MM) inflation / stitching /
layered ARAP, hidden anatomy, render-and-compare, lab debugging, benchmarks.

**What MM actually is** (google/monster-mash, Apache-2.0, C++ to WASM via
Emscripten; read at HEAD on 2026-12-22):
- Inflation (`reconstruction.cpp`): per region, solve Δf = −c on a Triangle
  mesh with f = 0 on the outline (cotangent Laplacian, Voronoi mass matrix,
  `igl::min_quad_with_fixed`), then z = √f. One global sparse solve.
- Layers: user-set drawing order, plus optional automatic inference
  (`depthInfAlgs.cpp`, after Palou 2013): T-junctions on the region image,
  in/out boundary angles give a weighted "A in front of B" edge, parallel
  edges merged by the probabilistic OR, a probabilistic Floyd–Warshall
  closure finds cycles, a min-cut removes the weakest edges, topological sort.
- Stitching: a front part's outline is fused onto the surface behind it
  ("armpits" stitching), then the whole mesh is re-solved as one surface.
- Animation: layered ARAP on the stitched mesh from user control points.
- Dependencies: Eigen (MPL2), libigl (MPL2), SDL2, and Shewchuk's Triangle
  via `igl::triangle`, whose licence forbids commercial use without
  permission.

**Accepted (this increment).**
1. **Occlusion and depth order** (`anatomy/depth.ts`, new). Port the MM /
   Palou pipeline to TypeScript on our labels grid: T-junction evidence,
   probabilistic merge, cycle removal, topological order. Combine it with
   view priors (front view: head before torso, tail behind it; side view:
   near legs before torso before far legs). Contour evidence wins only when
   confident. Output `AnatomyDebug.occlusion`, `AnatomyInfo.depthOrder`,
   `AnatomyPart.depthRank` and `side`. Near/far legs come from this evidence
   when it is confident, else from the old drawing order. Depth order is
   kept separate from attachment (overlap does not mean attached).
2. **Anatomical anchors and orientation.** Every part gets an anchor
   (shoulder, hip, rump, neck-base, head-top, face). A tail whose visible
   root is hidden by the torso, or that leaves the side of a front-view
   body, is rooted at the rump. The 2D outline is unchanged. Only depth is
   bent along the tail (a depth-only shear from the anatomical root to the
   visible part), so the drawn silhouette is kept exactly and the tail
   swings from the correct pivot. `AnatomyInfo.orientation` records the
   forward direction and the view yaw.
3. **Poisson inflation as an experimental control** (`poissonInflation`,
   default 0). The same Δf = −c, √f profile, solved per part on its existing
   cropped grid with a matrix-free conjugate gradient. Blended with the
   current local-radius profile, so 0 is byte-identical to today. It becomes
   the default only if the comparison probe shows a clear win.
4. **Render-and-compare as a diagnostic.** Project the built mesh in the
   drawing's view and compare it with the drawn silhouette (IoU and
   missing / extra maps). Report only, with no automatic correction yet.
5. **Lab.** A "Depth order" overlay (part ranks, relations, junctions,
   removed contradictions), anchors with the drawn vs anatomical pivot, a
   silhouette-compare overlay, and a Poisson slider in Anatomy.

**Rejected.**
- **WASM integration of MM.** Triangle's licence; Eigen, libigl and SDL add
  about 1 MB+ of WASM to a Chromebook page; MM's reconstruction is coupled
  to its UI state (RecData, ImgData). We port the algorithms (credited in
  NOTICE.md) rather than the binary.
- **MM boundary stitching for head and body joins.** It fuses the parts into
  one re-solved surface, which is the melted look the plan forbids. Pressed
  independent volumes plus the existing crease fillet stay. Stitching is not
  needed anywhere else either: tails and legs already sink into their parent.
- **Layered ARAP at runtime.** It needs a sparse factorisation plus per-frame
  local/global iterations over the whole mesh, on a 4 GB Chromebook, every
  frame, for every animal on screen. The skeleton skin with collars gives the
  same head turns, tail wags and leg swings at almost no cost. Revisit only
  as an offline quality mode if collars visibly fail.

**Deferred.**
- Manual corrections in the lab (part identity, depth order, attachment) need
  an override contract. Next increment, now that depth order and anchors are
  explicit data.
- Automatic correction from render-and-compare.
- Bird, fish and insect templates (the engine reports them unavailable).
- Chromebook (N100 / 500e Gen 4) measurement: no device here. Figures are
  reported for the machine they were measured on.

**Slice 1 implementation.**

- Region boundaries walk the existing analysis label grid, which already
  assigns enclosed outline ink to its adjacent regions. At a three-arm grid
  junction, sample each arm at distances of 3–12 analysis pixels and weight
  the displacement by squared distance. The straightest pair must span at
  least 150° and lead the next pair by at least 20°. Its common region is the
  occluder. Confidence uses Monster Mash's exponential weighting of the
  angular deviation from 180°, with a 37° scale to allow for grid stair steps.
  Repeated cues within 4 analysis pixels for the
  same directed pair are coalesced. Distinct cues combine by probabilistic OR.
- View priors have confidence 0.35. A side assignment requires relative
  evidence of at least 0.65 with a 0.15 lead over its reverse. A direct pair
  junction can supply that evidence, as can a crossing of the parent's outline
  by one limb paired with the parent's contour cutting off the other. Ambiguous
  pairs keep their original slot order. This lets two legs hanging from the
  same closed body outline both remain on the near side in their respective
  slots, even when the occlusion graph puts their visible outlines behind it.
- Probabilistic Floyd–Warshall closure detects reciprocal reachability. Cut
  the weakest direct edge participating in a cycle, repeat, and sort nearest
  first with part ID as the tie-break. This replaces Monster Mash's max-flow
  min-cut. The order records visibility and the template supplies ancestry.
- Front tails use the torso centre, 55% of the torso half-depth behind its
  midplane. On a side view, the rump sits at the rear outline 37% down the
  torso, with a depth of 20% of the half-depth behind the midplane when the
  torso occludes the tail at confidence 0.65 or above. A drawn join more than
  a quarter of the torso width from this rear position also triggers a rump
  estimate. The Z offset eases out by smoothstep along the existing tail
  centreline. The build accepts the root when the warped tail still presses
  into the parent and supports a mixed collar under the joint displacement
  bound. Otherwise it keeps the visible pivot and records the reason.
- For a front view, tail recovery can use a small non-hanging region protruding
  beyond the torso when the existing template finds no tail. The region's
  centroid must be at least 44% of the torso width off centre, with lateral
  protrusion of at least 4 analysis pixels, 35% of tail width, and 8% of torso
  width. Texture cleanup uses the previous segmentation in that case.

**Slice 2 implementation and default decision.**

- The experimental slider linearly blends the local-radius lens with a
  grid-based Poisson profile on each completed or extended part mask. Matrix-free
  conjugate gradient uses a distance-field warm start, a relative residual
  tolerance of 0.001, and a 256-iteration cap. On a disc the analytic solution
  is `(R² − r²)/4`, so `2√f` matches the lens before applying the existing
  role depth multiplier. Zero, including when the control is absent, skips
  the solve.
- Exposed grid edges have zero Dirichlet values. A remaining cut into an
  adjoining region has zero flux. Completed cap perimeters can round off inside
  the adjoining part. A wholly buried connected component retains its distance
  warm start because it has no fixed boundary. At the iteration cap the
  solver uses its last iterate. Ears keep their depth cap and axial taper. The
  base profile in the fillet zone stays on the lens, with a smooth transition
  outside the zone and the existing lens-based union. Parent depth changes
  can still affect child placement. In particular, sunk ears can move in the
  drawing plane. The experiment keeps separate meshes and the existing collars.
- With debug enabled, the assembled meshes are projected in the drawing frame
  before rest-pose recentering. Triangle coverage at analysis pixel centres
  is compared with all nonzero region labels. The lab shows intersection over
  union and counts within the grid, with missing pixels in red and extra
  pixels in blue. This diagnostic does not apply corrections or measure
  off-axis fidelity.
- `npm run anatomy:compare` produced 24 paired builds from 59 drawings,
  including all 10 anatomy gallery fixtures, the gallery horse and 13
  held-out bodies. Both builds of each successful pair stayed in budget, with
  equal triangle counts, identical texture and ink bytes, and 186/186 closed
  manifold anatomical meshes at each setting. The other 35 drawings did not
  build anatomically at either setting. Mean drawing IoU was 0.9796 → 0.9801
  with a worst change of −0.0054. Lined cat IoU was 0.9850 → 0.9866 and lined
  dog IoU stayed at 0.9997. The report and 24 four-view shaded contact sheets
  are written to `.tmp/anatomy-compare/`.

The table compares lens → Poisson. Role IoU counts completed overlap outside
each role's labels as extra. Rim error is the mean absolute error from the
circular-lens ratio of 0.436 at 10% of the inradius. Half-depth is sampled on
the final cropped mask before placement and contact fillets. Added part time
is the median paired cost of building the isolated volume on Nolan's MacBook.

| Role | IoU | Rim error | Mean half-depth (mm) | Added ms per part | Decision |
|---|---:|---:|---:|---:|---|
| Head | 0.9376 → 0.9376 | 0.058 → 0.017 | 40 → 47 | 2.86 | Keep lens. Better rim score, equal IoU and higher build cost. |
| Torso | 0.9344 → 0.9344 | 0.052 → 0.011 | 40 → 52 | 7.86 | Keep lens. Better rim score, equal IoU, deeper torso and the largest timing penalty. |
| Leg | 0.6357 → 0.6357 | 0.043 → 0.070 | 13 → 27 | 0.45 | Keep lens. Roundness worsened and average depth doubled. |
| Tail | 0.6693 → 0.6693 | 0.085 → 0.062 | 13 → 27 | 0.59 | Keep lens. Better rim score with roughly double the depth and equal IoU. |
| Ear | 0.3953 → 0.4134 | 0.049 → 0.190 | 8 → 8 | 0.29 | Keep lens. Placement improved IoU while the visible rim got fuller. |
| Muzzle | 0.4363 → 0.4363 | 0.069 → 0.039 | 11 → 34 | 0.23 | Keep lens. Better rim score with triple the average depth and equal IoU. |

No neck volumes occurred in the comparison, so the neck also keeps the lens.
The default stays at 0 for all roles. On Nolan's MacBook
(`Nolans-MacBook.local`, Node v26.13.0, CPU reported as Apple A18 Pro), full
Poisson added a median 15.0 ms per warmed debug reconstruction with analysis
and texture cached, with a maximum of 36.8 ms. Summing isolated volume times
per drawing gave a median increase of 14.0 ms and a maximum of 30.2 ms.
Chromebook timings are pending.

## 2026-12-22 — Hand corrections to the anatomical interpretation (contract v9)

**Decision.** The lab can correct a part's identity, its near/far or
left/right side, a depth relation, a part's parent, its anatomical pivot, and
the view. Corrections are saved in `ConversionSettings.anatomyOverrides`.
They are applied to the 2D analysis before building, so the whole
reconstruction regenerates: volumes, completion, depth placement, the rig and
the texture assignment. Polygons are never just moved.

**Why parts are named by a point, not an id or a region index.** Region
numbering and part ids can change when the drawing or the analysis changes
(the slice 1 near/far renaming already does this). A point inside the part
survives both. An override whose point no longer lands in a labelled region is
ignored and reported, never guessed.

**Rejected.** Editing the built mesh (drag a leg in 3D): it would not survive
the next convert, and the semantic model would disagree with the geometry.
Storing region indices: fragile across edits.

**Also.** Fixture `anatomy-front-tail-cat`: a front-view tail drawn out to the
side. It confirmed the rump-rooted tail in renders (clean geometry). It also
showed visible join ink at the tail root (0.29% / 0.69% at yaw 0 / 35, against
0.00% for the front cat): a texture classification bug, fixed with this
increment.

**Implementation notes (v9).**
- Corrections are resolved on the analysis grid (`anatomy/overrides.ts`) after
  template labelling and before region absorption. Re-labelled parts get
  fresh ids (leg front/back from the forward direction). `role: 'none'`
  merges the region into the neighbour with the longest shared edge. A hand
  torso can lift a whole-body fallback to at least the build threshold.
- A hand side is never swapped by contour evidence. A depth correction is an
  `override` relation (confidence 1). It decides near/far for a pair exactly
  as confident contour evidence does, and cycle removal never drops it
  (contradicting corrections are refused when entered, not resolved later).
- A hand pivot is used only when it lies inside the part's or its parent's
  volume. A joint outside the body would swing the part loose. Otherwise
  the drawn pivot is kept and the correction is reported as not applied.
- The stage cache already keys the prepared analysis on the whole request
  except the anatomy sliders, so corrections invalidate analysis, texture
  and build. Absent or empty corrections are byte-identical to none.
- Ink root cause (front-view side tail): texture cleanup re-ran the analysis
  without the front-view tail rule, so the tail was absorbed into the torso
  and its join stroke was classed as a kept mark. Cleanup now uses the same
  layout as the volumes. Visible ink went from 0.29% / 0.69% to 0.00%. No
  other fixture's ink changed (the lined cat's 0.47–0.58% is its stripes,
  identical before).

**Accuracy measurement.** Ground truth describes the correct reading, never
the engine's. The depth score uses the engine's stated relations, followed
transitively. Ranks are not used: unrelated parts are ordered by id, which
would score them by the alphabet. A side-view parent and its own near leg or
ear are not scored, because the body hides the joint while the part as a whole
is on the viewer's side, so neither order is wrong.

## 2026-12-23 — Reference-guided anatomy: a deformable quadruped body plan (contract v10)

**Plan review.** Nolan supplied a 14-phase plan for "reference-guided anatomical reconstruction".
Much of it already existed: segmentation and labelling, depth order from T-junctions, near/far sides,
rump-rooted tails, hidden far legs, independent pressed volumes, head controls, the render-and-compare
silhouette, and hand corrections (v8, v9). Kept and extended rather than duplicated. Decisions per element:

- **Accepted:** a compact parameterised 3D quadruped body plan (`anatomy/reference/`), with
  anatomical directions, anchors, near/far sides, joint limits and cross-sections. Plus views projected
  from the one skeleton, a viewpoint fit with probabilities and ambiguity, pose classification, hidden
  hind legs, three-quarter depth placement, a Reference anatomy lab overlay, and viewpoint and pose
  corrections. Proportions are measured from the drawing and only clamped to wide ranges, never
  normalised.
- **Modified: views are compared by part features, not rendered silhouettes.** The drawing supplies
  every proportion, so a raster comparison against a generic plan would mostly measure proportion
  mismatch. Comparing where the head, eyes, ears, legs and tail root fall in each projection, after
  fitting the drawing's own proportions, discriminates viewpoints directly and costs about 0.1 ms.
- **Modified: render-and-compare stays a check.** The existing drawing-view silhouette comparison is the
  check, and no correction loop is added (the plan warned against expensive loops). The reference never
  moves anything in the drawing plane, so the silhouette cannot get worse because of it. Tests assert
  this for the hidden legs and for the three-quarter dog.
- **Modified: pose is classified and reported, and feeds the fit.** It does not repose the mesh. The
  volumes are inflated from the drawn shapes, so a sitting cat's legs already keep their drawn pose. A
  neutral-pose rig is future work, as the plan allowed.
- **Rejected for now:** other body plans (Stage E says expand only after the quadruped shows
  improvement), a body-plan selector in the lab (one plan, and the project forbids placeholder UI), a
  rear view in the build (reported as an alternative only; no fixture, very rare in children's drawings).
  Also rejected: a Monster Mash dependency (none added; the experimental Poisson control still works
  with this).

**What the build takes from the reference** (`AnatomyControls.referenceGuidance`, default 1):
1. Front views: the hind legs the plan has and the drawing hides are added at the hips, behind the torso
   (copies of the front leg on each side, at the same drawn position and resolution, so the drawing view
   is unchanged). Before this, a front-view quadruped had only the two legs that were drawn.
2. Three-quarter views, only when the fit is confident (probability ≥ 0.5), unambiguous (no other kind
   of view within 0.6×), fits well (residual ≤ 8) and agrees with the layout's facing: the head is
   offset towards (or away from) the viewer, legs are ordered by the plan's root depths, and the rump
   is set back by cos(yaw). All of this stays inside the existing attachment-safe ranges. A leg pair
   with no contour evidence is then ordered by its feet (lower = nearer).
3. Joint limits and the rump constants are read from the plan; `jointFor` and `rumpAnchor` no longer
   keep their own tables.

Side and front views without hidden legs are byte-identical between guidance 0 and 1 (tested).

**Why gate three-quarter so strictly.** Children mostly draw side and front views. A false
three-quarter reading would move a correct side-view head. Measured: all 12 earlier gallery animals fit
their drawn view class. The new `anatomy-three-quarter-dog` fits three-quarter front (59 %, fit error
3.9). No held-out real drawing is turned (a test guards this). The new `anatomy-sitting-cat` fits
poorly (fit error 13.8) and is not turned. That case is why the residual gate exists.

**Foot order only in turned views.** Ordering every unevidenced leg pair by foot height fixed the
three-quarter dog but dropped held-out side accuracy from 2/5 to 0/5: held-out cat 12 draws its far
feet lower. So the cue applies only when a preliminary fit already reads a confident three-quarter
view. Held-out scores are then identical to before on every field.

**Tail root fix (applies at every guidance).** A front-view tail drawn out to the side was rooted at the
rump only at budgets of 11k–14k. At 5k, 8k, 9k, 10k, 20k and 30k it kept the drawn side pivot: the
rump anchor is at the torso's midline, far from the visible join, so the collar check failed except by
tessellation luck. The build now tries roots from the rump anchor towards the visible join (0, 25, 50,
75, 90 %). Each root's depth is clamped inside the torso's local thickness, and a step is skipped if
the torso is too thin there to be "behind". The first root that keeps the collar is used. Measured:
rooted behind the body at every budget from 5k to 30k (test). Rejected: a separate hidden tail segment
from the midline (more geometry for little visible gain), and keeping the drawn pivot (the "tail grows
from the side" fault).

**Also.** `AnatomyDebug.reference` stores coordinates in typed arrays. Plain-number tuples serialised
differently between identical runs (V8 small integer against double), which broke the byte-identity
test for empty corrections.

**Measured** (Nolan's MacBook, Apple A18 Pro, Node v26.13.0): 313 engine tests pass; `npm run e2e`
34/34 and `npm run e2e:visual` 4/4 on hardware ANGLE Metal. Full reconstruction median over 37 drawings
(13 gallery animals, 24 held-out) with a cold analysis each time: 188.7 ms at guidance 0, 188.9 ms at 1.
The fit takes a median 0.11 ms (max 0.15 ms). Triangles stay within the 11,000 default (front cat 9,686
with hidden hind legs). Chromebook (Lenovo 500e Gen 4 / N100) timings are still pending.

**Known limits.** The hidden hind legs sit only slightly behind the front pair: they must stay inside the
torso's thin underside to remain attached. Sitting, lying and jumping fits are poor, so those poses
never turn the animal. The sitting cat's tail merges into its haunch in the segmentation. Rear views
are reported, not built.
