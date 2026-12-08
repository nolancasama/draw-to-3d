extends RefCounted
## Planar polygon helpers for profile solids: a line-for-line port of
## src/engine/profile/polygon.ts. Points are [x, y] Arrays of 64-bit floats
## (Vector2 is 32-bit, so it is deliberately not used). Keep both files in step.

static func hyp(x: float, y: float) -> float:
	return sqrt(x * x + y * y)

static func orient(a: Array, b: Array, c: Array) -> float:
	return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

static func signed_area(ring: Array) -> float:
	var s := 0.0
	var n := ring.size()
	for i in n:
		var a: Array = ring[i]
		var b: Array = ring[(i + 1) % n]
		s += a[0] * b[1] - b[0] * a[1]
	return s * 0.5

static func perimeter(ring: Array) -> float:
	var s := 0.0
	var n := ring.size()
	for i in n:
		var a: Array = ring[i]
		var b: Array = ring[(i + 1) % n]
		s += hyp(b[0] - a[0], b[1] - a[1])
	return s

static func clean_ring(ring: Array, eps: float) -> Array:
	var out: Array = []
	for p in ring:
		if out.size() > 0:
			var q: Array = out[out.size() - 1]
			if hyp(p[0] - q[0], p[1] - q[1]) <= eps:
				continue
		out.append([float(p[0]), float(p[1])])
	if out.size() > 1:
		var f: Array = out[0]
		var l: Array = out[out.size() - 1]
		if hyp(f[0] - l[0], f[1] - l[1]) <= eps:
			out.pop_back()
	var changed := true
	while changed and out.size() >= 3:
		changed = false
		var i := 0
		while i < out.size() and out.size() >= 3:
			var n := out.size()
			var a: Array = out[(i - 1 + n) % n]
			var b: Array = out[i]
			var c: Array = out[(i + 1) % n]
			var lab := hyp(b[0] - a[0], b[1] - a[1])
			var lbc := hyp(c[0] - b[0], c[1] - b[1])
			var cr: float = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
			if lab <= eps or lbc <= eps or absf(cr) <= 1e-7 * lab * lbc:
				out.remove_at(i)
				changed = true
			else:
				i += 1
	return out

static func _point_segment_distance(p: Array, a: Array, b: Array) -> float:
	var dx: float = b[0] - a[0]
	var dy: float = b[1] - a[1]
	var len2 := dx * dx + dy * dy
	var t := 0.0
	if len2 > 0.0:
		t = maxf(0.0, minf(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2))
	return hyp(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy))

static func simplify_ring(ring: Array, tol: float) -> Array:
	var n := ring.size()
	if n <= 4 or not (tol > 0.0):
		var copy: Array = []
		for p in ring:
			copy.append([p[0], p[1]])
		return copy
	var far := 0
	var best := -1.0
	for i in range(1, n):
		var d := hyp(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1])
		if d > best:
			best = d
			far = i
	var keep: Array = []
	keep.resize(n)
	keep.fill(false)
	keep[0] = true
	keep[far] = true
	var stack: Array = [[0, far], [far, n]]
	while stack.size() > 0:
		var span: Array = stack.pop_back()
		var s: int = span[0]
		var e: int = span[1]
		var a: Array = ring[s % n]
		var b: Array = ring[e % n]
		var idx := -1
		var dmax := -1.0
		for i in range(s + 1, e):
			var d := _point_segment_distance(ring[i % n], a, b)
			if d > dmax:
				dmax = d
				idx = i
		if idx >= 0 and dmax > tol:
			keep[idx % n] = true
			stack.append([s, idx])
			stack.append([idx, e])
	var out: Array = []
	for i in n:
		if keep[i]:
			out.append([ring[i][0], ring[i][1]])
	return out

static func _on_segment(a: Array, b: Array, p: Array) -> bool:
	return minf(a[0], b[0]) <= p[0] and p[0] <= maxf(a[0], b[0]) and minf(a[1], b[1]) <= p[1] and p[1] <= maxf(a[1], b[1])

static func segments_intersect(a: Array, b: Array, c: Array, d: Array) -> bool:
	var d1 := orient(c, d, a)
	var d2 := orient(c, d, b)
	var d3 := orient(a, b, c)
	var d4 := orient(a, b, d)
	if ((d1 > 0.0 and d2 < 0.0) or (d1 < 0.0 and d2 > 0.0)) and ((d3 > 0.0 and d4 < 0.0) or (d3 < 0.0 and d4 > 0.0)):
		return true
	if d1 == 0.0 and _on_segment(c, d, a):
		return true
	if d2 == 0.0 and _on_segment(c, d, b):
		return true
	if d3 == 0.0 and _on_segment(a, b, c):
		return true
	if d4 == 0.0 and _on_segment(a, b, d):
		return true
	return false

