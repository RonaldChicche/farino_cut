import time

import pytest
from clients import Client

from server.api.state import TableStore
from server.app import create_app
from server.cell.table import Table
from server.geometry.drawing import rect
from server.robot.fake import FakeRobot
from test_api import CALIBRATION, STEEL, plan_and_calibrate, upload, wait_state
from test_api_robot import SpyRobot, tool, wait_until
from test_job_executor import config, cut_plan, make, wait_for


def test_stop_cancels_the_jog_and_the_interrupted_press_cannot_resume(tmp_path):
    robot = SpyRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        c.post("/api/recipes/tools", json=tool(1))
        body = {"axis": "x", "direction": 1, "speed": 5}
        epoch = c.post("/api/robot/jog", json=body).json()["epoch"]
        assert c.post("/api/robot/jog", json={**body, "epoch": epoch}).status_code == 200
        stop = c.post("/api/robot/stop").json()
        assert stop["halt"]["output_off"] is True and stop["cell_locked"] is False
        refused = c.post("/api/robot/jog", json={**body, "epoch": epoch})
        assert refused.status_code == 409
        assert refused.json()["detail"]["code"] == "jog_cancelled"
        assert c.post("/api/robot/jog", json=body).status_code == 409  # renovación sin época: también se rechaza
        time.sleep(0.4)  # la pulsación termina; una nueva empieza de cero con la época actual
        restarted = c.post("/api/robot/jog", json=body)
        assert restarted.status_code == 200 and restarted.json()["epoch"] == epoch + 1


