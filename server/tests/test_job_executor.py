import dataclasses
import sys
import threading
import time
from dataclasses import dataclass

import pytest

import server.job.executor as executor_mod
import server.robot.fairino as fairino_mod
from server.cell.table import TableFrame
from server.geometry.drawing import rect
from server.job.executor import CellLocked, CellStopped, Executor, JobBusy, JobConfig
from server.planning.steps import Lift, Line, Plunge, Step, ToolOff, ToolOn, Travel
from server.planning.estimate import eta_table
from server.planning.translator import plan
from server.recipes.models import MaterialRecipe, ToolRecipe
from server.robot.fairino import FairinoRobot
from server.robot.fake import FakeRobot
from server.robot.port import RobotError, RobotState


@dataclass(frozen=True)
class Tool:
    do_port: int = 1
    do_kind: str = "ctrl_box"
    on_delay_ms: int = 0
    tool_id: int = 0


def cut_plan(size: float = 100.0, n_lines: int = 4) -> list[Step]:
    corners = [[size, 0.0], [size, size], [0.0, size], [0.0, 0.0]]
    steps: list[Step] = [Travel(i=0, contour=1, to=[0.0, 0.0]), Plunge(i=1, contour=1, z=-5.0), ToolOn(i=2, contour=1)]
    steps += [Line(i=3 + k, contour=1, to=corners[k % 4]) for k in range(n_lines)]
    n = len(steps)
    return steps + [ToolOff(i=n, contour=1), Lift(i=n + 1, contour=1, z=10.0)]


def config(steps: list[Step] | None = None, dry_run: bool = False, tool: Tool | None = None) -> JobConfig:
    tool = tool or Tool()
    return JobConfig(steps=steps or cut_plan(), tool=tool, feed_mm_s_by_contour={1: 100.0},
                     travel_mm_s=200.0, plunge_mm_s=50.0, orientation=(180.0, 0.0, 0.0), tool_id=tool.tool_id,
                     dry_run=dry_run)


def make(time_scale: float = 200.0, output_verify_s: float = 1.0, lag_s: float = 0.0, queue_mode=None):
    robot = FakeRobot(time_scale=time_scale, tool_output=(1, "ctrl_box"))
    robot.lag_s = lag_s
    robot.connect()
    events: list[dict] = []
    ex = Executor(robot, on_event=events.append, poll_s=0.002, output_verify_s=output_verify_s,
                  queue_mode=queue_mode)
    return robot, ex, events


def wait_for(pred, timeout: float = 5.0) -> None:
    end = time.monotonic() + timeout
    while not pred():
        assert time.monotonic() < end, "tiempo agotado esperando condición"
        time.sleep(0.005)


LASER = ToolRecipe(id="laser", name="láser", tool_id=1, do_port=0, do_kind="ctrl_box",
                   on_delay_ms=0, off_delay_ms=0, tcp_offset=[0.0] * 6)
STEEL = MaterialRecipe(id="acero", name="acero", material="acero", thickness_mm=5, tool_recipe_id="laser",
                       feed_mm_s=10, pierce_delay_ms=500, safe_z=30, pierce_z=8, cut_z=6,
                       kerf_mm=0.2, corner_tolerance_mm=0.05, lead_in_mm=2)


def rect_plan():
    return plan([rect("o", 0, 0, 100, 100, layer="CORTE")], {"CORTE": "acero"}, [STEEL], [LASER], (300, 300))


def from_plan_config(p, dry_run: bool = False) -> JobConfig:
    return JobConfig.from_plan(p, LASER, cut_output=Tool(do_port=0), orientation=(180.0, 0.0, 0.0),
                               travel_mm_s=200.0, plunge_mm_s=50.0, dry_run=dry_run)


def test_from_plan_builds_feeds_and_rejects_another_tool():
    p = rect_plan()
    assert from_plan_config(p).feed_mm_s_by_contour == {0: 10.0}
    other = LASER.model_copy(update={"id": "otro"})
    with pytest.raises(ValueError):
        JobConfig.from_plan(p, other, cut_output=Tool(), orientation=(180.0, 0.0, 0.0), travel_mm_s=200.0,
                            plunge_mm_s=50.0)


def test_plan_dry_run_then_real_run_with_same_job_id_cuts():
    robot, ex, _ = make(time_scale=50)
    robot.set_tool(LASER.tool_id, [0.0] * 6)
    p = rect_plan()
    ex.start("j1", from_plan_config(p, dry_run=True))
    assert ex.wait("j1", 10)["state"] == "done"
    assert all(v == 0 for _, _, v in robot.do_log)
    ex.start("j1", from_plan_config(p))
    assert ex.wait("j1", 10)["state"] == "done"
    assert (0, "ctrl_box", 1) in robot.do_log


def test_dry_run_then_real_run_with_same_job_id_cuts():
    robot, ex, _ = make()
    ex.start("j1", config(dry_run=True))
    assert ex.wait("j1", 10)["state"] == "done"
    ex.start("j1", config(dry_run=False))
    assert ex.wait("j1", 10)["state"] == "done"
    assert (1, "ctrl_box", 1) in robot.do_log


def test_repeated_job_id_does_not_move_again():
    robot, ex, _ = make()
    cfg = config()
    ex.start("j1", cfg)
    ex.wait("j1", 10)
    moves = robot.moves_sent
    assert ex.start("j1", cfg)["state"] == "done"
    assert robot.moves_sent == moves


def test_stop_does_not_wait_for_a_slow_robot_call(monkeypatch):
    robot, ex, _ = make(time_scale=5)
    real_move = robot.move_l

    def slow(*a, **k):
        time.sleep(0.5)
        return real_move(*a, **k)

    monkeypatch.setattr(robot, "move_l", slow)
    ex.start("j1", config(cut_plan(size=300.0)))
    assert ex.active() == "j1"
    wait_for(lambda: robot.state().tool_on)
    t0 = time.monotonic()
    ex.stop("j1")
    assert time.monotonic() - t0 < 0.3
    final = ex.wait("j1", 10)
    assert final["state"] == "stopped" and final["output_off"] is True and not robot.state().tool_on


