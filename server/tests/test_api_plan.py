import asyncio
import threading

import pytest
import server.api.state as state_api
from clients import Client

from server.api.ws import QUEUE_MAX, EventHub
from server.app import create_app
from server.robot.fake import FakeRobot
from test_api import CALIBRATION, STEEL, plan_and_calibrate, upload, wait_state

MOVED_CALIBRATION = {"points": [[120, 200, 50, 0, 0, 0], [120, 400, 50, 0, 0, 0], [20, 200, 50, 0, 0, 0]]}


class HoldRunBody:
    """Retiene el cuerpo de «Cortar» justo después de llegar: el handler aún no ha leído el contador de paradas."""

    def __init__(self, app) -> None:
        self.app = app
        self.armed = False
        self.arrived = threading.Event()
        self.release = threading.Event()

    async def __call__(self, scope, receive, send) -> None:
        if self.armed and scope["type"] == "http" and scope["path"].endswith("/run"):
            async def held_receive():
                message = await receive()
                self.arrived.set()
                await asyncio.to_thread(self.release.wait, 5)
                return message

            await self.app(scope, held_receive, send)
        else:
            await self.app(scope, receive, send)


@pytest.mark.parametrize(("stop", "code"), [(None, 200), ("robot", 409), ("job", 409)])
def test_cut_is_judged_by_the_stops_before_it_arrived(tmp_path, stop, code):
    robot = FakeRobot(time_scale=200.0)
    app = create_app(tmp_path, lambda: robot)
    held = HoldRunBody(app)
    with Client(held) as c:
        job_id = plan_and_calibrate(c, upload(c))
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        wait_state(c, job_id, "done")
        held.armed = True
        codes = {}
        cut = threading.Thread(target=lambda: codes.update(
            cut=c.post(f"/api/jobs/{job_id}/run", json={"dry_run": False}).status_code))
        cut.start()
        assert held.arrived.wait(5)
        if stop is not None:
            path = "/api/robot/stop" if stop == "robot" else f"/api/jobs/{job_id}/stop"
            assert c.post(path).status_code == 200
        held.release.set()
        cut.join(10)
        assert codes["cut"] == code


def test_a_stop_pressed_while_the_cut_is_being_sent_is_not_undone(tmp_path):
    robot = FakeRobot(time_scale=200.0)
    with Client(create_app(tmp_path, lambda: robot)) as c:
        job_id = plan_and_calibrate(c, upload(c))
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        wait_state(c, job_id, "done")
        services = c.app.state.services

        def stop_while_sending(wobj_id, frame):
            services.executor.halt_all([], reason="parada del operador")

        robot.set_wobj = stop_while_sending
        r = c.post(f"/api/jobs/{job_id}/run", json={"dry_run": False})
        assert r.status_code == 409 and r.json()["detail"] == "Se pidió parar la celda; reintente."
        assert services.executor.active() is None


def test_real_cut_is_refused_when_the_table_changed_after_the_dry_run(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot(time_scale=200.0))) as c:
        job_id = plan_and_calibrate(c, upload(c))
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        wait_state(c, job_id, "done")
        assert c.post("/api/table/calibrate", json=MOVED_CALIBRATION).status_code == 200
        r = c.post(f"/api/jobs/{job_id}/run", json={"dry_run": False})
        assert r.status_code == 409 and r.json()["detail"] == "La mesa cambió desde que se planeó. Vuelva a planear y a simular."


