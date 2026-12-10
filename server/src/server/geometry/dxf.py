import io
import logging
import math
from collections.abc import Iterable, Iterator
from pathlib import Path

import ezdxf
import ezdxf.units
from ezdxf import recover
from ezdxf.entities import DXFEntity
from ezdxf.lldxf.const import DXFStructureError

from server.geometry.join import join_contours
from server.geometry.model import (
    Arc,
    Circle,
    Contour,
    Document,
    Line,
    Point,
    Segment,
    make_document,
    polar,
)

log = logging.getLogger(__name__)

APPROX_TOLERANCE_MM = 0.05
MAX_INSERT_DEPTH = 8
_EPS = 1e-9
_UNIT_NAMES = {1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m"}
_UNIT_CODES = {name: code for code, name in _UNIT_NAMES.items()}


def read_dxf(
    source: str | Path | bytes,
    doc_id: str = "d1",
    name: str = "",
    units: str | None = None,
) -> Document:
    dwg = _load(source)
    if units is None:
        units_name = _UNIT_NAMES.get(int(dwg.units or 0), "mm")
    elif units in _UNIT_CODES:
        units_name = units
    else:
        raise ValueError(f"Unidades no soportadas: {units}")
    factor = ezdxf.units.conversion_factor(_UNIT_CODES[units_name], ezdxf.units.MM)
    tolerance = APPROX_TOLERANCE_MM / factor

    skipped = [0]
    pieces: list[Contour] = []
    for entity in _visible(dwg.modelspace(), dwg.layers, "0", 0, skipped):
        pieces.extend(_scale(c, factor) for c in _entity_contours(entity, tolerance))
    contours = [
        c.model_copy(update={"id": f"c{i}"})
        for i, c in enumerate(join_contours(pieces), start=1)
    ]
    return make_document(doc_id, name, contours, units=units_name, skipped=skipped[0])


def _load(source: str | Path | bytes):
    try:
        if isinstance(source, bytes):
            dwg, _ = recover.read(io.BytesIO(source))
        else:
            dwg, _ = recover.readfile(source)
    except DXFStructureError as exc:
        log.exception("DXF ilegible")
        raise ValueError("El archivo DXF no es válido o no se pudo leer.") from exc
    return dwg


def _hidden(entity: DXFEntity, layers) -> bool:
    if entity.dxf.get("invisible", 0):
        return True
    name = entity.dxf.layer
    if not layers.has_entry(name):
        return False
    layer = layers.get(name)
    return layer.is_off() or layer.is_frozen()


def _visible(
    entities: Iterable[DXFEntity], layers, parent_layer: str, depth: int, skipped: list[int]
) -> Iterator[DXFEntity]:
    for entity in entities:
        if _hidden(entity, layers):
            skipped[0] += 1
            continue
        if entity.dxftype() != "INSERT":
            yield entity
            continue
        if depth >= MAX_INSERT_DEPTH:
            continue
        layer = entity.dxf.layer if entity.dxf.layer != "0" else parent_layer
        copies = list(entity.multi_insert()) if entity.mcount > 1 else [entity]
        for insert in copies:
            children = list(insert.virtual_entities())
            for child in children:
                if child.dxf.layer == "0":
                    child.dxf.layer = layer
            yield from _visible(children, layers, layer, depth + 1, skipped)


def _entity_contours(entity: DXFEntity, tolerance: float) -> list[Contour]:
    kind = entity.dxftype()
    layer = entity.dxf.layer
    if kind == "LINE":
        start, end = _xy(entity.dxf.start), _xy(entity.dxf.end)
        return _wrap(layer, [Line(a=start, b=end)], closed=False) if math.dist(start, end) >= _EPS else []
    if kind == "SPLINE" or kind == "ELLIPSE":
        return _flat_contour(layer, entity.flattening(tolerance))

    ocs = entity.ocs()
    mirrored = ocs.uz.z < 0
    if kind == "ARC":
        center, radius = entity.dxf.center, entity.dxf.radius
        start, end = entity.dxf.start_angle, entity.dxf.end_angle
        if radius <= _EPS:
            return []
        if (end - start) % 360.0 == 0:
            return _wrap(layer, [Circle(c=_wcs(ocs, center), r=radius)], closed=True)
        return _wrap(layer, [_arc_wcs(ocs, center, radius, start, end, mirrored)], closed=False)
    if kind == "CIRCLE":
        if entity.dxf.radius <= _EPS:
            return []
        return _wrap(layer, [Circle(c=_wcs(ocs, entity.dxf.center), r=entity.dxf.radius)], closed=True)
    if kind == "LWPOLYLINE":
        verts = [
            (*_wcs(ocs, (x, y), entity.dxf.elevation), -b if mirrored else b)
            for x, y, _, _, b in entity.get_points(format="xyseb")
        ]
        return _bulge_contour(layer, verts, entity.closed)
    if kind == "POLYLINE":
        verts = [
            (*_wcs(ocs, v.dxf.location), -v.dxf.bulge if mirrored else v.dxf.bulge)
            for v in entity.vertices
        ]
        return _bulge_contour(layer, verts, entity.is_closed)
    return []


def _xy(vec) -> Point:
    return (float(vec[0]), float(vec[1]))


def _wcs(ocs, p, z: float = 0.0) -> Point:
    v = ocs.to_wcs((p[0], p[1], z if len(p) < 3 else p[2]))
    return (float(v.x), float(v.y))


def _angle_deg(p: Point, c: Point) -> float:
    return math.degrees(math.atan2(p[1] - c[1], p[0] - c[0])) % 360.0


def _arc_wcs(ocs, center, radius: float, start: float, end: float, mirrored: bool) -> Arc:
    c = _wcs(ocs, center)
    if not mirrored:
        return Arc(c=c, r=radius, start=start, end=end, ccw=True)
    # Con extrusión -Z el sentido antihorario de la OCS es horario en la WCS.
    s_pt = _wcs(ocs, polar((center[0], center[1]), radius, start), center[2])
    e_pt = _wcs(ocs, polar((center[0], center[1]), radius, end), center[2])
    return Arc(c=c, r=radius, start=_angle_deg(e_pt, c), end=_angle_deg(s_pt, c), ccw=True)


def _scale(contour: Contour, factor: float) -> Contour:
    if factor == 1.0:
        return contour
    segments: list[Segment] = []
    for seg in contour.segments:
        if isinstance(seg, Line):
            segments.append(Line(a=_mul(seg.a, factor), b=_mul(seg.b, factor)))
        elif isinstance(seg, Arc):
            segments.append(seg.model_copy(update={"c": _mul(seg.c, factor), "r": seg.r * factor}))
        else:
            segments.append(seg.model_copy(update={"c": _mul(seg.c, factor), "r": seg.r * factor}))
    return contour.model_copy(update={"segments": segments})


def _mul(p: Point, f: float) -> Point:
    return (p[0] * f, p[1] * f)


def _wrap(layer: str, segments: list[Segment], closed: bool, approx: bool = False) -> list[Contour]:
    if not segments:
        return []
    return [Contour(id="", layer=layer, closed=closed, segments=segments, approx=approx)]


def _bulge_contour(layer: str, verts: list[tuple[float, float, float]], closed: bool) -> list[Contour]:
    count = len(verts) if closed else len(verts) - 1
    segments: list[Segment] = []
    for i in range(max(count, 0)):
        x1, y1, bulge = verts[i]
        x2, y2, _ = verts[(i + 1) % len(verts)]
        seg = _bulge_segment((x1, y1), (x2, y2), bulge)
        if seg is not None:
            segments.append(seg)
    return _wrap(layer, segments, closed)


def _bulge_segment(p1: Point, p2: Point, bulge: float) -> Segment | None:
    chord = math.dist(p1, p2)
    if chord < _EPS:
        return None
    if abs(bulge) < _EPS:
        return Line(a=p1, b=p2)
    half = chord / 2
    mid = ((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2)
    nx, ny = -(p2[1] - p1[1]) / chord, (p2[0] - p1[0]) / chord
    offset = half * (1 - bulge * bulge) / (2 * bulge)
    center = (mid[0] + nx * offset, mid[1] + ny * offset)
    radius = half * (1 + bulge * bulge) / (2 * abs(bulge))
    start = math.degrees(math.atan2(p1[1] - center[1], p1[0] - center[0]))
    end = math.degrees(math.atan2(p2[1] - center[1], p2[0] - center[0]))
    return Arc(c=center, r=radius, start=start, end=end, ccw=bulge > 0)


def _flat_contour(layer: str, points) -> list[Contour]:
    pts = [_xy(p) for p in points]
    closed = len(pts) > 2 and math.dist(pts[0], pts[-1]) < 1e-6
    if closed:
        pts = pts[:-1]
    count = len(pts) if closed else len(pts) - 1
    segments: list[Segment] = []
    for i in range(max(count, 0)):
        a, b = pts[i], pts[(i + 1) % len(pts)]
        if math.dist(a, b) > _EPS:
            segments.append(Line(a=a, b=b))
    return _wrap(layer, segments, closed, approx=True)
