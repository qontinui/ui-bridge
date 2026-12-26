"""Camera: world space to view space, view space to canvas px, frustum test.

View space is (right, up, forward), so its third coordinate is the depth. A
canvas point maps to a pair (rx, ry); the ray through it is
    perspective:  t * (rx, ry, 1)
    orthographic: (rx, ry, t)
and in both cases t is the view depth of the point reached.
"""

import math

# Corner i of a box takes the high side of axis a when bit a of i is set.
BOX_FACES = (
    (0, 2, 6, 4), (1, 3, 7, 5),
    (0, 1, 5, 4), (2, 3, 7, 6),
    (0, 1, 3, 2), (4, 5, 7, 6),
)


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def cross(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def lerp(a, b, u):
    return tuple(p + (q - p) * u for p, q in zip(a, b))


def unit(v):
    length = math.sqrt(dot(v, v))
    if length == 0:
        raise ValueError("camera position and target coincide")
    return (v[0] / length, v[1] / length, v[2] / length)


def clip_polygon(polygon, distance):
    """The part of a polygon where the linear function `distance` is >= 0."""
    kept = []
    previous = polygon[-1]
    before = distance(previous)
    for point in polygon:
        here = distance(point)
        if (before < 0) != (here < 0):
            kept.append(lerp(previous, point, before / (before - here)))
        if here >= 0:
            kept.append(point)
        previous, before = point, here
    return kept


class Camera:
    """A camera together with the canvas it draws to."""

    def __init__(self, camera, canvas):
        self.width, self.height = float(canvas["width"]), float(canvas["height"])
        self.left, self.top = float(canvas["left"]), float(canvas["top"])
        self.dpr = float(canvas["dpr"])
        if not (self.width > 0 and self.height > 0 and self.dpr > 0):
            raise ValueError("canvas width, height and dpr must be positive")
        self.near, self.far = float(camera["near"]), float(camera["far"])
        if not self.near < self.far:
            raise ValueError("camera near must be below far")

        if camera["type"] == "perspective":
            fov = camera["fov"]
            if not (0 < fov < 180 and self.near > 0):
                raise ValueError("perspective needs 0 < fov < 180 and near > 0")
            self.perspective = True
            self.scale = self.height / 2 / math.tan(math.radians(fov) / 2)
            # Rays leave the eye; this only keeps projected coordinates finite.
            self.ray_start = self.outline_start = self.near * 1e-6
        elif camera["type"] == "orthographic":
            if not camera["halfHeight"] > 0:
                raise ValueError("orthographic halfHeight must be positive")
            self.perspective = False
            self.scale = self.height / 2 / camera["halfHeight"]
            self.ray_start = 0.0
            self.outline_start = min(0.0, self.near)
        else:
            raise ValueError(f"unknown camera type {camera['type']!r}")

        self.position = tuple(map(float, camera["position"]))
        self.forward = unit(sub(camera["target"], self.position))
        side = cross(self.forward, (0.0, 1.0, 0.0))
        if dot(side, side) < 1e-18:
            raise ValueError("camera looks along its up vector")
        self.right = unit(side)
        self.up = cross(self.right, self.forward)

    def direction(self, v):
        """A world direction in view space."""
        return (dot(self.right, v), dot(self.up, v), dot(self.forward, v))

    def view(self, p):
        """A world point in view space."""
        return self.direction(sub(p, self.position))

    def project(self, p):
        """Canvas px (CSS, from the canvas corner) of a view-space point."""
        scale = self.scale / p[2] if self.perspective else self.scale
        return (self.width / 2 + scale * p[0], self.height / 2 - scale * p[1])

    def ray(self, px, py):
        """The (rx, ry) pair of the ray through a canvas point."""
        return ((px - self.width / 2) / self.scale, (self.height / 2 - py) / self.scale)

    def edge_side(self, a, b, c):
        """Sign tells the side of c from the plane holding edge ab and its rays."""
        if self.perspective:
            # Differences keep the digits that a x b would lose for a far edge.
            return dot(cross(a, sub(b, a)), sub(c, a))
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

    def misses_box(self, low, high, corners, rect):
        """Whether the frustum misses a world box.

        `corners` are its view-space corners, `rect` its unclipped projection
        (None when it reaches behind the near plane). Touching is a miss: some
        point of the box must be strictly inside the view volume.
        """
        depths = [c[2] for c in corners]
        if max(depths) <= self.near or min(depths) >= self.far:
            return True
        if rect:
            x0, y0, x1, y1 = rect
            if x1 <= 0 or y1 <= 0 or x0 >= self.width or y0 >= self.height:
                return True
            inside = x0 >= 0 and y0 >= 0 and x1 <= self.width and y1 <= self.height
            if inside and max(depths) <= self.far:
                return False
        return not self._meets_faces(corners) and not self._starts_inside(low, high)

    def _meets_faces(self, corners):
        half_x = self.width / 2 / self.scale
        half_y = self.height / 2 / self.scale

        def reach(p):
            return p[2] if self.perspective else 1.0

        planes = (
            lambda p: p[2] - self.near,
            lambda p: self.far - p[2],
            lambda p: half_x * reach(p) - p[0],
            lambda p: half_x * reach(p) + p[0],
            lambda p: half_y * reach(p) - p[1],
            lambda p: half_y * reach(p) + p[1],
        )
        for face in BOX_FACES:
            polygon = [corners[i] for i in face]
            for plane in planes:
                polygon = clip_polygon(polygon, plane)
                if not polygon:
                    break
            # What is left is convex, so it reaches the inside of the volume
            # unless it lies wholly in one of the planes.
            if polygon and all(any(plane(p) > 0 for p in polygon) for plane in planes):
                return True
        return False

    def _starts_inside(self, low, high):
        """Whether the centre of the near rectangle lies in the box."""
        point = [p + self.near * f for p, f in zip(self.position, self.forward)]
        return all(a <= p <= b for a, p, b in zip(low, point, high))
