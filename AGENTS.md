# draw-to-3d: agent guide

Deterministic procedural 2D-drawing-to-3D conversion engine plus a desktop testing
laboratory. Read `DESIGN_DECISIONS.md` and `docs/ARCHITECTURE.md` before changing code.
`src/engine/types.ts` is the frozen contract: don't change it without recording a
decision.

## Hard rules

- `src/engine/**` imports no DOM, `three` or `rapier` (only `earcut`). The engine
  must run in Node (vitest) and in a Worker.
- `convert()` never throws on any drawing input and never returns a predefined
  model in place of a failed conversion.
- No placeholder UI for unimplemented methods.
- Faithful mode changes geometry only through disclosed `numerical` repairs.
- Edit source with structured edit tools. If a shell edit fails once on
  quoting or escaping, stop using shell edits for that change.

## Targets

Desktop first, but the lab must stay usable at 1366×768. The low-end target is an
Intel N100 Chromebook with 4 GB of RAM. Report performance figures as measured, and
name the machine they were measured on.

## Godot port

`godot/addons/draw_to_3d/` mirrors `src/engine/profile/` line for line. Change both together, then regenerate
fixtures (`UPDATE_CONFORMANCE=1`, from PowerShell: `$env:UPDATE_CONFORMANCE='1'; npx vitest run tests/unit/profile.test.ts`)
and run `npm run test:godot`. Consumers vendor the folder; never fix a vendored copy.

## Testing

- Port 4186 (worktree: 4286).
- Unit tests: `npm test` (vitest, Node). On Windows, run vitest from PowerShell,
  not Git Bash. Sandboxed workers where vitest/esbuild cannot start: use the
  `anatomy:probe` pattern (tsc to CommonJS, `tools/probe-run.cjs`) to run engine
  code under plain Node.
- Typecheck: `npm run typecheck`. Build: `npm run build`.
- Browser: `npm run e2e` (functional), `npm run e2e:visual`, `npm run e2e:perf`.
  Browser scripts take the machine-wide test lock. Use 1 Playwright worker, on
  hardware GPU Chromium. Report the logged WebGL renderer.

### Test map

| Source area | Covering tests |
|---|---|
| `src/engine/raster/` | `tests/unit/raster.test.ts`, gallery tests |
| `src/engine/pipeline/`, `methods/`, `mesh/` | `tests/unit/*.test.ts`, `tests/unit/gallery.test.ts` |
| `src/engine/methods/` (volumetric: sphere, revolve, heightfield, tube, shared) | `tests/unit/methods.test.ts`, gallery tests, then `tests/visual/reconstruction.spec.ts` (judge the renders: outline ink, flanges, poles) |
| `src/engine/reconstruct/` | `tests/unit/methods.test.ts` (planner), `tests/unit/recognition.test.ts` (registry labels), `tests/unit/anatomy-build.test.ts`, `tests/e2e/reconstruction.spec.ts` |
| `src/engine/anatomy/` (2D analysis) | `npm run anatomy:probe` (no esbuild: works in sandboxed workers; prints the real-drawing score), `tests/unit/anatomy.test.ts`, `tests/unit/anatomy-heldout.test.ts` |
| `src/engine/anatomy/reference/` (body plans, views, fit, pose) | `tests/unit/anatomy-reference.test.ts`, `npm run anatomy:accuracy` (gallery floors in `anatomy-accuracy.test.ts`), then `tests/visual/anatomy.spec.ts` (`*-reference.png`: the fitted plan on the drawing) |
| `src/engine/anatomy/build.ts`, `volumes.ts`, `joints.ts`, `thickness.ts` | `npm run anatomy:build-probe`, `tests/unit/anatomy-build.test.ts` (independent solids, hidden contours/colour, collars at joint limits), `tests/unit/anatomy-attachment.test.ts` (budget-independent texture, head controls), `npm run ink:probe` (visible ink per budget; `--shade` for geometry only, `--anatomy=k:v`, `--budgets=`, `--yaws=`; sheets in `.tmp/ink-probe/`), `tests/e2e/anatomy.spec.ts`, then `tests/visual/anatomy.spec.ts` (judge the renders from every angle: joins, floating legs, pinches; `budget-*` and `head-*` evidence) |
| `src/recognition/`, `public/models/` | `tests/unit/recognition.test.ts` (PyTorch parity), `tests/e2e/reconstruction.spec.ts` |
| `src/engine/io/` | `tests/unit/io.test.ts` |
| `src/engine/worker/` | `tests/e2e/conversion.spec.ts` |
| `src/adapters/three/` | `tests/e2e/viewport.spec.ts`, `tests/visual/` |
| `src/lab/` | `tests/e2e/*.spec.ts` |
| `.github/workflows/deploy-pages.yml`, `vite.config.ts` `base` | push to `main`, then check the Pages run and the live lab |
| `src/engine/profile/` | `tests/unit/profile.test.ts`, then `npm run test:godot` |
| `godot/addons/draw_to_3d/` | `npm run test:godot` (conformance against the TS fixtures) |

Shared (run all of Tier 1 plus all unit tests): `src/engine/types.ts`, `settings.ts`,
`pipeline/`, the build config.