static func segments_cross_properly(a: Array, b: Array, c: Array, d: Array) -> bool:
	var d1 := orient(c, d, a)
	var d2 := orient(c, d, b)
	var d3 := orient(a, b, c)
	var d4 := orient(a, b, d)
	return ((d1 > 0.0 and d2 < 0.0) or (d1 < 0.0 and d2 > 0.0)) and ((d3 > 0.0 and d4 < 0.0) or (d3 < 0.0 and d4 > 0.0))

static func self_intersects(ring: Array) -> bool:
	var n := ring.size()
	for i in n:
		var a: Array = ring[i]
		var b: Array = ring[(i + 1) % n]
		for j in range(i + 1, n):
			if j == i + 1 or (i == 0 and j == n - 1):
				continue
			if segments_intersect(a, b, ring[j], ring[(j + 1) % n]):
				return true
	return false

static func rings_intersect(r: Array, s: Array) -> bool:
	for i in r.size():
		var a: Array = r[i]
		var b: Array = r[(i + 1) % r.size()]
		for j in s.size():
			if segments_intersect(a, b, s[j], s[(j + 1) % s.size()]):
				return true
	return false

static func point_in_ring(p: Array, ring: Array) -> bool:
	var inside := false
	var n := ring.size()
	var j := n - 1
	for i in n:
		var a: Array = ring[i]
		var b: Array = ring[j]
		if (a[1] > p[1]) != (b[1] > p[1]):
			var x: float = ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
			if p[0] < x:
				inside = not inside
		j = i
	return inside

static func _in_cone(u: Array, v: Array, w: Array, p: Array) -> bool:
	if orient(u, v, w) > 0.0:
		return orient(u, v, p) > 0.0 and orient(v, w, p) > 0.0
	return not (orient(u, v, p) <= 0.0 and orient(v, w, p) <= 0.0)

## Returns {points, triangles (PackedInt32Array-like Array), dropped_holes, fallback}.
static func triangulate(outer: Array, holes: Array) -> Dictionary:
	var points: Array = []
	for p in outer:
		points.append([p[0], p[1]])
	var poly: Array = []
	for i in outer.size():
		poly.append(i)
	var hole_idx: Array = []
	for h in holes:
		var start := points.size()
		var ids: Array = []
		for i in h.size():
			points.append([h[i][0], h[i][1]])
			ids.append(start + i)
		hole_idx.append(ids)
	var order: Array = []
	var max_x: Array = []
	for i in holes.size():
		order.append(i)
		var m := -INF
		for p in holes[i]:
			if p[0] > m:
				m = p[0]
		max_x.append(m)
	order.sort_custom(func(a: int, b: int) -> bool: return max_x[a] > max_x[b] or (max_x[a] == max_x[b] and a < b))
	var dropped: Array = []
	var bridged: Array = []
	bridged.resize(holes.size())
	bridged.fill(false)
	for hi in order:
		var ids: Array = hole_idx[hi]
		var mi := 0
		for i in range(1, ids.size()):
			if points[ids[i]][0] > points[ids[mi]][0]:
				mi = i
		var M: Array = points[ids[mi]]
		var best_k := -1
		var best_d := INF
		for k in poly.size():
			var P: Array = points[poly[k]]
			var d := hyp(P[0] - M[0], P[1] - M[1])
			if not (d < best_d):
				continue
			var n := poly.size()
			if not _in_cone(points[poly[(k - 1 + n) % n]], P, points[poly[(k + 1) % n]], M):
				continue
			var blocked := false
			for e in n:
				if segments_cross_properly(M, P, points[poly[e]], points[poly[(e + 1) % n]]):
					blocked = true
					break
			if not blocked:
				for h2 in holes.size():
					if bridged[h2]:
						continue
					var r: Array = hole_idx[h2]
					for e in r.size():
						if segments_cross_properly(M, P, points[r[e]], points[r[(e + 1) % r.size()]]):
							blocked = true
							break
					if blocked:
						break
			if not blocked:
				best_d = d
				best_k = k
		if best_k < 0:
			dropped.append(hi)
			continue
		var merged: Array = poly.slice(0, best_k + 1)
		for i in ids.size() + 1:
			merged.append(ids[(mi + i) % ids.size()])
		merged.append(poly[best_k])
		merged.append_array(poly.slice(best_k + 1))
		poly = merged
		bridged[hi] = true
	var triangles: Array = []
	var fallback := false
	var V: Array = poly.duplicate()
	var start_at := 0
	while V.size() > 3:
		var n := V.size()
		var clipped := false
		for s in n:
			var k := (start_at + s) % n
			var ia: int = V[(k - 1 + n) % n]
			var ib: int = V[k]
			var ic: int = V[(k + 1) % n]
			var a: Array = points[ia]
			var b: Array = points[ib]
			var c: Array = points[ic]
			if not (orient(a, b, c) > 0.0):
				continue
			var minx := minf(a[0], minf(b[0], c[0]))
			var maxx := maxf(a[0], maxf(b[0], c[0]))
			var miny := minf(a[1], minf(b[1], c[1]))
			var maxy := maxf(a[1], maxf(b[1], c[1]))
			var ear := true
			for j in n:
				var iv: int = V[j]
				if iv == ia or iv == ib or iv == ic:
					continue
				var p: Array = points[iv]
				if p[0] < minx or p[0] > maxx or p[1] < miny or p[1] > maxy:
					continue
				if (p[0] == a[0] and p[1] == a[1]) or (p[0] == b[0] and p[1] == b[1]) or (p[0] == c[0] and p[1] == c[1]):
					continue
				if orient(a, b, p) >= 0.0 and orient(b, c, p) >= 0.0 and orient(c, a, p) >= 0.0:
					ear = false
					break
			if not ear:
				continue
			triangles.append_array([ia, ib, ic])
			V.remove_at(k)
			start_at = k % V.size()
			clipped = true
			break
		if clipped:
			continue
		fallback = true
		var bk := 0
		var bo := -INF
		for k in n:
			var o := orient(points[V[(k - 1 + n) % n]], points[V[k]], points[V[(k + 1) % n]])
			if o > bo:
				bo = o
				bk = k
		if bo > 0.0:
			triangles.append_array([V[(bk - 1 + n) % n], V[bk], V[(bk + 1) % n]])
		V.remove_at(bk)
		start_at = bk % V.size()
	if V.size() == 3 and orient(points[V[0]], points[V[1]], points[V[2]]) > 0.0:
		triangles.append_array([V[0], V[1], V[2]])
	return {"points": points, "triangles": triangles, "dropped_holes": dropped, "fallback": fallback}

