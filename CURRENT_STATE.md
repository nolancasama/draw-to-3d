# Current State

## Status
Phase 1 (flat extrusion engine + lab) is complete. Phase 2, category-aware
reconstruction, landed on 2026-12-09:
- seven methods;
- a category registry and planner;
- optional Quick, Draw! recognition;
- an expanded gallery.

The lab is deployed to GitHub Pages from `main` by
`.github/workflows/deploy-pages.yml` (units, then build, then deploy).
Live: https://nolancasama.github.io/draw-to-3d/

## What exists
- `src/engine/`: pure-TS engine (no DOM, no Three). Contract:
  `src/engine/types.ts`, contract version 2.
  - Raster-first pipeline: mask → repairs → components → contours → simplify →
    earcut → method build.
  - Methods (`methods/`): extrude, bevel, sphere, ellipsoid, lathe (solid or
    hollow container with capacity), inflate, tube (with spine).
  - Results carry `collision` (sphere/capsule/convex hulls/triangle mesh),
    `spines` and `reconstruction`.
  - `reconstruct/`: registry of about 90 categories → 8 families → method
    chains. `reconstruct(req)` picks the method, falls back, and explains why.
  - Mesh validation, mass properties, project/engine-data IO, a gallery of
    about 140 items (including 50 real Quick, Draw! drawings), and the worker
    client (`convert` and `reconstruct`).
- `src/engine/profile/` + `godot/addons/draw_to_3d/`: vector profile solids and
  their GDScript port (21/21 conformance). Unchanged by Phase 2. Consumer:
  Other-Games/drawn-expedition.
- `src/recognition/`: vendored magic-stationery sketch CNN (138 labels), with
  the model at `public/models/sketch-model.bin`. Runs on the main thread in the
  lab and is optional.
- `src/adapters/three/`, `src/lab/`, `src/main.ts`: the lab.
  - "What is it?" panel: Automatic or Manual method, object picker,
    recognition chips, Compare methods, Fine-tune.
  - Viewport shows collision shapes and spines.
- `tools/calibrate-recognition.ts`: recognition calibration on held-out Quick,
  Draw! data. Results are in DESIGN_DECISIONS (2026-12-09).

## Tests (2026-12-09, NolanPC)
- `npm run test:engine`: 184 unit tests pass (run vitest from PowerShell). They
  include model parity with PyTorch, registry labels, the planner, and every
  gallery item through its intended method.
- `npm run e2e`: 25 functional specs pass on a hardware GPU (GTX 1080, ANGLE
  D3D11), including 6 reconstruction specs.
- `tests/visual/reconstruction.spec.ts`: evidence for 20 reconstruction items,
  plus collision, wireframe and compare views. Reviewed by Claude on
  2026-12-09. Fixed after that review:
  - outline ink smearing over curved sides;
  - mug-handle flanges;
  - pole and tip ink dots;
  - a perspective cup reduced to a sliver;
  - gallery data (clipped spiral, faceted egg).
- Node engine time is about 40–160 ms per reconstruction item (i7-6700K).

## Known issues / limits
- Small residual ink specks where a lathe profile turns sharply (vase
  neck/shoulder corner).
- Faint facet bands on gallery items drawn as coarse polygons (bowl).
- Recognition: top-1 accuracy 78% on held-out drawings. Below 0.5 confidence
  the result asks for confirmation.
- Some real cups are perspective drawings that don't revolve. They fall back to
  inflation, with METHOD_FALLBACK and CAPABILITY_LOST.
- Deferred: multipart/anatomy reconstruction, skinning and the full
  Draw-to-Life contract, a Godot port of the new methods, and N100 Chromebook
  measurement.
- Main bundle about 620 kB (Three.js), not code-split.

## Next steps
1. Measure on a real N100 Chromebook (`npm run e2e:perf`, `npm run bench`), then
   optimize the per-pixel stages (see DESIGN_DECISIONS 2026-12-06).
2. Multipart reconstruction (separate parts that keep their own families), then
   anatomy templates driven by the registry's `anatomy` field.
3. Port the volumetric methods to GDScript if a Godot game needs them.
4. Phase 1b: selection and transform tools for vector ops.

## Codex / delegated work
None in flight. Phase 2 was implemented by Claude directly, at the user's
request ("no codex this time").