@pytest.mark.parametrize(("fault", "expect_off"), [("estop", True), ("drop_reconnectable", True), ("drop", False)])
def test_fault_while_cutting_turns_output_off(fault, expect_off):
    robot, ex, _ = make(time_scale=5, output_verify_s=0.2)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    if fault == "estop":
        robot.trigger_estop()
    else:
        robot.drop_connection(reconnectable=fault == "drop_reconnectable")
    final = ex.wait("j1", 10)
    assert final["state"] == "fault" and final["output_off"] is expect_off


def test_stall_mid_cut_faults_within_the_watchdog_window():
    robot, ex, _ = make(time_scale=5)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    robot.stall_motion()
    t0 = time.monotonic()
    final = ex.wait("j1", 10)
    assert time.monotonic() - t0 < 2
    assert final["state"] == "fault" and "movimiento detenido" in final["reason"] and final["output_off"] is True


def test_cut_contour_never_stops_between_segments():
    robot, ex, _ = make(time_scale=5)
    ex.start("j1", config(cut_plan(size=60.0, n_lines=8)))
    assert ex.wait("j1", 10)["state"] == "done"
    assert robot.max_in_flight <= 3
    cut_start, cut_end = 2, 2 + 8
    assert not [m for m in robot.empty_at if cut_start < m < cut_end]


@pytest.mark.parametrize(("active", "expected"), [(0, "done"), (5, "fault")])
def test_job_needs_the_recipe_tool_active_on_the_robot(active, expected):
    robot, ex, _ = make()
    robot.set_tool(active, [0.0] * 6)
    assert robot.state().tool_id == active
    ex.start("j1", config())
    final = ex.wait("j1", 10)
    assert final["state"] == expected
    assert (robot.moves_sent == 0) == (expected == "fault")


@pytest.mark.parametrize(("mode", "drains"), [("queue_len", False), ("drain", True)])
def test_queue_mode_controls_how_the_limit_is_enforced(mode, drains):
    robot, ex, _ = make(time_scale=5, queue_mode=mode)
    ex.start("j1", config(cut_plan(size=60.0, n_lines=8)))
    assert ex.wait("j1", 10)["state"] == "done"
    assert robot.max_in_flight <= 3
    assert bool([m for m in robot.empty_at if 2 < m < 10]) == drains


def test_output_that_does_not_change_is_a_fault():
    robot, ex, _ = make(output_verify_s=0.2)
    robot.freeze_outputs()
    ex.start("j1", config())
    assert ex.wait("j1", 10)["state"] == "fault"


def test_start_refuses_to_move_if_output_cannot_be_turned_off():
    robot, ex, _ = make(output_verify_s=0.2)
    robot.fail_set_do(0)
    ex.start("j1", config())
    assert ex.wait("j1", 10)["state"] == "fault"
    assert robot.moves_sent == 0


def test_resume_after_stop_never_turns_output_on():
    robot, ex, _ = make(time_scale=5)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    ex.pause("j1")
    ex._active.stop_requested.set()
    n = len(robot.do_log)
    ex.resume("j1")
    assert all(v == 0 for _, _, v in robot.do_log[n:])
    ex.wait("j1", 10)


def test_resume_error_halts_and_faults(monkeypatch):
    robot, ex, _ = make(time_scale=5)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    ex.pause("j1")

    def boom():
        raise RuntimeError("resume roto")

    monkeypatch.setattr(robot, "resume", boom)
    ex.resume("j1")
    final = ex.wait("j1", 10)
    assert final["state"] == "fault" and final["output_off"] is True and not robot.state().tool_on


def test_pause_during_resume_on_delay_is_kept_and_output_stays_off():
    robot, ex, _ = make(time_scale=5)
    ex.start("j1", config(cut_plan(size=300.0), tool=Tool(on_delay_ms=400)))
    wait_for(lambda: robot.state().tool_on)
    ex.pause("j1")
    t = threading.Thread(target=ex.resume, args=("j1",))
    t.start()
    wait_for(lambda: ex.status("j1")["state"] == "resuming")
    t0 = time.monotonic()
    assert ex.resume("j1")["state"] == "resuming" and time.monotonic() - t0 < 0.2
    ex.pause("j1")
    t.join(5)
    assert ex.status("j1")["state"] == "paused" and not robot.state().tool_on
    ex.stop("j1")
    ex.wait("j1", 10)


def test_pause_output_off_failure_faults():
    robot, ex, _ = make(time_scale=5, output_verify_s=0.2)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    robot.fail_set_do(0)
    ex.pause("j1")
    assert ex.wait("j1", 10)["state"] == "fault"


def test_barrier_waits_for_fresh_settled_telemetry():
    # Con telemetría retrasada 10 ms, la cola parece vacía justo tras enviar el tramo de bajada.
    robot, ex, _ = make(time_scale=5, lag_s=0.01)
    ex.start("j1", config(cut_plan(size=60.0)))
    assert ex.wait("j1", 10)["state"] == "done"
    on_writes = [(pending, tcp) for value, pending, tcp in robot.writes if value == 1]
    assert on_writes and all(pending == 0 for pending, _ in on_writes)
    assert abs(on_writes[0][1][2] - (-5.0)) <= 0.5


def test_start_waits_for_three_coherent_packets():
    robot, ex, _ = make(time_scale=500)
    real_state = robot.state
    calls = {"n": 0}

    def noisy():
        s = real_state()
        calls["n"] += 1
        if calls["n"] <= 2:  # primeros paquetes con la pose moviéndose
            return dataclasses.replace(s, tcp=[s.tcp[0] + 5.0 * calls["n"], *s.tcp[1:]])
        return s

    robot.state = noisy
    ex.start("j1", config(dry_run=True))
    assert ex.wait("j1", 10)["state"] == "done"
    assert calls["n"] >= 5


@pytest.mark.parametrize(("attr", "value", "text"), [
    ("main_code", 7, "fallo del controlador"),
    ("collision", True, "colisión"),
    ("enabled", False, "no habilitado"),
])
def test_controller_faults_abort_the_job(attr, value, text):
    robot, ex, _ = make(time_scale=5)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    setattr(robot, attr, value)
    final = ex.wait("j1", 10)
    assert final["state"] == "fault" and text in final["reason"] and final["output_off"] is True


