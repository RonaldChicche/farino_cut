import math

import pytest

from server.geometry import model as geo
from server.geometry.drawing import arc, circle, line, rect
from server.geometry.model import Contour
from server.planning import steps as st
from server.planning.estimate import PLUNGE_SPEED_MM_S, TRAVEL_SPEED_MM_S, eta_remaining_s, estimate_time_s
from server.planning.translator import PlanError, plan
from server.recipes.models import MaterialRecipe, ToolRecipe

LASER = ToolRecipe(
    id="laser", name="láser", tool_id=1, do_port=0, do_kind="ctrl_box",
    on_delay_ms=50, off_delay_ms=100, tcp_offset=[0.0] * 6,
)
STEEL = MaterialRecipe(
    id="acero", name="acero", material="acero", thickness_mm=5, tool_recipe_id="laser",
    feed_mm_s=10, pierce_delay_ms=500, safe_z=30, pierce_z=8, cut_z=6,
    kerf_mm=0.2, corner_tolerance_mm=0.05, lead_in_mm=2,
)


def _run(contours: list[Contour]):
    layers = {c.layer: "acero" for c in contours}
    return plan(contours, layers, [STEEL], [LASER], (300, 300))


def _arc_through(p0, via, to) -> geo.Arc:
    # Solo para arcos de 180°: el centro es el punto medio de la cuerda.
    c = ((p0[0] + to[0]) / 2, (p0[1] + to[1]) / 2)

    def angle(p):
        return math.atan2(p[1] - c[1], p[0] - c[0])

    a0 = angle(p0)
    return geo.Arc(
        c=c,
        r=math.dist(p0, to) / 2,
        start=math.degrees(a0),
        end=math.degrees(angle(to)),
        ccw=(angle(via) - a0) % (2 * math.pi) < math.pi,
    )


def _contour_from_steps(steps, k: int) -> Contour:
    segments, pos = [], None
    for s in steps:
        if s.contour != k or not isinstance(s, (st.Travel, st.Line, st.Arc)):
            continue
        if isinstance(s, st.Travel):
            pos = s.to
        elif isinstance(s, st.Line):
            segments.append(geo.Line(a=pos, b=s.to))
            pos = s.to
        else:
            segments.append(_arc_through(pos, s.via, s.to))
            pos = s.to
    return Contour(id=str(k), closed=True, segments=segments)


def test_hole_before_outer_with_complete_cycle_and_corner_blends():
    result = _run([
        rect("o", 0, 0, 100, 100, layer="CORTE"),
        circle("h", (50, 50), 10, layer="CORTE"),
        line("abierto", (0, 0), (5, 5), layer="CORTE"),
    ])

    assert [s.i for s in result.steps] == list(range(len(result.steps)))
    assert result.skipped_open == ["abierto"]
    assert [s.op for s in result.steps if s.contour == 0] == [
        "lift", "travel", "plunge", "tool_on", "wait", "plunge",
        "arc", "arc", "tool_off", "wait", "lift",
    ]
    assert [s.op for s in result.steps if s.contour == 1] == [
        "lift", "travel", "plunge", "tool_on", "wait", "plunge",
        "line", "line", "line", "line", "tool_off", "wait", "lift",
    ]
    assert [s.ms for s in result.steps if isinstance(s, st.Wait)] == [550, 100, 550, 100]

    # El sentido sale de la geometría que realmente se emite.
    assert geo.signed_area(_contour_from_steps(result.steps, 0)) == pytest.approx(-math.pi * 10**2)
    assert geo.signed_area(_contour_from_steps(result.steps, 1)) == pytest.approx(100 * 100)
    assert [s.blend for s in result.steps if isinstance(s, st.Line)] == [0.05, 0.05, 0.05, 0.0]


def test_tangent_junction_blends_more_than_corner():
    tangent_contour = Contour(
        id="t",
        layer="CORTE",
        closed=True,
        segments=[
            line("a", (0, 0), (10, 0)).segments[0],
            arc("b", (10, 10), 10, -90, 0).segments[0],
            line("c", (20, 10), (20, 30)).segments[0],
            line("d", (20, 30), (0, 30)).segments[0],
            line("e", (0, 30), (0, 0)).segments[0],
        ],
    )
    result = _run([tangent_contour])

    blends = [s.blend for s in result.steps if isinstance(s, (st.Line, st.Arc))]
    assert blends == [0.5, 0.5, 0.05, 0.05, 0.0]


def test_each_contour_lifts_to_its_own_safe_height_before_travel():
    deep = STEEL.model_copy(update={"id": "profundo", "safe_z": 60, "pierce_z": 50, "cut_z": 45})
    result = plan(
        [rect("a", 0, 0, 10, 10, layer="A"), rect("b", 20, 0, 10, 10, layer="B")],
        {"A": "acero", "B": "profundo"},
        [STEEL, deep],
        [LASER],
        (300, 300),
    )

    travels = [i for i, s in enumerate(result.steps) if isinstance(s, st.Travel)]
    assert [result.steps[i - 1].z for i in travels] == [30, 60]


def test_job_with_two_tools_is_rejected():
    other_tool = LASER.model_copy(update={"id": "otra"})
    other = STEEL.model_copy(update={"id": "otro", "tool_recipe_id": "otra"})
    with pytest.raises(PlanError):
        plan(
            [rect("a", 0, 0, 10, 10, layer="A"), rect("b", 20, 0, 10, 10, layer="B")],
            {"A": "acero", "B": "otro"},
            [STEEL, other],
            [LASER, other_tool],
            (300, 300),
        )


def test_confirmed_open_contour_is_cut_without_returning_to_start():
    result = plan(
        [line("abierto", (0, 0), (5, 5), layer="CORTE")],
        {"CORTE": "acero"},
        [STEEL],
        [LASER],
        (300, 300),
        confirm_open=["abierto"],
    )

    assert result.skipped_open == []
    assert [s.op for s in result.steps if s.contour == 0].count("line") == 1
    assert any("confirmado" in w for w in result.warnings)


def test_eta_from_start_equals_total_and_from_end_is_zero():
    result = _run([rect("o", 0, 0, 100, 100, layer="CORTE")])
    feeds = {c.k: c.feed_mm_s for c in result.contours}
    args = (feeds, TRAVEL_SPEED_MM_S, PLUNGE_SPEED_MM_S)

    assert eta_remaining_s(result.steps, 0, *args) == pytest.approx(
        estimate_time_s(result.steps, feeds, TRAVEL_SPEED_MM_S, PLUNGE_SPEED_MM_S)
    )
    assert eta_remaining_s(result.steps, len(result.steps), *args) == 0
