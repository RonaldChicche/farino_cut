import math
from collections.abc import Callable, Collection
from dataclasses import dataclass

from pydantic import BaseModel

from server.geometry import model as geo
from server.geometry.model import Contour, Segment
from server.geometry.order import check_contours, contour_depths, cut_order
from server.geometry.placement import fits_table
from server.planning import steps as st
from server.planning.estimate import (
    PLUNGE_SPEED_MM_S,
    TRAVEL_SPEED_MM_S,
    cut_length_mm,
    estimate_time_s,
)
from server.recipes.models import MaterialRecipe, ToolRecipe

TANGENT_DEG = 0.5
TANGENT_BLEND_FACTOR = 10.0
TANGENT_BLEND_MAX_MM = 1.0
TINY_SAGITTA_MM = 0.005
COLLINEAR_MM = 0.005
MERGE_MAX_TURN_DEG = 0.5
MIN_SEGMENT_MM = 1e-6


class PlanError(ValueError):
    """El trabajo no se puede planear con la configuración dada."""


class Summary(BaseModel):
    length_mm: float
    time_s: float
    contours: int
    fits_table: bool


class PlanContour(BaseModel):
    k: int
    contour_id: str
    material_id: str
    tool_recipe_id: str
    feed_mm_s: float


class Plan(BaseModel):
    steps: list[st.Step]
    summary: Summary
    warnings: list[str]
    skipped_open: list[str]
    contours: list[PlanContour]
    tool_recipe_id: str | None


@dataclass
class _Cut:
    material: MaterialRecipe
    tool: ToolRecipe
    segments: list[Segment]


def plan(
    contours: list[Contour],
    layer_recipes: dict[str, str],
    materials: list[MaterialRecipe],
    tools: list[ToolRecipe],
    table_size: tuple[float, float],
    confirm_open: Collection[str] = (),
) -> Plan:
    """Contornos ya colocados sobre la mesa. Devuelve los pasos de corte y el resumen."""
    warnings: list[str] = []
    skipped_open = [cid for cid in check_contours(contours)["open_contours"] if cid not in confirm_open]
    warnings += [f"contorno abierto {cid}: no se corta sin confirmación" for cid in skipped_open]

    materials_by_id = {m.id: m for m in materials}
    tools_by_id = {t.id: t for t in tools}
    candidates = [c for c in contours if c.closed or c.id in confirm_open]
    warnings += [
        f"contorno abierto {c.id} confirmado: se corta sin volver al punto inicial"
        for c in candidates
        if not c.closed
    ]
    depths = contour_depths(candidates)

    cuts: dict[str, _Cut] = {}
    for c in candidates:
        recipe_id = layer_recipes.get(c.layer)
        if recipe_id is None:
            warnings.append(f"contorno {c.id} (capa {c.layer}) sin receta asignada: no se corta")
            continue
        material = materials_by_id.get(recipe_id)
        if material is None:
            warnings.append(f"receta de material {recipe_id} no existe: no se corta {c.id}")
            continue
        tool = tools_by_id.get(material.tool_recipe_id)
        if tool is None:
            warnings.append(f"receta de herramienta de {material.id} no existe: no se corta {c.id}")
            continue
        segments, gap = _cut_segments(c, depths[c.id])
        if gap:
            warnings.append(f"contorno {c.id} no cierra: se añade una línea al punto inicial")
        if not segments:
            warnings.append(f"contorno {c.id} sin tramos cortables")
            continue
        cuts[c.id] = _Cut(material=material, tool=tool, segments=segments)

    order = [cid for cid in cut_order(candidates) if cid in cuts]
    if not order:
        return Plan(
            steps=[],
            summary=Summary(length_mm=0.0, time_s=0.0, contours=0, fits_table=True),
            warnings=warnings,
            skipped_open=skipped_open,
            contours=[],
            tool_recipe_id=None,
        )

    tool_ids = sorted({cuts[cid].tool.id for cid in order})
    if len(tool_ids) > 1:
        raise PlanError(f"un trabajo usa una sola herramienta; el plan pide: {', '.join(tool_ids)}")

    steps: list[st.Step] = []
    for k, cid in enumerate(order):
        _emit_contour(steps, k, cuts[cid])

    cut_contours = [c for c in candidates if c.id in cuts]
    fits = fits_table(cut_contours, table_size)
    if not fits:
        warnings.append("algún contorno queda fuera de la mesa")

    feeds = {k: cuts[cid].material.feed_mm_s for k, cid in enumerate(order)}
    return Plan(
        steps=steps,
        summary=Summary(
            length_mm=cut_length_mm(steps),
            time_s=estimate_time_s(steps, feeds, TRAVEL_SPEED_MM_S, PLUNGE_SPEED_MM_S),
            contours=len(order),
            fits_table=fits,
        ),
        warnings=warnings,
        skipped_open=skipped_open,
        contours=[
            PlanContour(
                k=k,
                contour_id=cid,
                material_id=cuts[cid].material.id,
                tool_recipe_id=cuts[cid].tool.id,
                feed_mm_s=cuts[cid].material.feed_mm_s,
            )
            for k, cid in enumerate(order)
        ],
        tool_recipe_id=tool_ids[0],
    )


