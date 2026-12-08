class_name DrawTo3DGodot
extends RefCounted
## Turns a profile result (DrawTo3DProfile.build) into Godot resources.
## The engine contract is CCW-outward; Godot's front faces are clockwise, so
## triangle order is reversed here and nowhere else.

## ArrayMesh with positions, normals and indices. Returns null when result is not ok.
static func to_array_mesh(result: Dictionary, material: Material = null) -> ArrayMesh:
	if not result.get("ok", false):
		return null
	var mesh_data: Dictionary = result.mesh
	var positions := PackedVector3Array()
	var normals := PackedVector3Array()
	var p: Array = mesh_data.positions
	var n: Array = mesh_data.normals
	positions.resize(p.size() / 3)
	normals.resize(p.size() / 3)
	for i in positions.size():
		positions[i] = Vector3(p[3 * i], p[3 * i + 1], p[3 * i + 2])
		normals[i] = Vector3(n[3 * i], n[3 * i + 1], n[3 * i + 2])
	var src: Array = mesh_data.indices
	var indices := PackedInt32Array()
	indices.resize(src.size())
	for t in range(0, src.size(), 3):
		indices[t] = src[t]
		indices[t + 1] = src[t + 2]
		indices[t + 2] = src[t + 1]
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = positions
	arrays[Mesh.ARRAY_NORMAL] = normals
	arrays[Mesh.ARRAY_INDEX] = indices
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	if material != null:
		mesh.surface_set_material(0, material)
	return mesh

## One ConvexPolygonShape3D per convex piece. `margin` is the collision margin
## (keep it below half the thinnest wall).
static func collision_shapes(result: Dictionary, margin: float = 0.002) -> Array[ConvexPolygonShape3D]:
	var shapes: Array[ConvexPolygonShape3D] = []
	if not result.get("ok", false):
		return shapes
	for piece in result.collision:
		var pts := PackedVector3Array()
		var raw: Array = piece.points
		for i in range(0, raw.size(), 3):
			pts.append(Vector3(raw[i], raw[i + 1], raw[i + 2]))
		var shape := ConvexPolygonShape3D.new()
		shape.points = pts
		shape.margin = margin
		shapes.append(shape)
	return shapes

## Diagonal of the inertia tensor (Godot bodies take principal moments in body axes).
static func inertia_diagonal(result: Dictionary) -> Vector3:
	if result.get("properties") == null:
		return Vector3.ZERO
	var t: Array = result.properties.inertiaTensor
	return Vector3(t[0], t[4], t[8])

static func center_of_mass(result: Dictionary) -> Vector3:
	if result.get("properties") == null:
		return Vector3.ZERO
	var c: Array = result.properties.centerOfMass
	return Vector3(c[0], c[1], c[2])