def test_halt_all_turns_off_every_output():
    robot, ex, _ = make(output_verify_s=0.2)
    robot.set_do(1, "ctrl_box", 1)
    robot.set_do(2, "ctrl_box", 1)
    assert ex.halt_all([Tool(do_port=1), Tool(do_port=2)])["output_off"] is True
    assert robot.ctrl_do == 0


def test_unconfirmed_halt_locks_cell_until_outputs_read_zero():
    robot, ex, _ = make(output_verify_s=0.2)
    robot.set_do(1, "ctrl_box", 1)
    robot.freeze_state()
    assert ex.halt_all([Tool()])["cell_locked"] is True
    with pytest.raises(CellLocked):
        ex.start("j2", config())
    assert ex.unlock_cell([Tool()]) is False
    robot.thaw_state()
    assert ex.unlock_cell([Tool()]) is True
    assert ex.start("j2", config())["job_id"] == "j2"
    ex.wait("j2", 10)


def test_heartbeat_keeps_firing_during_a_slow_robot_call(monkeypatch):
    robot = FakeRobot(time_scale=5)
    robot.connect()
    beats: list[float] = []
    entered = threading.Event()
    real_move = robot.move_l

    def slow(*a, **k):
        entered.set()
        time.sleep(1.0)
        return real_move(*a, **k)

    monkeypatch.setattr(robot, "move_l", slow)
    ex = Executor(robot, heartbeat=lambda: beats.append(time.monotonic()), poll_s=0.002)
    ex.start("j1", config(dry_run=True))
    assert entered.wait(5)
    t0 = time.monotonic()
    time.sleep(0.35)
    assert len([b for b in beats if b >= t0]) >= 2
    ex.stop("j1")
    ex.wait("j1", 10)


def test_only_last_finished_jobs_are_kept(monkeypatch):
    monkeypatch.setattr(executor_mod, "KEEP_FINISHED", 3)
    robot, ex, _ = make(time_scale=500)
    for i in range(7):
        ex.start(f"j{i}", config(dry_run=True))
        ex.wait(f"j{i}", 10)
    assert sum(1 for j in ex._jobs.values() if j.done.is_set()) <= 3 + 1


def test_elapsed_stops_when_job_finishes():
    robot, ex, _ = make(time_scale=500)
    ex.start("j1", config(dry_run=True))
    final = ex.wait("j1", 10)
    time.sleep(0.2)
    assert ex.status("j1")["elapsed_s"] == final["elapsed_s"]


FAKE_SDK = '''
import threading
import time
from types import SimpleNamespace

def _pkg():
    return SimpleNamespace(year=2026, mouth=11, day=13, hour=12, minute=0, second=0, millisecond=0,
        safety_stop0_state=0, safety_stop1_state=0, motion_done=1, EmergencyStop=0,
        tl_cur_pos=[0.0] * 6, flange_cur_pos=[0.0] * 6, mc_queue_len=0, cl_dgt_output_h=0, cl_dgt_output_l=0,
        tl_dgt_output_l=0, frame_cnt=0, robot_state=1, main_code=0, sub_code=0,
        collisionState=0, rbtEnableState=1, tool=0, user=0)

class RPC:
    is_conect = True
    created = 0
    closed = 0
    moves = 0
    last_move_kw = None
    stops = 0
    hang = 0.0
    init_delay = 0.0
    resume_runs = False
    last_move_kw = None
    do_calls = []
    jogs = []
    jog_stops = 0
    tool_delay = 0.0  # None: el controlador nunca aplica la herramienta
    def SetToolCoord(self, tool_id, offset, *args):
        if RPC.tool_delay is not None:
            pkg = self.robot_state_pkg
            threading.Timer(RPC.tool_delay, lambda: setattr(pkg, "tool", tool_id)).start()
        return 0
    def __init__(self, ip):
        RPC.created += 1
        time.sleep(RPC.init_delay)
        self.robot_state_pkg = _pkg()
    def MoveL(self, desc, tool, user, **kwargs):
        RPC.moves += 1
        RPC.last_move_kw = kwargs
        RPC.last_move = (list(desc), user)
        time.sleep(RPC.hang)
        return 0
    def SetDO(self, port, status, smooth=0, block=0):
        RPC.do_calls.append((port, status, block))
        return 0
    def SetToolDO(self, port, status, smooth=0, block=0):
        pkg = self.robot_state_pkg
        bit = 1 << port
        pkg.tl_dgt_output_l = (pkg.tl_dgt_output_l | bit) if status else (pkg.tl_dgt_output_l & ~bit)
        return 0
    def StopMotion(self):
        RPC.stops += 1
        return 0
    def PauseMotion(self):
        return 0
    def ResumeMotion(self):
        if RPC.resume_runs:
            self.robot_state_pkg.robot_state = 2
            self.robot_state_pkg.frame_cnt += 1
        return None
    def CloseRPC(self):
        RPC.closed += 1
        return 0
    def StartJOG(self, ref, nb, dir, max_dis, vel=20.0, acc=100.0):
        RPC.jogs.append((ref, nb, dir, max_dis, vel))
        return 0
    def ImmStopJOG(self):
        RPC.jog_stops += 1
        return 0
'''


@pytest.fixture
def sdk(tmp_path, monkeypatch):
    (tmp_path / "Robot.py").write_text(FAKE_SDK)
    monkeypatch.setenv("FARINO_SDK_PATH", str(tmp_path))
    monkeypatch.delitem(sys.modules, "Robot", raising=False)
    monkeypatch.setattr(fairino_mod, "CALL_TIMEOUT_S", 0.1)
    monkeypatch.setattr(fairino_mod, "RESUME_CONFIRM_S", 0.1)
    robot = FairinoRobot("10.0.0.1")
    robot.connect()
    return robot, sys.modules["Robot"].RPC


