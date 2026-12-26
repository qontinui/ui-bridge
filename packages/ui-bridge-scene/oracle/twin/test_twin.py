"""Hand-derived cases. The usual stage is `flat()`: an orthographic camera at
z = 10 looking down -z on a 100 x 100 canvas, 10 px per unit, so that a world
point (x, y, z) lands on canvas px (50 + 10 x, 50 - 10 y)."""

import itertools
import json
import math
import os
import random
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

from camera import Camera
from contract import Scene
from contract_grid import (
    centroid_ray_count,
    grid_points,
    half_up_percent,
    occluded_percent,
    visibility_from_counts,
)
from geometry import Surface, compose, transform_matrix

HERE = os.path.dirname(os.path.abspath(__file__))


def at(position=(0, 0, 0), rotation=(0, 0, 0), scale=(1, 1, 1)):
    return {"position": list(position), "rotation": list(rotation), "scale": list(scale)}


def box(size, position=(0, 0, 0), rotation=(0, 0, 0), **extra):
    geometry = {"type": "box", "size": list(size)}
    return {"geometry": geometry, "transform": at(position, rotation), **extra}


def plane(size, position=(0, 0, 0), rotation=(0, 0, 0), **extra):
    geometry = {"type": "plane", "size": list(size)}
    return {"geometry": geometry, "transform": at(position, rotation), **extra}


def mesh(vertices, indices, position=(0, 0, 0), **extra):
    geometry = {"type": "mesh", "vertices": vertices, "indices": indices}
    return {"geometry": geometry, "transform": at(position), **extra}


def rect_mesh(rects, position=(0, 0, 0), **extra):
    """A flat mesh of (x0, y0, x1, y1) rectangles."""
    vertices, indices = [], []
    for x0, y0, x1, y1 in rects:
        n = len(vertices)
        vertices += [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]]
        indices += [[n, n + 1, n + 2], [n, n + 2, n + 3]]
    return mesh(vertices, indices, position, **extra)


def cover(x0, x1, y0=-9, y1=9, z=5, **extra):
    """A panel in front of the z = 0 stage, given by its world edges."""
    return plane((x1 - x0, y1 - y0), ((x0 + x1) / 2, (y0 + y1) / 2, z), **extra)


def flat(entities, scenery=(), groups=(), canvas=None, **camera):
    return {
        "canvas": {"width": 100, "height": 100, "dpr": 1, "left": 0, "top": 0, **(canvas or {})},
        "camera": {
            "type": "orthographic", "position": [0, 0, 10], "target": [0, 0, 0],
            "halfHeight": 5, "near": 0.1, "far": 100, **camera,
        },
        "groups": list(groups),
        "entities": list(entities),
        "scenery": list(scenery),
    }


def deep(entities, scenery=(), groups=(), canvas=None, **camera):
    """Perspective from z = 6, 90 degrees, 800 x 800: tan maps to 400 px."""
    world = flat(entities, scenery, groups, {"width": 800, "height": 800, **(canvas or {})})
    world["camera"] = {
        "type": "perspective", "position": [0, 0, 6], "target": [0, 0, 0],
        "fov": 90, "near": 0.1, "far": 100, **camera,
    }
    return world


# The 5-unit square: its cell centres are at -2, -1, 0, 1, 2 on both axes.
def square(**extra):
    return plane((5, 5), id="e", **extra)


class Case(unittest.TestCase):
    def check(self, world, visibility, pct=None, by=None, entity="e"):
        answer = Scene(world).answer(entity)
        got = tuple(answer[k] for k in ("visibility", "occludedPct", "occludedBy"))
        for value in got:
            self.assertTrue(value["known"], value)
        self.assertEqual(tuple(v["value"] for v in got), (visibility, pct, by))

    def check_group(self, world, reason, entity="e"):
        answer = Scene(world).answer(entity)
        for key in ("visibility", "occludedPct", "occludedBy"):
            self.assertEqual(answer[key], {"known": False, "reason": reason})

    def check_bounds(self, world, expected, entity="e"):
        got = Scene(world).answer(entity)["bounds"]
        self.assertTrue(got["known"], got)
        if expected is None:
            self.assertIsNone(got["value"])
            return
        for key, value in zip(("x", "y", "width", "height"), expected):
            self.assertAlmostEqual(got["value"][key], value, places=9)

    def check_open(self, answer, item):
        self.assertEqual(answer, {"known": False, "reason": f"contract_undefined:{item}"})


class CountRules(unittest.TestCase):
    def test_grid_is_cell_centres(self):
        points = grid_points(10, 20, 50, 100)
        self.assertEqual(len(points), 25)
        self.assertEqual((points[0], points[1], points[-1]), ((15, 30), (25, 30), (55, 110)))

    def test_half_up(self):
        self.assertEqual([half_up_percent(n, 8) for n in (1, 3, 5, 7)], [13, 38, 63, 88])
        self.assertEqual(half_up_percent(1, 200), 1)
        self.assertEqual(half_up_percent(1, 3), 33)

    def test_clamp(self):
        self.assertIsNone(occluded_percent(0, 25))
        self.assertEqual(occluded_percent(1, 256), 1)
        self.assertEqual(occluded_percent(255, 256), 99)
        self.assertEqual(occluded_percent(256, 256), 100)

    def test_state(self):
        self.assertEqual(visibility_from_counts(0, 0), "unmeasured")
        self.assertEqual(visibility_from_counts(24, 25), "visible")
        self.assertEqual(visibility_from_counts(25, 25), "occluded")

    def test_centroid_cap(self):
        self.assertEqual([centroid_ray_count(n) for n in (12, 256, 257)], [12, 256, 256])


