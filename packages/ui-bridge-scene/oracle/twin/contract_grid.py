"""The counting rules of SB-C3 and SB-C4: where to sample, and what counts mean."""

GRID = 5
MAX_CENTROIDS = 256


def grid_points(x, y, width, height):
    """Cell centres of the 5 x 5 grid laid over a rect, row by row."""
    return [
        (x + (col + 0.5) * width / GRID, y + (row + 0.5) * height / GRID)
        for row in range(GRID)
        for col in range(GRID)
    ]


def centroid_ray_count(triangles):
    """How many centroid rays the fallback casts for a triangle count."""
    return min(triangles, MAX_CENTROIDS)


def half_up_percent(part, whole):
    """100 * part / whole rounded half up, in exact integer arithmetic."""
    return (200 * part + whole) // (2 * whole)


def occluded_percent(blocked, counted):
    """`occludedPct`: None without cover, 1..99 for partial cover, 100 for full."""
    if blocked == 0:
        return None
    if blocked == counted:
        return 100
    return max(1, min(99, half_up_percent(blocked, counted)))


def visibility_from_counts(blocked, counted):
    """`occluded` only when every counted point is blocked."""
    if counted == 0:
        return "unmeasured"
    return "occluded" if blocked == counted else "visible"