def test_sdk_timeout_fails_link_and_keeps_stop_channel(sdk):
    robot, rpc = sdk
    robot.set_wobj(0, TableFrame(rotation=[[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]], pose=[0.0] * 6))
    rpc.hang = 0.3  # supera CALL_TIMEOUT_S; el stop (0,5 s) todavía llega tras liberarse el candado
    with pytest.raises(RobotError) as hung:
        robot.move_l([0.0] * 6, 10.0, 0.0)
    assert hung.value.code == -4
    with pytest.raises(RobotError):
        robot.move_l([0.0] * 6, 10.0, 0.0)  # enlace fallido: no se reintenta
    with pytest.raises(RobotError):
        robot.set_do(1, "ctrl_box", 1)
    robot.stop()
    robot.set_do(1, "ctrl_box", 0)
    assert rpc.created == 1 and rpc.moves == 1


def test_reconnect_closes_old_rpc_before_creating_new(sdk):
    robot, rpc = sdk
    robot.set_wobj(0, TableFrame(rotation=[[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]], pose=[0.0] * 6))
    rpc.hang = 0.3
    with pytest.raises(RobotError):
        robot.move_l([0.0] * 6, 10.0, 0.0)
    wait_for(lambda: not robot._sdk_lock.locked(), 3)  # con el SDK ocupado no se reconecta
    robot.connect()
    robot.connect()  # enlace sano: no crea otra conexión
    assert rpc.closed == 1 and rpc.created == 2


def test_motion_is_converted_to_base_and_sent_with_user_zero(sdk):
    robot, rpc = sdk
    with pytest.raises(RobotError) as no_frame:
        robot.move_l([1.0, 2.0, 3.0, 0.0, 0.0, 0.0], 10.0, 0.0)
    assert no_frame.value.code == -3
    robot.set_wobj(0, TableFrame(rotation=[[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]], pose=[100.0, 0.0, 0.0, 0.0, 0.0, 0.0]))
    robot.move_l([1.0, 2.0, 3.0, 0.0, 0.0, 0.0], 10.0, 0.0)
    desc, user = rpc.last_move
    assert desc[:3] == pytest.approx([101.0, 2.0, 3.0]) and user == 0


def test_resume_after_a_moving_pause_needs_running_state(sdk):
    robot, rpc = sdk
    robot._rpc.robot_state_pkg.robot_state = 2  # en movimiento al pausar

    def pause_now(self):
        self.robot_state_pkg.robot_state = 3
        return 0

    rpc.PauseMotion = pause_now
    robot.pause()
    with pytest.raises(RobotError):
        robot.resume()  # ResumeMotion sin RUNNING en un paquete nuevo


def test_resume_after_an_idle_pause_accepts_a_new_packet_that_is_not_paused(sdk):
    robot, rpc = sdk

    def resume_now(self):
        self.robot_state_pkg.frame_cnt += 1  # paquete nuevo con el brazo quieto (robot_state=1)
        return None

    rpc.ResumeMotion = resume_now
    robot.pause()  # brazo quieto: pausa cumplida
    robot.resume()


def test_jog_is_in_base_frame_with_the_default_step_and_stop_is_idempotent(sdk):
    robot, rpc = sdk
    robot.jog(0, 1, 40.0)
    robot.jog(4, -1, 40.0)  # otro eje: para el anterior antes
    assert rpc.jogs == [(2, 1, 1, 20.0, 40.0), (2, 5, 0, 20.0, 40.0)]
    robot.jog_stop()
    robot.jog_stop()
    assert rpc.jog_stops == 3


def test_flange_pose_comes_straight_from_the_state_packet(sdk):
    robot, rpc = sdk
    robot._rpc.robot_state_pkg.flange_cur_pos = [1.0, 2.0, 3.0, 180.0, 0.0, 45.0]
    assert robot.pose("flange") == [1.0, 2.0, 3.0, 180.0, 0.0, 45.0]
    with pytest.raises(ValueError):
        robot.pose("tool")


def test_pose_base_is_raw_and_table_uses_the_saved_frame(sdk):
    robot, rpc = sdk
    robot.set_wobj(0, TableFrame(rotation=[[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]], pose=[100.0, 0.0, 0.0, 0.0, 0.0, 0.0]))
    robot._rpc.robot_state_pkg.tl_cur_pos = [100.0, 5.0, 0.0, 0.0, 0.0, 0.0]
    assert robot.pose("base")[:3] == [100.0, 5.0, 0.0]
    assert robot.pose()[:3] == pytest.approx([0.0, 5.0, 0.0])
    with pytest.raises(ValueError):
        robot.pose("otro")


@pytest.mark.parametrize("value", [0, 1])
def test_set_do_is_never_blocking(sdk, value):
    robot, rpc = sdk
    robot.set_do(0, "ctrl_box", value)
    assert rpc.do_calls[-1] == (0, value, 1)


def test_tool_on_is_true_when_any_written_output_reads_on(sdk):
    robot, rpc = sdk
    robot._rpc.robot_state_pkg.cl_dgt_output_l = 0b10  # puerto 1 encendido en el controlador
    robot.set_do(1, "ctrl_box", 1)
    robot.set_do(0, "ctrl_box", 0)  # la última escrita está en 0
    assert robot.state().tool_on is True


def test_tool_on_reads_written_outputs_and_state_has_fault_fields(sdk):
    robot, rpc = sdk
    robot.set_do(0, "tool", 1)
    assert robot.state().tool_on is True
    robot.set_do(0, "tool", 0)
    s = robot.state()
    assert s.tool_on is False and s.main_code == 0 and s.collision is False and s.enabled is True


def test_eta_table_for_20000_steps_builds_and_reads_fast():
    steps: list[Step] = [Line(i=k, contour=1, to=[float(k % 100), 0.0]) for k in range(20000)]
    t0 = time.monotonic()
    table = eta_table(steps, {1: 100.0}, 200.0, 50.0)
    reads = [table[k] for k in range(len(steps) + 1)]
    assert time.monotonic() - t0 < 1.0
    assert reads[-1] == 0.0 and reads[0] > reads[-2] > 0.0



