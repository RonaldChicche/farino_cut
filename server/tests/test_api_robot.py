import threading
import time
from dataclasses import replace

import pytest
from clients import Client

from server.api.state import FRAME_UNSENT_WARNING, STALE_STATE_MESSAGE, RobotFreshness
from server.app import create_app
from server.robot.fake import FakeRobot
from server.robot.port import RobotError
from test_api import CALIBRATION, plan_and_calibrate, upload, wait_state


class SpyRobot(FakeRobot):
    def __init__(self) -> None:
        super().__init__(time_scale=1.0)
        self.jogs: list[int] = []
        self.jog_orders: list[tuple[int, float, bool]] = []
        self.jog_stops = 0
        self.tools: list[tuple[int, list[float]]] = []
        self.frames: list[str] = []
        self.connect_error: Exception | None = None

    def jog(self, axis, direction, speed, step=20.0, restart=False):
        super().jog(axis, direction, speed, step, restart)
        self.jogs.append(axis)
        self.jog_orders.append((axis, step, restart))

    def jog_stop(self):
        super().jog_stop()
        self.jog_stops += 1

    def set_tool(self, tool_id, offset):
        super().set_tool(tool_id, offset)
        self.tools.append((tool_id, offset))

    def pose(self, frame="table"):
        self.frames.append(frame)
        return [0.0] * 6

    def connect(self):
        if self.connect_error is not None:
            raise self.connect_error
        super().connect()


def tool(port: int = 0, tool_id: int = 1, offset=None) -> dict:
    return {"name": f"Láser {port}", "tool_id": tool_id, "do_port": port, "do_kind": "ctrl_box",
            "on_delay_ms": 0, "off_delay_ms": 0, "tcp_offset": offset or [0.0] * 6}