class States(Case):
    def test_visible(self):
        world = flat([square()])
        self.check(world, "visible")
        self.check_bounds(world, (25, 25, 50, 50))

    def test_ground_behind_is_no_occluder(self):
        self.check(flat([square()], [cover(-9, 9, z=-1, name="g")]), "visible")

    def test_partial(self):
        # x < -0.5 holds the columns at -2 and -1.
        self.check(flat([square()], [cover(-9, -0.5, name="w")]), "visible", 40, "w")

    def test_occluded(self):
        self.check(flat([square()], [cover(-9, 9, name="w", opacity=0.1)]), "occluded", 100, "w")

    def test_offscreen(self):
        world = flat([box((1, 1, 1), (20, 0, 0), id="e")])
        self.check(world, "offscreen")
        self.check_bounds(world, None)

    def test_beyond_far(self):
        world = flat([square()], far=5)
        self.check(world, "offscreen")
        self.check_bounds(world, None)

    def test_face_on_the_far_plane(self):
        world = flat([box((1, 1, 1), (0, 0, -4.5), id="e")], far=14)
        self.check(world, "offscreen")
        self.check_bounds(world, None)

    def test_edge_touching_a_canvas_corner(self):
        # In view space the canvas is |x|, |y| <= 5. The near side of a diamond
        # lies on x + y = 10, which meets it in the corner (5, 5) only.
        camera = Scene(flat([])).camera

        def misses(shift):
            corners = [(8 + 6 * a - 6 * b - shift, 2 + 6 * a + 6 * b - shift, 8 + 4 * c)
                       for c in (0, 1) for b in (0, 1) for a in (0, 1)]
            xs, ys = zip(*map(camera.project, corners))
            # The world box only tells whether it holds the whole view volume.
            return camera.misses_box((20, 20, 0), (30, 30, 4), corners,
                                     (min(xs), min(ys), max(xs), max(ys)))

        self.assertTrue(misses(0))
        self.assertFalse(misses(0.25))

    def test_rect_on_the_canvas_but_box_outside_the_frustum(self):
        world = deep([box((2.92, 3.24, 1.1), (8.17, -5.42, -1.57), id="e")],
                     position=[5, 5, 6], fov=60)
        self.check(world, "offscreen")
        self.check_bounds(world, None)

    def test_frustum_corner_is_missed_exactly(self):
        # Seen from a corner, 45 degrees up, a cube fills a hexagon narrower at
        # its top and bottom. Its 60 px side spans 30 sqrt(2) px either side of
        # the centre and 30 (1 + sqrt(1/2)) px above and below it.
        eye = [20, 20 * math.sqrt(2), 20]
        stage = flat([box((6, 6, 6), id="e")])
        stage["camera"].update(position=eye)
        half_w, half_h = 30 * math.sqrt(2), 30 * (1 + math.sqrt(0.5))
        self.assertAlmostEqual(Scene(stage).answer("e")["bounds"]["value"]["x"], 50 - half_w)

        # Slide it until the rect's top right corner is 1 px inside the canvas
        # at the lower left; the hexagon's nearest corner is still outside.
        camera = Scene(stage).camera
        centre = [
            ((1 - 50 - half_w) * r + (1 - 50 - half_h) * u) / 10
            for r, u in zip(camera.right, camera.up)
        ]
        corners = [camera.view([c + 3 * k for c, k in zip(centre, signs)])
                   for signs in itertools.product((-1, 1), repeat=3)]
        xs, ys = zip(*map(camera.project, corners))
        self.assertAlmostEqual(max(xs), 1)
        self.assertAlmostEqual(min(ys), 99)
        moved = flat([box((6, 6, 6), centre, id="e")])
        moved["camera"].update(position=eye)
        self.check(moved, "offscreen")
        self.check_bounds(moved, None)

    def test_hidden(self):
        world = flat([square(visible=False)])
        self.check(world, "hidden")
        self.check_bounds(world, None)

    def test_hidden_by_ancestor(self):
        groups = [
            {"id": "a", "transform": at(), "visible": False},
            {"id": "b", "transform": at(), "parent": "a"},
        ]
        self.check(flat([square(parent="b")], groups=groups), "hidden")

    def test_hidden_and_offscreen_is_open(self):
        world = flat([box((1, 1, 1), (20, 0, 0), id="e", visible=False)])
        answer = Scene(world).answer("e")
        self.check_open(answer["visibility"], "precedence between hidden and offscreen")
        for key in ("bounds", "occludedPct", "occludedBy"):
            self.assertEqual(answer[key], {"known": True, "value": None})

    def test_sub_pixel(self):
        world = flat([box((0.05, 0.05, 0.05), id="e")])
        self.check(world, "sub-pixel")
        self.check_bounds(world, (49.75, 49.75, 0.5, 0.5))
        # Thin in one direction only is not sub-pixel.
        self.check(flat([box((0.05, 1, 0.05), id="e")]), "visible")

    def test_sub_pixel_uses_the_unclipped_size(self):
        # 10 px wide, 0.5 px of it on the canvas.
        self.check(flat([box((1, 0.05, 1), (5.45, 0, 0), id="e")]), "visible")

    def test_sub_pixel_tie(self):
        self.check_group(flat([box((0.1001, 0.05, 0.05), id="e")]), "tie:sub-pixel")

    def test_gpu_driven(self):
        world = flat([square(gpuDriven=True)], [cover(-9, 9, name="w")])
        self.check(world, "unmeasured")
        self.check_bounds(world, (25, 25, 50, 50))
        self.check(flat([square(gpuDriven=True, visible=False)]), "hidden")

    def test_gpu_driven_order_is_open(self):
        item = "where gpuDriven sits relative to offscreen and sub-pixel"
        for spec in (box((1, 1, 1), (20, 0, 0)), box((0.05, 0.05, 0.05))):
            answer = Scene(flat([{**spec, "id": "e", "gpuDriven": True}])).answer("e")
            self.check_open(answer["visibility"], item)
            self.assertEqual(answer["occludedPct"], {"known": True, "value": None})

    def test_mesh_without_triangles(self):
        self.check(flat([mesh([], [], id="e")]), "unmeasured")
        self.check_bounds(flat([mesh([], [], id="e")]), None)