def test_stop_during_resume_set_do_on_leaves_output_off():
    robot, ex, _ = make(time_scale=5)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    ex.pause("j1")
    entered, gate = threading.Event(), threading.Event()
    real_set_do = robot.set_do

    def gated(port, kind, value):
        if value == 1:  # la escritura de reanudación queda en curso hasta que llegue el stop
            entered.set()
            gate.wait(5)
        real_set_do(port, kind, value)

    robot.set_do = gated
    t = threading.Thread(target=ex.resume, args=("j1",))
    t.start()
    assert entered.wait(5)
    ex.stop("j1")
    final = ex.wait("j1", 10)  # el trabajo ya apagó su salida; la escritura de reanudación llega después
    gate.set()
    t.join(5)
    assert final["state"] == "stopped" and final["output_off"] is True
    assert not robot.state().tool_on
    assert ex.cell_status()["cell_locked"] is False


def test_stop_during_resume_is_not_overwritten_by_resume_fault():
    robot, ex, _ = make(time_scale=5)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    ex.pause("j1")

    def resume_then_fail():
        ex.stop("j1")
        raise RuntimeError("resume roto")

    robot.resume = resume_then_fail
    ex.resume("j1")
    final = ex.wait("j1", 10)
    assert final["state"] == "stopped" and final["output_off"] is True


@pytest.mark.parametrize(("given_ports", "expect"), [
    ([], False),
    ([1], False),  # falta la salida 2, que también bloqueó la celda
    ([1, 2, 3], True),  # incluye las bloqueadoras y otra salida conocida que lee 0
    ([2, 1], True),
])
def test_unlock_requires_the_locked_outputs_and_reads_them_at_zero(given_ports, expect):
    robot, ex, _ = make(output_verify_s=0.2)
    for port in (1, 2):
        robot.set_do(port, "ctrl_box", 1)
    robot.freeze_outputs()  # las escrituras no cambian la lectura: la parada no se confirma
    assert ex.halt_all([Tool(do_port=1), Tool(do_port=2)])["cell_locked"] is True
    robot._frozen_outputs = False
    for port in (1, 2):
        robot.set_do(port, "ctrl_box", 0)
    assert ex.unlock_cell([Tool(do_port=p) for p in given_ports]) is expect


def test_heartbeat_stops_when_frames_freeze():
    robot = FakeRobot(time_scale=5, tool_output=(1, "ctrl_box"))
    robot.connect()
    beats: list[float] = []
    ex = Executor(robot, heartbeat=lambda: beats.append(time.monotonic()), poll_s=0.002)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    robot.freeze_state()
    t0 = time.monotonic()
    time.sleep(0.8)
    assert not [b for b in beats if b > t0 + 0.7]
    ex.stop("j1")
    ex.wait("j1", 10)


class _FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        pass


def _watch_state(tcp_x: float, frame: int) -> RobotState:
    # queue_len=0: la vigilancia no depende de la telemetría de la cola.
    return RobotState(connected=True, tcp=[tcp_x, 0.0, 0.0, 0.0, 0.0, 0.0], motion_done=False, estop=False,
                      safety_code=0, tool_on=True, timestamp=0.0, queue_len=0, ctrl_do=0, tool_do=0,
                      packet_time=None, frame_cnt=frame, main_code=0, sub_code=0, collision=False, enabled=True)


def _cutting_job(feed: float) -> executor_mod._Job:
    cfg = JobConfig(steps=cut_plan(), tool=Tool(), feed_mm_s_by_contour={1: feed}, travel_mm_s=200.0,
                    plunge_mm_s=50.0, orientation=(180.0, 0.0, 0.0), tool_id=0)
    job = executor_mod._Job(job_id="j", config=cfg, contour_pos={}, eta=[])
    job.tool_on = True
    job.last_target = [1e6, 0.0, 0.0]  # destino lejano pendiente: la vigilancia está activa
    return job


@pytest.mark.parametrize(("feed", "lag"), [(1.0, 0.0), (2.0, 0.35), (1.0, 0.35), (10.0, 0.35), (20.0, 0.1)])
def test_watchdog_does_not_fire_on_slow_cut_or_delayed_telemetry(monkeypatch, feed, lag):
    # Supuesto: un paquete nuevo cada <= 0,35 s; el vigilante exige dos paquetes sin avance antes de disparar.
    ex = Executor(FakeRobot(), poll_s=0.01)
    clock = _FakeClock()
    monkeypatch.setattr(executor_mod, "time", clock)
    job = _cutting_job(feed)
    packet_x, frame, next_packet, x, dt = 0.0, 0, 0.0, 0.0, 0.01
    while clock.now < 4.0:
        if clock.now >= next_packet:  # paquete nuevo: refleja la posición de hace `lag` segundos
            packet_x, frame, next_packet = x, frame + 1, clock.now + lag
        ex._watch(job, _watch_state(packet_x, frame))  # lanza _Abort si falla
        x += feed * dt
        clock.now += dt


def test_watchdog_does_not_fire_while_the_robot_turns_a_sharp_corner(monkeypatch):
    # Robot real (12 dic 2026): a 5 mm/s frena casi a cero en la esquina y avanza < 0,5 mm en más de 0,3 s.
    ex = Executor(FakeRobot(), poll_s=0.01)
    clock = _FakeClock()
    monkeypatch.setattr(executor_mod, "time", clock)
    job = _cutting_job(5.0)
    x, frame, dt = 0.0, 0, 0.01
    while clock.now < 3.0:
        corner = 1.0 <= clock.now < 1.7  # 0,7 s casi parado en la esquina
        x += (0.2 if corner else 5.0) * dt
        frame += 1
        ex._watch(job, _watch_state(x, frame))  # lanza _Abort si falla
        clock.now += dt


def test_watchdog_still_fires_when_a_slow_cut_stalls(monkeypatch):
    ex = Executor(FakeRobot(), poll_s=0.01)
    clock = _FakeClock()
    monkeypatch.setattr(executor_mod, "time", clock)
    job = _cutting_job(1.0)
    frame = 0
    with pytest.raises(executor_mod._Abort):
        while clock.now < 5.0:
            frame += 1  # paquetes nuevos con el TCP parado
            ex._watch(job, _watch_state(0.0, frame))
            clock.now += 0.01
    assert clock.now <= 1.1


def test_halt_outputs_is_capped_by_a_global_budget(monkeypatch):
    monkeypatch.setattr(executor_mod, "HALT_BUDGET_S", 0.5)
    robot, ex, _ = make()
    robot.stop = lambda: time.sleep(2.0)
    t0 = time.monotonic()
    assert ex._halt_outputs([Tool()]) is False
    assert time.monotonic() - t0 < 1.0


