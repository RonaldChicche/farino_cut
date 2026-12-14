"""Correcciones de la revisión: jog/stop de cualquiera, control con trabajo activo, láser, herramienta."""

import threading
import time

from clients import Client

from server.api.errors import spanish_or
from server.api.jog import JogDeadman
from server.api.session import ControlSession, SessionDenied
from server.app import create_app
from server.job.executor import JobConfig  # noqa: F401
from server.robot.fake import FakeRobot
from test_api import CALIBRATION, LASER, STEEL, plan_and_calibrate, upload, wait_state
from test_api_robot import SpyRobot, tool, wait_until
from test_api_session import JOG, as_, connected


def wait_any(c, job_id, states, timeout=15.0):
    end = time.monotonic() + timeout
    while True:
        snap = c.get(f"/api/jobs/{job_id}").json()
        if snap["state"] in states:
            return snap
        assert time.monotonic() < end, snap
        time.sleep(0.02)


def code(r):
    return r.json()["detail"]["code"]


# O1 ---------------------------------------------------------------------------------------------------

def test_jog_stop_from_another_device_ends_the_holders_press(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot), "A") as c:
        r = c.post("/api/robot/jog", json={**JOG, "start": True})
        assert r.status_code == 200
        epoch = r.json()["epoch"]
        assert c.post("/api/robot/jog/stop", headers=as_("B")).status_code == 200
        assert robot.jog_stops >= 1
        late = c.post("/api/robot/jog", json={**JOG, "epoch": epoch})  # renovación en vuelo, dentro de 300 ms
        assert late.status_code == 409 and code(late) == "jog_cancelled"
        late_legacy = c.post("/api/robot/jog", json=JOG)
        assert late_legacy.status_code == 409  # sin época, dentro de la ventana: tampoco reanuda
        again = c.post("/api/robot/jog", json={**JOG, "epoch": epoch + 1})
        assert again.status_code == 409 and code(again) == "jog_cancelled"
        reopened = c.post("/api/robot/jog", json={**JOG, "start": True})
        assert reopened.status_code == 200
        c.post("/api/robot/jog/stop")


def test_jog_expired_by_silence_is_not_cancelled(tmp_path):
    with Client(create_app(tmp_path, lambda: SpyRobot()), "A") as c:
        epoch = c.post("/api/robot/jog", json={**JOG, "start": True}).json()["epoch"]
        time.sleep(0.45)
        r = c.post("/api/robot/jog", json={**JOG, "epoch": epoch})
        assert r.status_code == 409 and code(r) == "jog_expired"
        assert r.json()["detail"]["message"] == "El jog expiró por falta de renovación. Suelte y vuelva a pulsar"
        assert c.post("/api/robot/jog", json={**JOG, "epoch": epoch, "start": True}).status_code == 200
        c.post("/api/robot/jog/stop")


def test_jog_stop_after_silence_still_reports_cancelled():
    class R:
        def jog(self, *a, **k): pass
        def jog_stop(self): pass
    j = JogDeadman(R(), timeout_s=0.05)
    assert j.renew(0, 1, 5, start=True) is None
    time.sleep(0.1)
    j.end_press()
    assert j.renew(0, 1, 5, epoch=j.epoch) == "jog_cancelled"
    assert j.renew(0, 1, 5, epoch=j.epoch, start=True) is None
    j.close()


# O2 ---------------------------------------------------------------------------------------------------

def test_release_during_job_leaves_nobody_able_to_pause(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot(time_scale=1.0)), "A") as c:
        job_id = plan_and_calibrate(c, upload(c, size=300.0))
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        r = c.post("/api/session/release")
        assert r.status_code == 409 and code(r) == "job_busy"
        assert c.get("/api/session").json()["you_are_controller"] is True
        assert c.post(f"/api/jobs/{job_id}/pause").status_code == 200
        assert c.post(f"/api/jobs/{job_id}/stop", headers=as_("B")).status_code == 200
        wait_state(c, job_id, "stopped")
        wait_until(lambda: c.get("/api/robot/status").json()["active_job_id"] is None)
        assert c.post("/api/session/release").status_code == 200


def test_disconnect_grace_does_not_release_control_during_a_job():
    busy = {"job": False, "paused": False}
    s = ControlSession(lambda e: None, job_busy=lambda: busy["job"], jog_busy=lambda: False, grace_s=0.05,
                       job_paused=lambda: busy["paused"], takeover_s=0.0)
    assert s.guard("A") is None
    s.socket_opened("A")
    busy["job"] = True
    s.socket_closed("A")
    time.sleep(0.2)
    assert s.snapshot("A")["controller"]["client_id"] == "A"  # no se liberó
    assert s.guard("B")[1]["code"] == "not_controller"
    # B no reclama mientras el trabajo corre, ni por la fuerza
    try:
        s.claim("B", None, True)
        raise AssertionError("debía rechazar")
    except SessionDenied as exc:
        assert exc.detail["code"] == "controller_busy_job"
    # con el trabajo en pausa y el titular fuera más del plazo, cualquiera puede reclamar
    busy["paused"] = True
    time.sleep(0.01)
    assert s.claim("B", None, False)["you_are_controller"] is True
    s.close()


