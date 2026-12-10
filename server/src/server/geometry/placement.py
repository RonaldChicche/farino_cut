import math
from collections.abc import Sequence

from pydantic import BaseModel

from server.geometry.model import Arc, Circle, Contour, Line, Point, Segment, bounds_of


class Placement(BaseModel):
    dx: float = 0.0
    dy: float = 0.0
    rot_deg: float = 0.0


def place_contours(contours: Sequence[Contour], placement: Placement) -> list[Contour]:
    return [
        c.model_copy(update={"segments": [_place_segment(s, placement) for s in c.segments]})
        for c in contours
    ]


def fits_table(
    contours: Sequence[Contour],
    size_mm: tuple[float, float],
    placement: Placement | None = None,
) -> bool:
    placed = place_contours(contours, placement or Placement())
    bounds = bounds_of(placed)
    if bounds is None:
        return True
    return bounds[0] >= 0 and bounds[1] >= 0 and bounds[2] <= size_mm[0] and bounds[3] <= size_mm[1]


def _place_point(p: Point, placement: Placement) -> Point:
    rad = math.radians(placement.rot_deg)
    cos, sin = math.cos(rad), math.sin(rad)
    x, y = p
    return (cos * x - sin * y + placement.dx, sin * x + cos * y + placement.dy)


def _place_segment(seg: Segment, placement: Placement) -> Segment:
    if isinstance(seg, Line):
        return Line(a=_place_point(seg.a, placement), b=_place_point(seg.b, placement))
    if isinstance(seg, Arc):
        return Arc(
            c=_place_point(seg.c, placement),
            r=seg.r,
            start=seg.start + placement.rot_deg,
            end=seg.end + placement.rot_deg,
            ccw=seg.ccw,
        )
    return Circle(c=_place_point(seg.c, placement), r=seg.r, ccw=seg.ccw)
