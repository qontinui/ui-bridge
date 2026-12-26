"""SB-C2 to SB-C6: the answers for one world.

An answer is {"known": True, "value": v} or {"known": False, "reason": r}.
Where the contract leaves a rule open, every admissible reading is evaluated and
the answer stays known when they all agree.
"""

import itertools
import math
from collections import Counter

from camera import BOX_FACES, Camera, clip_polygon
from contract_grid import (
    centroid_ray_count,
    grid_points,
    occluded_percent,
    visibility_from_counts,
)
from geometry import IDENTITY, Surface, compose, transform_matrix

DEFAULT_MARGINS = {"sampleEdge": 0.001, "depthRel": 1e-9, "pickInterior": 1.0, "subPixel": 0.002,
                   "noRect": 1e-9}
# The type three.js gives a mesh, served when the object has no name.
UNNAMED = "Mesh"

STRADDLE = "contract_undefined:near-plane straddle"
HIDDEN_OR_OFFSCREEN = "contract_undefined:precedence between hidden and offscreen"
GPU_ORDER = "contract_undefined:where gpuDriven sits relative to offscreen and sub-pixel"
TIE_BREAK = "contract_undefined:tie-break"
HIDDEN_PICK = "contract_undefined:hidden entities"
CLIP_RANGE = "contract_undefined:surfaces outside the near-far range"
TRIANGULATION = "contract_undefined:triangulation"
CENTROID_CHOICE = "contract_undefined:which 256 centroids"
CENTROID_OFF_CANVAS = "contract_undefined:centroids off the canvas"
PICK_OFF_CANVAS = "contract_undefined:pick outside the canvas"

# Outcomes of one ray. A blocked ray is the set of names that may own the first
# surface: more than one only when blockers tie in depth.
MISS = None
CLEAR = frozenset()


class Tie(Exception):
    """A sampled point sits inside a tie margin."""


def known(value):
    return {"known": True, "value": value}


def unknown(reason, **extra):
    return {"known": False, "reason": reason, **extra}


def agree(answers, reason):
    """The common answer of several readings, else unknown for `reason`."""
    for answer in answers:
        if not answer["known"]:
            return answer
    first = answers[0]
    return first if all(a == first for a in answers) else unknown(reason)


def agree_all(groups, reason):
    """`agree`, field by field, for (visibility, occludedPct, occludedBy)."""
    return tuple(agree(answers, reason) for answers in zip(*groups))


def unsampled(visibility):
    """The visibility group of an entity no ray measures."""
    return (visibility, known(None), known(None))


def owner(outcomes):
    """`occludedBy` from the outcomes of the blocked rays."""
    if not outcomes:
        return known(None)
    certain, possible = Counter(), Counter()
    for names in outcomes:
        possible.update(names)
        if len(names) == 1:
            certain.update(names)
    if certain == possible:
        most = max(certain.values())
        leaders = sorted(n for n, count in certain.items() if count == most)
        if len(leaders) > 1:
            return unknown(TIE_BREAK, among=leaders)
        return known(leaders[0])
    for name in certain:
        if all(certain[name] > count for other, count in possible.items() if other != name):
            return known(name)
    return unknown("tie:depth")


def judge(outcomes):
    """The visibility group from the outcomes of all rays cast."""
    counted = [o for o in outcomes if o is not MISS]
    blocked = [o for o in counted if o]
    return (
        known(visibility_from_counts(len(blocked), len(counted))),
        known(occluded_percent(len(blocked), len(counted))),
        owner(blocked),
    )


class Item(Surface):
    """An entity or a piece of scenery."""

    def __init__(self, camera, spec, placement, entity):
        matrix, visible, occludes = placement
        super().__init__(camera, spec["geometry"], matrix)
        self.entity = spec["id"] if entity else None
        self.name = self.entity or spec.get("name") or UNNAMED
        self.visible = visible
        self.gpu_driven = entity and bool(spec.get("gpuDriven"))
        self.drawn = visible and not self.gpu_driven
        self.blocks = self.drawn and occludes


