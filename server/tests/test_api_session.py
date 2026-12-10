import time
from contextlib import contextmanager

import server.api.session as session_mod
from clients import Client

from server.app import create_app
from server.robot.fake import FakeRobot
from test_api import plan_and_calibrate, upload, wait_state
from test_api_robot import tool, wait_until

JOG = {"axis": "x", "direction": 1, "speed": 5}


def as_(client_id: str) -> dict:
    return {"X-Client-Id": client_id}


@contextmanager
def connected(c, client_id: str):
    with c.websocket_connect(f"/api/ws?client={client_id}") as ws:
        ws.receive_json()  # evento session inicial: la conexión ya cuenta para el titular
        yield ws


def next_session(ws) -> dict:
    while True:
        event = ws.receive_json()
        if event["type"] == "session":
            return event


def test_first_action_claims_and_other_devices_only_watch(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot()), "A") as c:
        assert c.get("/api/session").json() == {"controller": None, "you_are_controller": False}
        assert c.post("/api/recipes/tools", json=tool()).status_code == 200
        assert c.get("/api/session").json()["you_are_controller"] is True

        view = c.post("/api/recipes/tools", json=tool(), headers=as_("B"))
        assert view.status_code == 409 and view.json()["detail"]["code"] == "not_controller"
        assert view.json()["detail"]["controller"]["client_id"] == "A"
        assert c.get("/api/session", headers=as_("B")).json()["you_are_controller"] is False
        assert c.get("/api/robot/status", headers=as_("B")).status_code == 200
        assert c.post("/api/robot/stop", headers=as_("B")).status_code == 200
        assert c.post("/api/robot/jog/stop", headers=as_("B")).status_code == 200

        anonymous = c.post("/api/recipes/tools", json=tool(), headers={"X-Client-Id": ""})
        assert anonymous.status_code == 400
        assert anonymous.json() == {"detail": "Falta el identificador del dispositivo"}


def test_busy_controller_refuses_claims_until_released(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot()), "A") as c:
        with connected(c, "A"):
            claimed = c.post("/api/session/claim", json={"label": "Tableta"}, headers=as_("A")).json()
            assert claimed["you_are_controller"] is True and claimed["controller"]["label"] == "Tableta"
            busy = c.post("/api/session/claim", headers=as_("B"))
            assert busy.status_code == 409 and busy.json()["detail"]["code"] == "controller_busy"
            assert busy.json()["detail"]["message"] == "Otro dispositivo controla el corte («Tableta»). Pida que lo suelte."
            assert busy.json()["detail"]["controller"]["client_id"] == "A"
            assert c.post("/api/session/release", headers=as_("B")).json()["controller"]["client_id"] == "A"
            assert c.post("/api/session/release", headers=as_("A")).json()["controller"] is None
        assert c.post("/api/session/claim", headers=as_("B")).json()["you_are_controller"] is True


def test_holder_that_disconnects_loses_control_after_the_grace_unless_it_returns(tmp_path, monkeypatch):
    monkeypatch.setattr(session_mod, "DISCONNECT_GRACE_S", 0.3)
    with Client(create_app(tmp_path, lambda: FakeRobot()), "A") as c:
        with connected(c, "A"):
            c.post("/api/session/claim", headers=as_("A"))
        assert c.post("/api/session/claim", headers=as_("B")).status_code == 409  # en la gracia
        with connected(c, "A"):  # vuelve con la misma identificación
            time.sleep(0.5)
            assert c.get("/api/session", headers=as_("A")).json()["you_are_controller"] is True
        wait_until(lambda: c.post("/api/session/claim", headers=as_("B")).status_code == 200)


def test_force_never_takes_control_during_a_job_or_a_jog(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot(time_scale=1.0)), "A") as c:
        with connected(c, "A"):
            job_id = plan_and_calibrate(c, upload(c, size=300.0))
            assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
            refused = c.post("/api/session/claim", json={"force": True}, headers=as_("B"))
            assert refused.status_code == 409 and refused.json()["detail"]["code"] == "controller_busy_job"
            assert c.post(f"/api/jobs/{job_id}/stop", headers=as_("B")).status_code == 200  # parar sí
            wait_state(c, job_id, "stopped")
            wait_until(lambda: c.get("/api/robot/status").json()["active_job_id"] is None)

            assert c.post("/api/robot/jog", json=JOG).status_code == 200
            jogging = c.post("/api/session/claim", json={"force": True}, headers=as_("B"))
            assert jogging.status_code == 409 and jogging.json()["detail"]["code"] == "controller_busy_jog"
            time.sleep(0.5)  # el jog caduca: ya se puede tomar por la fuerza con el titular conectado
            assert c.post("/api/session/claim", json={"force": True}, headers=as_("B")).status_code == 200


def test_session_event_tells_each_connection_whether_it_controls(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot()), "A") as c:
        with c.websocket_connect("/api/ws?client=A") as wa, c.websocket_connect("/api/ws?client=B") as wb:
            first_a, first_b = wa.receive_json(), wb.receive_json()
            assert first_a["type"] == first_b["type"] == "session"
            assert first_a["controller"] is None and first_a["you_are_controller"] is False

            assert c.post("/api/recipes/tools", json=tool()).status_code == 200  # A reclama con una acción
            seen_a, seen_b = next_session(wa), next_session(wb)
            assert seen_a["you_are_controller"] is True and seen_b["you_are_controller"] is False
            assert seen_b["controller"]["client_id"] == "A"

            c.post("/api/session/release")
            assert next_session(wb)["controller"] is None


def test_placed_is_a_read_and_a_device_that_only_watches_sees_the_current_job(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot()), "A") as c:
        doc_id = upload(c)
        c.post("/api/session/release")
        body = {"placement": {"dx": 10, "dy": 10, "rot_deg": 0}}
        assert c.post(f"/api/documents/{doc_id}/placed", json=body, headers=as_("B")).status_code == 200
        assert c.get("/api/session").json()["controller"] is None  # la vista no reclama el control

        job_id = plan_and_calibrate(c, doc_id)  # A vuelve a ser el titular
        assert c.post(f"/api/documents/{doc_id}/placed", json=body, headers=as_("B")).status_code == 200
        assert c.get("/api/jobs/current", headers=as_("B")).json() == {"job_id": job_id}
        assert c.get("/api/robot/status", headers=as_("B")).json()["current_job_id"] == job_id
        assert c.get(f"/api/jobs/{job_id}/plan", headers=as_("B")).status_code == 200