class NearPlane(Case):
    def test_behind_the_camera(self):
        world = deep([box((1, 1, 1), (0, 0, 9), id="e")])
        self.check(world, "offscreen")
        self.check_bounds(world, None)

    def test_hidden_behind_the_camera(self):
        self.check_bounds(deep([box((1, 1, 1), (0, 0, 9), id="e", visible=False)]), None)
        around = box((0.5, 0.5, 1.5), (0, 0, 6), id="e", visible=False)
        self.check_bounds(deep([around], near=1), None)

    def test_around_the_eye_before_near(self):
        world = deep([box((0.5, 0.5, 1.5), (0, 0, 6), id="e")], near=1)
        self.check(world, "offscreen")
        self.check_bounds(world, None)

    def test_face_on_the_near_plane(self):
        world = deep([box((1, 1, 1), (0, 0, 5.5), id="e")], near=1)
        self.check(world, "offscreen")
        self.check_bounds(world, None)

    def test_behind_the_eye_inside_the_volume(self):
        world = flat([box((1, 1, 1), (0, 0, 15), id="e")], near=-20)
        self.check_bounds(world, (45, 45, 10, 10))

    def test_between_eye_and_near(self):
        world = deep([box((0.1, 0.1, 0.1), (0, 0, 5.5), id="e")], near=1)
        self.check(world, "offscreen")
        self.check_bounds(world, None)

    def test_straddle(self):
        world = deep([box((1, 1, 4), (0, 0, 6), id="e")])
        self.check_group(world, "contract_undefined:near-plane straddle")
        self.check_open(Scene(world).answer("e")["bounds"], "near-plane straddle")

    def test_straddle_around_the_whole_frustum(self):
        world = deep([box((900, 900, 900), id="e")])
        self.check_group(world, "contract_undefined:near-plane straddle")

    def test_straddle_beside_the_frustum(self):
        # At x >= 49 and depth <= 12 a 90 degree frustum is never met.
        world = deep([box((2, 2, 20), (50, 0, 4), id="e")])
        self.check(world, "offscreen")
        self.check_open(Scene(world).answer("e")["bounds"], "near-plane straddle")
        hidden = deep([box((2, 2, 20), (50, 0, 4), id="e", visible=False)])
        self.check_bounds(hidden, None)

    def test_hidden_straddle_is_hidden(self):
        world = deep([box((1, 1, 4), (0, 0, 6), id="e", visible=False)])
        self.check(world, "hidden")
        self.check_bounds(world, None)

    # Seen edge-on from z = 10 or 6; the second box has corners at the eye's
    # own depth in `deep`, where they have no projection.
    EDGE_ON = [(flat, (0, 4, 20), (0, 0, 0)), (deep, (0, 4, 10), (0, 0, 1))]

    def test_hidden_edge_on_straddle_is_open(self):
        for stage, size, position in self.EDGE_ON:
            answer = Scene(stage([box(size, position, id="e", visible=False)])).answer("e")
            self.check_open(answer["visibility"], "precedence between hidden and offscreen")
            for key in ("bounds", "occludedPct", "occludedBy"):
                self.assertEqual(answer[key], {"known": True, "value": None})

    def test_hidden_straddle_too_thin_to_tell(self):
        thin = box((1e-12, 4, 20), id="e", visible=False)
        answer = Scene(flat([thin], canvas={"width": 800, "height": 800})).answer("e")
        self.assertEqual(answer["visibility"], {"known": False, "reason": "tie:no-rect"})
        for key in ("bounds", "occludedPct", "occludedBy"):
            self.assertEqual(answer[key], {"known": True, "value": None})

    def test_visible_edge_on_straddle_stays_a_straddle(self):
        for stage, size, position in self.EDGE_ON:
            world = stage([box(size, position, id="e")])
            self.check_group(world, "contract_undefined:near-plane straddle")
            self.check_open(Scene(world).answer("e")["bounds"], "near-plane straddle")
            self.check(stage([box(size, position, id="e", gpuDriven=True)]), "unmeasured")

    def test_ground_passing_under_the_camera_blocks(self):
        # The ground at y = -1 reaches z = 60. A box below it, y -4..-2, is
        # seen through it only.
        ground = plane((120, 120), (0, -1, 0), (-90, 0, 0), name="ground")
        self.check(deep([box((2, 2, 2), (0, -3, 0), id="e")], [ground]), "occluded", 100, "ground")

    def test_blocker_before_the_near_plane_is_open(self):
        world = flat([square()], [cover(-9, 9, z=9.5, name="w")], near=1)
        self.check_group(world, "contract_undefined:surfaces outside the near-far range")
        behind_another = flat(
            [square()], [cover(-9, 9, z=9.5, name="w"), cover(-9, 9, z=5, name="v")], near=1
        )
        answer = Scene(behind_another).answer("e")
        self.assertEqual(answer["visibility"], {"known": True, "value": "occluded"})
        self.assertEqual(answer["occludedPct"], {"known": True, "value": 100})
        self.check_open(answer["occludedBy"], "surfaces outside the near-far range")