def test_stop_reports_halt_and_repeats_safely(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        c.post("/api/recipes/tools", json=tool(1))
        first = c.post("/api/robot/stop").json()
        second = c.post("/api/robot/stop").json()
        assert first["halt"] == {"output_off": True, "job_id": None}
        assert second["halt"] == {"output_off": True, "job_id": None} and second["cell_locked"] is False


def test_laser_output_is_configured_read_and_turned_off_by_stop(tmp_path):
    robot = FakeRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        assert c.get("/api/robot/laser-output").json() is None
        assert c.put("/api/robot/laser-output", json={"port": 16, "kind": "ctrl"}).status_code == 422
        assert c.put("/api/robot/laser-output", json={"port": 2, "kind": "tool"}).status_code == 422
        r = c.put("/api/robot/laser-output", json={"port": 3, "kind": "ctrl"})
        assert r.status_code == 200 and r.json()["laser_output"] == {"port": 3, "kind": "ctrl"}
        assert r.json()["laser_on"] is False
        robot.set_do(3, "ctrl_box", 1)
        wait_until(lambda: c.get("/api/robot/status").json()["laser_on"] is True)
        with c.websocket_connect("/api/ws") as ws:
            event = next(e for e in (ws.receive_json() for _ in range(100)) if e["type"] == "robot")
        assert event["state"]["laser_output"] == {"port": 3, "kind": "ctrl"}
        assert event["state"]["output_unconfirmed"] is False
        halted = c.post("/api/robot/stop").json()
        assert halted["halt"]["output_off"] is True and halted["laser_on"] is False


def test_unconfirmed_output_locks_the_cell_without_a_job_until_unlocked(tmp_path):
    robot = FakeRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        c.put("/api/robot/laser-output", json={"port": 3, "kind": "ctrl"})
        robot.set_do(3, "ctrl_box", 1)
        wait_until(lambda: c.get("/api/robot/status").json()["laser_on"] is True)
        robot.fail_set_do(0)
        stop = c.post("/api/robot/stop").json()
        assert stop["halt"]["output_off"] is False and stop["cell_locked"] is True
        assert stop["output_unconfirmed"] is True
        robot.fail_set_do(None)
        robot.set_do(3, "ctrl_box", 0)
        unlocked = c.post("/api/robot/unlock").json()
        assert unlocked["cell_locked"] is False and unlocked["output_unconfirmed"] is False


def test_progress_reports_confirmed_steps_and_ends_at_the_total():
    robot, ex, events = make(time_scale=200.0)
    steps = cut_plan()
    ex.start("j1", config(steps, dry_run=True))
    wait_for(lambda: ex.status("j1")["state"] in ("done", "fault", "stopped"))
    progress = [e for e in events if e.get("job_id") == "j1" and "done_index" in e]
    done = [e["done_index"] for e in progress]
    assert done == sorted(done)
    # Mientras corre, los pasos confirmados no pasan del paso en curso; al terminar, son todos.
    assert all(e["done_index"] <= e["step_index"] for e in progress if e["state"] != "done")
    assert ex.status("j1")["done_index"] == len(steps)


def test_planned_job_before_run_reports_no_dry_run_flag(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        job_id = plan_and_calibrate(c, upload(c))
        assert c.get(f"/api/jobs/{job_id}").json()["dry_run"] is None


def test_drawing_errors_are_spanish():
    with pytest.raises(ValueError, match="^El rectángulo necesita ancho y alto positivos.$"):
        rect("r", 0, 0, 0, 5)


def test_renewal_after_an_expired_press_or_a_stop_needs_start(tmp_path):
    robot = SpyRobot()
    body = {"axis": "x", "direction": 1, "speed": 5}
    with Client(create_app(tmp_path, lambda: robot)) as c:
        epoch = c.post("/api/robot/jog", json=body).json()["epoch"]
        time.sleep(0.4)  # caducó: el servidor ya paró el brazo
        expired = c.post("/api/robot/jog", json={**body, "epoch": epoch})
        assert expired.status_code == 409 and expired.json()["detail"]["code"] == "jog_expired"
        started = c.post("/api/robot/jog", json={**body, "epoch": epoch, "start": True})
        assert started.status_code == 200 and started.json()["epoch"] == epoch

        c.post("/api/robot/stop")
        stale = c.post("/api/robot/jog", json={**body, "epoch": epoch})
        assert stale.status_code == 409 and stale.json()["detail"]["code"] == "jog_cancelled"
        restarted = c.post("/api/robot/jog", json={**body, "epoch": epoch + 1, "start": True})
        assert restarted.status_code == 200 and restarted.json()["epoch"] == epoch + 1


def test_cut_needs_the_table_laser_output_and_ignores_the_recipe_port(tmp_path):
    robot = FakeRobot(time_scale=200.0)
    with Client(create_app(tmp_path, lambda: robot)) as c:
        doc_id = upload(c)
        assert c.post("/api/table/calibrate", json=CALIBRATION).status_code == 200
        body = {"document_id": doc_id, "placement": {"dx": 10, "dy": 10, "rot_deg": 0},
                "layer_recipes": {"CORTE": STEEL}}
        refused = c.post("/api/jobs/plan", json=body)
        assert refused.status_code == 409
        assert refused.json()["detail"] == "La salida del láser no está configurada. Defínala en Mesa."
        assert c.post("/api/robot/jog", json={"axis": "x", "direction": 1, "speed": 5}).status_code == 200
        c.post("/api/robot/jog/stop")

        c.put("/api/robot/laser-output", json={"port": 3, "kind": "ctrl"})
        job_id = c.post("/api/jobs/plan", json=body).json()["job_id"]
        before = len(robot.do_log)
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        wait_state(c, job_id, "done")
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": False}).status_code == 200
        wait_state(c, job_id, "done")
        used = robot.do_log[before:]
        assert {port for port, _, _ in used} == {3} and (3, "ctrl_box", 1) in used  # la receta usa el puerto 0


def test_table_is_read_once_and_reread_only_after_a_save(tmp_path):
    store = TableStore(tmp_path / "table.json")
    store.save(Table(size_mm=(500, 400)))
    assert store.get().size_mm == (500, 400)
    (tmp_path / "table.json").unlink()
    assert store.get().size_mm == (500, 400)  # sin volver a leer el archivo
    store.save(Table(size_mm=(300, 300)))
    assert store.get().size_mm == (300, 300)
