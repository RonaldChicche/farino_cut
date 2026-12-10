from server.geometry.drawing import arc
from server.geometry.model import Circle


def test_full_turn_arc_becomes_circle():
    contour = arc("a", (0, 0), 10, 0, 360)

    assert contour.closed and isinstance(contour.segments[0], Circle)
