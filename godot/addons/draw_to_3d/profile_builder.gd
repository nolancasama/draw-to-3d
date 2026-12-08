class_name DrawTo3DProfile
extends RefCounted
## draw-to-3d profile solids for Godot: a port of src/engine/profile/build.ts.
## build(request) takes and returns the same JSON-shaped Dictionaries as the
## TypeScript buildProfileSolid (keys in snake_case are NOT used: the field names
## match the TS contract exactly). Pure, deterministic, never raises.
## Conformance: conformance/profile/*.json, checked by godot/tests/conformance.gd.

const Poly = preload("res://addons/draw_to_3d/profile_polygon.gd")
const PROFILE_FORMAT_VERSION := 1
const CLEAN_EPS := 1e-6
const MIN_AREA := 1e-8

static func _fail(diags: Array, kind: String) -> Dictionary:
	return {"ok": false, "formatVersion": PROFILE_FORMAT_VERSION, "construction": kind, "outer": [], "holes": [],
		"mesh": {"positions": [], "normals": [], "indices": []}, "collision": [], "properties": null, "anchors": {}, "diagnostics": diags}

static func _diag(severity: String, code: String, message: String, suggestion: String = "") -> Dictionary:
	var d := {"severity": severity, "code": code, "message": message}
	if not suggestion.is_empty():
		d["suggestion"] = suggestion
	return d

static func _finite_ring(r: Variant) -> bool:
	if not r is Array:
		return false
	for p in r:
		if not p is Array or p.size() != 2:
			return false
		for v in p:
			if not (v is float or v is int) or not is_finite(float(v)):
				return false
	return true

static func _num(v: Variant, fallback: float) -> float:
	if v is float or v is int:
		return float(v)
	return fallback

