extends SceneTree
## Runs every conformance case through the GDScript port and compares it with the
## TypeScript reference results. Invoke: npm run test:godot (headless).

const Profile = preload("res://addons/draw_to_3d/profile_builder.gd")
const Adapter = preload("res://addons/draw_to_3d/godot_adapter.gd")
const TOL := 1e-9

var failures := 0

func _initialize() -> void:
	var dir := ProjectSettings.globalize_path("res://").path_join("../conformance/profile")
	var cases: Variant = JSON.parse_string(FileAccess.get_file_as_string(dir.path_join("cases.json")))
	var expected: Variant = JSON.parse_string(FileAccess.get_file_as_string(dir.path_join("expected.json")))
	if not cases is Dictionary or not expected is Dictionary:
		print("FAIL cannot read conformance files in ", dir)
		quit(1)
		return
	var total_ms := 0.0
	for item in cases.cases:
		var t0 := Time.get_ticks_usec()
		var result := Profile.build(item.request)
		total_ms += (Time.get_ticks_usec() - t0) / 1000.0
		_compare(item.id, _summary(result), expected.results[item.id])
		if result.ok:
			var mesh := Adapter.to_array_mesh(result)
			var shapes := Adapter.collision_shapes(result)
			if mesh == null or mesh.get_surface_count() != 1 or shapes.size() != result.collision.size():
				_fail(item.id, "Godot adapter did not build a mesh and one shape per piece")
	print("%d cases, %d failures, %.1f ms total build time" % [cases.cases.size(), failures, total_ms])
	quit(0 if failures == 0 else 1)

func _fail(id: String, why: String) -> void:
	failures += 1
	print("FAIL %s: %s" % [id, why])

func _summary(r: Dictionary) -> Dictionary:
	var codes: Array = []
	for d in r.diagnostics:
		codes.append(d.code)
	var walls := 0
	for c in r.collision:
		if c.role == "wall":
			walls += 1
	var p: Variant = r.properties
	var props: Variant = null
	if p != null:
		props = {"profileArea": p.profileArea, "materialVolume": p.materialVolume, "interiorVolume": p.interiorVolume,
			"mass": p.mass, "centerOfMass": p.centerOfMass, "inertiaTensor": p.inertiaTensor,
			"surfaceArea": p.surfaceArea, "frontalArea": p.frontalArea}
	return {"ok": r.ok, "construction": r.construction, "codes": codes, "outerPoints": r.outer.size(), "holes": r.holes.size(),
		"pieces": r.collision.size(), "walls": walls, "vertices": r.mesh.positions.size() / 3, "triangles": r.mesh.indices.size() / 3, "properties": props}

func _compare(id: String, got: Variant, want: Variant, path: String = "") -> void:
	if want is Dictionary:
		if not got is Dictionary:
			_fail(id, "%s: expected object, got %s" % [path, str(got)])
			return
		for key in want:
			_compare(id, got.get(key), want[key], path + "." + str(key))
	elif want is Array:
		if not got is Array or got.size() != want.size():
			_fail(id, "%s: expected %s, got %s" % [path, str(want), str(got)])
			return
		for i in want.size():
			_compare(id, got[i], want[i], "%s[%d]" % [path, i])
	elif want is float or want is int:
		if not (got is float or got is int):
			_fail(id, "%s: expected number %s, got %s" % [path, str(want), str(got)])
		elif absf(float(got) - float(want)) > TOL * maxf(1.0, absf(float(want))):
			_fail(id, "%s: expected %s, got %s" % [path, String.num(float(want), 12), String.num(float(got), 12)])
	elif want == null:
		if got != null:
			_fail(id, "%s: expected null, got %s" % [path, str(got)])
	elif str(got) != str(want):
		_fail(id, "%s: expected %s, got %s" % [path, str(want), str(got)])