def test_jog_stops_on_the_server_when_renewals_stop(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        body = {"axis": "x", "direction": 1, "speed": 5}
        base = robot.jog_stops  # el arranque ya apaga el jog
        for _ in range(10):
            assert c.post("/api/robot/jog", json=body).status_code == 200
            time.sleep(0.05)
        assert robot.jog_stops == base
        time.sleep(0.6)
        assert robot.jog_stops == base + 1


@pytest.mark.parametrize("body", [
    {"axis": "w", "direction": 1, "speed": 5},
    {"axis": "x", "direction": 0, "speed": 5},
    {"axis": "x", "direction": 1, "speed": 0},
    {"axis": "x", "direction": 1, "speed": 100.5},
])
def test_jog_rejects_bad_axis_direction_or_speed(tmp_path, body):
    with Client(create_app(tmp_path, lambda: SpyRobot())) as c:
        assert c.post("/api/robot/jog", json=body).status_code == 422


def test_jog_stop_and_robot_stop_cancel_the_deadman(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        body = {"axis": "z", "direction": -1, "speed": 5}
        base = robot.jog_stops  # el arranque ya apaga el jog
        c.post("/api/robot/jog", json=body)
        assert c.post("/api/robot/jog/stop").status_code == 200
        assert robot.jog_stops == base + 1
        c.post("/api/robot/jog", json=body)
        assert c.post("/api/robot/stop").status_code == 200
        stopped = robot.jog_stops
        time.sleep(0.6)
        assert robot.jog_stops == stopped  # el temporizador quedó cancelado


def test_pose_defaults_to_table_frame_and_rejects_unknown_frames(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        assert c.get("/api/robot/pose").status_code == 200
        assert c.get("/api/robot/pose?frame=base").status_code == 200
        assert c.get("/api/robot/pose?frame=otro").status_code == 422
    assert robot.frames == ["table", "base"]


def test_jog_is_refused_when_the_cell_is_locked(tmp_path):
    (tmp_path / "outputs.json").write_text("{no json")
    with Client(create_app(tmp_path, lambda: SpyRobot())) as c:
        assert c.post("/api/robot/jog", json={"axis": "x", "direction": 1, "speed": 5}).status_code == 423


def test_tool_recipe_is_sent_to_the_robot_and_busy_or_missing_is_refused(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        recipe_id = c.post("/api/recipes/tools", json=tool(1, tool_id=7, offset=[1, 2, 3, 0, 0, 0])).json()["id"]
        assert c.post("/api/robot/tool", json={"tool_recipe_id": "no-existe"}).status_code == 404
        r = c.post("/api/robot/tool", json={"tool_recipe_id": recipe_id})
        assert r.status_code == 200 and r.json()["active_tool_recipe_id"] == recipe_id
        assert robot.tools == [(7, [1, 2, 3, 0, 0, 0])]

        job_id = plan_and_calibrate(c, upload(c, size=300.0))
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        assert c.post("/api/robot/tool", json={"tool_recipe_id": recipe_id}).status_code == 409
        c.post("/api/robot/stop")
        wait_state(c, job_id, "stopped")


def test_robot_error_on_tool_is_503_with_its_message(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        recipe_id = c.post("/api/recipes/tools", json=tool()).json()["id"]

        def refuse(*_args):
            raise RobotError(-3, "herramienta no válida")

        robot.set_tool = refuse
        r = c.post("/api/robot/tool", json={"tool_recipe_id": recipe_id})
        assert r.status_code == 503 and "herramienta no válida" not in r.json()["detail"]  # el detalle va al log
        assert r.json()["detail"].startswith("El robot no respondió (código -3)")


def test_calibration_refuses_a_tool_that_is_not_the_active_one(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        recipe_id = c.post("/api/recipes/tools", json=tool(2, tool_id=4)).json()["id"]
        assert c.post("/api/table/calibrate", json={**CALIBRATION, "frame": "table"}).status_code == 422
        r = c.post("/api/table/calibrate", json={**CALIBRATION, "tool_recipe_id": recipe_id})
        assert r.status_code == 409 and "vuelva a capturar los puntos" in r.json()["detail"]
        assert robot.tools == []  # no se aplica en silencio
        c.post("/api/robot/tool", json={"tool_recipe_id": recipe_id})
        assert c.get("/api/robot/status").json()["active_tool"] == recipe_id
        assert c.post("/api/table/calibrate", json={**CALIBRATION, "tool_recipe_id": recipe_id}).status_code == 200
        assert c.post("/api/table/calibrate", json=CALIBRATION).status_code == 200  # sin id: la activa


def test_connect_resends_the_frame_refuses_while_busy_and_reports_failures(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        c.post("/api/table/calibrate", json=CALIBRATION)
        robot.drop_connection(reconnectable=True)
        r = c.post("/api/robot/connect")
        assert r.status_code == 200 and r.json()["connected"] is True
        assert robot.table_frame is not None

        robot.connect_error = RobotError(-2, "sin red")
        r = c.post("/api/robot/connect")
        assert r.status_code == 503 and r.json()["detail"].startswith("No se pudo conectar al robot")
        assert "sin red" not in r.json()["detail"]

        robot.connect_error = None
        job_id = plan_and_calibrate(c, upload(c, size=300.0))
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        assert c.post("/api/robot/connect").status_code == 409
        c.post("/api/robot/stop")
        wait_state(c, job_id, "stopped")


def test_unreadable_known_outputs_lock_the_cell_until_unlocked(tmp_path):
    (tmp_path / "outputs.json").write_text("{no json")
    with Client(create_app(tmp_path, lambda: SpyRobot())) as c:
        status = c.get("/api/robot/status").json()
        assert status["cell_locked"] is True
        assert c.post("/api/robot/jog", json={"axis": "x", "direction": 1, "speed": 5}).status_code == 423


def test_unlock_with_no_known_outputs_says_what_to_repair(tmp_path):
    (tmp_path / "outputs.json").write_text("{no json")
    with Client(create_app(tmp_path, lambda: SpyRobot())) as c:
        r = c.post("/api/robot/unlock")
        assert r.status_code == 409 and "reinicie el servidor tras repararlo" in r.json()["detail"]


def test_unreadable_recipes_do_not_lock_the_cell(tmp_path):
    (tmp_path / "recipes.json").write_text("{no json")
    with Client(create_app(tmp_path, lambda: SpyRobot())) as c:
        assert c.get("/api/robot/status").json()["cell_locked"] is False


def test_unlock_clears_a_lock_when_the_known_outputs_read_off(tmp_path):
    with Client(create_app(tmp_path, lambda: SpyRobot())) as c:
        assert c.put("/api/robot/laser-output", json={"port": 3, "kind": "ctrl"}).status_code == 200
    (tmp_path / "outputs.json").write_text("{no json")  # el láser sigue conocido por table.json
    with Client(create_app(tmp_path, lambda: SpyRobot())) as c:
        assert c.get("/api/robot/status").json()["cell_locked"] is True
        r = c.post("/api/robot/unlock")
        assert r.status_code == 200 and r.json()["cell_locked"] is False


def test_corrupt_table_is_reported_in_status(tmp_path):
    (tmp_path / "table.json").write_text("{oops")
    with Client(create_app(tmp_path, lambda: SpyRobot())) as c:
        assert "table.json está dañado" in c.get("/api/robot/status").json()["table_warning"]


class HangingJogRobot(SpyRobot):
    """El SDK no devuelve del jog hasta que el test lo suelta."""

    def __init__(self) -> None:
        super().__init__()
        self.entered = threading.Event()
        self.release = threading.Event()

    def jog(self, axis, direction, speed, step=20.0, restart=False):
        self.entered.set()
        self.release.wait(5)
        super().jog(axis, direction, speed, step, restart)


def test_stop_does_not_wait_for_a_hung_jog_and_the_late_jog_is_stopped(tmp_path):
    robot = HangingJogRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        jog = threading.Thread(target=c.post, args=("/api/robot/jog",),
                               kwargs={"json": {"axis": "z", "direction": 1, "speed": 5}})
        jog.start()
        assert robot.entered.wait(5)
        began = time.monotonic()
        assert c.post("/api/robot/stop").status_code == 200
        assert time.monotonic() - began < 1.0
        stops_before = robot.jog_stops
        robot.release.set()
        jog.join(5)
        assert robot.jog_stops > stops_before  # el jog que llegó tarde se para


class FlakyFrameRobot(SpyRobot):
    broken = True

    def set_wobj(self, wobj_id, frame):
        if self.broken:
            raise RobotError(-5, "sin enlace")
        super().set_wobj(wobj_id, frame)


def test_calibration_saves_the_table_before_the_frame_reaches_the_robot(tmp_path, monkeypatch):
    robot = FlakyFrameRobot()
    robot.broken = False
    sent = []
    with Client(create_app(tmp_path, lambda: robot)) as c:
        monkeypatch.setattr(robot, "set_wobj", lambda *args: sent.append(args))

        def disk_full(table):
            raise OSError(28, "disco lleno")

        monkeypatch.setattr(c.app.state.services.table, "save", disk_full)
        assert c.post("/api/table/calibrate", json=CALIBRATION).status_code == 503
        assert sent == []


def test_frame_that_does_not_reach_the_robot_is_saved_and_warned(tmp_path):
    robot = FlakyFrameRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        r = c.post("/api/table/calibrate", json=CALIBRATION)
        assert r.status_code == 503 and r.json()["detail"] == FRAME_UNSENT_WARNING
        assert c.get("/api/table").json()["points"] == CALIBRATION["points"]
        assert c.get("/api/robot/status").json()["table_warning"] == FRAME_UNSENT_WARNING

        robot.broken = False
        assert c.post("/api/table/calibrate", json=CALIBRATION).status_code == 200
        assert c.get("/api/robot/status").json()["table_warning"] is None


def test_unlock_after_an_sdk_timeout_asks_to_reconnect_first(tmp_path):
    robot = SpyRobot()
    robot._failed = True  # como queda FairinoRobot tras un timeout del SDK
    with Client(create_app(tmp_path, lambda: robot)) as c:
        r = c.post("/api/robot/unlock")
        assert r.status_code == 409
        assert "Reconecte el robot (POST /robot/connect) y luego desbloquee la celda." in r.json()["detail"]


def wait_until(condition, timeout: float = 5.0) -> None:
    end = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < end, "la condición no se cumplió a tiempo"
        time.sleep(0.05)


def test_stale_flag_follows_the_local_clock_not_the_robot_clock():
    now = [10.0]
    fresh = RobotFreshness(clock=lambda: now[0])
    state = FakeRobot().state()
    assert fresh.fields(state)["stale"] is False
    now[0] = 10.99
    assert fresh.fields(state)["stale"] is False
    now[0] = 11.0
    assert fresh.fields(state)["stale"] is True and fresh.fields(state)["stale_for_s"] == 1.0
    now[0] = 12.0
    assert fresh.fields(replace(state, frame_cnt=state.frame_cnt + 1))["stale"] is False


def test_frozen_telemetry_is_stale_in_the_event_and_in_status(tmp_path):
    robot = FakeRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c, c.websocket_connect("/api/ws") as ws:
        assert c.get("/api/robot/status").json()["stale"] is False
        robot.freeze_state()
        for _ in range(100):
            event = ws.receive_json()
            if event["type"] == "robot" and event["state"]["stale"]:
                break
        else:
            raise AssertionError("el evento robot nunca marcó estado viejo")
        assert event["state"]["stale_for_s"] >= 1.0
        status = c.get("/api/robot/status").json()
        assert status["stale"] is True and status["stale_for_s"] >= 1.0
        robot.thaw_state()
        assert c.get("/api/robot/status").json()["stale"] is False


def test_run_is_refused_with_stale_telemetry_and_the_cell_stays_free(tmp_path):
    robot = FakeRobot(time_scale=200.0)
    with Client(create_app(tmp_path, lambda: robot)) as c:
        doc_id = upload(c)
        job_id = plan_and_calibrate(c, doc_id)
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        wait_state(c, job_id, "done")
        robot.freeze_state()
        wait_until(lambda: c.get("/api/robot/status").json()["stale"])
        refused = c.post(f"/api/jobs/{job_id}/run", json={"dry_run": False})
        assert refused.status_code == 409 and refused.json()["detail"] == STALE_STATE_MESSAGE
        other = c.post("/api/jobs/plan", json={"document_id": doc_id, "layer_recipes": {"CORTE": "acero-5mm-ejemplo"}})
        refused_dry = c.post(f"/api/jobs/{other.json()['job_id']}/run", json={"dry_run": True})
        assert refused_dry.status_code == 409 and refused_dry.json()["detail"] == STALE_STATE_MESSAGE
        status = c.get("/api/robot/status").json()
        assert status["cell_locked"] is False and status["active_job_id"] is None


def test_calibration_warns_about_a_tilted_table_without_refusing_it(tmp_path):
    tilted = {"points": [[100, 200, 50, 0, 0, 0], [200, 200, 50, 0, 0, 0], [100, 300, 100, 0, 0, 0]]}
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        flat = c.post("/api/table/calibrate", json=CALIBRATION)
        assert flat.status_code == 200 and flat.json()["warnings"] == []
        r = c.post("/api/table/calibrate", json=tilted)
        assert r.status_code == 200
        assert r.json()["warnings"] == [
            "La mesa está muy inclinada respecto a la base (27°): "
            "compruebe que el brazo alcance todos sus puntos con la herramienta hacia abajo."
        ]


def test_output_test_pulses_the_output_and_leaves_it_off(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        r = c.post("/api/robot/output-test", json={"port": 1, "kind": "tool"})
        assert r.status_code == 200 and r.json() == {"port": 1, "kind": "tool", "seen_on": True}
        assert [w for w in robot.do_log if w[:2] == (1, "tool")][-2:] == [(1, "tool", 1), (1, "tool", 0)]
        assert robot.tool_do == 0
    # Registrada: el arranque y la parada la apagan aunque no sea la salida del láser.
    assert '"do_kind": "tool"' in (tmp_path / "outputs.json").read_text()


def test_output_test_rejects_out_of_range_ports(tmp_path):
    with Client(create_app(tmp_path, lambda: SpyRobot())) as c:
        assert c.post("/api/robot/output-test", json={"port": 2, "kind": "tool"}).status_code == 422
        assert c.post("/api/robot/output-test", json={"port": 16, "kind": "ctrl"}).status_code == 422


class StuckOnRobot(SpyRobot):
    def set_do(self, port, kind, value):
        if value == 0 and getattr(self, "stuck", False):
            raise RobotError(-1, "sin respuesta")
        super().set_do(port, kind, value)


def test_output_test_locks_the_cell_when_the_output_cannot_be_turned_off(tmp_path):
    robot = StuckOnRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        robot.stuck = True
        r = c.post("/api/robot/output-test", json={"port": 0, "kind": "tool"})
        assert r.status_code == 503 and "bloqueada" in r.json()["detail"]
        assert c.get("/api/robot/status").json()["cell_locked"] is True
        assert c.post("/api/robot/output-test", json={"port": 0, "kind": "tool"}).status_code == 409


def test_tcp_calibration_computes_the_offset_without_touching_the_robot(tmp_path):
    from test_cell_tcp import TILTS, TOOL, flange_pose

    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        r = c.post("/api/recipes/tools/calibrate-tcp", json={"poses": [flange_pose(t) for t in TILTS]})
        assert r.status_code == 200
        body = r.json()
        assert body["tcp_offset"][:3] == pytest.approx(TOOL, abs=1e-3) and body["tcp_offset"][3:] == [0, 0, 0]
        assert body["residual_max_mm"] < 1e-3 and body["warnings"] == []
        assert robot.tools == []  # calcular no aplica nada

        few = c.post("/api/recipes/tools/calibrate-tcp", json={"poses": [flange_pose(t) for t in TILTS[:3]]})
        assert few.status_code == 422
        same = c.post("/api/recipes/tools/calibrate-tcp", json={"poses": [flange_pose(TILTS[0])] * 4})
        assert same.status_code == 422 and "parecidas" in same.json()["detail"]
        short = c.post("/api/recipes/tools/calibrate-tcp", json={"poses": [[0, 0, 0]] * 4})
        assert short.status_code == 422


def test_flange_pose_is_served(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        assert c.get("/api/robot/pose", params={"frame": "flange"}).status_code == 200
        assert robot.frames[-1] == "flange"


def test_saving_a_new_offset_for_the_active_tool_requires_applying_it_again(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        recipe = tool(1, tool_id=7, offset=[1, 2, 3, 0, 0, 0])
        recipe_id = c.post("/api/recipes/tools", json=recipe).json()["id"]
        assert c.post("/api/robot/tool", json={"tool_recipe_id": recipe_id}).json()["active_tool_recipe_id"] == recipe_id
        renamed = {**recipe, "name": "otro nombre"}
        c.put(f"/api/recipes/tools/{recipe_id}", json=renamed)
        assert c.get("/api/robot/status").json()["active_tool_recipe_id"] == recipe_id  # mismo offset: sigue activa
        c.put(f"/api/recipes/tools/{recipe_id}", json={**renamed, "tcp_offset": [1, 2, 180, 0, 35, 0]})
        assert c.get("/api/robot/status").json()["active_tool_recipe_id"] is None


def test_jog_step_reaches_the_robot_and_is_bounded(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        r = c.post("/api/robot/jog", json={"axis": "z", "direction": -1, "speed": 5, "step": 2.5, "start": True})
        assert r.status_code == 200
        assert robot.jog_orders[-1] == (2, 2.5, True)
        c.post("/api/robot/jog/stop")
        c.post("/api/robot/jog", json={"axis": "x", "direction": 1, "speed": 5, "start": True})
        assert robot.jog_orders[-1] == (0, 20.0, True)  # sin paso: el de siempre
        c.post("/api/robot/jog/stop")
        for bad in ({"axis": "x", "step": 0}, {"axis": "x", "step": 101}, {"axis": "rz", "step": 46}):
            body = {"direction": 1, "speed": 5, "start": True, **bad}
            assert c.post("/api/robot/jog", json=body).status_code == 422, bad
        ok = c.post("/api/robot/jog", json={"axis": "ry", "direction": 1, "speed": 5, "step": 45, "start": True})
        assert ok.status_code == 200
