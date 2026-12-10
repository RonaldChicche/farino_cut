from server.geometry.drawing import circle, polyline, rect
from server.geometry.model import polar
from server.geometry.order import cut_order


def test_interiors_come_before_exteriors():
    contours = [
        rect("out", 0, 0, 100, 100),
        rect("far", 200, 200, 10, 10),
        rect("in", 20, 20, 20, 20),
    ]

    assert cut_order(contours, start=(200, 200)) == ["in", "out", "far"]


def test_island_is_cut_before_its_hole_container():
    contours = [
        rect("o", 0, 0, 100, 100),
        circle("h", (50, 50), 20),
        circle("i", (45, 50), 3),
    ]

    assert cut_order(contours, start=(100, 50)) == ["i", "h", "o"]


def test_hole_0_4_mm_inside_large_circle_edge_is_nested():
    p = polar((0.0, 0.0), 499.6, 2.8125)
    hole = polyline("h", [p, (p[0] + 1, p[1]), (p[0] + 1, p[1] + 1)], closed=True)

    assert cut_order([circle("o", (0, 0), 500), hole], start=(500, 0)) == ["h", "o"]
