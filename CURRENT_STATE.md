# Current State

## Status
- Phase 1 (flat extrusion engine + lab): complete.
- Phase 2, category-aware reconstruction: landed 2026-12-09.
- Phase 3, anatomical multipart reconstruction for quadrupeds: landed
  2026-12-19 (DESIGN_DECISIONS 2026-12-19). Rebuilt 2026-12-20 as independent
  part volumes with inferred hidden contours and local joint collars
  (DESIGN_DECISIONS 2026-12-20). Not integrated into Magic Stationery.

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
  `src/engine/types.ts`, contract version 5 (independent volumes, debug contours
  and collars; the four-influence skin remains additive).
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
    between analysis and building (`layout.ts`). Cues are ink-enclosed regions,
    each split again at its own constrictions, plus a width-profile neck finder
    (`neck.ts`).
  - `analyzeAnatomyDetailed` gives the reason when segmentation gives up.
  - `volumes.ts` + `build.ts`: each labelled part is an independent closed
    inflated mesh with a cropped local thickness field. Head, torso and neck
    cuts receive tangent-following Hermite completion inside the drawn
    silhouette (35% added-area cap); appendages extend into their parent.
    Local flare collars carry own/parent skin weights; the rest follows its
    own bone. Near/far placement uses rigid mesh offsets. Hidden far legs use
    the same part builder. `joints.ts` bounds collar movement at rig limits.
    `thickness.ts` retains role proportions and texture cleanup lookups only.
  - Debug anatomy includes completed/extended outlines with inferred-point
    flags and joint blend radii. Rig parts expose blend radii in metres.
  - Texture: the outer outline and the join lines are recoloured with the
    interior colour (eyes and markings kept); each part's unseen side takes its
    own representative colour. Hidden added areas use that colour on both
    sides, so a torso completed behind a head cannot borrow its face.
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
  - an Anatomy row in the Reconstruction panel.
- `src/engine/profile/` and its Godot port: unchanged.
- `src/recognition/`: unchanged (the bundled Quick, Draw! CNN).
- Tools:
  - `npm run anatomy:probe` and `npm run anatomy:build-probe`: tsc to
    CommonJS, run with plain Node, so they also work in sandboxed workers where
    vitest cannot start.
  - `tests/fixtures/quickdraw-animals*.json`: 43 held-out real drawings,
    labelled body / face / fragment.

## Tests (2026-12-20, NolanPC)
- `npm run test:engine`: 251 unit tests pass (from PowerShell). Among them:
  - cat and dog, front and side: head and torso are separate closed round
    volumes, both completed behind the overlap; the drawn silhouette is kept;
    no floating parts; the hidden area never takes the face's colour; collars
    stay attached at the joint limits;
  - a real-drawing regression with a floor of 13/24 bodies and 0/17 faces
    given legs.
- Browser: `npm run e2e` passes 30/30 on a GTX 1080 (hardware). This
  includes `tests/e2e/anatomy.spec.ts` with the pose preview test.
  `tests/visual/anatomy.spec.ts` captures evidence to `test-results/evidence/`:
  angles, Volumes, Exploded, Joints, the hidden-contour overlay and each pose.
  It was reviewed by eye; there is no pixel diff.

## Known issues / limits
- Real drawings: 13 of 24 held-out whole animals build anatomically. The rest
  fall back honestly. Causes:
  - outlines still open after bridging;
  - legs drawn merged together;
  - very sketchy horses.
- Speed (`anatomy:build-probe`, i7-6700K):
  - median 200 ms over all 57 probe drawings, 902 ms at most (the first item
    includes warm-up);
  - drawings that build as animals: median 361 ms, against about 180 ms for
    the one-body build;
  - not yet measured on an N100.
- A front-view head meets the torso with a visible crease and a faint seam.
  This is intended: they are two volumes. The collar widens only well inside
  the silhouette.
- Legs drawn as single pen lines stay pen-line thin (faithful to the drawing).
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
