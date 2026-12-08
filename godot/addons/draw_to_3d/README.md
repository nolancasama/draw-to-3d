# draw_to_3d — Godot addon (profile solids)

A GDScript port of the draw-to-3d **profile-solid** API
(`src/engine/profile/`), for Godot 4.6 games that need to turn player drawings
into 3D geometry at runtime, including in exported builds. It has no native code
and needs no server. It runs on desktop and in single-threaded Web exports.

The TypeScript engine is the reference implementation. This port is held to it
by `conformance/profile/{cases,expected}.json`. Run `npm run test:godot` from
the module root; it must report 0 failures. Do not change one implementation
without the other. Regenerate the fixtures from TypeScript with
`UPDATE_CONFORMANCE=1 npx vitest run tests/unit/profile.test.ts`, then run
`npm run test:godot`.

## Use

Copy (vendor) this folder to `res://addons/draw_to_3d/` in the game. Don't
edit the copy. Fix things here instead and re-vendor. `VERSION` records the
module commit a copy came from.

```gdscript
var result := DrawTo3DProfile.build({
    "outer": [[-2.0, 0.3], [2.0, 0.3], [2.0, 1.5], [-2.0, 1.5]],   # metres, +Y up
    "holes": [],
    "depth": 1.8,                                                    # along Z, centred on z = 0
    "construction": {"kind": "open", "wall": 0.004},                 # solid | shell | open | panel
    "densityKgPerM3": 2700.0,
    "simplifyTolerance": 0.01,
})
if result.ok:
    var mesh := DrawTo3DGodot.to_array_mesh(result)
    for shape in DrawTo3DGodot.collision_shapes(result):
        ...  # one CollisionShape3D per convex piece
    var mass: float = result.properties.mass
else:
    for d in result.diagnostics: print(d.code, ": ", d.message)
```

The request and result are the same JSON shape as the TypeScript
`ProfileRequest` and `ProfileResult`. See `src/engine/profile/types.ts` for
every field.

## Notes

- Points are `[x, y]` Arrays of 64-bit floats, not `Vector2`. Vector2 is 32-bit
  and would break bit-for-bit agreement with the TypeScript engine.
- The contract's triangles wind counter-clockwise. `to_array_mesh` reverses them
  for Godot's clockwise front faces.
- Godot bodies take principal moments only. `inertia_diagonal` returns the
  tensor's diagonal, which is exact for profiles aligned with their axes.