def test_eta_starts_at_the_first_table_value_and_never_rises():
    robot, ex, events = make(time_scale=500)
    cfg = config(dry_run=True)
    expected = eta_table(cfg.steps, cfg.feed_mm_s_by_contour, cfg.travel_mm_s, cfg.plunge_mm_s)
    ex.start("j1", cfg)
    ex.wait("j1", 10)
    etas = [e["eta_s"] for e in events if e.get("job_id") == "j1" and "eta_s" in e]
    assert etas[0] == pytest.approx(expected[0]) and expected[0] > 0
    assert all(a >= b for a, b in zip(etas, etas[1:]))


def test_connect_waits_for_a_slow_sdk_constructor(tmp_path, monkeypatch):
    monkeypatch.setattr(fairino_mod, "CONNECT_TIMEOUT_S", 0.5)
    (tmp_path / "Robot.py").write_text(FAKE_SDK.replace("init_delay = 0.0", "init_delay = 0.3"))
    monkeypatch.setenv("FARINO_SDK_PATH", str(tmp_path))
    monkeypatch.delitem(sys.modules, "Robot", raising=False)
    robot = FairinoRobot("10.0.0.1")
    robot.connect()
    assert robot._rpc is not None


def test_connect_timeout_fails_link_and_closes_the_orphan(tmp_path, monkeypatch):
    monkeypatch.setattr(fairino_mod, "CONNECT_TIMEOUT_S", 0.2)
    (tmp_path / "Robot.py").write_text(FAKE_SDK.replace("init_delay = 0.0", "init_delay = 0.6"))
    monkeypatch.setenv("FARINO_SDK_PATH", str(tmp_path))
    monkeypatch.delitem(sys.modules, "Robot", raising=False)
    robot = FairinoRobot("10.0.0.1")
    with pytest.raises(RobotError) as timed_out:
        robot.connect()
    assert timed_out.value.code == -4 and robot._rpc is None and robot._failed is True
    rpc = sys.modules["Robot"].RPC
    wait_for(lambda: rpc.closed == 1, 3)


def _quiet(fn, *args):
    try:
        fn(*args)
    except RobotError:
        pass


def test_abandoned_set_do_on_is_discarded_but_stop_still_runs(sdk):
    robot, rpc = sdk
    robot.set_wobj(0, TableFrame(rotation=[[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]], pose=[0.0] * 6))
    rpc.hang = 0.3  # MoveL ocupa el candado 0,3 s; el plazo de 0,1 s expira antes
    mover = threading.Thread(target=_quiet, args=(robot.move_l, [0.0] * 6, 10.0, 0.0))
    mover.start()
    time.sleep(0.02)
    with pytest.raises(RobotError):
        robot.set_do(1, "ctrl_box", 1)  # expira y queda en la cola del candado
    robot.stop()
    mover.join(5)
    time.sleep(0.4)
    assert not [v for _, v, _ in rpc.do_calls if v == 1]
    assert rpc.stops == 1


def test_set_do_on_queued_before_a_stop_is_discarded(sdk, monkeypatch):
    robot, rpc = sdk
    robot.set_wobj(0, TableFrame(rotation=[[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]], pose=[0.0] * 6))
    monkeypatch.setattr(fairino_mod, "CALL_TIMEOUT_S", 2.0)  # ninguna llamada expira: solo la parada cambia la cola
    rpc.hang = 0.3
    mover = threading.Thread(target=_quiet, args=(robot.move_l, [0.0] * 6, 10.0, 0.0))
    mover.start()
    time.sleep(0.02)
    errors: list[RobotError] = []

    def turn_on():
        try:
            robot.set_do(1, "ctrl_box", 1)
        except RobotError as e:
            errors.append(e)

    on = threading.Thread(target=turn_on)
    on.start()
    time.sleep(0.02)
    robot.stop()
    on.join(5)
    mover.join(5)
    time.sleep(0.2)
    assert errors and not [v for _, v, _ in rpc.do_calls if v == 1]


def test_resume_needs_running_state_in_a_new_packet(sdk):
    robot, rpc = sdk
    robot._rpc.robot_state_pkg.robot_state = 3
    robot._rpc.robot_state_pkg.mc_queue_len = 2  # cola con brazo en pausa: no basta
    with pytest.raises(RobotError):
        robot.resume()


def test_resume_accepts_a_new_running_packet(sdk):
    robot, rpc = sdk
    rpc.resume_runs = True
    robot._rpc.robot_state_pkg.robot_state = 3
    robot.resume()
    assert robot._rpc.robot_state_pkg.robot_state == 2


def test_reconnect_works_while_a_call_is_stuck_in_the_sdk(sdk):
    """Cable cortado: una orden queda colgada en el SDK. Reconectar abre otra sesión sin esperarla."""
    robot, rpc = sdk
    robot.set_wobj(0, TableFrame(rotation=[[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]], pose=[0.0] * 6))
    rpc.hang = 2.0  # la orden sigue dentro del SDK mucho después de su plazo
    with pytest.raises(RobotError):
        robot.move_l([0.0] * 6, 10.0, 0.0)
    assert robot._sdk_lock.locked()
    old = robot._rpc
    robot.connect()  # antes: «SDK ocupado: no se cierra ni reconecta el RPC»
    assert rpc.created == 2 and robot._rpc is not old
    assert old.closeRPC_state is True and old.reconnect_flag is False  # la sesión vieja quedó anulada
    assert not robot._sdk_lock.locked() and robot._failed is False
    rpc.hang = 0.0
    robot.stop()
    robot.set_do(1, "ctrl_box", 0)  # la sesión nueva responde enseguida
    assert (1, 0, 1) in rpc.do_calls


