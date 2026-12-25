"""Transforms and surfaces: ray hits and projected outlines in view space."""

import math

from camera import BOX_FACES, clip_polygon, cross, dot, lerp, sub

IDENTITY = ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0), (0.0, 0.0, 0.0))


def apply_linear(matrix, v):
    """The matrix's 3 x 3 part times v. A matrix is (columns x, y, z, origin)."""
    x, y, z, _ = matrix
    return tuple(x[i] * v[0] + y[i] * v[1] + z[i] * v[2] for i in range(3))


def apply_point(matrix, p):
    moved = apply_linear(matrix, p)
    origin = matrix[3]
    return (moved[0] + origin[0], moved[1] + origin[1], moved[2] + origin[2])


def compose(outer, inner):
    """outer * inner."""
    return tuple(apply_linear(outer, c) for c in inner[:3]) + (apply_point(outer, inner[3]),)


def transform_matrix(transform):
    """T * Rx * Ry * Rz * S, Euler angles in degrees."""
    (cx, sx), (cy, sy), (cz, sz) = (
        (math.cos(a), math.sin(a)) for a in map(math.radians, transform["rotation"])
    )
    a, b, c = transform["scale"]
    return (
        (cy * cz * a, (cx * sz + sx * sy * cz) * a, (sx * sz - cx * sy * cz) * a),
        (-cy * sz * b, (cx * cz - sx * sy * sz) * b, (sx * cz + cx * sy * sz) * b),
        (sy * c, -sx * cy * c, cx * cy * c),
        tuple(map(float, transform["position"])),
    )


def local_shape(geometry):
    """(vertices, faces) of a geometry in its local space."""
    kind = geometry["type"]
    if kind == "box":
        hx, hy, hz = (s / 2 for s in geometry["size"])
        vertices = [
            (hx if i & 1 else -hx, hy if i & 2 else -hy, hz if i & 4 else -hz)
            for i in range(8)
        ]
        return vertices, BOX_FACES
    if kind == "plane":
        hx, hy = (s / 2 for s in geometry["size"])
        return [(-hx, -hy, 0.0), (hx, -hy, 0.0), (hx, hy, 0.0), (-hx, hy, 0.0)], ((0, 1, 2, 3),)
    if kind == "mesh":
        vertices = [(float(x), float(y), float(z)) for x, y, z in geometry["vertices"]]
        faces = [(a, b, c) for a, b, c in geometry["indices"]]
        if any(not 0 <= i < len(vertices) for face in faces for i in face):
            raise ValueError("mesh index out of range")
        return vertices, faces
    raise ValueError(f"unknown geometry type {kind!r}")


def world_box(vertices, matrix):
    """(low, high) of the axis-aligned box of the transformed local box."""
    lows = [min(v[i] for v in vertices) for i in range(3)]
    highs = [max(v[i] for v in vertices) for i in range(3)]
    centre = apply_point(matrix, [(a + b) / 2 for a, b in zip(lows, highs)])
    half = [(b - a) / 2 for a, b in zip(lows, highs)]
    reach = [sum(abs(matrix[k][i]) * half[k] for k in range(3)) for i in range(3)]
    return (
        tuple(c - r for c, r in zip(centre, reach)),
        tuple(c + r for c, r in zip(centre, reach)),
    )


class Segment:
    """One projected outline edge, with the depths at its ends."""

    __slots__ = ("x", "y", "ux", "uy", "length", "z0", "z1")

    def __init__(self, camera, a, b):
        self.x, self.y = camera.project(a)
        bx, by = camera.project(b)
        self.length = math.hypot(bx - self.x, by - self.y)
        inverse = 1 / self.length if self.length else 0.0
        self.ux, self.uy = (bx - self.x) * inverse, (by - self.y) * inverse
        self.z0, self.z1 = a[2], b[2]

    def depth(self, along, perspective):
        """Depth of the edge at a distance along its projection."""
        u = along / self.length if self.length else 0.0
        if perspective:
            return 1 / ((1 - u) / self.z0 + u / self.z1)
        return self.z0 + (self.z1 - self.z0) * u