def test_plan_endpoint_returns_the_steps_and_placed_contours(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        job_id = plan_and_calibrate(c, upload(c))
        plan = c.get(f"/api/jobs/{job_id}/plan").json()
        assert plan["steps"] and plan["summary"]["fits_table"] is True
        assert [p["id"] for p in plan["placed_contours"]] == ["c1"]
        assert plan["placed_contours"][0]["segments"][0]["a"][0] == 10  # colocado con dx=10


def test_placed_endpoint_uses_the_plan_placement_and_table_size(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        c.post("/api/table/calibrate", json=CALIBRATION)
        doc_id = upload(c)
        r = c.post(f"/api/documents/{doc_id}/placed", json={"placement": {"dx": 10, "dy": 10, "rot_deg": 0}})
        assert r.status_code == 200 and r.json()["bounds"] == [10, 10, 110, 110] and r.json()["fits_table"] is True
        r = c.post(f"/api/documents/{doc_id}/placed", json={"placement": {"dx": 950, "dy": 10, "rot_deg": 0}})
        assert r.json()["fits_table"] is False
        assert c.post("/api/documents/no-existe/placed", json={}).status_code == 404


def test_plan_endpoint_keeps_every_placed_contour_with_its_cut_flag(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        doc_id = upload(c)
        c.post(f"/api/documents/{doc_id}/contours",
               json={"kind": "rect", "x": 200, "y": 0, "w": 50, "h": 50, "radius": 5, "layer": "OTRA"})
        job_id = plan_and_calibrate(c, doc_id)
        plan = c.get(f"/api/jobs/{job_id}/plan").json()
        cut_id = next(p["id"] for p in plan["placed_contours"] if p["cut"])
        assert sorted(p["cut"] for p in plan["placed_contours"]) == [False, True]
        assert plan["cut_contour_ids"] == [cut_id]
        assert any("sin receta" in w for w in plan["warnings"]) and plan["skipped_open"] == []


def test_placed_reports_fits_cut_only_for_the_layers_with_a_recipe(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        doc_id = upload(c)
        c.post(f"/api/documents/{doc_id}/contours",
               json={"kind": "rect", "x": 980, "y": 0, "w": 50, "h": 50, "radius": 5, "layer": "OTRA"})
        body = {"placement": {"dx": 0, "dy": 0, "rot_deg": 0}}
        whole = c.post(f"/api/documents/{doc_id}/placed", json=body).json()
        assert whole["fits_table"] is False and whole["fits_cut"] is False
        cut = c.post(f"/api/documents/{doc_id}/placed", json={**body, "layer_recipes": {"CORTE": STEEL}}).json()
        assert cut["fits_table"] is False and cut["fits_cut"] is True


def test_job_id_after_a_restart_is_not_found_and_its_plan_has_expired(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        job_id = plan_and_calibrate(c, upload(c))
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        r = c.get(f"/api/jobs/{job_id}")
        assert r.status_code == 404 and r.json()["detail"] == "Trabajo no encontrado."
        r = c.get(f"/api/jobs/{job_id}/plan")
        assert r.status_code == 404 and r.json()["detail"] == "El plan caducó; vuelva a planear."


def test_unwritable_data_folder_answers_503_with_a_reason(tmp_path, monkeypatch):
    def denied(path, text):
        raise PermissionError(13, "Permiso denegado")

    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        monkeypatch.setattr(state_api, "write_atomic", denied)
        r = c.post("/api/documents/empty", json={})
        assert r.status_code == 503 and "permisos" in r.json()["detail"]


def test_only_the_latest_robot_event_waits_for_a_slow_client():
    hub = EventHub()
    client = hub.subscribe()
    hub.publish({"type": "robot", "n": 1})
    hub.publish({"type": "progress"})
    hub.publish({"type": "robot", "n": 2})

    async def read_two():
        return [await client.get(), await client.get()]

    first, second = asyncio.run(read_two())
    assert first["type"] == "progress" and second["type"] == "robot" and second["n"] == 2


def test_client_with_too_many_unread_events_is_dropped():
    hub = EventHub()
    hub.subscribe()
    for _ in range(QUEUE_MAX + 1):
        hub.publish({"type": "progress"})
    assert not hub._clients


def test_plan_keeps_its_warnings_and_skipped_open_after_a_reload(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        c.post("/api/table/calibrate", json=CALIBRATION)
        doc_id = c.post("/api/documents/empty", json={"name": "Abierta"}).json()["id"]
        c.post(f"/api/documents/{doc_id}/contours", json={"kind": "line", "a": [0, 0], "b": [50, 0], "layer": "CORTE"})
        planned = c.post("/api/jobs/plan", json={"document_id": doc_id, "layer_recipes": {"CORTE": STEEL}}).json()
        assert planned["skipped_open"] == ["c1"] and planned["warnings"]
        reloaded = c.get(f"/api/jobs/{planned['job_id']}/plan").json()
        assert reloaded["skipped_open"] == planned["skipped_open"]
        assert reloaded["warnings"] == planned["warnings"]
