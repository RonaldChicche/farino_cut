import math
from collections.abc import Iterable
from typing import Annotated, Literal

from pydantic import BaseModel, Field

Point = tuple[float, float]
Bounds = tuple[float, float, float, float]


class Line(BaseModel):
    type: Literal["line"] = "line"
    a: Point
    b: Point


class Arc(BaseModel):
    type: Literal["arc"] = "arc"
    c: Point
    r: float = Field(gt=0)
    start: float
    end: float
    ccw: bool = True


class Circle(BaseModel):
    type: Literal["circle"] = "circle"
    c: Point
    r: float = Field(gt=0)
    ccw: bool = True


Segment = Annotated[Line | Arc | Circle, Field(discriminator="type")]


class Contour(BaseModel):
    id: str
    layer: str = "0"
    closed: bool
    segments: list[Segment] = Field(min_length=1)
    approx: bool = False


class Document(BaseModel):
    id: str
    name: str = ""
    contours: list[Contour] = Field(default_factory=list)
    layers: list[str] = Field(default_factory=list)
    bounds: Bounds | None = None
    units: str = "mm"
    skipped: int = 0


def polar(c: Point, r: float, deg: float) -> Point:
    rad = math.radians(deg)
    return (c[0] + r * math.cos(rad), c[1] + r * math.sin(rad))


def arc_sweep_deg(arc: Arc) -> float:
    delta = arc.end - arc.start if arc.ccw else arc.start - arc.end
    return delta % 360.0


def arc_midpoint(arc: Arc) -> Point:
    sign = 1.0 if arc.ccw else -1.0
    return polar(arc.c, arc.r, arc.start + sign * arc_sweep_deg(arc) / 2)


def segment_length(seg: Segment) -> float:
    if isinstance(seg, Line):
        return math.dist(seg.a, seg.b)
    if isinstance(seg, Arc):
        return seg.r * math.radians(arc_sweep_deg(seg))
    return 2 * math.pi * seg.r


def segment_start(seg: Segment) -> Point:
    if isinstance(seg, Line):
        return seg.a
    if isinstance(seg, Arc):
        return polar(seg.c, seg.r, seg.start)
    return (seg.c[0] + seg.r, seg.c[1])


def segment_end(seg: Segment) -> Point:
    if isinstance(seg, Line):
        return seg.b
    if isinstance(seg, Arc):
        return polar(seg.c, seg.r, seg.end)
    return segment_start(seg)


def segment_bounds(seg: Segment) -> Bounds:
    if isinstance(seg, Circle):
        x, y = seg.c
        return (x - seg.r, y - seg.r, x + seg.r, y + seg.r)
    if isinstance(seg, Line):
        pts: list[Point] = [seg.a, seg.b]
    else:
        pts = [segment_start(seg), segment_end(seg)]
        sign = 1.0 if seg.ccw else -1.0
        sweep = arc_sweep_deg(seg)
        for angle in (0.0, 90.0, 180.0, 270.0):
            if sign * (angle - seg.start) % 360.0 <= sweep:
                pts.append(polar(seg.c, seg.r, angle))
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return (min(xs), min(ys), max(xs), max(ys))


def _unit(v: Point) -> Point:
    n = math.hypot(v[0], v[1])
    if n == 0:
        raise ValueError("segmento de longitud cero sin dirección")
    return (v[0] / n, v[1] / n)


def _tangent(theta_deg: float, ccw: bool) -> Point:
    rad = math.radians(theta_deg)
    t = (-math.sin(rad), math.cos(rad))
    return t if ccw else (-t[0], -t[1])


def segment_dir_start(seg: Segment) -> Point:
    if isinstance(seg, Line):
        return _unit((seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]))
    if isinstance(seg, Arc):
        return _tangent(seg.start, seg.ccw)
    return _tangent(0.0, seg.ccw)


def segment_dir_end(seg: Segment) -> Point:
    if isinstance(seg, Line):
        return segment_dir_start(seg)
    if isinstance(seg, Arc):
        return _tangent(seg.end, seg.ccw)
    return _tangent(0.0, seg.ccw)


def _area2_segment(seg: Segment) -> float:
    # Aporte a 2*área firmada: integral de x dy - y dx.
    if isinstance(seg, Line):
        return seg.a[0] * seg.b[1] - seg.b[0] * seg.a[1]
    sign = 1.0 if seg.ccw else -1.0
    cx, cy = seg.c
    r = seg.r
    if isinstance(seg, Arc):
        t0 = math.radians(seg.start)
        t1 = t0 + sign * math.radians(arc_sweep_deg(seg))
    else:
        t0, t1 = 0.0, sign * 2 * math.pi
    return r * r * (t1 - t0) + r * (cx * (math.sin(t1) - math.sin(t0)) - cy * (math.cos(t1) - math.cos(t0)))


def signed_area(contour: Contour) -> float:
    return sum(_area2_segment(s) for s in contour.segments) / 2


def reversed_segment(seg: Segment) -> Segment:
    if isinstance(seg, Line):
        return Line(a=seg.b, b=seg.a)
    if isinstance(seg, Arc):
        return Arc(c=seg.c, r=seg.r, start=seg.end, end=seg.start, ccw=not seg.ccw)
    return Circle(c=seg.c, r=seg.r, ccw=not seg.ccw)


def reversed_contour(contour: Contour) -> Contour:
    segments = [reversed_segment(s) for s in reversed(contour.segments)]
    return contour.model_copy(update={"segments": segments})


def orient(contour: Contour, ccw: bool) -> Contour:
    area = signed_area(contour)
    if area != 0 and (area > 0) != ccw:
        return reversed_contour(contour)
    return contour


def contour_start(contour: Contour) -> Point:
    return segment_start(contour.segments[0])


def contour_end(contour: Contour) -> Point:
    return segment_end(contour.segments[-1])


def union_bounds(boxes: Iterable[Bounds]) -> Bounds | None:
    boxes = list(boxes)
    if not boxes:
        return None
    return (
        min(b[0] for b in boxes),
        min(b[1] for b in boxes),
        max(b[2] for b in boxes),
        max(b[3] for b in boxes),
    )


def contour_bounds(contour: Contour) -> Bounds:
    return union_bounds(segment_bounds(s) for s in contour.segments)  # type: ignore[return-value]


def bounds_of(contours: Iterable[Contour]) -> Bounds | None:
    return union_bounds(contour_bounds(c) for c in contours)


def make_document(
    doc_id: str,
    name: str,
    contours: list[Contour],
    units: str = "mm",
    skipped: int = 0,
) -> Document:
    layers = list(dict.fromkeys(c.layer for c in contours))
    return Document(
        id=doc_id,
        name=name,
        contours=contours,
        layers=layers,
        bounds=bounds_of(contours),
        units=units,
        skipped=skipped,
    )