def place(spec, groups, trail=()):
    """(world matrix, visible, occludes) of an item, through its groups."""
    parent = spec.get("parent")
    if parent is None:
        matrix, visible, occludes = IDENTITY, True, True
    elif parent in trail:
        raise ValueError(f"group cycle through {parent!r}")
    elif parent not in groups:
        raise ValueError(f"unknown parent group {parent!r}")
    else:
        matrix, visible, occludes = place(groups[parent], groups, (*trail, parent))
    return (
        compose(matrix, transform_matrix(spec["transform"])),
        visible and spec.get("visible") is not False,
        occludes and spec.get("occludes") is not False,
    )


class Scene:
    """One request's world, prepared once and asked many times."""

    def __init__(self, world, margins=None):
        self.margins = {**DEFAULT_MARGINS, **(margins or {})}
        self.camera = Camera(world["camera"], world["canvas"])
        groups = {g["id"]: g for g in world.get("groups") or ()}
        entities = [
            Item(self.camera, spec, place(spec, groups), True) for spec in world["entities"]
        ]
        scenery = [
            Item(self.camera, spec, place(spec, groups), False)
            for spec in world.get("scenery") or ()
        ]
        self.entities = {item.entity: item for item in entities}
        if len(self.entities) != len(entities):
            raise ValueError("duplicate entity id")
        self.items = entities + scenery
        self.blockers = [item for item in self.items if item.blocks and item.extent]
        # Sample points and rects are in CSS px.
        self.edge_margin = self.margins["sampleEdge"] / self.camera.dpr

    # --- per entity -------------------------------------------------------

    def answer(self, entity_id):
        """The four answers for one entity."""
        item = self.entities[entity_id]
        bounds, group = self._bounds_and_visibility(item)
        return dict(zip(("bounds", "visibility", "occludedPct", "occludedBy"), (bounds, *group)))

    def _bounds_and_visibility(self, item):
        if item.box is None:
            state = "unmeasured" if item.visible else "hidden"
            return known(None), unsampled(known(state))

        camera = self.camera
        low, high = item.box
        corners = [
            camera.view([high[a] if i >> a & 1 else low[a] for a in range(3)]) for i in range(8)
        ]
        nearest, farthest = min(c[2] for c in corners), max(c[2] for c in corners)
        straddles = nearest < camera.near < farthest
        rect = self._rect(corners) if nearest >= camera.near else None
        offscreen = camera.misses_box(low, high, corners, rect)
        if straddles and not item.visible:
            # The straddle is open for visible entities only. A hidden one still
            # needs a rect to be on the canvas: that of the part that can be drawn.
            rect = self._rect([
                p for face in BOX_FACES
                for p in clip_polygon([corners[i] for i in face], lambda c: c[2] - camera.near)
            ])

        clipped = None if offscreen or not rect else self._clip(rect)
        tie = None
        if clipped:
            thickness = min(clipped[2] - clipped[0], clipped[3] - clipped[1])
            if thickness <= 0:
                offscreen, clipped = True, None
            elif thickness < self.margins["noRect"]:
                # Rounding alone gives an edge-on box such a width.
                tie = unknown("tie:no-rect")

        if not item.visible:
            word = unknown(HIDDEN_OR_OFFSCREEN) if offscreen else known("hidden")
            return known(None), unsampled(tie or word)
        if tie:
            return tie, unsampled(tie) if item.gpu_driven else (tie,) * 3
        bounds = unknown(STRADDLE) if straddles else known(self._viewport_rect(clipped))
        return bounds, self._visibility(item, offscreen, rect, clipped)

    def _visibility(self, item, offscreen, rect, clipped):
        if offscreen:
            return unsampled(unknown(GPU_ORDER) if item.gpu_driven else known("offscreen"))
        if rect is None:
            if item.gpu_driven:
                return unsampled(known("unmeasured"))
            return (unknown(STRADDLE),) * 3

        size = (rect[2] - rect[0], rect[3] - rect[1])
        tied = any(abs(s - 1) <= self.margins["subPixel"] for s in size)
        sub_pixel = max(size) <= 1
        if item.gpu_driven:
            if tied:
                return unsampled(unknown("tie:sub-pixel"))
            return unsampled(unknown(GPU_ORDER) if sub_pixel else known("unmeasured"))
        if tied:
            return (unknown("tie:sub-pixel"),) * 3
        if sub_pixel:
            return unsampled(known("sub-pixel"))
        return self._measure(item, rect, clipped)

    def _rect(self, points):
        """The unclipped screen rect of view-space points."""
        xs, ys = zip(*map(self.camera.project, points))
        return (min(xs), min(ys), max(xs), max(ys))

    def _clip(self, rect):
        return (
            max(rect[0], 0.0), max(rect[1], 0.0),
            min(rect[2], self.camera.width), min(rect[3], self.camera.height),
        )

    def _viewport_rect(self, rect):
        if rect is None:
            return None
        x0, y0, x1, y1 = rect
        return {
            "x": x0 + self.camera.left, "y": y0 + self.camera.top,
            "width": x1 - x0, "height": y1 - y0,
        }

    # --- rays -------------------------------------------------------------

    def _ranges(self):
        """The two readings of where a ray starts and ends.

        The rays of a raycast leave the eye and never end; what is drawn lies
        between the near and far planes. The contract names neither.
        """
        return (
            (self.camera.ray_start, math.inf),
            (max(self.camera.near, self.camera.outline_start), self.camera.far),
        )

    def _measure(self, item, rect, clipped):
        """The visibility group of an entity measured by rays."""
        readings = []
        for ray_range in self._ranges():
            sampler = Sampler(self, item, ray_range)
            try:
                group = self._sample(sampler, item, rect, clipped)
            except Tie as tie:
                group = (unknown(str(tie)),) * 3
            readings.append(group)
            if not sampler.left_range:
                break
        return agree_all(readings, CLIP_RANGE)

    def _sample(self, sampler, item, rect, clipped):
        x0, y0, x1, y1 = clipped
        sampler.aim(clipped)
        outcomes = [sampler.cast(*p) for p in grid_points(x0, y0, x1 - x0, y1 - y0)]
        if any(o is not MISS for o in outcomes):
            return judge(outcomes)
        sampler.aim(rect)
        return self._sample_centroids(sampler, item)

    def _sample_centroids(self, sampler, item):
        """The fallback, over each open choice of triangles and of canvas clip."""
        faces = []
        for face in item.faces:
            splits = [
                [self._cast_centroid(sampler, [item.vertices[i] for i in t]) for t in split]
                for split in triangulations(face)
            ]
            faces.append(splits)

        triangles = sum(len(splits[0]) for splits in faces)
        if centroid_ray_count(triangles) < triangles:
            cast = {c for splits in faces for c in splits[0]}
            if len(cast) > 1:
                return (unknown(CENTROID_CHOICE),) * 3
            faces = [[list(cast)]]

        by_clip = []
        for clip in (False, True):
            choices = []
            for splits in faces:
                seen = [
                    sorted((o for o, on_canvas in split if on_canvas or not clip), key=repr)
                    for split in splits
                ]
                choices.append([s for i, s in enumerate(seen) if s not in seen[:i]])
            groups = [
                judge(list(itertools.chain.from_iterable(choice)))
                for choice in itertools.product(*choices)
            ]
            by_clip.append(agree_all(groups, TRIANGULATION))
        return agree_all(by_clip, CENTROID_OFF_CANVAS)

    def _cast_centroid(self, sampler, corners):
        """(outcome, whether the point is on the canvas) of one triangle's ray."""
        px, py = self.camera.project([sum(c) / 3 for c in zip(*corners)])
        return sampler.cast(px, py), self._on_canvas(px, py)

    def _on_canvas(self, px, py):
        return 0 <= px <= self.camera.width and 0 <= py <= self.camera.height

    # --- picking ----------------------------------------------------------

    def pick(self, x, y):
        """The entity owning the nearest surface at a viewport point."""
        px, py = x - self.camera.left, y - self.camera.top
        if not self._on_canvas(px, py):
            return unknown(PICK_OFF_CANVAS)
        margin = self.margins["pickInterior"]
        under = []
        for item in self.items:
            hidden_entity = not item.visible and item.entity is not None and not item.gpu_driven
            if not (item.drawn or hidden_entity) or not item.within(px, py, margin):
                continue
            if item.drawn and item.outline_depths(px, py, margin):
                return unknown("tie:pick-margin")
            under.append(item)
        ray = self.camera.ray(px, py)
        return agree([self._nearest(under, ray, r) for r in self._ranges()], CLIP_RANGE)

    def _nearest(self, items, ray, ray_range):
        hits = [(d, i) for i in items if (d := i.hit(*ray, *ray_range)) is not None]
        if not hits:
            return known(None)
        limit = widened(min(d for d, _ in hits), self.margins["depthRel"])
        first = [i for d, i in hits if d <= limit]
        if not all(i.visible for i in first):
            return unknown(HIDDEN_PICK)
        owners = {i.entity for i in first}
        return known(owners.pop()) if len(owners) == 1 else unknown("tie:depth")