class Projection(Case):
    def test_half_panel_perspective(self):
        # Front face at depth 5: 400 / 5 = 80 px each way. The panel ends at
        # x = -0.1, depth 2.95: tan -0.034, left of the centre column.
        world = deep(
            [box((2, 2, 2), id="e")], [box((2, 4, 0.1), (-1.1, 0, 3), name="half")]
        )
        self.check_bounds(world, (320, 320, 160, 160))
        self.check(world, "visible", 40, "half")

    def test_world_box_not_the_silhouette(self):
        # A unit square turned 45 degrees: its world box is sqrt(2) wide.
        side = 10 * math.sqrt(2)
        world = flat([plane((1, 1), (0, 0, 0), (0, 0, 45), id="e")])
        self.check_bounds(world, (50 - side / 2, 50 - side / 2, side, side))

    def test_edge_on_has_no_rect(self):
        for turn in ((0, 90, 0), (90, 0, 0)):
            for stage in (flat, deep):
                self.check_bounds(stage([plane((4, 4), (0, 0, 0), turn, id="e")]), None)

    def test_edge_on_is_offscreen(self):
        big = {"width": 800, "height": 800}
        # 0.24 px high and 160 px high: neither has any width.
        for size in ((0, 0.003, 1), (0, 2, 1)):
            world = flat([box(size, id="e")], canvas=big)
            self.check(world, "offscreen")
            self.check_bounds(world, None)
            for extra, item in (
                ({"visible": False}, "precedence between hidden and offscreen"),
                ({"gpuDriven": True},
                 "where gpuDriven sits relative to offscreen and sub-pixel"),
            ):
                answer = Scene(flat([box(size, id="e", **extra)], canvas=big)).answer("e")
                self.check_open(answer["visibility"], item)
                self.assertEqual(answer["bounds"], {"known": True, "value": None})

    def test_edge_on_but_slanted_keeps_its_rect(self):
        # The eye lies in the plane z = 0 and looks along (-2, -1, -2) / 3, so
        # right is (1, 0, -1) / sqrt(2) and up (-1, 4, -1) / (3 sqrt(2)). Seen
        # from it the square spans x and y -3.5 .. -2.5; the extremes are at
        # the corners (-3.5, -2.5) and (-2.5, -3.5).
        world = deep([plane((1, 1), (3, 0, 0), id="e")], position=[6, 3, 0], target=[4, 2, -2])
        s = 400 / math.sqrt(2)
        x0, x1 = 400 - s * 21 / 19, 400 - s * 15 / 17
        y0, y1 = 400 + s * 13 / 19, 400 + s * 23 / 17
        self.check_bounds(world, (x0, y0, x1 - x0, y1 - y0))

    def test_rotation_order(self):
        # Rx * Ry on the local z axis with both at 90: Ry sends z to x, Rx keeps it.
        x, y, z, _ = transform_matrix(at((0, 0, 0), (90, 90, 0)))
        for got, want in zip((x, y, z), ((0, 1, 0), (0, 0, 1), (1, 0, 0))):
            for g, w in zip(got, want):
                self.assertAlmostEqual(g, w)

    def test_offset_and_aspect(self):
        world = flat([square()], canvas={"left": 7, "top": 11, "width": 200})
        self.check_bounds(world, (7 + 75, 11 + 25, 50, 50))

    def test_clip_moves_the_grid(self):
        # x 3..7 is px 80..120, clipped to 80..100: columns at 82, 86, 90, 94,
        # 98. A panel from px 92 blocks two of them.
        world = flat([box((4, 4, 1), (5, 0, 0), id="e")], [cover(4.2, 9, name="w")])
        self.check_bounds(world, (80, 30, 20, 40))
        self.check(world, "visible", 40, "w")

    def test_dpr(self):
        # The panel ends 0.0008 CSS px past the centre column: inside a margin
        # of 0.001 device px at dpr 1, outside it at dpr 2.
        scenery = [cover(-9, 0.00008, name="w")]
        self.check_group(flat([square()], scenery), "tie:sample-edge")
        sharp = flat([square()], scenery, canvas={"dpr": 2})
        self.check(sharp, "visible", 60, "w")
        self.check_bounds(sharp, (25, 25, 50, 50))

    def test_nested_scale_shears(self):
        # A square turned 45 degrees and then stretched 4 times along x is the
        # diamond |x| / 4 + |y| <= sqrt(2). It covers (4.9, 0.1); the unsheared
        # stretch of the square would not hold (1, 1.3) out, the diamond does.
        groups = [{"id": "g", "transform": at(scale=(4, 1, 1))}]
        blade = box((2, 2, 0.1), (0, 0, 2), (0, 0, 45), name="blade", parent="g")
        inside = flat([box((0.4, 0.2, 0.2), (4.7, 0, 0), id="e")], [blade], groups)
        self.check(inside, "occluded", 100, "blade")
        outside = flat([box((0.4, 0.2, 0.2), (1, 1.4, 0), id="e")], [blade], groups)
        self.check(outside, "visible")

    def test_groups_nest(self):
        groups = [
            {"id": "a", "transform": at((1, 0, 0), (0, 0, 90))},
            {"id": "b", "transform": at((2, 0, 0)), "parent": "a"},
        ]
        # b sits 2 along a's x axis, which points up: (1, 2).
        self.check_bounds(
            flat([box((1, 1, 1), id="e", parent="b")], groups=groups), (55, 25, 10, 10)
        )


