import math

import pytest

from server.cell.table import frame_from_points, table_to_base


def _rot(rx, ry, rz):
    rx, ry, rz = (math.radians(v) for v in (rx, ry, rz))
    cx, sx, cy, sy, cz, sz = math.cos(rx), math.sin(rx), math.cos(ry), math.sin(ry), math.cos(rz), math.sin(rz)
    rxm = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]]
    rym = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]
    rzm = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]]
    mul = lambda a, b: [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]
    return mul(rzm, mul(rym, rxm))


def test_known_frame_rotated_90_about_z():
    frame = frame_from_points([100, 200, 50, 0, 0, 0], [100, 400, 50, 0, 0, 0], [0, 200, 50, 0, 0, 0])

    assert frame.pose == pytest.approx([100, 200, 50, 0, 0, 90])
    assert table_to_base(frame, 10, 20) == pytest.approx([80, 210, 50])


def test_pose_round_trips_euler_convention():
    r_true = _rot(10, 20, 30)
    p1 = [1, 2, 3, 0, 0, 0]
    x_true = [r_true[i][0] for i in range(3)]
    y_true = [r_true[i][1] for i in range(3)]
    p2 = [p1[i] + 100 * x_true[i] for i in range(3)] + [0, 0, 0]
    p3 = [p1[i] + 60 * y_true[i] for i in range(3)] + [0, 0, 0]

    frame = frame_from_points(p1, p2, p3)

    assert frame.pose == pytest.approx([1, 2, 3, 10, 20, 30])


def test_collinear_points_are_rejected():
    with pytest.raises(ValueError):
        frame_from_points([0, 0, 0, 0, 0, 0], [10, 0, 0, 0, 0, 0], [20, 0, 0, 0, 0, 0])


def test_p3_on_right_side_is_rejected():
    with pytest.raises(ValueError):
        frame_from_points([0, 0, 0, 0, 0, 0], [100, 0, 0, 0, 0, 0], [50, -100, 0, 0, 0, 0])