static func _find(parent: Array, x: int) -> int:
	while parent[x] != x:
		x = parent[x]
	return x

## Hertel–Mehlhorn merge; returns CCW convex polygons as point-index Arrays.
static func merge_convex(points: Array, triangles: Array) -> Array:
	var pieces: Array = []
	var parent: Array = []
	var edge_owner := {}
	var diagonals: Array = []
	var tcount := triangles.size() / 3
	for t in tcount:
		var tri: Array = [triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2]]
		pieces.append(tri)
		parent.append(t)
		for e in 3:
			var u: int = tri[e]
			var v: int = tri[(e + 1) % 3]
			var rev_key := "%d,%d" % [v, u]
			if edge_owner.has(rev_key):
				diagonals.append([edge_owner[rev_key], t, u, v])
			else:
				edge_owner["%d,%d" % [u, v]] = t
	for diag in diagonals:
		var pa := _find(parent, diag[0])
		var pb := _find(parent, diag[1])
		if pa == pb:
			continue
		var u: int = diag[2]
		var v: int = diag[3]
		var A: Array = pieces[pa]
		var B: Array = pieces[pb]
		var ia := -1
		for i in A.size():
			if A[i] == v and A[(i + 1) % A.size()] == u:
				ia = i
				break
		var ib := -1
		for i in B.size():
			if B[i] == u and B[(i + 1) % B.size()] == v:
				ib = i
				break
		if ia < 0 or ib < 0:
			continue
		var merged: Array = []
		for i in A.size():
			merged.append(A[(ia + 1 + i) % A.size()])
		for i in range(2, B.size()):
			merged.append(B[(ib + i) % B.size()])
		var m := merged.size()
		var iu := 0
		var iv := A.size() - 1
		var ok_u := orient(points[merged[(iu - 1 + m) % m]], points[merged[iu]], points[merged[(iu + 1) % m]]) >= 0.0
		var ok_v := orient(points[merged[(iv - 1 + m) % m]], points[merged[iv]], points[merged[(iv + 1) % m]]) >= 0.0
		if not ok_u or not ok_v:
			continue
		pieces[pa] = merged
		parent[pb] = pa
	var out: Array = []
	for t in tcount:
		if _find(parent, t) == t:
			out.append(pieces[t])
	return out