static func build(req: Dictionary) -> Dictionary:
	var construction: Dictionary = req.get("construction", {}) if req.get("construction") is Dictionary else {}
	var requested: String = str(construction.get("kind", "solid"))
	var diags: Array = []
	if not requested in ["solid", "shell", "open", "panel"]:
		diags.append(_diag("error", "INVALID_PARAMETERS", "Unknown construction \"%s\"." % requested))
		return _fail(diags, requested)
	var depth := _num(req.get("depth"), NAN)
	var density := _num(req.get("densityKgPerM3"), NAN)
	if not is_finite(depth) or depth <= 0.0:
		diags.append(_diag("error", "INVALID_PARAMETERS", "Depth must be a positive number of metres."))
		return _fail(diags, requested)
	if not is_finite(density) or density <= 0.0:
		diags.append(_diag("error", "INVALID_PARAMETERS", "Density must be positive."))
		return _fail(diags, requested)
	var wall := _num(construction.get("wall"), 0.0)
	if (requested == "shell" or requested == "open") and (not is_finite(wall) or wall <= 0.0):
		diags.append(_diag("error", "INVALID_PARAMETERS", "Shell and open constructions need a positive wall thickness."))
		return _fail(diags, requested)
	var limits: Dictionary = req.get("limits", {}) if req.get("limits") is Dictionary else {}
	var max_points := int(_num(limits.get("maxPoints"), 512.0))
	var max_pieces := int(_num(limits.get("maxPieces"), 256.0))
	var tol := _num(req.get("simplifyTolerance"), 0.0)
	var smooth_cos := cos(_num(req.get("smoothAngleDeg"), 30.0) * PI / 180.0)
	var holes_in: Variant = req.get("holes", [])
	if holes_in == null:
		holes_in = []
	var holes_ok: bool = holes_in is Array
	if holes_ok:
		for h in holes_in:
			if not _finite_ring(h):
				holes_ok = false
	if not _finite_ring(req.get("outer")) or not holes_ok:
		diags.append(_diag("error", "NON_FINITE", "The outline contains a missing or non-finite coordinate."))
		return _fail(diags, requested)

	# Outer ring
	var outer: Array = Poly.clean_ring(req.outer, CLEAN_EPS)
	if outer.size() < 3:
		diags.append(_diag("error", "TOO_FEW_POINTS", "The outline needs at least three distinct points.", "Draw a closed shape."))
		return _fail(diags, requested)
	if tol > 0.0:
		var simplified: Array = Poly.clean_ring(Poly.simplify_ring(outer, tol), CLEAN_EPS)
		if simplified.size() >= 3 and not Poly.self_intersects(simplified):
			outer = simplified
		else:
			diags.append(_diag("info", "SIMPLIFY_SKIPPED", "Simplification was skipped for the outline because it would have made the outline invalid."))
	if Poly.self_intersects(outer):
		diags.append(_diag("error", "SELF_INTERSECTING", "The outline crosses itself.", "Redraw it so the line does not cross over itself."))
		return _fail(diags, requested)
	if absf(Poly.signed_area(outer)) <= MIN_AREA:
		diags.append(_diag("error", "TOO_SMALL", "The outline encloses no area.", "Draw a larger closed shape."))
		return _fail(diags, requested)
	if Poly.signed_area(outer) < 0.0:
		outer.reverse()

	# Holes
	var holes: Array = []
	for h in holes_in.size():
		var ring: Array = Poly.clean_ring(holes_in[h], CLEAN_EPS)
		if tol > 0.0 and ring.size() >= 3:
			var s: Array = Poly.clean_ring(Poly.simplify_ring(ring, tol), CLEAN_EPS)
			if s.size() >= 3 and not Poly.self_intersects(s):
				ring = s
		var reason := ""
		if ring.size() < 3 or absf(Poly.signed_area(ring)) <= MIN_AREA:
			reason = "it encloses no area"
		elif Poly.self_intersects(ring):
			reason = "it crosses itself"
		else:
			var all_inside := true
			for p in ring:
				if not Poly.point_in_ring(p, outer):
					all_inside = false
					break
			if Poly.rings_intersect(ring, outer) or not all_inside:
				reason = "it is not inside the outline"
			else:
				for other in holes:
					if Poly.rings_intersect(ring, other) or Poly.point_in_ring(ring[0], other) or Poly.point_in_ring(other[0], ring):
						reason = "it overlaps another hole"
						break
		if not reason.is_empty():
			diags.append(_diag("warning", "HOLE_DROPPED", "Hole %d was ignored because %s." % [h + 1, reason]))
			continue
		if Poly.signed_area(ring) > 0.0:
			ring.reverse()
		holes.append(ring)
	var point_count := outer.size()
	for h in holes:
		point_count += h.size()
	if point_count > max_points:
		diags.append(_diag("error", "LIMIT_POINTS", "The outline has %d points (limit %d)." % [point_count, max_points], "Simplify the drawing or raise the simplification tolerance."))
		return _fail(diags, requested)

	# Convex decomposition
	var tri: Dictionary = Poly.triangulate(outer, holes)
	if tri.fallback:
		diags.append(_diag("warning", "TRIANGULATION_FALLBACK", "Part of the outline was nearly degenerate; a numerical fallback was used."))
	var kept_holes: Array = []
	for h in holes.size():
		if tri.dropped_holes.has(h):
			diags.append(_diag("warning", "HOLE_DROPPED", "A hole could not be connected to the outline and was ignored."))
		else:
			kept_holes.append(holes[h])
	var convex: Array = []
	for poly_idx in Poly.merge_convex(tri.points, tri.triangles):
		var poly: Array = []
		for i in poly_idx:
			poly.append(tri.points[i])
		convex.append(_dedupe(poly))

	var half := depth / 2.0
	var kind := requested
	var hole_area := 0.0
	for h in kept_holes:
		hole_area += absf(Poly.signed_area(h))
	var profile_area := absf(Poly.signed_area(outer)) - hole_area
	var rim_length := Poly.perimeter(outer)
	for h in kept_holes:
		rim_length += Poly.perimeter(h)
	if (kind == "shell" or kind == "open") and (depth <= 2.0 * wall * 1.05 or profile_area - rim_length * wall <= 0.1 * profile_area):
		diags.append(_diag("warning", "WALL_TOO_THICK", "The wall is too thick for this shape to be hollow, so it was built solid.", "Use a thinner wall, or make the shape larger or wider."))
		kind = "solid"

	# Collision prisms
	var prisms: Array = []
	if kind == "solid" or kind == "panel":
		for poly in convex:
			prisms.append({"poly": poly, "z0": -half, "z1": half, "role": "body"})
	else:
		for poly in convex:
			prisms.append({"poly": poly, "z0": half - wall, "z1": half, "role": "plate"})
			prisms.append({"poly": poly, "z0": -half, "z1": -half + wall, "role": "plate"})
		var open_cos := cos(_num(construction.get("openAngleDeg"), 45.0) * PI / 180.0)
		var opened := 0
		var fallbacks := 0
		var rings: Array = [outer]
		rings.append_array(kept_holes)
		for r in rings.size():
			var ring: Array = rings[r]
			var n := ring.size()
			var normals: Array = []
			for i in n:
				normals.append(_edge_normal(ring[i], ring[(i + 1) % n]))
			var inner: Array = []
			for i in n:
				var a: Array = normals[(i - 1 + n) % n]
				var b: Array = normals[i]
				var sx: float = a[0] + b[0]
				var sy: float = a[1] + b[1]
				var denom: float = 1.0 + a[0] * b[0] + a[1] * b[1]
				var ox: float
				var oy: float
				if denom >= 0.125:
					ox = (wall * sx) / denom
					oy = (wall * sy) / denom
				else:
					var length := Poly.hyp(sx, sy)
					if length > 1e-9:
						ox = (sx / length) * wall * 4.0
						oy = (sy / length) * wall * 4.0
					else:
						ox = b[0] * wall
						oy = b[1] * wall
				inner.append([ring[i][0] - ox, ring[i][1] - oy])
			for i in n:
				var nrm: Array = normals[i]
				if kind == "open" and r == 0 and nrm[1] >= open_cos:
					opened += 1
					continue
				var j := (i + 1) % n
				var quad: Array = [ring[i], ring[j], inner[j], inner[i]]
				if not _is_convex_ccw(quad):
					fallbacks += 1
					quad = [ring[i], ring[j], [ring[j][0] - nrm[0] * wall, ring[j][1] - nrm[1] * wall], [ring[i][0] - nrm[0] * wall, ring[i][1] - nrm[1] * wall]]
				prisms.append({"poly": quad, "z0": -half + wall, "z1": half - wall, "role": "wall"})
		if kind == "open" and opened == 0:
			diags.append(_diag("warning", "NO_OPENING", "No edge of the outline faces upward, so the container has no opening.", "Give the shape a flat or upward-facing top edge."))
		if fallbacks > 0:
			diags.append(_diag("info", "WALL_MITER_FALLBACK", "%d wall segment(s) at sharp corners used square ends instead of mitred joints." % fallbacks))
	if prisms.size() > max_pieces:
		diags.append(_diag("error", "LIMIT_PIECES", "The shape needs %d collision pieces (limit %d)." % [prisms.size(), max_pieces], "Simplify the outline."))
		return _fail(diags, requested)

	# Mass properties
	var minx := INF
	var miny := INF
	var maxx := -INF
	var maxy := -INF
	for p in outer:
		minx = minf(minx, p[0])
		maxx = maxf(maxx, p[0])
		miny = minf(miny, p[1])
		maxy = maxf(maxy, p[1])
	var o_x := (minx + maxx) / 2.0
	var o_y := (miny + maxy) / 2.0
	var V := 0.0
	var Mx := 0.0
	var My := 0.0
	var Mz := 0.0
	var Sxx := 0.0
	var Syy := 0.0
	var Szz := 0.0
	var Sxy := 0.0
	var Sxz := 0.0
	var Syz := 0.0
	var pieces: Array = []
	for pr in prisms:
		var m := _polygon_moments(pr.poly, o_x, o_y)
		var z0: float = pr.z0
		var z1: float = pr.z1
		var H := z1 - z0
		var vol: float = m.area * H
		pieces.append({"points": _prism_points(pr.poly, z0, z1), "volume": vol, "role": pr.role})
		V += vol
		Mx += m.sx * H
		My += m.sy * H
		Mz += m.area * (z1 * z1 - z0 * z0) / 2.0
		Sxx += m.sxx * H
		Syy += m.syy * H
		Szz += m.area * (z1 * z1 * z1 - z0 * z0 * z0) / 3.0
		Sxy += m.sxy * H
		Sxz += m.sx * (z1 * z1 - z0 * z0) / 2.0
		Syz += m.sy * (z1 * z1 - z0 * z0) / 2.0
	if not (V > 0.0):
		diags.append(_diag("error", "TOO_SMALL", "The shape has no material volume."))
		return _fail(diags, requested)
	var cx := Mx / V
	var cy := My / V
	var cz := Mz / V
	var rho := density
	var Cxx := rho * (Sxx - V * cx * cx)
	var Cyy := rho * (Syy - V * cy * cy)
	var Czz := rho * (Szz - V * cz * cz)
	var Cxy := rho * (Sxy - V * cx * cy)
	var Cxz := rho * (Sxz - V * cx * cz)
	var Cyz := rho * (Syz - V * cy * cz)
	var enclosed := profile_area * depth
	var properties := {
		"bounds": {"min": [minx, miny, -half], "max": [maxx, maxy, half]},
		"dimensions": [maxx - minx, maxy - miny, depth],
		"profileArea": profile_area,
		"enclosedVolume": enclosed,
		"materialVolume": V,
		"interiorVolume": maxf(0.0, enclosed - V) if kind == "shell" or kind == "open" else 0.0,
		"mass": rho * V,
		"centerOfMass": [cx + o_x, cy + o_y, cz],
		"inertiaTensor": [Cyy + Czz, -Cxy, -Cxz, -Cxy, Cxx + Czz, -Cyz, -Cxz, -Cyz, Cxx + Cyy],
		"surfaceArea": 2.0 * profile_area + rim_length * depth,
		"frontalArea": (maxy - miny) * depth,
		"topArea": (maxx - minx) * depth,
	}

	# Render mesh
	var mesh := {"positions": [], "normals": [], "indices": []}
	if kind == "solid" or kind == "panel":
		_append_caps(mesh, tri.points, tri.triangles, -half, half)
		var all_rings: Array = [outer]
		all_rings.append_array(kept_holes)
		for ring in all_rings:
			_append_sides(mesh, ring, -half, half, smooth_cos)
	else:
		for pr in prisms:
			var fan: Array = []
			for i in range(1, pr.poly.size() - 1):
				fan.append_array([0, i, i + 1])
			_append_caps(mesh, pr.poly, fan, pr.z0, pr.z1)
			_append_sides(mesh, pr.poly, pr.z0, pr.z1, 2.0)

	var ax := (minx + maxx) / 2.0
	var ay := (miny + maxy) / 2.0
	var anchors := {
		"center": [ax, ay, 0.0], "+x": [maxx, ay, 0.0], "-x": [minx, ay, 0.0],
		"+y": [ax, maxy, 0.0], "-y": [ax, miny, 0.0], "+z": [ax, ay, half], "-z": [ax, ay, -half],
	}
	return {"ok": true, "formatVersion": PROFILE_FORMAT_VERSION, "construction": kind, "outer": outer, "holes": kept_holes,
		"mesh": mesh, "collision": pieces, "properties": properties, "anchors": anchors, "diagnostics": diags}