class Blockers(Case):
    def test_half_up_in_a_world(self):
        # A 5 x 5 unit mesh holding eight cell centres: the top row, three more
        # in the left column, and a sliver that only stretches the box down.
        shape = rect_mesh([(0, 4, 5, 5), (0, 1, 1, 4), (0, 0, 0.2, 1)], (-2.5, -2.5, 0), id="e")
        self.check(flat([shape], [cover(-9, -1.5, 1.5, 9, name="w")]), "visible", 13, "w")
        self.check(flat([shape], [cover(-1.5, 1.5, 1.5, 9, name="w")]), "visible", 38, "w")

    def test_misses_are_not_counted(self):
        # Two of the five columns are entity, one of those is covered.
        shape = rect_mesh([(-2.5, -2.5, -1.5, 2.5), (1.5, -2.5, 2.5, 2.5)], id="e")
        self.check(flat([shape], [cover(-9, 0, name="w")]), "visible", 50, "w")

    def test_most_samples_wins(self):
        scenery = [cover(-9, -1.5, name="a"), cover(-0.5, 9, name="b")]
        self.check(flat([square()], scenery), "visible", 80, "b")

    def test_counts_pool_by_served_name(self):
        # "a" is an entity and a scenery name: 5 + 5 samples. b has 5 + 3.
        entities = [square(), cover(-9, -1.5, id="a")]
        scenery = [
            cover(-1.5, -0.5, name="a"),
            rect_mesh([(-0.5, -9, 0.5, 9), (0.5, -0.5, 1.5, 9)], (0, 0, 5), name="b"),
        ]
        self.check(flat(entities, scenery), "visible", 72, "a")

    def test_equal_counts_tie(self):
        scenery = [cover(-9, -1.5, name="z"), cover(1.5, 9, name="b")]
        answer = Scene(flat([square()], scenery)).answer("e")
        self.assertEqual(answer["occludedPct"], {"known": True, "value": 40})
        self.assertEqual(
            answer["occludedBy"],
            {"known": False, "reason": "contract_undefined:tie-break", "among": ["b", "z"]},
        )

    def test_first_surface_owns_the_sample(self):
        scenery = [cover(-9, 9, z=3, name="far"), cover(-9, 9, z=4, name="near")]
        self.check(flat([square()], scenery), "occluded", 100, "near")

    def test_marked_surface_is_seen_through(self):
        marked = cover(-9, 9, z=6, name="glass", occludes=False)
        self.check(flat([square()], [marked]), "visible")
        self.check(flat([square()], [marked, cover(-9, 9, name="w")]), "occluded", 100, "w")

    def test_marked_ancestor(self):
        groups = [{"id": "g", "transform": at(), "occludes": False}]
        self.check(flat([square()], [cover(-9, 9, name="w", parent="g")], groups), "visible")

    def test_gpu_driven_and_hidden_surfaces_do_not_block(self):
        self.check(flat([square(), cover(-9, 9, id="g", gpuDriven=True)]), "visible")
        self.check(flat([square()], [cover(-9, 9, name="w", visible=False)]), "visible")

    def test_unnamed_scenery_serves_its_type(self):
        self.check(flat([square()], [cover(-9, 9, name="")]), "occluded", 100, "Mesh")


class Ties(Case):
    def test_blocker_edge_on_a_sample(self):
        self.check_group(flat([square()], [cover(-9, 0, name="w")]), "tie:sample-edge")

    def test_edge_behind_the_entity_is_harmless(self):
        self.check(flat([square()], [cover(-9, 0, z=-1, name="w")]), "visible")

    def test_edge_behind_a_nearer_blocker_is_harmless(self):
        scenery = [cover(-9, 0, z=3, name="w"), cover(-9, 9, z=4, name="v")]
        self.check(flat([square()], scenery), "occluded", 100, "v")

    def test_edge_over_a_miss_is_harmless(self):
        shape = rect_mesh([(-2.5, -2.5, -0.5, 2.5), (0.5, -2.5, 2.5, 2.5)], id="e")
        self.check(flat([shape], [cover(-9, 0, name="w")]), "visible", 50, "w")

    def test_own_edge(self):
        # The first rectangle ends on the centre column.
        shape = rect_mesh([(-2.5, -2.5, 0, 2.5), (1.5, -2.5, 2.5, 2.5)], id="e")
        self.check_group(flat([shape]), "tie:sample-edge")

    def test_inner_seam_is_no_outline(self):
        # Two rectangles meet on the centre column without sharing vertices.
        shape = rect_mesh([(-2.5, -2.5, 0, 2.5), (0, -2.5, 2.5, 2.5)], id="e")
        self.check(flat([shape]), "visible")

    def test_rect_too_thin_to_tell_from_none(self):
        # 80 px per unit: 8e-11 px is a tie, 8e-9 px is a width.
        big = {"width": 800, "height": 800}
        tie = {"known": False, "reason": "tie:no-rect"}
        null = {"known": True, "value": None}
        for size in ((1e-12, 2, 1), (2, 1e-12, 1)):
            answer = Scene(flat([box(size, id="e")], canvas=big)).answer("e")
            self.assertEqual(list(answer.values()), [tie] * 4)
            answer = Scene(flat([box(size, id="e", gpuDriven=True)], canvas=big)).answer("e")
            self.assertEqual(list(answer.values()), [tie, tie, null, null])
            answer = Scene(flat([box(size, id="e", visible=False)], canvas=big)).answer("e")
            self.assertEqual(list(answer.values()), [null, tie, null, null])
        wide = Scene(flat([box((1e-10, 2, 1), id="e")], canvas=big)).answer("e")
        self.assertTrue(wide["bounds"]["known"])
        self.assertIsNotNone(wide["bounds"]["value"])

    def test_coplanar_blocker(self):
        self.check_group(flat([square()], [cover(-9, 9, z=0, name="w")]), "tie:depth")
        far_enough = flat([square()], [cover(-9, 9, z=1e-7, name="w")])
        self.check(far_enough, "occluded", 100, "w")

    def test_coplanar_blockers_only_open_the_name(self):
        scenery = [cover(-9, 9, name="a"), cover(-9, 9, name="b")]
        answer = Scene(flat([square()], scenery)).answer("e")
        self.assertEqual(answer["visibility"]["value"], "occluded")
        self.assertEqual(answer["occludedPct"]["value"], 100)
        self.assertEqual(answer["occludedBy"], {"known": False, "reason": "tie:depth"})

    def test_overlap_too_small_to_change_the_name(self):
        scenery = [cover(-9, 9, name="a"), cover(-9, -1.5, name="b")]
        self.check(flat([square()], scenery), "occluded", 100, "a")