def test_same_client_can_reclaim_when_no_holder_with_active_job():
    busy = {"job": False}
    s = ControlSession(lambda e: None, job_busy=lambda: busy["job"], jog_busy=lambda: False)
    assert s.guard("A") is None
    s._holder = None  # estado residual: sin titular
    busy["job"] = True
    assert s.guard("B")[1]["code"] == "controller_busy_job"
    assert s.guard("A") is None
    s.close()


def test_holder_lost_during_job_can_reconnect_and_pause(tmp_path, monkeypatch):
    import server.api.session as session_mod
    monkeypatch.setattr(session_mod, "DISCONNECT_GRACE_S", 0.1)
    with Client(create_app(tmp_path, lambda: FakeRobot(time_scale=1.0)), "A") as c:
        with connected(c, "A"):
            job_id = plan_and_calibrate(c, upload(c, size=300.0))
            assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        time.sleep(0.4)  # la gracia venció con el trabajo activo
        assert c.get("/api/session").json()["you_are_controller"] is True
        assert c.post(f"/api/jobs/{job_id}/pause").status_code == 200
        c.post(f"/api/jobs/{job_id}/stop")
        wait_state(c, job_id, "stopped")


# O3 ---------------------------------------------------------------------------------------------------

def test_laser_change_refused_while_cell_locked(tmp_path):
    robot = FakeRobot(time_scale=200.0)
    with Client(create_app(tmp_path, lambda: robot), "r") as c:
        assert c.put("/api/robot/laser-output", json={"port": 7, "kind": "ctrl"}).status_code == 200
        robot.freeze_state()
        time.sleep(0.05)
        assert c.post("/api/robot/stop").json()["cell_locked"] is True
        robot.thaw_state()
        p = c.put("/api/robot/laser-output", json={"port": 8, "kind": "ctrl"})
        assert p.status_code == 409
        assert c.get("/api/robot/laser-output").json() == {"port": 7, "kind": "ctrl"}
        assert c.post("/api/robot/unlock").status_code == 200


def test_laser_change_refused_with_a_damaged_table_file(tmp_path):
    (tmp_path / "table.json").write_text("{oops")
    with Client(create_app(tmp_path, lambda: SpyRobot()), "r") as c:
        r = c.put("/api/robot/laser-output", json={"port": 1, "kind": "ctrl"})
        assert r.status_code == 409 and "table.json" in r.json()["detail"]


def test_configured_laser_is_registered_in_outputs_and_switched_off_at_startup(tmp_path):
    with Client(create_app(tmp_path, lambda: SpyRobot()), "r") as c:
        assert c.put("/api/robot/laser-output", json={"port": 1, "kind": "tool"}).status_code == 200
    assert '"do_port": 1' in (tmp_path / "outputs.json").read_text()
    robot = FakeRobot()
    robot.connect()
    robot.set_do(1, "tool", 1)
    with Client(create_app(tmp_path, lambda: robot), "r") as c:
        assert c.get("/api/robot/status").json()["tool_do"] & (1 << 1) == 0


def test_laser_body_is_strict(tmp_path):
    with Client(create_app(tmp_path, lambda: SpyRobot()), "r") as c:
        for body in ({"port": 1.0, "kind": "ctrl"}, {"port": "1", "kind": "ctrl"}, {"port": True, "kind": "ctrl"},
                     {"port": 1, "kind": "CTRL"}, {"port": 1, "kind": "ctrl_box"}):
            assert c.put("/api/robot/laser-output", json=body).status_code == 422, body


# O4 ---------------------------------------------------------------------------------------------------

def test_first_run_after_tool_change_faults_with_lagging_telemetry(tmp_path):
    robot = FakeRobot(time_scale=15.0)
    robot.lag_s = 0.05
    with Client(create_app(tmp_path, lambda: robot), "A") as c:
        jid = plan_and_calibrate(c, upload(c, size=100.0))
        assert c.post(f"/api/jobs/{jid}/run", json={"dry_run": True}).status_code == 200
        done = wait_any(c, jid, {"done", "fault", "stopped"})
        assert done["state"] == "done", done["reason"]


