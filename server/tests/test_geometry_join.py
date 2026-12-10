import pytest

from server.geometry.drawing import line
from server.geometry.join import join_contours
from server.geometry.model import orient, reversed_contour, signed_area


def test_join_chains_reversed_pieces_and_keeps_loose_ones_open():
    pieces = [
        line("a", (10, 0), (0, 0)),
        line("b", (10, 10), (10, 0.005)),
        line("c", (0, 10), (10, 10)),
        line("d", (0, 0), (0, 10)),
        line("e", (50, 50), (60, 50)),
    ]

    closed, loose = join_contours(pieces)

    assert closed.closed and len(closed.segments) == 4
    assert not loose.closed and len(loose.segments) == 1


def test_orient_gives_same_area_sign_for_any_join_order():
    sides = [
        line("a", (0, 0), (1, 0)),
        line("b", (1, 1), (1, 0)),
        line("c", (0, 1), (1, 1)),
        line("d", (0, 0), (0, 1)),
    ]
    (forward,) = join_contours(sides)
    (backward,) = join_contours([reversed_contour(s) for s in sides])

    assert signed_area(orient(forward, ccw=True)) == pytest.approx(1)
    assert signed_area(orient(backward, ccw=True)) == pytest.approx(1)