class Surface:
    """One placed geometry, prepared for rays from one camera."""

    def __init__(self, camera, geometry, matrix):
        self.camera = camera
        local, self.faces = local_shape(geometry)
        self.convex = geometry["type"] != "mesh"
        self.box = world_box(local, matrix) if local else None
        view = tuple(camera.direction(c) for c in matrix[:3]) + (camera.view(matrix[3]),)
        self.vertices = [apply_point(view, v) for v in local]
        self.z_min = min((v[2] for v in self.vertices), default=math.inf)
        self.z_max = max((v[2] for v in self.vertices), default=-math.inf)
        self.extent = self._screen_extent()

        self.slabs = self._slabs(geometry, view) if self.convex else None
        self.triangles = [] if self.slabs else self._triangles()
        self.outline = self._outline() if self.extent else []

    def _screen_extent(self):
        """Projected (x0, y0, x1, y1), or None when nothing is before the eye."""
        start = self.camera.outline_start
        if self.z_min >= start:
            points = self.vertices
        else:
            points = [
                p
                for face in self.faces
                for p in clip_polygon([self.vertices[i] for i in face], lambda v: v[2] - start)
            ]
        if not points:
            return None
        projected = [self.camera.project(p) for p in points]
        xs, ys = zip(*projected)
        return (min(xs), min(ys), max(xs), max(ys))

    def _slabs(self, geometry, view):
        """Per local axis, (a, b, c, d) such that the local coordinate of the
        ray point at depth t is, scaled so that the solid spans [-1, 1]:
            perspective:  d + t * (a * rx + b * ry + c)
            orthographic: d + a * rx + b * ry + t * c
        A plane's third axis is its normal. None when the transform is flat.
        """
        size = geometry["size"]
        axes = [tuple(c * s / 2 for c in column) for column, s in zip(view, size)]
        if len(axes) == 2:
            axes.append(cross(axes[0], axes[1]))
        x, y, z = axes
        volume = dot(x, cross(y, z))
        lengths = math.sqrt(dot(x, x) * dot(y, y) * dot(z, z))
        if abs(volume) <= 1e-12 * lengths:
            return None
        rows = [
            tuple(c / volume for c in pair) for pair in (cross(y, z), cross(z, x), cross(x, y))
        ]
        return tuple((*row, -dot(row, view[3])) for row in rows)

    def _triangles(self):
        """Per triangle: three edge functions over (rx, ry), then its plane."""
        prepared = []
        for face in self.faces:
            for k in range(1, len(face) - 1):
                corners = [self.vertices[face[i]] for i in (0, k, k + 1)]
                a, b, c = corners
                normal = cross(sub(b, a), sub(c, a))
                edges = [self._edge_function(p, q) for p, q in ((b, c), (c, a), (a, b))]
                prepared.append((*edges, normal, dot(normal, a)))
        return prepared

    def _edge_function(self, p, q):
        if self.camera.perspective:
            return cross(p, q)
        return (p[1] - q[1], q[0] - p[0], p[0] * q[1] - p[1] * q[0])

    def _outline(self):
        """Edges where the surface ends or folds over, as seen by the rays.

        For a convex solid or a flat polygon that is the outline exactly; for a
        mesh it is a superset, narrowed by `_borders_open_canvas`.
        """
        others = {}
        for face in self.faces:
            points = [self.vertices[i] for i in face]
            for k, a in enumerate(points):
                b = points[(k + 1) % len(points)]
                opposite = points[(k + 2) % len(points)]
                others.setdefault((a, b) if a < b else (b, a), []).append(opposite)

        start = self.camera.outline_start
        segments = []
        for (a, b), opposite in others.items():
            if len(opposite) == 2:
                first, second = (self.camera.edge_side(a, b, c) for c in opposite)
                if first * second < 0:
                    continue
            if a[2] < start and b[2] < start:
                continue
            if a[2] < start:
                a = (*lerp(a, b, (start - a[2]) / (b[2] - a[2]))[:2], start)
            elif b[2] < start:
                b = (*lerp(b, a, (start - b[2]) / (a[2] - b[2]))[:2], start)
            segments.append(Segment(self.camera, a, b))
        return segments

    def within(self, px, py, margin):
        """Whether a canvas point is in the screen extent, widened by margin."""
        if self.extent is None:
            return False
        x0, y0, x1, y1 = self.extent
        return x0 - margin <= px <= x1 + margin and y0 - margin <= py <= y1 + margin

    def overlaps(self, rect, margin):
        """Whether the screen extent, widened by margin, meets a rect."""
        if self.extent is None:
            return False
        x0, y0, x1, y1 = self.extent
        return (
            x0 - margin <= rect[2] and rect[0] <= x1 + margin
            and y0 - margin <= rect[3] and rect[1] <= y1 + margin
        )

    def hit(self, rx, ry, low, high):
        """Depth of the first crossing with low <= depth <= high, or None."""
        depth = self._solid_hit(rx, ry, low) if self.slabs else self._mesh_hit(rx, ry, low)
        return depth if depth is not None and depth <= high else None

    def _solid_hit(self, rx, ry, low):
        enter, leave = -math.inf, math.inf
        perspective = self.camera.perspective
        flat = len(self.faces) == 1
        for axis, (a, b, c, d) in enumerate(self.slabs):
            if perspective:
                start, slope = d, a * rx + b * ry + c
            else:
                start, slope = d + a * rx + b * ry, c
            reach = 0.0 if flat and axis == 2 else 1.0
            if slope == 0:
                if abs(start) > reach:
                    return None
                continue
            t0, t1 = (-reach - start) / slope, (reach - start) / slope
            if t0 > t1:
                t0, t1 = t1, t0
            if t0 > enter:
                enter = t0
            if t1 < leave:
                leave = t1
            if enter > leave:
                return None
        if enter >= low:
            return enter
        return leave if leave >= low else None

    def _mesh_hit(self, rx, ry, low):
        best = None
        perspective = self.camera.perspective
        for e0, e1, e2, normal, offset in self.triangles:
            s0 = e0[0] * rx + e0[1] * ry + e0[2]
            s1 = e1[0] * rx + e1[1] * ry + e1[2]
            if s0 * s1 < 0:
                continue
            s2 = e2[0] * rx + e2[1] * ry + e2[2]
            if s0 * s2 < 0 or s1 * s2 < 0:
                continue
            across = normal[0] * rx + normal[1] * ry
            if perspective:
                rate, height = across + normal[2], offset
            else:
                rate, height = normal[2], offset - across
            if rate == 0:
                continue
            depth = height / rate
            if depth >= low and (best is None or depth < best):
                best = depth
        return best

    def outline_depths(self, px, py, margin):
        """Depths of the outline edges within margin of a canvas point."""
        depths = []
        for s in self.outline:
            dx, dy = px - s.x, py - s.y
            if abs(dx * s.uy - dy * s.ux) > margin:
                continue
            along = min(max(dx * s.ux + dy * s.uy, 0.0), s.length)
            if math.hypot(dx - along * s.ux, dy - along * s.uy) > margin:
                continue
            if self.convex or self._borders_open_canvas(s, px, py, margin):
                depths.append(s.depth(along, self.camera.perspective))
        return depths

    def _borders_open_canvas(self, s, px, py, margin):
        """Whether the piece of an edge within margin of a point has a side the
        surface leaves uncovered, so that it is outline and not an inner fold."""
        dx, dy = px - s.x, py - s.y
        foot, away = dx * s.ux + dy * s.uy, dx * s.uy - dy * s.ux
        reach = math.sqrt(max(margin * margin - away * away, 0.0))
        first, last = max(foot - reach, 0.0), min(foot + reach, s.length)
        step = min(margin * 0.1, 1e-3)
        for k in range(5):
            along = first + (last - first) * (k + 0.5) / 5
            x, y = s.x + along * s.ux, s.y + along * s.uy
            for side in (step, -step):
                ray = self.camera.ray(x + side * s.uy, y - side * s.ux)
                if self.hit(*ray, self.camera.outline_start, math.inf) is None:
                    return True
        return False