def test_guarded_proxy_drops_stale_orders_and_keeps_retrying_stops():
    from server.robot.fairino import _CallDropped, _GuardedProxy, _Call, _tls

    wanted = {"ok": True}
    proxy = _GuardedProxy("http://127.0.0.1:9", 0.2, lambda: wanted["ok"])
    sent = []
    proxy._inner = type("Inner", (), {"__getattr__": lambda self, n: (lambda *a: sent.append(n) or 0)})()
    assert proxy.MoveL([0] * 6) == 0
    wanted["ok"] = False  # orden expirada o anterior a una parada
    with pytest.raises(_CallDropped):
        proxy.MoveL([0] * 6)
    proxy.kill()  # sesión abandonada: nada más sale, ni siquiera una parada
    wanted["ok"] = True
    with pytest.raises(_CallDropped):
        proxy.StopMotion()
    assert sent == ["MoveL"]
    assert not issubclass(_CallDropped, OSError)  # el bucle del SDK solo reintenta socket.error
    _tls.call = None


def test_call_wanted_keeps_safe_calls_and_drops_stale_unsafe_ones(sdk):
    from server.robot.fairino import _Call, _tls

    robot, _ = sdk
    _tls.call = _Call(safe=False, gen=robot._gen)
    assert robot._call_wanted()
    robot.stop()  # sube la generación de paradas
    assert not robot._call_wanted()
    _tls.call = _Call(safe=True, gen=0)
    assert robot._call_wanted()
    _tls.call = None


def test_abandoned_sdk_session_stops_its_state_thread_and_reconnect_loop():
    import threading as th
    from types import SimpleNamespace

    from server.robot.fairino import _abandon_rpc

    closed = []
    rpc = SimpleNamespace(closeRPC_state=False, robot_realstate_exit=False, reconnect_flag=True,
                          stop_event=th.Event(), sock_cli_state=SimpleNamespace(close=lambda: closed.append(1)),
                          connect_to_robot=lambda: False)
    _abandon_rpc(rpc)
    assert rpc.closeRPC_state and rpc.robot_realstate_exit and rpc.stop_event.is_set()
    assert rpc.reconnect_flag is False and rpc.connect_to_robot() is True and closed == [1]


def test_estop_during_resume_never_leaves_the_output_on(monkeypatch):
    robot, ex, _ = make(time_scale=5)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    ex.pause("j1")
    real_finish = ex._finish
    monkeypatch.setattr(ex, "_finish", lambda job, state, reason: (time.sleep(0.3), real_finish(job, state, reason)))
    real_emit, fired = ex._emit, []

    def emit(job):
        real_emit(job)
        if job.state == "resuming" and not fired:  # la seta se pulsa justo al reanudar
            fired.append(True)
            robot.trigger_estop()
            wait_for(lambda: job.output_off is True, 5)  # el hilo ya apagó, pero aún no ha terminado

    ex._emit = emit
    ex.resume("j1")
    final = ex.wait("j1", 10)
    assert final["state"] == "fault" and final["output_off"] is True
    assert robot.ctrl_do == 0 and not robot.state().tool_on