def widened(depth, relative):
    """A depth pushed back by the relative tie distance."""
    return depth + relative * abs(depth)


def triangulations(face):
    """The ways to cut a face into triangles: two for a quad."""
    if len(face) == 3:
        return [[face]]
    a, b, c, d = face
    return [[(a, b, c), (a, c, d)], [(a, b, d), (b, c, d)]]


class Sampler:
    """Casts the visibility rays of one entity over one depth range."""

    def __init__(self, scene, item, ray_range):
        self.item = item
        self.low, self.high = ray_range
        self.camera = scene.camera
        self.margin = scene.edge_margin
        self.relative = scene.margins["depthRel"]
        self.candidates = [
            b for b in scene.blockers
            if b is not item and b.z_min <= widened(item.z_max, self.relative)
        ]
        self.blockers = []
        # Set when a hit lies outside near..far, or could under the other
        # reading: only then do the readings differ.
        self.left_range = self.camera.near < self.camera.ray_start

    def aim(self, rect):
        """Keep the blockers whose extent meets the rect to be sampled."""
        self.blockers = [b for b in self.candidates if b.overlaps(rect, self.margin)]

    def _hit(self, surface, ray):
        depth = surface.hit(*ray, self.low, self.high)
        if depth is not None and not self.camera.near <= depth <= self.camera.far:
            self.left_range = True
        return depth

    def cast(self, px, py):
        """MISS, CLEAR, or the names that may own the first blocking surface."""
        if self.item.outline_depths(px, py, self.margin):
            raise Tie("tie:sample-edge")
        ray = self.camera.ray(px, py)
        own = self._hit(self.item, ray)
        if own is None:
            return MISS

        slack = self.relative * abs(own)
        hits, edges = [], []
        for blocker in self.blockers:
            if not blocker.within(px, py, self.margin):
                continue
            depth = self._hit(blocker, ray)
            if depth is not None and depth <= own + slack:
                hits.append((depth, blocker))
            for at in blocker.outline_depths(px, py, self.margin):
                if self.low <= at <= min(self.high, own + slack):
                    edges.append((at, blocker))
        for at, blocker in edges:
            if self._edge_matters(at, blocker, hits):
                raise Tie("tie:sample-edge")
        if not hits:
            return CLEAR
        first = min(depth for depth, _ in hits)
        if first >= own - slack:
            raise Tie("tie:depth")
        limit = widened(first, self.relative)
        return frozenset(b.name for depth, b in hits if depth <= limit)

    def _edge_matters(self, at, blocker, hits):
        """Whether a blocker ending here decides the sample: not when another
        nearer surface, or one of the same name right behind, answers alike."""
        others = [(depth, b.name) for depth, b in hits if b is not blocker]
        if not others:
            return True
        depth, name = min(others)
        return at <= widened(depth, self.relative) and name != blocker.name
