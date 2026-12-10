import io
import math
from collections.abc import Sequence

import ezdxf
import ezdxf.units

from server.geometry.model import Arc, Circle, Contour, Document, Line, Point, Segment

_MIN_LENGTH_MM = 1e-9
_FULL_TURN_EPS_DEG = 1e-9


def line(id: str, a: Point, b: Point, layer: str = "0") -> Contour:
    return Contour(id=id, layer=layer, closed=False, segments=[Line(a=a, b=b)])


def polyline(id: str, points: Sequence[Point], closed: bool = False, layer: str = "0") -> Contour:
    pairs = list(zip(points, points[1:]))
    if closed:
        pairs.append((points[-1], points[0]))
    return Contour(
        id=id,
        layer=layer,
        closed=closed,
        segments=[Line(a=a, b=b) for a, b in pairs],
    )


def circle(id: str, c: Point, r: float, layer: str = "0", ccw: bool = True) -> Contour:
    return Contour(id=id, layer=layer, closed=True, segments=[Circle(c=c, r=r, ccw=ccw)])


def arc(
    id: str,
    c: Point,
    r: float,
    start: float,
    end: float,
    ccw: bool = True,
    layer: str = "0",
) -> Contour:
    if abs(end - start) >= 360.0 - _FULL_TURN_EPS_DEG:
        return circle(id, c, r, layer, ccw)
    return Contour(
        id=id,
        layer=layer,
        closed=False,
        segments=[Arc(c=c, r=r, start=start, end=end, ccw=ccw)],
    )


def rect(
    id: str,
    x: float,
    y: float,
    w: float,
    h: float,
    radius: float = 0.0,
    layer: str = "0",
) -> Contour:
    if w <= 0 or h <= 0:
        raise ValueError("El rectángulo necesita ancho y alto positivos.")
    if not 0 <= radius <= min(w, h) / 2:
        raise ValueError("El radio del rectángulo debe estar entre 0 y la mitad del lado menor.")
    if radius == 0:
        return polyline(id, [(x, y), (x + w, y), (x + w, y + h), (x, y + h)], closed=True, layer=layer)

    r = radius
    sides = [
        ((x + r, y), (x + w - r, y)),
        ((x + w, y + r), (x + w, y + h - r)),
        ((x + w - r, y + h), (x + r, y + h)),
        ((x, y + h - r), (x, y + r)),
    ]
    corners = [
        ((x + w - r, y + r), -90.0),
        ((x + w - r, y + h - r), 0.0),
        ((x + r, y + h - r), 90.0),
        ((x + r, y + r), 180.0),
    ]
    segments: list[Segment] = []
    for (a, b), (center, start) in zip(sides, corners):
        if math.dist(a, b) > _MIN_LENGTH_MM:
            segments.append(Line(a=a, b=b))
        segments.append(Arc(c=center, r=r, start=start, end=start + 90.0, ccw=True))
    return Contour(id=id, layer=layer, closed=True, segments=segments)


def export_dxf(document: Document) -> bytes:
    dwg = ezdxf.new("R2010", units=ezdxf.units.MM)
    for contour in document.contours:
        if not dwg.layers.has_entry(contour.layer):
            dwg.layers.add(contour.layer)
    msp = dwg.modelspace()
    for contour in document.contours:
        attribs = {"layer": contour.layer}
        for seg in contour.segments:
            if isinstance(seg, Line):
                msp.add_line(seg.a, seg.b, dxfattribs=attribs)
            elif isinstance(seg, Arc):
                start, end = (seg.start, seg.end) if seg.ccw else (seg.end, seg.start)
                msp.add_arc(seg.c, seg.r, start, end, dxfattribs=attribs)
            else:
                msp.add_circle(seg.c, seg.r, dxfattribs=attribs)
    stream = io.StringIO()
    dwg.write(stream)
    return stream.getvalue().encode("utf-8")