@pytest.mark.parametrize(("env", "expected"), [
    ({"FARINO_ROBOT": "fairino"}, "drain"),
    ({"FARINO_ROBOT": "fairino", "QUEUE_MODE": "queue_len"}, "queue_len"),
    ({"FARINO_ROBOT": "fake"}, "queue_len"),
])
def test_fairino_defaults_to_drain_unless_queue_mode_is_set(monkeypatch, env, expected):
    monkeypatch.delenv("QUEUE_MODE", raising=False)
    monkeypatch.delenv("FARINO_ROBOT", raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    assert executor_mod.default_queue_mode() == expected


class _QueueLenZero(FakeRobot):
    """Telemetría como en el FR10 3.8.6: mc_queue_len siempre 0."""

    def state(self):
        return dataclasses.replace(super().state(), queue_len=0)


def test_stall_faults_within_the_watchdog_window_when_queue_len_reads_zero():
    robot = _QueueLenZero(time_scale=5, tool_output=(1, "ctrl_box"))
    robot.connect()
    ex = Executor(robot, poll_s=0.002, output_verify_s=1.0, queue_mode="drain")
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    robot.stall_motion()
    t0 = time.monotonic()
    final = ex.wait("j1", 10)
    assert time.monotonic() - t0 < 3
    assert final["state"] == "fault" and "movimiento detenido" in final["reason"]


def test_drain_keeps_three_orders_in_flight_when_queue_len_reads_zero():
    robot = _QueueLenZero(time_scale=5, tool_output=(1, "ctrl_box"))
    robot.connect()
    ex = Executor(robot, poll_s=0.002, queue_mode="drain")
    ex.start("j1", config(cut_plan(size=60.0, n_lines=8)))
    assert ex.wait("j1", 10)["state"] == "done"
    assert robot.max_in_flight <= 3
    assert len(robot.empty_at) < robot.moves_sent  # drena cada 3 órdenes, no antes de cada una


def test_halt_without_known_outputs_is_not_confirmed():
    robot, ex, _ = make()
    res = ex.halt_all([])
    assert res["output_off"] is False and res["cell_locked"] is True
    assert ex.cell_status()["cell_locked"] is True


def test_manual_lock_blocks_start_until_known_outputs_read_zero():
    robot, ex, _ = make()
    ex.lock_cell("almacén dañado")
    with pytest.raises(CellLocked):
        ex.start("j2", config())
    assert ex.unlock_cell([]) is False
    assert ex.unlock_cell([Tool()]) is True
    assert ex.start("j2", config())["job_id"] == "j2"
    ex.wait("j2", 10)


def test_start_refuses_a_request_that_predates_a_cell_stop():
    robot, ex, _ = make()
    seen = ex.stop_count()
    ex.halt_all([Tool()])
    with pytest.raises(CellStopped):
        ex.start("j1", config(), stop_count=seen)
    assert robot.moves_sent == 0 and ex.active() is None
    assert ex.start("j1", config(), stop_count=ex.stop_count())["job_id"] == "j1"
    ex.wait("j1", 10)


def test_close_stops_the_heartbeat_thread():
    ex = Executor(FakeRobot())
    ex.close()
    assert not ex._beat.is_alive()


def test_resume_checks_for_a_halt_before_turning_output_on(monkeypatch):
    robot, ex, _ = make(time_scale=5)
    ex.start("j1", config(cut_plan(size=300.0)))
    wait_for(lambda: robot.state().tool_on)
    ex.pause("j1")
    real_emit = ex._emit

    def emit(job):
        real_emit(job)
        if job.state == "resuming":  # la parada llega justo antes de encender
            ex.stop("j1")

    monkeypatch.setattr(ex, "_emit", emit)
    n = len(robot.do_log)
    ex.resume("j1")
    ex.wait("j1", 10)
    assert not [v for _, _, v in robot.do_log[n:] if v == 1]
    assert ex.status("j1")["output_off"] is True


def test_halt_stops_a_jog_before_the_outputs(sdk):
    robot, rpc = sdk
    ex = Executor(robot, output_verify_s=0.05)
    robot.jog(0, 1, 40.0)
    ex.halt_all([Tool()])
    assert rpc.jog_stops == 1


@pytest.mark.parametrize(("delay", "applied"), [(0.2, True), (None, False)])
def test_set_tool_returns_once_the_controller_reports_it(sdk, monkeypatch, delay, applied):
    robot, rpc = sdk
    monkeypatch.setattr(fairino_mod, "TOOL_CONFIRM_S", 0.5)
    rpc.tool_delay = delay
    robot.set_wobj(0, TableFrame(rotation=[[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]], pose=[0.0] * 6))
    if not applied:
        with pytest.raises(RobotError):
            robot.set_tool(3, [0.0] * 6)
        return
    robot.set_tool(3, [0.0] * 6)
    robot.move_l([0.0] * 6, 10.0, 0.0)  # el marco de herramienta ya coincide: sin fallo espurio
    assert robot.state().tool_id == 3


def test_jog_renewal_keeps_going_and_a_new_jog_stops_the_previous_one(sdk):
    robot, rpc = sdk
    robot.jog(0, 1, 40.0, restart=True)
    robot.jog(0, 1, 40.0)  # renovación: ni parada ni orden nueva (replanificar movía el brazo a pasitos)
    assert rpc.jog_stops == 0 and len(rpc.jogs) == 1
    robot.jog(0, -1, 40.0)  # mismo eje, otro sentido
    assert rpc.jog_stops == 1 and len(rpc.jogs) == 2


def test_the_step_is_the_jog_distance_and_a_change_sends_a_new_order(sdk):
    robot, rpc = sdk
    robot.jog(2, -1, 10.0, step=2.5, restart=True)
    assert rpc.jogs == [(2, 3, 0, 2.5, 10.0)]
    robot.jog(2, -1, 10.0, step=2.5)
    assert len(rpc.jogs) == 1
    robot.jog(2, -1, 15.0, step=2.5)  # otra velocidad
    robot.jog(2, -1, 15.0, step=50.0)  # otro paso
    assert [j[3:] for j in rpc.jogs] == [(2.5, 10.0), (2.5, 15.0), (50.0, 15.0)]


def test_a_new_press_always_sends_its_order_even_on_the_same_axis(sdk):
    robot, rpc = sdk
    robot.jog(0, 1, 40.0, step=5.0, restart=True)
    robot.jog(0, 1, 40.0, step=5.0, restart=True)  # pulsación nueva sin parada en medio: para y vuelve a mandar
    assert len(rpc.jogs) == 2 and rpc.jog_stops == 1


def test_a_jog_after_a_stop_always_sends_a_new_order(sdk):
    robot, rpc = sdk
    robot.jog(0, 1, 40.0)
    robot.jog_stop()
    robot.jog(0, 1, 40.0)
    assert len(rpc.jogs) == 2


@pytest.mark.parametrize("confirmed", [True, False])
def test_a_finished_job_confirms_its_output_is_off(monkeypatch, confirmed):
    robot, ex, events = make(time_scale=500)
    if not confirmed:
        monkeypatch.setattr(ex, "_halt_outputs", lambda *a, **k: False)
    ex.start("j1", config())
    final = ex.wait("j1", 10)
    assert final["state"] == "done" and final["output_off"] is confirmed
    assert events[-1]["output_off"] is confirmed
    assert ex.cell_status()["cell_locked"] is (not confirmed)


def test_unexpected_failure_reason_is_spanish_and_hides_the_raw_error(monkeypatch):
    _, ex, _ = make()

    def boom(job):
        raise RuntimeError("detalle interno del SDK")

    monkeypatch.setattr(ex, "_body", boom)
    ex.start("j1", config())
    reason = ex.wait("j1", 5)["reason"]
    assert reason.startswith("Fallo inesperado") and "detalle interno" not in reason


def test_motion_speed_goes_as_a_percentage_of_the_robot_max_speed(sdk):
    # El FR10 real rechazó el modo físico (mm/s) con el error 182: se manda porcentaje sobre 1000 mm/s.
    robot, rpc = sdk
    robot.set_wobj(0, TableFrame(rotation=[[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]], pose=[0.0] * 6))
    robot.move_l([0.0] * 6, 20.0, 0.0)
    assert rpc.last_move_kw["vel"] == pytest.approx(2.0)
    assert "velAccParamMode" not in rpc.last_move_kw
    robot.move_l([0.0] * 6, 0.01, 0.0)
    assert rpc.last_move_kw["vel"] == pytest.approx(0.01)  # nunca 0: el robot no se movería
    robot.move_l([0.0] * 6, 5000.0, 0.0)
    assert rpc.last_move_kw["vel"] == 100.0


@pytest.mark.parametrize(("dry_run", "cut_z", "lift_z"), [(True, 15.0, 30.0), (False, -5.0, 10.0)])
def test_dry_run_flies_the_same_path_in_the_air(monkeypatch, dry_run, cut_z, lift_z):
    # Sin láser nunca se baja a la mesa (raspa la herramienta): misma ruta con todas las alturas +20 mm.
    robot, ex, _ = make()
    real_move = robot.move_l
    zs: list[float] = []

    def spy(pose, *a, **k):
        zs.append(pose[2])
        return real_move(pose, *a, **k)

    monkeypatch.setattr(robot, "move_l", spy)
    ex.start("j1", config(dry_run=dry_run))
    assert ex.wait("j1", 10)["state"] == "done"
    # travel (z inicial), plunge, 4 líneas, lift
    assert zs[1:6] == [cut_z] * 5 and zs[-1] == lift_z