def _cut_segments(contour: Contour, depth: int) -> tuple[list[Segment], bool]:
    """Tramos de corte (solo línea y arco) y si hubo que cerrar el contorno."""
    segments = list(contour.segments)
    gap = False
    if contour.closed:
        gap = math.dist(geo.segment_end(segments[-1]), geo.segment_start(segments[0])) > MIN_SEGMENT_MM
        if gap:
            segments.append(geo.Line(a=geo.segment_end(segments[-1]), b=geo.segment_start(segments[0])))
        closed = contour.model_copy(update={"segments": segments})
        segments = list(geo.orient(closed, ccw=depth % 2 == 0).segments)

    segments = [s for s in segments if geo.segment_length(s) > MIN_SEGMENT_MM]
    segments = [part for s in segments for part in _as_arcs_or_lines(s)]
    segments = [_tiny_arc_as_line(s) for s in segments]
    return _merge_collinear(segments), gap


def _as_arcs_or_lines(seg: Segment) -> list[Segment]:
    # Un círculo completo se emite como dos arcos de 180°: el sentido lo da la vía.
    if not isinstance(seg, geo.Circle):
        return [seg]
    return [
        geo.Arc(c=seg.c, r=seg.r, start=0.0, end=180.0, ccw=seg.ccw),
        geo.Arc(c=seg.c, r=seg.r, start=180.0, end=0.0, ccw=seg.ccw),
    ]


def _tiny_arc_as_line(seg: Segment) -> Segment:
    if not isinstance(seg, geo.Arc):
        return seg
    half = math.radians(geo.arc_sweep_deg(seg)) / 2
    sagitta = seg.r * (1 - math.cos(half))
    if sagitta < TINY_SAGITTA_MM:
        return geo.Line(a=geo.segment_start(seg), b=geo.segment_end(seg))
    return seg


def _merge_collinear(segments: list[Segment]) -> list[Segment]:
    merged: list[Segment] = []
    run: list[geo.Line] = []
    for seg in segments:
        if isinstance(seg, geo.Line) and run and _can_extend(run, seg):
            run.append(seg)
            continue
        merged += _flush(run)
        run = []
        if isinstance(seg, geo.Line):
            run = [seg]
        else:
            merged.append(seg)
    return merged + _flush(run)


def _flush(run: list[geo.Line]) -> list[Segment]:
    if len(run) <= 1:
        return list(run)
    return [geo.Line(a=run[0].a, b=run[-1].b)]


def _can_extend(run: list[geo.Line], seg: geo.Line) -> bool:
    first = run[0]
    if _angle_deg(geo.segment_dir_start(first), geo.segment_dir_start(seg)) >= MERGE_MAX_TURN_DEG:
        return False
    merged = geo.Line(a=first.a, b=seg.b)
    points = [first.a, *(line.b for line in run), seg.b]
    return all(_distance_to_line(p, merged) <= COLLINEAR_MM for p in points)


def _distance_to_line(p: geo.Point, line: geo.Line) -> float:
    ux, uy = geo.segment_dir_start(line)
    dx, dy = p[0] - line.a[0], p[1] - line.a[1]
    return abs(ux * dy - uy * dx)


def _emit_contour(steps: list[st.Step], k: int, cut: _Cut) -> None:
    segments = cut.segments
    material, tool = cut.material, cut.tool

    _add(steps, st.Lift, k, z=material.safe_z)
    _add(steps, st.Travel, k, to=geo.segment_start(segments[0]))
    _add(steps, st.Plunge, k, z=material.pierce_z)
    _add(steps, st.ToolOn, k)
    _add(steps, st.Wait, k, ms=material.pierce_delay_ms + tool.on_delay_ms)
    _add(steps, st.Plunge, k, z=material.cut_z)

    blends = _blends(segments, material.corner_tolerance_mm)
    for seg, blend in zip(segments, blends):
        if isinstance(seg, geo.Line):
            _add(steps, st.Line, k, to=geo.segment_end(seg), blend=blend)
        else:
            _add(
                steps,
                st.Arc,
                k,
                via=geo.arc_midpoint(seg),
                to=geo.segment_end(seg),
                blend=blend,
            )

    _add(steps, st.ToolOff, k)
    _add(steps, st.Wait, k, ms=tool.off_delay_ms)
    _add(steps, st.Lift, k, z=material.safe_z)


def _add(steps: list[st.Step], cls: Callable[..., st.Step], contour: int, **fields: object) -> None:
    steps.append(cls(i=len(steps), contour=contour, **fields))


def _blends(segments: list[Segment], corner_tol: float) -> list[float]:
    # El último tramo se detiene: después va tool_off.
    junctions = [_junction_blend(a, b, corner_tol) for a, b in zip(segments, segments[1:])]
    return [*junctions, 0.0]


def _junction_blend(a: Segment, b: Segment, corner_tol: float) -> float:
    if _angle_deg(geo.segment_dir_end(a), geo.segment_dir_start(b)) < TANGENT_DEG:
        value = min(corner_tol * TANGENT_BLEND_FACTOR, TANGENT_BLEND_MAX_MM)
    else:
        value = corner_tol
    # Nunca más de la mitad del tramo más corto de la unión.
    return min(value, 0.5 * min(geo.segment_length(a), geo.segment_length(b)))


def _angle_deg(u: geo.Point, v: geo.Point) -> float:
    dot = max(-1.0, min(1.0, u[0] * v[0] + u[1] * v[1]))
    return math.degrees(math.acos(dot))