class Centroids(Case):
    # An L along the left and bottom sides of a 4 unit square, 0.1 thick: the
    # grid columns at -1.6 .. 1.6 miss it. Centroids: two in the left bar, at
    # y = -0.67 and 0.67, two in the bottom bar, at x = 0.7 and -0.6.
    L = [(-2, -2, -1.9, 2), (-1.9, -2, 2, -1.9)]

    def test_fallback(self):
        shape = rect_mesh(self.L, id="e")
        self.check(flat([shape]), "visible")
        self.check(flat([shape], [cover(-9, -1, name="w")]), "visible", 50, "w")
        self.check(flat([shape], [cover(-9, 0, name="w")]), "visible", 75, "w")
        self.check(flat([shape], [cover(-9, 9, name="w")]), "occluded", 100, "w")

    def specks(self, count):
        """count - 1 tiny triangles down the left side, one at the lower right."""
        vertices, indices = [], []
        places = [(-4, 4 - 7.9 * i / (count - 1)) for i in range(count - 1)] + [(3.99, -4)]
        for x, y in places:
            n = len(vertices)
            vertices += [[x, y, 0], [x + 0.01, y, 0], [x, y + 0.01, 0]]
            indices.append([n, n + 1, n + 2])
        return mesh(vertices, indices, id="e")

    def test_clamp_in_a_world(self):
        shape = self.specks(256)
        self.check(flat([shape], [cover(-9, 0, name="w")]), "visible", 99, "w")
        self.check(flat([shape], [cover(0, 9, name="w")]), "visible", 1, "w")

    def test_over_the_cap(self):
        shape = self.specks(257)
        self.check(flat([shape]), "visible")
        self.check(flat([shape], [cover(-9, 9, name="w")]), "occluded", 100, "w")
        self.check_group(
            flat([shape], [cover(0, 9, name="w")]), "contract_undefined:which 256 centroids"
        )

    def test_centroids_off_the_canvas(self):
        # A thin bar on y = x - 5, half off the canvas; its centroids are at
        # x = 5 +- 10 / 6 * sqrt(1/2), one on the canvas and one off it.
        bar = plane((10, 0.05), (5, 0, 0), (0, 0, 45), id="e")
        self.check(flat([bar]), "visible")
        answer = Scene(flat([bar], [cover(-9, 4.5, name="w")])).answer("e")
        self.check_open(answer["visibility"], "centroids off the canvas")
        self.assertEqual(answer["occludedBy"], {"known": True, "value": "w"})


class Picks(Case):
    def pick(self, world, x, y):
        return Scene(world).pick(x, y)

    def check_pick(self, world, x, y, value):
        self.assertEqual(self.pick(world, x, y), {"known": True, "value": value})

    def test_entity_ground_and_sky(self):
        world = flat([box((2, 2, 2), id="e")], [cover(-4, 4, -4, 4, z=-3, name="ground")])
        self.check_pick(world, 50, 50, "e")
        self.check_pick(world, 70, 50, None)
        self.check_pick(world, 95, 50, None)

    def test_nearest_wins_even_when_marked(self):
        glass = cover(-4, 4, -4, 4, id="glass", occludes=False)
        self.check_pick(flat([square(), glass]), 50, 50, "glass")
        prop = cover(-4, 4, -4, 4, name="prop")
        self.check_pick(flat([square()], [prop]), 50, 50, None)

    def test_gpu_driven_falls_through(self):
        world = flat([square(), cover(-4, 4, -4, 4, id="g", gpuDriven=True)])
        self.check_pick(world, 50, 50, "e")

    def test_margin(self):
        world = flat([box((2, 2, 2), id="e")])
        for x in (59.5, 60.5):
            self.assertEqual(self.pick(world, x, 50)["reason"], "tie:pick-margin")
        self.check_pick(world, 58.5, 50, "e")
        self.check_pick(world, 61.5, 50, None)
        # Near the corner the distance is Euclidean.
        self.check_pick(world, 60.8, 39.2, None)

    def test_canvas_offset(self):
        world = flat([box((2, 2, 2), id="e")], canvas={"left": 100, "top": 200})
        self.check_pick(world, 150, 250, "e")
        self.check_open(self.pick(world, 50, 50), "pick outside the canvas")

    def test_hidden_entity(self):
        world = flat([square(), cover(-4, 0, -4, 4, id="h", visible=False)])
        self.check_open(self.pick(world, 40, 50), "hidden entities")
        self.check_pick(world, 60, 50, "e")
        behind = flat([square(), cover(-4, 4, -4, 4, z=-2, id="h", visible=False)])
        self.check_pick(behind, 50, 50, "e")

    def test_coplanar(self):
        world = flat([square(), cover(-4, 4, -4, 4, z=0, id="b")])
        self.assertEqual(self.pick(world, 50, 50)["reason"], "tie:depth")

    def test_beyond_far_is_open(self):
        world = flat([square()], far=5)
        self.check_open(self.pick(world, 50, 50), "surfaces outside the near-far range")


def random_camera(rng):
    canvas = {"width": rng.randint(100, 2000), "height": rng.randint(100, 1200),
              "dpr": 1, "left": 0, "top": 0}
    distance = rng.choice([5, 30, 600])
    direction = [rng.gauss(0, 1) for _ in range(3)]
    size = math.hypot(*direction)
    spec = {"position": [distance * d / size for d in direction],
            "target": [rng.uniform(-1, 1) for _ in range(3)], "near": 0.1, "far": 5000}
    if rng.random() < 0.3:
        spec.update(type="orthographic", halfHeight=rng.uniform(1, 20))
    else:
        spec.update(type="perspective", fov=rng.choice([1, 30, 60, 90, 170]))
    return Camera(spec, canvas)


