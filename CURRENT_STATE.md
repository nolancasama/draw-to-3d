# Current State

## Status
- Phase 1 (flat extrusion engine + lab): complete.
- Phase 2, category-aware reconstruction: landed 2026-12-09.
- Phase 3, anatomical multipart reconstruction for quadrupeds: landed
  2026-12-19 (DESIGN_DECISIONS 2026-12-19). Not integrated into Magic
  Stationery.

The lab is deployed to GitHub Pages from `main` by
`.github/workflows/deploy-pages.yml` (units, then build, then deploy).
Live: https://nolancasama.github.io/draw-to-3d/

## What exists
- `src/engine/`: pure-TS engine (no DOM, no Three). Contract:
  `src/engine/types.ts`, contract version 3 (additive over v2).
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
  - `build.ts`: per-part closed meshes (inflated torso, head, ears and muzzle;
    tube legs and tail), with child regions grown into the parent so joins hide.
    It also builds the rig (`AnatomyPart`: pivot, attach point, rest rotation,
    length, joint limits), adds hidden far legs for two-legged side views, and
    erases boundary ink from the texture.
  - Below confidence 0.5, or on any failure, the result falls back to the
    organic single body with ANATOMY_FALLBACK and the reason.
  - Bird, fish, serpentine, upright, elephant and insect report
    ANATOMY_NOT_AVAILABLE.
- Lab:
  - display modes Parts, Joints and Exploded;
  - a Debug → "Body parts" overlay on the drawing;
  - an Anatomy row in the Reconstruction panel.
- `src/engine/profile/` and its Godot port: unchanged.
- `src/recognition/`: unchanged (the bundled Quick, Draw! CNN).
- Tools:
  - `npm run anatomy:probe` and `npm run anatomy:build-probe`: tsc to
    CommonJS, run with plain Node, so they also work in sandboxed workers where
    vitest cannot start.
  - `tests/fixtures/quickdraw-animals*.json`: 43 held-out real drawings,
    labelled body / face / fragment.

## Tests (2026-12-19, NolanPC)
- `npm run test:engine`: 229 unit tests pass (from PowerShell). This includes
  anatomy analysis, the build (closed parts, a valid rig, hidden-leg rules,
  fallback, export) and a real-drawing regression with a floor of 13/24 bodies
  and 0/17 faces given legs.
- Browser: `tests/e2e/anatomy.spec.ts` (functional) and
  `tests/visual/anatomy.spec.ts` (evidence). See the session's final report
  for their results.

## Known issues / limits
- Real drawings: 13 of 24 held-out whole animals build anatomically. The rest
  fall back honestly. Causes:
  - outlines still open after bridging;
  - legs drawn merged together;
  - very sketchy horses.
- Speed: anatomy analysis takes ~33 ms median. Animal `reconstruct()` takes
  ~262 ms median and 758 ms at most on an i7-6700K, about 2.5× single-body
  inflation. Not yet measured on an N100.
- Total volume and mass of an anatomical model count the joint overlaps
  (a few percent).
- Hidden far legs are mirror copies of the near legs.
- Front-view quadrupeds get only the legs that were drawn.
- Inherited from Phase 2: lathe ink specks, coarse-polygon facets,
  recognition top-1 accuracy of 78%, and a main bundle of about 620 kB.

## Next steps
1. Measure animal reconstruction on a real N100 Chromebook. If it is slow,
   optimise the per-part distance transforms and the second rasterization for
   bridging.
2. Raise the real-drawing score: legs merged in the drawing, and outlines that
   stay open. Use `npm run anatomy:probe` and raise `BODY_FLOOR` in
   `tests/unit/anatomy-heldout.test.ts` as it improves.
3. Procedural animation (walk, tail wag, head turn) on the rig. Then, once
   quadrupeds hold up, the next family templates (bird, fish).
4. Integrate into Magic Stationery only after the above.

## Codex / delegated work
None in flight.
- The analysis slice was implemented by Codex (chain a213b77d, accepted after
  review). Its correction round (f46d141a) stopped on a Codex usage limit
  (saved record, 2026-12-19).
- Claude finished the analysis tuning, the 3D build and the lab directly, as
  the user instructed ("do yourself if codex runs out").
