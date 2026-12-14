import pytest

import server.robot.fake as fake_mod
from server.cell.table import TableFrame
from server.robot.fake import FakeRobot

IDENTITY = [[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]]


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def monotonic(self) -> float:
        return self.now

    def time(self) -> float:
        return self.now


@pytest.fixture
def clock(monkeypatch):
    c = _Clock()
    monkeypatch.setattr(fake_mod, "time", c)
    return c


def test_jog_moves_tcp_in_base_at_speed_and_jog_stop_halts(clock):
    robot = FakeRobot(jog_mm_s=100.0, jog_deg_s=30.0)
    robot.connect()
    robot.jog(0, 1, 50.0)  # x, 50 % de 100 mm/s
    clock.now += 0.5
    assert robot.pose("base")[0] == pytest.approx(25.0)
    robot.jog_stop()
    robot.jog_stop()
    clock.now += 1.0
    assert robot.pose("base")[0] == pytest.approx(25.0)


@pytest.mark.parametrize(("axis", "index"), [(3, 3), (5, 5)])
def test_jog_rotation_changes_orientation(clock, axis, index):
    robot = FakeRobot(jog_deg_s=30.0)
    robot.connect()
    robot.jog(axis, -1, 100.0)
    clock.now += 0.5
    assert robot.pose("base")[index] == pytest.approx(-15.0)


def test_pose_base_and_table_follow_the_table_frame(clock):
    robot = FakeRobot()
    robot.connect()
    robot.set_wobj(0, TableFrame(rotation=IDENTITY, pose=[100.0, 0.0, 0.0, 0.0, 0.0, 0.0]))
    assert robot.pose("table")[:3] == pytest.approx([-100.0, 0.0, 0.0])
    robot.move_l([10.0, 20.0, 0.0, 0.0, 0.0, 0.0], 1000.0, 0.0)
    clock.now += 1.0
    assert robot.pose("base")[:3] == pytest.approx([110.0, 20.0, 0.0])
    assert robot.pose("table")[:3] == pytest.approx([10.0, 20.0, 0.0])
    assert robot.state().tcp[:3] == pytest.approx([10.0, 20.0, 0.0])


@pytest.mark.parametrize(("second", "stops"), [((0, 1), 0), ((0, -1), 1), ((1, 1), 1)])
def test_a_jog_on_another_axis_or_direction_stops_the_previous_one_first(monkeypatch, second, stops):
    robot = FakeRobot()
    robot.connect()
    calls: list[int] = []
    real_stop = robot.jog_stop
    monkeypatch.setattr(robot, "jog_stop", lambda: (calls.append(1), real_stop()))
    robot.jog(0, 1, 50.0)
    robot.jog(*second, 50.0)
    assert len(calls) == stops


def test_set_tool_is_reflected_in_the_state():
    robot = FakeRobot()
    robot.connect()
    robot.set_tool(4, [0.0] * 6)
    assert robot.state().tool_id == 4
    with pytest.raises(ValueError):
        robot.pose("otro")


def test_flange_pose_undoes_the_tool_offset():
    from server.cell.table import _mat_mul, _rot_deg

    robot = FakeRobot(time_scale=1.0)
    robot.connect()
    offset = [10.0, -5.0, 150.0, 0.0, 30.0, 0.0]
    robot.set_tool(1, offset)
    tcp = robot.pose("base")
    flange = robot.pose("flange")
    rf = _rot_deg(*flange[3:])
    tip = [flange[i] + sum(rf[i][k] * offset[k] for k in range(3)) for i in range(3)]
    assert tip == pytest.approx(tcp[:3], abs=1e-6)
    rot = _mat_mul(rf, _rot_deg(*offset[3:]))
    expected = _rot_deg(*tcp[3:])
    assert [v for row in rot for v in row] == pytest.approx([v for row in expected for v in row], abs=1e-9)