def random_transform(rng):
    return transform_matrix(at(
        [rng.uniform(-2, 2) for _ in range(3)], [rng.uniform(-180, 180) for _ in range(3)],
        [rng.choice([-1, 1]) * rng.uniform(0.2, 3) for _ in range(3)],
    ))


def as_mesh(geometry, camera, matrix):
    """The same convex surface through the general mesh path."""
    source = Surface(camera, geometry, matrix)
    if geometry["type"] == "box":
        half = [s / 2 for s in geometry["size"]]
        vertices = [[h if i >> a & 1 else -h for a, h in enumerate(half)] for i in range(8)]
    else:
        x, y = (s / 2 for s in geometry["size"])
        vertices = [[-x, -y, 0], [x, -y, 0], [x, y, 0], [-x, y, 0]]
    indices = [t for a, b, c, d in source.faces for t in ((a, b, c), (a, c, d))]
    return Surface(camera, {"type": "mesh", "vertices": vertices, "indices": indices}, matrix)


class CrossChecks(unittest.TestCase):
    """Rays, projection and outlines computed in different ways must agree."""

    def test_project_then_cast_recovers_the_point(self):
        rng = random.Random(7)
        recovered = 0
        for _ in range(1500):
            camera = random_camera(rng)
            matrix = compose(random_transform(rng), random_transform(rng))
            geometry = rng.choice([
                {"type": "box", "size": [rng.uniform(0.2, 2) for _ in range(3)]},
                {"type": "plane", "size": [rng.uniform(0.2, 2) for _ in range(2)]},
            ])
            surface = Surface(camera, geometry, matrix)
            face = rng.choice(surface.faces)
            a, b, _, d = (surface.vertices[i] for i in face)
            u, v = rng.uniform(0.05, 0.95), rng.uniform(0.05, 0.95)
            point = [p + u * (q - p) + v * (r - p) for p, q, r in zip(a, b, d)]
            if point[2] < 0.2:
                continue
            rx, ry = camera.ray(*camera.project(point))
            # Aim the search just before the point, past any nearer face.
            depth = surface.hit(rx, ry, point[2] * (1 - 1e-7), math.inf)
            self.assertIsNotNone(depth)
            grazing = 1e-6 * point[2]
            self.assertAlmostEqual(depth, point[2], delta=grazing)
            reached = (rx * depth, ry * depth) if camera.perspective else (rx, ry)
            self.assertAlmostEqual(reached[0], point[0], delta=grazing * (1 + abs(rx)))
            self.assertAlmostEqual(reached[1], point[1], delta=grazing * (1 + abs(ry)))
            recovered += 1
        self.assertGreater(recovered, 1000)

    def test_convex_and_mesh_paths_agree(self):
        rng = random.Random(11)
        hits = near_edges = 0
        for _ in range(400):
            camera = random_camera(rng)
            matrix = compose(random_transform(rng), random_transform(rng))
            geometry = rng.choice([
                {"type": "box", "size": [rng.uniform(0.2, 2) for _ in range(3)]},
                {"type": "plane", "size": [rng.uniform(0.2, 2) for _ in range(2)]},
            ])
            solid = Surface(camera, geometry, matrix)
            general = as_mesh(geometry, camera, matrix)
            if solid.z_min < 0.1:
                continue
            x0, y0, x1, y1 = solid.extent
            for _ in range(20):
                px, py = rng.uniform(x0, x1), rng.uniform(y0, y1)
                if solid.outline_depths(px, py, 1e-6):
                    continue
                ray = camera.ray(px, py)
                first, second = (s.hit(*ray, 0, math.inf) for s in (solid, general))
                self.assertEqual(first is None, second is None)
                if first is not None:
                    self.assertAlmostEqual(first, second, delta=1e-8 * first)
                    hits += 1
                margin = (x1 - x0) / 50
                a, b = (bool(s.outline_depths(px, py, margin)) for s in (solid, general))
                self.assertEqual(a, b)
                near_edges += a
        self.assertGreater(hits, 1000)
        self.assertGreater(near_edges, 100)

    def test_outline_is_where_hits_begin(self):
        """Crossing the outline flips a hit; staying clear of it does not."""
        rng = random.Random(3)
        for _ in range(400):
            camera = random_camera(rng)
            geometry = {"type": "box", "size": [rng.uniform(0.2, 2) for _ in range(3)]}
            surface = Surface(camera, geometry, random_transform(rng))
            if surface.z_min < 0.1:
                continue
            x0, y0, x1, y1 = surface.extent
            px, py = rng.uniform(x0, x1), rng.uniform(y0, y1)
            radius = rng.uniform(0, 0.3) * min(x1 - x0, y1 - y0)
            around = [
                surface.hit(*camera.ray(px + radius * math.cos(a), py + radius * math.sin(a)),
                            0, math.inf) is None
                for a in (k * math.tau / 720 for k in range(720))
            ]
            here = surface.hit(*camera.ray(px, py), 0, math.inf) is None
            if any(a != here for a in around):
                self.assertTrue(surface.outline_depths(px, py, radius * (1 + 1e-9)))
            elif not surface.outline_depths(px, py, radius * 1.01):
                self.assertEqual(set(around), {here})

    def test_frustum_against_sampled_points(self):
        """A box holding a point inside the frustum is never called missed, and
        a box called met has such a point (found by dense sampling)."""
        rng = random.Random(5)
        met = missed = 0
        for _ in range(400):
            camera = random_camera(rng)
            half_x = camera.width / 2 / camera.scale
            half_y = camera.height / 2 / camera.scale
            reach = rng.uniform(1, 40)
            depth = rng.uniform(camera.near, reach)
            grow = depth if camera.perspective else 1
            local = (rng.uniform(-3, 3) * half_x * grow, rng.uniform(-3, 3) * half_y * grow, depth)
            centre = [
                p + local[0] * r + local[1] * u + local[2] * f
                for p, r, u, f in zip(camera.position, camera.right, camera.up, camera.forward)
            ]
            half = [rng.uniform(0.1, 2) * half_y * grow for _ in range(3)]
            low = [c - h for c, h in zip(centre, half)]
            high = [c + h for c, h in zip(centre, half)]
            corners = [
                camera.view([high[a] if i >> a & 1 else low[a] for a in range(3)])
                for i in range(8)
            ]
            rect = None
            if min(c[2] for c in corners) >= camera.near:
                xs, ys = zip(*map(camera.project, corners))
                rect = (min(xs), min(ys), max(xs), max(ys))
            miss = camera.misses_box(low, high, corners, rect)
            found = False
            for _ in range(3000):
                x, y, z = camera.view([rng.uniform(a, b) for a, b in zip(low, high)])
                g = z if camera.perspective else 1
                if (camera.near < z < camera.far and abs(x) < half_x * g and abs(y) < half_y * g):
                    found = True
                    break
            if miss:
                self.assertFalse(found)
            missed += miss
            met += found
        self.assertGreater(met, 50)
        self.assertGreater(missed, 50)