static func _dedupe(poly: Array) -> Array:
	var out: Array = []
	for p in poly:
		if out.size() > 0:
			var q: Array = out[out.size() - 1]
			if q[0] == p[0] and q[1] == p[1]:
				continue
		out.append(p)
	if out.size() > 1 and out[0][0] == out[out.size() - 1][0] and out[0][1] == out[out.size() - 1][1]:
		out.pop_back()
	return out

static func _edge_normal(a: Array, b: Array) -> Array:
	var dx: float = b[0] - a[0]
	var dy: float = b[1] - a[1]
	var length := Poly.hyp(dx, dy)
	return [dy / length, -dx / length] if length > 0.0 else [0.0, 0.0]

static func _is_convex_ccw(poly: Array) -> bool:
	var n := poly.size()
	for i in n:
		if not (Poly.orient(poly[i], poly[(i + 1) % n], poly[(i + 2) % n]) > 0.0):
			return false
	return true

static func _polygon_moments(poly: Array, ox: float, oy: float) -> Dictionary:
	var area := 0.0
	var sx := 0.0
	var sy := 0.0
	var sxx := 0.0
	var syy := 0.0
	var sxy := 0.0
	var n := poly.size()
	for i in n:
		var x0: float = poly[i][0] - ox
		var y0: float = poly[i][1] - oy
		var x1: float = poly[(i + 1) % n][0] - ox
		var y1: float = poly[(i + 1) % n][1] - oy
		var c := x0 * y1 - x1 * y0
		area += c / 2.0
		sx += ((x0 + x1) * c) / 6.0
		sy += ((y0 + y1) * c) / 6.0
		sxx += ((x0 * x0 + x0 * x1 + x1 * x1) * c) / 12.0
		syy += ((y0 * y0 + y0 * y1 + y1 * y1) * c) / 12.0
		sxy += ((x0 * y1 + 2.0 * x0 * y0 + 2.0 * x1 * y1 + x1 * y0) * c) / 24.0
	return {"area": area, "sx": sx, "sy": sy, "sxx": sxx, "syy": syy, "sxy": sxy}

