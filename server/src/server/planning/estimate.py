import math
from collections.abc import Iterator, Mapping

from server.geometry import model as geo
from server.planning import steps as st

# Velocidades supuestas hasta medirlas en el FR10.
TRAVEL_SPEED_MM_S = 100.0
PLUNGE_SPEED_MM_S = 20.0


def estimate_time_s(
    steps: list[st.Step],
    feed_mm_s_by_contour: Mapping[int, float],
    travel_speed_mm_s: float,
    plunge_speed_mm_s: float,
    start_z: float | None = None,
) -> float:
    return sum(_seconds(steps, feed_mm_s_by_contour, travel_speed_mm_s, plunge_speed_mm_s, start_z))


def eta_table(
    steps: list[st.Step],
    feed_mm_s_by_contour: Mapping[int, float],
    travel_mm_s: float,
    plunge_mm_s: float,
) -> list[float]:
    """Tiempo restante desde cada índice: la ETA desde i es tabla[i]; tabla[len(steps)] es 0."""
    times = _seconds(steps, feed_mm_s_by_contour, travel_mm_s, plunge_mm_s, None)
    out = [0.0] * (len(times) + 1)
    for k in range(len(times) - 1, -1, -1):
        out[k] = out[k + 1] + times[k]
    return out


def eta_remaining_s(
    steps: list[st.Step],
    from_index: int,
    feed_mm_s_by_contour: Mapping[int, float],
    travel_mm_s: float,
    plunge_mm_s: float,
) -> float:
    # Envoltorio compatible: para muchos índices usar eta_table una sola vez.
    return eta_table(steps, feed_mm_s_by_contour, travel_mm_s, plunge_mm_s)[from_index]


def cut_length_mm(steps: list[st.Step]) -> float:
    return sum(length for step, length in _lengths(steps, None) if isinstance(step, (st.Line, st.Arc)))


def _seconds(
    steps: list[st.Step],
    feeds: Mapping[int, float],
    travel_speed: float,
    plunge_speed: float,
    start_z: float | None,
) -> list[float]:
    out: list[float] = []
    for step, length in _lengths(steps, start_z):
        if isinstance(step, st.Wait):
            out.append(step.ms / 1000)
        elif isinstance(step, st.Travel):
            out.append(length / travel_speed)
        elif isinstance(step, (st.Plunge, st.Lift)):
            out.append(length / plunge_speed)
        elif isinstance(step, (st.Line, st.Arc)):
            out.append(length / feeds[step.contour])
        else:
            out.append(0.0)
    return out


def _lengths(steps: list[st.Step], start_z: float | None) -> Iterator[tuple[st.Step, float]]:
    # Recorre los pasos siguiendo la posición del TCP (XY) y la altura (Z).
    pos = (0.0, 0.0)
    z = start_z
    for step in steps:
        length = 0.0
        if isinstance(step, (st.Plunge, st.Lift)):
            # Sin altura previa conocida no se cuenta recorrido.
            length = abs(step.z - z) if z is not None else 0.0
            z = step.z
        elif isinstance(step, (st.Travel, st.Line)):
            length = math.dist(pos, step.to)
            pos = step.to
        elif isinstance(step, st.Arc):
            length = _arc_length(pos, step.via, step.to)
            pos = step.to
        yield step, length


def _arc_length(p0: geo.Point, via: geo.Point, end: geo.Point) -> float:
    center = _circumcenter(p0, via, end)
    if center is None:
        return math.dist(p0, via) + math.dist(via, end)
    r = math.dist(center, p0)
    a0, av, a1 = (math.atan2(p[1] - center[1], p[0] - center[0]) for p in (p0, via, end))
    ccw_to_via = (av - a0) % (2 * math.pi)
    ccw_to_end = (a1 - a0) % (2 * math.pi)
    sweep = ccw_to_end if ccw_to_via < ccw_to_end else 2 * math.pi - ccw_to_end
    return r * sweep


def _circumcenter(a: geo.Point, b: geo.Point, c: geo.Point) -> geo.Point | None:
    d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
    if abs(d) < 1e-12:
        return None
    a2, b2, c2 = (p[0] ** 2 + p[1] ** 2 for p in (a, b, c))
    x = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d
    y = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d
    return (x, y)