def scattered(rng, count):
    """Randomly turned boxes over a ground that passes under the camera."""
    entities = [
        box([rng.uniform(0.2, 2) for _ in range(3)],
            (rng.uniform(-6, 6), rng.uniform(-3, 3), rng.uniform(-6, 6)),
            [rng.uniform(0, 360) for _ in range(3)], id=f"b{i}")
        for i in range(count)
    ]
    ground = plane((60, 60), (0, -3, 0), (-90, 0, 0), name="ground")
    return deep(entities, [ground], position=[0, 2, 14], fov=rng.choice([1, 45, 90, 170]))


class Culling(unittest.TestCase):
    def test_screen_culling_changes_no_answer(self):
        rng = random.Random(13)
        worlds = [scattered(rng, 20) for _ in range(15)]
        points = [(rng.uniform(0, 800), rng.uniform(0, 800)) for _ in range(20)]

        def answers():
            scenes = [Scene(w) for w in worlds]
            return [([s.answer(i) for i in s.entities], [s.pick(*p) for p in points])
                    for s in scenes]

        culled = answers()
        with mock.patch.object(Surface, "within", lambda *_: True), \
                mock.patch.object(Surface, "overlaps", lambda *_: True):
            self.assertEqual(answers(), culled)


def crowd(count):
    """A grid of boxes seen at a low angle, so that many overlap on screen."""
    entities = [
        box((1, 1 + i % 3, 1), ((i % 8 - 3.5) * 1.6, 0, -(i // 8) * 1.7), (0, 13 * i, 0),
            id=f"b{i}")
        for i in range(count)
    ]
    ground = plane((60, 60), (0, -2, 0), (-90, 0, 0), name="ground")
    return deep(entities, [ground], position=[1, 2, 9], fov=50)


class Server(unittest.TestCase):
    def test_line_protocol(self):
        world = flat([square(), box((1, 1, 1), (20, 0, 0), id="\u00e9")])
        lines = [
            json.dumps({"world": world, "picks": [[50, 50]]}, ensure_ascii=False),
            "not json",
            json.dumps({"world": {}}),
            json.dumps({"world": world, "only": ["\u00e9"]}, ensure_ascii=False),
            json.dumps({"world": world, "only": ["nobody"]}),
            json.dumps({"world": world, "only": [],
                        "margins": {"pickInterior": 30}, "picks": [[50, 50]]}),
        ]
        run = subprocess.run(
            [sys.executable, os.path.join(HERE, "twin.py")], cwd=tempfile.gettempdir(),
            input=("\n".join(lines) + "\n").encode("utf-8"), stdout=subprocess.PIPE, check=True,
        )
        self.assertNotIn(b"\r", run.stdout)
        replies = [json.loads(line) for line in run.stdout.decode("utf-8").splitlines()]
        self.assertEqual(len(replies), len(lines))
        self.assertEqual(sorted(replies[0]["entities"]), ["e", "\u00e9"])
        self.assertEqual(replies[0]["picks"], [{"known": True, "value": "e"}])
        for index in (1, 2, 4):
            self.assertEqual(list(replies[index]), ["error"])
        self.assertEqual(list(replies[3]["entities"]), ["\u00e9"])
        self.assertEqual(replies[5]["picks"][0]["reason"], "tie:pick-margin")

    def test_forty_entities_are_fast(self):
        world = crowd(40)
        times = []
        for _ in range(5):
            start = time.perf_counter()
            scene = Scene(world)
            for entity_id in scene.entities:
                scene.answer(entity_id)
            times.append(time.perf_counter() - start)
        self.assertLess(min(times), 2)

    def test_bad_worlds_are_refused(self):
        looped = [{"id": "a", "transform": at(), "parent": "a"}]
        for world in (
            flat([square(), square()]),
            flat([square(parent="nowhere")]),
            flat([square(parent="a")], groups=looped),
            flat([square()], position=[0, 10, 0]),
            flat([mesh([[0, 0, 0]], [[0, 1, 2]], id="e")]),
        ):
            with self.assertRaises(ValueError):
                Scene(world)


if __name__ == "__main__":
    unittest.main()
