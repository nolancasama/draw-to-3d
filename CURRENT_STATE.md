# Current State

## Status
Phase 1 is complete: the core conversion engine (flat extrusion) and the testing
laboratory. Phase 2 (bevel, inflation, rotation) has not started.

## What exists
- `src/engine/`: pure-TS engine with no DOM or Three.js. It contains the
  deterministic rasterizer for the op-list documents and the raster-first pipeline:
  mask → repairs → 8-connected components → marching squares → smoothing,
  simplification with fallback → earcut → extrude. It also covers mesh validation
  (closed, manifold, winding, orientation, degenerate, NaN), mass properties
  (volume, mass, centre of mass, inertia, all `Measured<T>`), project and
  engine-data IO, the debug gallery (23 drawings) and the worker
  `ConversionClient` (latest call wins, timeout, terminate). The contract is
  `src/engine/types.ts`.
- `src/adapters/three/`: builds a `THREE.Group` from the result, handles disposal
  and exports GLB.
- `src/lab/` + `src/main.ts`: three-panel lab.
  - Drawing tools: brush, eraser, line, rect, ellipse, polygon, fill, colour,
    width, grid, snap, mirror, layers, undo/redo, PNG/JPEG import.
  - Viewport: perspective/orthographic, 6 views, texture/solid/wire/collision
    modes, COM marker, normals, bounds, light.
  - Settings tab, with only the relevant settings shown.
  - Results tab: diagnostics, properties, repairs.
  - Debug tab: gallery runner, 2D stage overlays, stage timings, stats.
  - New, Open, Save project; Export GLB; Export engine data.

## Tests (2026-12-06, NolanPC)
- `npm test`: 72 unit tests pass (Node, run from PowerShell).
- `npm run e2e`: 19 functional specs pass on a hardware GPU (GTX 1080, ANGLE
  D3D11), including all 8 Phase 1 demonstrations.
- `npm run e2e:visual`: writes evidence to `test-results/evidence/`. Reviewed by
  Claude on 2026-12-06.
- `npm run e2e:perf`: viewport 120 FPS. Worker round trip, from request to the
  model on screen, is 65–127 ms per gallery item. These are desktop figures, not
  Chromebook figures.
- `npm run bench`: per-stage Node timings at low, medium and high quality. Medium
  takes 34–90 ms of engine time per 600 px drawing on an i7-6700K.

## Known issues / limits
- No Chromebook (N100) measurement yet. Expect roughly 2× the desktop time. The
  simple-shape target (<100 ms) is not met for a full round trip even on desktop.
  Cost is dominated by per-pixel stages (rasterize, repairs, components, texture),
  not geometry.
- Imported images keep their own anti-aliased fringe on the front edge. This is a
  faint light outline, faithful to the image.
- Phase 1 collision geometry is the visual triangle mesh, with a convexity flag.
- The selection/move/resize/rotate tools and assisted symmetry correction are
  deferred (see DESIGN_DECISIONS).
- The main bundle is 620 kB (Three.js); it is not code-split.

## Next steps
1. Measure on a real N100 Chromebook (`npm run e2e:perf` + `npm run bench`).
   Then optimize:
   - send the cached raster instead of the document;
   - skip debug stages unless the Debug tab is open;
   - downscale the texture at low quality;
   - fuse the per-pixel passes.
2. Phase 1b: selection and transform tools for vector ops.
3. Phase 2: beveled extrusion, then genuine inflation (distance-field height plus
   a constrained interior triangulation), then rotational modelling. Each is a new
   `methods/*` module plus a `MethodSettings` member.

## Profile solids + Godot port (2026-12-08)
- `src/engine/profile/` `buildProfileSolid`: a vector outline becomes a
  mesh, convex collision pieces and mass properties. Constructions: solid,
  shell, open, panel.
- `godot/addons/draw_to_3d/` is the GDScript port. It matches the TS output
  on 21/21 conformance cases (`npm run test:godot`).
- Consumer: Other-Games/drawn-expedition (vendored by its
  `tools/sync-draw-to-3d.js`).
- Next: multi-view reconstruction (side ∩ top extrusion, convex piece by
  piece); bevel for profiles.

## Codex / delegated work
None in flight. Phase 1 was implemented by Claude directly: Codex was in a
usage-limit window and the other workers were quarantined.