static func _prism_points(poly: Array, z0: float, z1: float) -> Array:
	var out: Array = []
	for p in poly:
		out.append_array([p[0], p[1], z1])
	for p in poly:
		out.append_array([p[0], p[1], z0])
	return out

static func _append_caps(mesh: Dictionary, points: Array, triangles: Array, z0: float, z1: float) -> void:
	var base: int = mesh.positions.size() / 3
	var ids := {}
	var used: Array = []
	for i in triangles:
		if not ids.has(i):
			ids[i] = used.size()
			used.append(i)
	for i in used:
		mesh.positions.append_array([points[i][0], points[i][1], z1])
		mesh.normals.append_array([0.0, 0.0, 1.0])
	for i in used:
		mesh.positions.append_array([points[i][0], points[i][1], z0])
		mesh.normals.append_array([0.0, 0.0, -1.0])
	var k := used.size()
	for t in range(0, triangles.size(), 3):
		var a: int = ids[triangles[t]]
		var b: int = ids[triangles[t + 1]]
		var c: int = ids[triangles[t + 2]]
		mesh.indices.append_array([base + a, base + b, base + c])
		mesh.indices.append_array([base + k + a, base + k + c, base + k + b])

static func _append_sides(mesh: Dictionary, ring: Array, z0: float, z1: float, smooth_cos: float) -> void:
	var n := ring.size()
	var normals: Array = []
	for i in n:
		normals.append(_edge_normal(ring[i], ring[(i + 1) % n]))
	for i in n:
		var j := (i + 1) % n
		var na := _vertex_normal(normals, i, (i - 1 + n) % n, smooth_cos)
		var nb := _vertex_normal(normals, i, j, smooth_cos)
		var base: int = mesh.positions.size() / 3
		mesh.positions.append_array([ring[i][0], ring[i][1], z1, ring[j][0], ring[j][1], z1, ring[j][0], ring[j][1], z0, ring[i][0], ring[i][1], z0])
		mesh.normals.append_array([na[0], na[1], 0.0, nb[0], nb[1], 0.0, nb[0], nb[1], 0.0, na[0], na[1], 0.0])
		mesh.indices.append_array([base, base + 2, base + 1, base, base + 3, base + 2])

static func _vertex_normal(normals: Array, edge: int, other: int, smooth_cos: float) -> Array:
	var a: Array = normals[edge]
	var b: Array = normals[other]
	if a[0] * b[0] + a[1] * b[1] >= smooth_cos:
		var sx: float = a[0] + b[0]
		var sy: float = a[1] + b[1]
		var length := Poly.hyp(sx, sy)
		if length > 1e-12:
			return [sx / length, sy / length]
	return a
