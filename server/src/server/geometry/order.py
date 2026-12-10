import math
from collections.abc import Sequence

from server.geometry.model import (
    Arc,
    Circle,
    Contour,
    Line,
    Point,
    arc_sweep_deg,
    contour_end,
    contour_start,
    polar,
)

SAGITTA_MM = 0.01


def contour_depths(contours: Sequence[Contour]) -> dict[str, int]:
    polygons = {c.id: _sample(c) for c in contours if c.closed}
    return {
        c.id: sum(
            1 for oid, poly in polygons.items() if oid != c.id and _inside(contour_start(c), poly)
        )
        for c in contours
    }


def check_contours(contours: Sequence[Contour], start: Point = (0.0, 0.0)) -> dict[str, list[str]]:
    depth = contour_depths(contours)
    by_id = {c.id: c for c in contours}
    order: list[str] = []
    pos = start
    for level in sorted(set(depth.values()), reverse=True):
        pending = [cid for cid in by_id if depth[cid] == level]
        while pending:
            cid = min(pending, key=lambda k: math.dist(pos, contour_start(by_id[k])))
            pending.remove(cid)
            order.append(cid)
            pos = contour_end(by_id[cid])
    return {"order": order, "open_contours": [c.id for c in contours if not c.closed]}


def cut_order(contours: Sequence[Contour], start: Point = (0.0, 0.0)) -> list[str]:
    return check_contours(contours, start)["order"]


def _steps(r: float, sweep_deg: float) -> int:
    delta = 2 * math.acos(max(-1.0, 1 - SAGITTA_MM / r))
    return max(2, math.ceil(math.radians(sweep_deg) / delta))


def _sample(contour: Contour) -> list[Point]:
    points: list[Point] = []
    for seg in contour.segments:
        if isinstance(seg, Line):
            points.append(seg.a)
        elif isinstance(seg, Arc):
            sweep = arc_sweep_deg(seg)
            steps = _steps(seg.r, sweep)
            sign = 1.0 if seg.ccw else -1.0
            points.extend(
                polar(seg.c, seg.r, seg.start + sign * sweep * k / steps) for k in range(steps)
            )
        else:
            steps = _steps(seg.r, 360.0)
            points.extend(polar(seg.c, seg.r, 360.0 * k / steps) for k in range(steps))
    return points


def _inside(point: Point, poly: list[Point]) -> bool:
    x, y = point
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside
