# Current State

## Status
- Phase 1 (flat extrusion engine + lab): complete.
- Phase 2, category-aware reconstruction: landed 2026-12-09.
- Phase 3, anatomical multipart reconstruction for quadrupeds: landed
  2026-12-19 (DESIGN_DECISIONS 2026-12-19). Rebuilt 2026-12-20 as independent
  part volumes with inferred hidden contours and local joint collars
  (DESIGN_DECISIONS 2026-12-20). Later on 2026-12-20: construction-ink
  cleanup, independent tapered ears, pressed (not filleted) contacts and an
  11,000-triangle default budget (DESIGN_DECISIONS "Construction-ink
  cleanup..."). Then six anatomy controls in the lab: ink removal,
  overlap, joint blending (a crease fillet), ear thickness, hidden completion
  and joint shading. Also ink-class and zone debug views, and a stage cache
  (DESIGN_DECISIONS "Anatomy controls..."). Then (same day) resolution-
  independent ink removal, paper for open-outline interiors, and three head
  attachment controls (contract v7, DESIGN_DECISIONS "Resolution-independent
  ink removal and head attachment"). Not integrated into Magic Stationery.
- Anatomy v8 slice 1 adds occlusion depth order, anatomical anchors, rump
  rooting for tails, and a Depth order lab overlay (DESIGN_DECISIONS 2026-12-22).

The lab is deployed to GitHub Pages from `main` by
`.github/workflows/deploy-pages.yml` (units, then build, then deploy).
Live: https://nolancasama.github.io/draw-to-3d/

Phase 3, first increment (2026-12-19): optional semantic multipart planner for
apple, pear, orange, strawberry, carrot, mushroom and snowman. In Assisted/Auto,
detect supported parts, reconstruct them separately, attach them in 3D and use
a padded texture atlas. Plain `convert`, manual mode and faithful mode remain
unchanged. Ambiguous drawings use the original family chain and report a fallback.
No unknown parts or hidden anatomy are synthesized. The atlas and separate
parts work with the existing format v2. Aggregate volume/mass are unavailable
for overlapping attachments (individual parts still have valid measurements).
See DESIGN_DECISIONS for limitations and the new gallery/unit tests.

Phase 3 verification: 197 engine unit tests passed and production build passed
in the Linux execution environment. Offline mesh previews from two angles were
reviewed for apple (with/without leaf), pear, carrot, mushroom and snowman. The
apple stem is centred and separate; snowball joints can retain some outline
ink. Browser/Chromebook testing is still pending (the Chromium download was
blocked in this execution environment).

## What exists
- `src/engine/`: pure-TS engine (no DOM, no Three). Contract:
  `src/engine/types.ts`, contract version 8 (v8 slice 1: depth order, side,
  anchors and orientation; v7: head controls headBlend /
  headForward / headOverlap and `AnatomyDebug.attachments`; v6:
  `ConversionSettings.anatomy` controls and their debug data; v5: independent
  volumes, debug contours and collars; the four-influence skin remains
  additive). Saved settings without the v7 keys stay valid and take defaults.
  - Raster-first pipeline: mask → repairs → components → contours → simplify →
    earcut → method build.
  - Methods: extrude, bevel, sphere, ellipsoid, lathe (solid or hollow),
    inflate, tube.
  - `reconstruct/`: registry (version 2; anatomy uses `AnatomyFamily` names) →
    families → method chains. When an animal family is implemented, it then
    attempts anatomy.
- `src/engine/anatomy/`, quadrupeds only (dog, cat, horse and the other
  registry quadrupeds):
  - `input.ts`: analysis masks. Includes open-stroke bridging (`bridge.ts`)
    and wider gap closing for open outlines.
  - `analyze.ts`: segmentation and labelling into an `AnatomyLayout`, the seam
    between analysis and building (`layout.ts`). Cues are ink-enclosed regions
    (paper holes; in a coloured drawing, its dark drawn lines), each split
    again at its own constrictions, plus a width-profile neck finder
    (`neck.ts`). Front-view ears may droop beside the head.
  - `analyzeAnatomyDetailed` gives the reason when segmentation gives up.
  - `volumes.ts` + `build.ts`: each labelled part is an independent closed
    inflated mesh with a cropped local thickness field. Head, torso and neck
    cuts receive tangent-following Hermite completion inside the drawn
    silhouette (added-area cap from hiddenCompletion, 35% at the default);
    appendages extend into their parent (reach from partOverlap). Parts meet
    as pressed volumes by default. jointBlend > 0 adds a crease fillet: a
    blurred union with the parent's surface, without widening the outline.
    skin collars carry own/parent weights; the rest follows its own bone.
    Ears are tapered closed volumes; side-view ears stand apart in depth and
    are sunk into the curved head. `depth.ts` infers depth order from contour
    junctions and view priors. Relative evidence can choose the sides of
    paired legs and ears before their rigid depth offsets. Hidden far legs use
    the same part builder. Rump-rooted tails use a Z-only shear along the
    centreline and keep their drawn projection. The collar displacement bound
    is evaluated against the parent solid in `joints.ts` and `anchors.ts`.
    `thickness.ts` retains role proportions and texture cleanup lookups only.
  - Debug anatomy includes completed/extended outlines with inferred-point
    flags and joint blend radii. Rig parts expose blend radii in metres.
  - Texture: join lines are found at texture resolution by colour near the
    seams (`eraseBoundaryInk`) and the outer outline is recoloured
    (`eraseOutlineInk`); both fill from the same part's clean pixels, never
    from marks, so eyes, whiskers, stripes and inner ears stay unsmeared. Each
    part's unseen side takes its own representative colour; hidden front areas
    take the nearest drawn pixel of the same part and colour (no UV sweeps,
    never a neighbour's face).
  - Triangle budget: medium default 11,000. `convert`, anatomy and multipart
    coarsen to fit it (a `triangle-budget` repair is recorded) rather than
    fail. Anatomy: per-part resolution by size (head/torso/neck full, others
    down to half), simplified outlines, resolution 4 to 48. Every fixture
    builds anatomically from 3k triangles; larger budgets give finer parts
    (lined cat: 3.7k/9.2k/17.9k/36k at 5k/11k/30k/80k).
  - Texture cleanup is independent of the budget: the cleaned texture and ink
    classes are cached without the triangle count and are byte-identical at
    every budget. Open-outline parts (40% or more unpainted) get paper inside
    instead of the bled ink colour.
  - Head joint: own fillet (headBlend 10%), front-view forward depth offset
    within a safe range that keeps it pressed in (headForward 25%; none in side
    views), head/parent completion and minimum penetration (headOverlap 50%).
    Neck-to-torso gets at least a moderate fillet (0.3).
  - Below confidence 0.5, or on any failure, the result falls back to the
    organic single body with ANATOMY_FALLBACK and the reason.
  - Bird, fish, serpentine, upright, elephant and insect report
    ANATOMY_NOT_AVAILABLE.
- Lab:
  - display modes:
    - Parts: vertex colours from the skin weights, so collars show as a
      gradient.
    - Volumes: each part see-through, showing its completed hidden shape.
    - Joints: pivots, bones and the blend spheres.
    - Exploded: parts moved rigidly.
  - Pose preview, shown for anatomical results: Rest, Head turn, Tail wag,
    Leg swing, Ear flick and All. It uses CPU skinning within the joint
    limits. The lab returns to Rest before any export, because the viewport
    shares vertex arrays with the result.
  - Debug overlays on the drawing: "Body parts", and "Hidden contours &
    joints" (inferred segments dashed, blend radii in yellow);
  - "Ink" (red removed, green kept, yellow ambiguous), "Volume zones"
    and "Missing silhouette" overlays, and an "Original texture" 3D toggle;
  - an Anatomy section in Settings: nine 0–100 % sliders (the six controls
    plus head joint blending, head forward offset, head-body overlap), Reset,
    and the 250 ms debounced convert. A "Head attachment" overlay (overlap,
    fillet radius, pivot, offset) and a head displacement arrow in Joints. The planner's stage cache makes ink and shading
    changes take about 20 ms;
  - The Depth order overlay shows ranks, evidence, removed relations, and
    drawn and anatomical pivots. The Reconstruction panel includes Orientation
    and Depth order alongside the existing anatomy facts.
- `src/engine/profile/` and its Godot port: unchanged.
- `src/recognition/`: unchanged (the bundled Quick, Draw! CNN).
- Tools:
  - `npm run anatomy:probe` and `npm run anatomy:build-probe`: tsc to
    CommonJS, run with plain Node, so they also work in sandboxed workers where
    vitest cannot start.
  - `tests/fixtures/quickdraw-animals*.json`: 43 held-out real drawings,
    labelled body / face / fragment.

## Tests

`tests/unit/anatomy-depth.test.ts` covers mirrored leg pairs, two near legs
under a closed body oval, contradictions, front and side tail anchors, exact
tail projection, and the rig and debug payloads.

Slice 1 verification on the MacBook passed 277 engine tests, typecheck, and
the production build. The analysis probe reproduced the 13/24 held-out body
score, with zero faces assigned legs. The build probe built 24 of 59 drawings
anatomically and reported zero open parts. A comparison with `cb2728a`
covered 152 gallery and held-out fixtures. All 151 available textures and 24
ink maps matched byte for byte, and successful conversions met their budgets.

### Prior verification (2026-12-20, NolanPC)
- `npm run test:engine`: 270 unit tests pass (from PowerShell). Among them:
  - `anatomy-attachment.test.ts`: texture and ink map identical at 5k, 11k,
    30k and 80k, all anatomical; the rendered dark share agrees within 0.4
    points; open-outline drawings are not dark; the head forward offset stays
    pressed in and depth-only, none in side views; head overlap changes the
    completion; head controls do not reach the torso, legs or tail;
  - `anatomy-controls.test.ts`:
    - every control changes what it should and nothing else;
    - extremes stay closed and within budget;
    - kept marks are never recoloured;
    - the cache never shares buffers between results;
  - lined cat and dog: both ears survive as tapered/flat closed volumes with
    buried roots; construction lines leave the texture while eyes, whiskers,
    stripes, inner ears and a muzzle stay; the 11,000 budget holds;
  - cat and dog, front and side: head and torso are separate closed round
    volumes, both completed behind the overlap; the drawn silhouette is kept;
    no floating parts; the hidden area never takes the face's colour; collars
    stay attached at the joint limits;
  - a real-drawing regression with a floor of 13/24 bodies and 0/17 faces
    given legs.
- Browser: `npm run e2e` passes 32/32 on a GTX 1080 (hardware ANGLE D3D11).
  This includes `tests/e2e/anatomy.spec.ts`, with the pose preview test and
  the head controls / 5k budget test. The visual spec also captures
  `budget-*` (4 budgets × front/left/back/iso, texture and solid) and `head-*`
  (head control extremes, head pose, joints, attachment overlay).
  `tests/visual/anatomy.spec.ts` captures evidence to `test-results/evidence/`:
  angles, Volumes, Exploded, Joints, the hidden-contour overlay and each pose
  (now including `anatomy-lined-cat` and `anatomy-lined-dog`). It was
  reviewed by eye; there is no pixel diff.

## Known issues / limits
- Depth cues need a distinct junction in the segmented drawing. Ambiguous limb
  pairs use the existing positional slot assignment. The overlay shows a
  representative junction for each merged contour relation. Tail pivots stay
  at the drawn join if the proposed rump placement loses the joint collar.
- Poisson inflation and mesh-projection comparison are reserved for later
  increments.
- Real drawings: 13 of 24 held-out whole animals build anatomically. The rest
  fall back honestly. Causes:
  - outlines still open after bridging;
  - legs drawn merged together;
  - very sketchy horses.
- Speed (`anatomy:build-probe`, i7-6700K):
  - median 176 ms over all 59 probe drawings, 817 ms at most (the first item
    includes warm-up). It was 203 ms before outline simplification;
  - drawings that build as animals: median about 370 ms (about 345 ms
    before the ink/ear/budget change), against about 180 ms for the one-body
    build;
  - not yet measured on an N100.
- Heads, ears and limbs meet their parent with a visible crease at the default
  (jointBlend 0). This is intended: they are separate rounded volumes pressed
  together.
- Joint blending changes a front-view head over a thin torso top only
  slightly. That join is an occluding edge, not a crease, so there is nothing
  to fill.
- Joint shading smoothness changes the normals near contacts strongly (up to
  about 100°). Most of those vertices sit at the intersection, so on screen
  it is a subtle shading change.
- A cold build is about 6% slower than before the controls (hashing, copies,
  cached debug data). Slider changes are much faster (cached stages).
- The low quality preset (30,000 triangles) now allows more than medium
  (11,000). Animals at 30k now use it, at about 26k to 29k, instead of
  stopping at about 14k.
- Tube methods built with a segment count that is not a multiple of 4 leave
  open caps. The budget coarsening avoids this; user-set counts do not.
- Ink cleanup is tuned on dark lines (luminance < 85 for segmentation). Lines
  drawn in a light colour on a dark fill are not used to separate parts.
- Legs drawn as single pen lines stay pen-line thin (faithful to the drawing).
  Their texture is the ink itself, so they stay dark (horse 12).
- Head joint blending at 100% rounds the head join into one smooth form (the
  top of the slider). The default (10%) keeps a crease.
- Parts overlap at local joints; aggregate volume/mass/COM/inertia are
  unavailable to avoid double-counting (individual closed parts are measured).
- Hidden far legs are copies of the near legs. GLB export does not carry the
  skin yet (engine data does).
- Front-view quadrupeds get only the legs that were drawn.
- Some real cups are perspective drawings that do not revolve. They fall back to
  inflation, with METHOD_FALLBACK and CAPABILITY_LOST.
- Inherited from Phase 2: lathe ink specks, coarse-polygon facets,
  recognition top-1 accuracy of 78%, and a main bundle of about 620 kB.

## Next steps
1. Measure animal reconstruction on a real N100 Chromebook. If it is slow,
   optimise the per-part fields and `joints.ts` collar queries (both run
   per part / per vertex), and the second rasterization for bridging.
2. Raise the real-drawing score: legs merged in the drawing, and outlines that
   stay open. Use `npm run anatomy:probe` and raise `BODY_FLOOR` in
   `tests/unit/anatomy-heldout.test.ts` as it improves.
3. Game-side procedural animation (walk cycle) from the rig. The lab pose
   preview shows that the rig works. GLB skin export. Optionally thicken single-line legs. Then, once
   quadrupeds hold up, the next family templates (bird, fish).
4. Extend semantic multipart reconstruction (fruit-top, root-top, cap-stalk,
   stacked-round today) to clustered volumes, handles and structural assemblies.
5. Integrate into Magic Stationery only after the above.

## Codex / delegated work
None in flight.
- Independent volumes (2026-12-20): Codex chain 1f3d9fbc built the engine
  slice and stopped PARTIAL on a usage limit (saved record, until 07:26Z
  2026-12-20). Claude reviewed and accepted it, fixed completion, placement,
  outlines and collars, and built the lab slice directly, as the user
  instructed ("do yourself if codex runs out").
- The analysis slice was implemented by Codex (chain a213b77d, accepted after
  review). Its correction round (f46d141a) stopped on a Codex usage limit
  (saved record, 2026-12-19).
- Claude finished the analysis tuning, the 3D build and the lab directly, as
  the user instructed ("do yourself if codex runs out"). The one-body rebuild
  (2026-12-19) was also done by Claude directly at the user's request ("no
  codex, do yourself").