def test_tool_mismatch_fault_is_retryable_with_the_same_job_id(tmp_path):
    robot = FakeRobot(time_scale=15.0)
    with Client(create_app(tmp_path, lambda: robot), "A") as c:
        jid = plan_and_calibrate(c, upload(c, size=100.0))
        real_set_tool = robot.set_tool
        robot.set_tool = lambda *a: None  # el controlador no cambia de herramienta
        assert c.post(f"/api/jobs/{jid}/run", json={"dry_run": True}).status_code == 200
        failed = wait_any(c, jid, {"fault", "done"})
        assert failed["state"] == "fault" and "reintentar" in failed["reason"]
        robot.set_tool = real_set_tool
        assert c.post(f"/api/jobs/{jid}/run", json={"dry_run": True}).status_code == 200
        assert wait_any(c, jid, {"done", "fault"})["state"] == "done"


# O5 ---------------------------------------------------------------------------------------------------

def test_spanish_or_generic():
    assert spanish_or("falta el avance de los contornos [1]", "x") == "falta el avance de los contornos [1]"
    assert spanish_or("ya hay un trabajo activo", "x") == "ya hay un trabajo activo"
    assert spanish_or("invalid literal for int()", "x") == "x"


def test_connect_failure_does_not_leak_raw_text(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot), "A") as c:
        from server.robot.port import RobotError
        robot.drop_connection(reconnectable=True)
        robot.connect_error = RobotError(-2, "socket.timeout: [Errno 60]")
        r = c.post("/api/robot/connect")
        assert r.status_code == 503 and "Errno" not in r.json()["detail"] and "No se pudo conectar" in r.json()["detail"]


# Recomendados -----------------------------------------------------------------------------------------

def test_stop_of_unknown_job_returns_the_halt_result_not_404(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot()), "A") as c:
        r = c.post("/api/jobs/no-existe/stop")
        assert r.status_code == 200
        body = r.json()
        assert body["job_id"] == "no-existe" and body["state"] is None and body["output_off"] is True


def test_controller_has_is_you_and_label_change_publishes(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot()), "A") as c:
        with c.websocket_connect("/api/ws?client=A") as wa, c.websocket_connect("/api/ws?client=B") as wb:
            wa.receive_json(), wb.receive_json()
            body = c.post("/api/session/claim", json={"label": "Tableta"}).json()
            assert body["controller"]["is_you"] is True and body["controller"]["client_id"] == "A"
            assert c.get("/api/session", headers=as_("B")).json()["controller"]["is_you"] is False
            events = [next_session_event(wa), next_session_event(wb)]
            assert events[0]["controller"]["is_you"] is True and events[1]["controller"]["is_you"] is False
            c.post("/api/session/claim", json={"label": "Taller"})
            assert next_session_event(wa)["controller"]["label"] == "Taller"
            denied = c.post("/api/session/claim", headers=as_("B")).json()["detail"]
            assert denied["controller"]["is_you"] is False


def next_session_event(ws):
    while True:
        e = ws.receive_json()
        if e["type"] == "session":
            return e


def test_robot_event_carries_current_job_id(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot()), "A") as c:
        jid = plan_and_calibrate(c, upload(c))
        with c.websocket_connect("/api/ws?client=A") as ws:
            for _ in range(50):
                e = ws.receive_json()
                if e["type"] == "robot":
                    assert e["state"]["current_job_id"] == jid
                    return
        raise AssertionError("sin evento robot")


def test_unknown_route_or_invalid_body_does_not_claim_control(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot()), "A") as c:
        assert c.post("/api/no-existe").status_code == 404
        assert c.get("/api/session").json()["controller"] is None
        assert c.put("/api/robot/laser-output", json={"port": "x", "kind": "ctrl"}).status_code == 422
        assert c.get("/api/session").json()["controller"] is None
        assert c.put("/api/robot/laser-output", json={"port": 2, "kind": "ctrl"}).status_code == 200
        assert c.get("/api/session").json()["you_are_controller"] is True


def test_session_exempt_is_strict(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot()), "A") as c:
        c.post("/api/recipes/tools", json=tool())
        r = c.post("/api/session/otra-cosa", headers=as_("B"))
        assert r.status_code in (404, 405)


def test_calibration_checks_the_tool_the_robot_reports(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot), "A") as c:
        rid = c.post("/api/recipes/tools", json=tool(2, tool_id=4)).json()["id"]
        c.post("/api/robot/tool", json={"tool_recipe_id": rid})
        robot.tool_id = 9  # el controlador informa otra herramienta
        r = c.post("/api/table/calibrate", json={**CALIBRATION, "tool_recipe_id": rid})
        assert r.status_code == 409
        robot.tool_id = 4
        wait_until(lambda: c.post("/api/table/calibrate", json={**CALIBRATION, "tool_recipe_id": rid}).status_code == 200)
