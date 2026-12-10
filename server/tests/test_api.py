import asyncio
import io
import time
from types import SimpleNamespace

import ezdxf
import ezdxf.units
import pytest
from clients import Client
from fastapi.testclient import TestClient

import server.app as app_module
from server.api import documents as documents_api, ws
from server.api.state import MAX_PLANS
from server.api.session import ControlSession
from server.api.ws import EventHub
from server.app import create_app
from server.robot.fake import FakeRobot
from server.robot.port import RobotError

CALIBRATION = {"points": [[100, 200, 50, 0, 0, 0], [100, 400, 50, 0, 0, 0], [0, 200, 50, 0, 0, 0]]}
STEEL = "acero-5mm-ejemplo"


def square_dxf(size: float = 100.0) -> bytes:
    doc = ezdxf.new(units=ezdxf.units.MM)
    doc.modelspace().add_lwpolyline([(0, 0), (size, 0), (size, size), (0, size)], close=True,
                                    dxfattribs={"layer": "CORTE"})
    buf = io.StringIO()
    doc.write(buf)
    return buf.getvalue().encode()


def upload(c: TestClient, size: float = 100.0) -> str:
    r = c.post("/api/documents", files={"file": ("pieza.dxf", square_dxf(size), "application/dxf")})
    assert r.status_code == 200
    return r.json()["id"]


LASER = {"port": 0, "kind": "ctrl"}


def plan_and_calibrate(c: TestClient, doc_id: str) -> str:
    assert c.put("/api/robot/laser-output", json=LASER).status_code == 200
    assert c.post("/api/table/calibrate", json=CALIBRATION).status_code == 200
    r = c.post("/api/jobs/plan", json={"document_id": doc_id, "placement": {"dx": 10, "dy": 10, "rot_deg": 0},
                                       "layer_recipes": {"CORTE": STEEL}})
    assert r.status_code == 200 and r.json()["summary"]["fits_table"]
    return r.json()["job_id"]


def wait_state(c: TestClient, job_id: str, state: str, timeout: float = 10.0) -> None:
    end = time.monotonic() + timeout
    while c.get(f"/api/jobs/{job_id}").json()["state"] != state:
        assert time.monotonic() < end, f"el trabajo no llegó a {state}"
        time.sleep(0.02)


def test_upload_draw_plan_dry_run_and_cut_stream_progress_over_ws(tmp_path):
    robot = FakeRobot(time_scale=200.0)
    with Client(create_app(tmp_path, lambda: robot)) as c, c.websocket_connect("/api/ws") as ws:
        doc_id = upload(c)
        r = c.post(f"/api/documents/{doc_id}/contours",
                   json={"kind": "rect", "x": 200, "y": 0, "w": 50, "h": 50, "radius": 5, "layer": "CORTE"})
        assert r.status_code == 200 and len(r.json()["contours"]) == 2
        job_id = plan_and_calibrate(c, doc_id)

        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        wait_state(c, job_id, "done")
        assert all(value == 0 for _, _, value in robot.do_log)

        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": False}).status_code == 200
        events = []
        while True:
            events.append(ws.receive_json())
            last = events[-1]
            if last["type"] == "progress" and last["job_id"] == job_id and not last["dry_run"] \
                    and last["state"] == "done":
                break
            assert len(events) < 20000, "no llegó el fin del corte"

    seqs = [e["seq"] for e in events]
    assert all(a < b for a, b in zip(seqs, seqs[1:]))
    real = [e for e in events if e["type"] == "progress" and e["job_id"] == job_id and not e["dry_run"]]
    assert any(e["state"] == "cutting" for e in real)
    assert any(e["type"] == "robot" for e in events)
    assert (0, "ctrl_box", 1) in robot.do_log


def test_stop_without_job_turns_output_off_and_repeats(tmp_path):
    robot = FakeRobot()
    with Client(create_app(tmp_path, lambda: robot)) as c:
        assert c.put("/api/robot/laser-output", json=LASER).status_code == 200
        robot.set_do(0, "ctrl_box", 1)
        for _ in range(2):
            r = c.post("/api/robot/stop")
            assert r.status_code == 200
            assert r.json()["ctrl_do"] == 0 and r.json()["active_job_id"] is None


def test_active_job_blocks_manual_motion_and_table_changes_and_unknown_job_is_404(tmp_path):
    robot = FakeRobot(time_scale=1.0)
    with Client(create_app(tmp_path, lambda: robot)) as c:
        job_id = plan_and_calibrate(c, upload(c, size=300.0))
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200

        assert c.post("/api/robot/jog", json={"axis": "x", "direction": 1, "speed": 5}).status_code == 409
        assert c.post("/api/table/calibrate", json=CALIBRATION).status_code == 409
        table = c.get("/api/table").json()
        assert c.put("/api/table", json={**table, "size_mm": [900, 900]}).status_code == 409
        assert c.get("/api/jobs/no-existe").status_code == 404
        assert c.post("/api/jobs/no-existe/run", json={"dry_run": True}).status_code == 404

        assert c.post("/api/robot/stop").status_code == 200
        wait_state(c, job_id, "stopped")


def test_startup_turns_outputs_off_before_accepting_jobs(tmp_path):
    robot = FakeRobot()
    robot.connect()
    robot.set_do(0, "ctrl_box", 1)
    (tmp_path / "outputs.json").write_text('{"outputs": [{"do_port": 0, "do_kind": "ctrl_box"}]}')
    with Client(create_app(tmp_path, lambda: robot)) as c:
        status = c.get("/api/robot/status").json()
    assert status["ctrl_do"] == 0 and status["cell_locked"] is False


def test_contour_patch_export_and_bad_dxf_is_422(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        bad = c.post("/api/documents", files={"file": ("mala.dxf", b"no es un dxf", "application/dxf")})
        assert bad.status_code == 422 and isinstance(bad.json()["detail"], str)

        doc_id = upload(c)
        exported = c.get(f"/api/documents/{doc_id}/export.dxf")
        assert exported.status_code == 200
        assert len(list(ezdxf.read(io.StringIO(exported.text)).modelspace().query("LINE"))) == 4

        moved = c.patch(f"/api/documents/{doc_id}/contours/c1", json={"move": [50, 0], "layer": "OTRA"}).json()
        assert moved["bounds"][0] == 50 and moved["layers"] == ["OTRA"]

        empty = c.patch(f"/api/documents/{doc_id}/contours/c1", json={"delete": True}).json()
        assert empty["contours"] == []
        assert c.patch(f"/api/documents/{doc_id}/contours/c9", json={"delete": True}).status_code == 404


def test_recipe_crud_and_store_errors(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        tool = {"name": "Láser 2", "tool_id": 2, "do_port": 3, "do_kind": "ctrl_box", "on_delay_ms": 10,
                "off_delay_ms": 10, "tcp_offset": [0.0] * 6}
        tool_id = c.post("/api/recipes/tools", json=tool).json()["id"]
        material = {"name": "Inox 3", "material": "inox", "thickness_mm": 3, "tool_recipe_id": tool_id,
                    "feed_mm_s": 10, "pierce_delay_ms": 100, "safe_z": 30, "pierce_z": 8, "cut_z": 6,
                    "kerf_mm": 0.1, "corner_tolerance_mm": 0.05, "lead_in_mm": 0}
        material_id = c.post("/api/recipes/materials", json=material).json()["id"]
        assert c.put(f"/api/recipes/materials/{material_id}", json={**material, "name": "Inox 2"}).json()["name"] == "Inox 2"

        assert c.delete(f"/api/recipes/tools/{tool_id}").status_code == 409
        assert c.post("/api/recipes/materials", json={**material, "tool_recipe_id": "nope"}).status_code == 422
        assert c.delete(f"/api/recipes/materials/{material_id}").status_code == 200
        assert c.delete(f"/api/recipes/tools/{tool_id}").status_code == 200
        assert c.delete("/api/recipes/tools/nope").status_code == 404


class LateRobot(FakeRobot):
    """El primer set_wobj falla (robot aún sin conexión); el reintento del arranque lo acepta."""

    calls = 0

    def set_wobj(self, wobj_id, frame):
        self.calls += 1
        if self.calls == 1:
            raise RobotError(-2, "sin conexión")
        super().set_wobj(wobj_id, frame)


def tool_recipe(port: int = 0) -> dict:
    return {"name": f"Láser {port}", "tool_id": 1, "do_port": port, "do_kind": "ctrl_box",
            "on_delay_ms": 0, "off_delay_ms": 0, "tcp_offset": [0.0] * 6}


def test_corrupt_recipes_still_starts_with_outputs_off_and_503(tmp_path):
    (tmp_path / "recipes.json").write_text("{bad")
    (tmp_path / "outputs.json").write_text('{"outputs": [{"do_port": 0, "do_kind": "ctrl_box"}]}')
    robot = FakeRobot()
    robot.connect()
    robot.set_do(0, "ctrl_box", 1)
    with Client(create_app(tmp_path, lambda: robot)) as c:
        assert c.get("/api/robot/status").json()["ctrl_do"] == 0
        r = c.get("/api/recipes/tools")
        assert r.status_code == 503 and "recipes.json está dañado" in r.json()["detail"]
        assert c.get("/api/table").status_code == 200
    assert not robot.state().connected


@pytest.mark.parametrize("path, content", [
    ("table.json", "{oops"),
    ("table.json", '{"size_mm": [1, 2], "tool_orientation": [1e9, 0, 0]}'),
])
def test_corrupt_table_json_starts_with_the_default_table(tmp_path, path, content):
    (tmp_path / path).write_text(content)
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        r = c.get("/api/table")
        assert r.status_code == 200 and r.json()["size_mm"] == [1000.0, 1000.0]


def test_stuck_websocket_client_cannot_hang_its_handler(monkeypatch):
    monkeypatch.setattr(ws, "SEND_TIMEOUT_S", 0.05)
    hub = EventHub()

    class NeverReadingSocket:
        app = SimpleNamespace(state=SimpleNamespace(services=SimpleNamespace(
            hub=hub, session=ControlSession(lambda event: None, job_busy=lambda: False, jog_busy=lambda: False))))
        query_params: dict[str, str] = {}

        async def accept(self):
            pass

        async def send_json(self, event):
            await asyncio.sleep(3600)

        async def close(self, code):
            await asyncio.sleep(3600)

    async def run() -> None:
        task = asyncio.create_task(ws.events(NeverReadingSocket()))
        await asyncio.sleep(0)
        hub.publish({"type": "robot"})
        await asyncio.wait_for(task, 2)

    asyncio.run(run())
    assert not hub._clients


@pytest.mark.parametrize("orientation", [[], [1], [1, 2, 3, 4, 5, 6, 7], 1e9, [361, 0, 0], [0, 0, "x"]])
def test_tool_orientation_must_be_three_angles_in_range(tmp_path, orientation):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        table = c.get("/api/table").json()
        assert c.put("/api/table", json={**table, "tool_orientation": orientation}).status_code == 422
        assert c.put("/api/table", json={**table, "tool_orientation": [0, -360, 90]}).status_code == 200


def test_real_cut_needs_a_finished_dry_run_with_the_same_job(tmp_path):
    robot = FakeRobot(time_scale=1.0)
    with Client(create_app(tmp_path, lambda: robot)) as c:
        job_id = plan_and_calibrate(c, upload(c, size=300.0))
        r = c.post(f"/api/jobs/{job_id}/run", json={"dry_run": False})
        assert r.status_code == 409 and "Reproducir sin láser" in r.json()["detail"]

        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        assert c.post("/api/robot/stop").status_code == 200
        wait_state(c, job_id, "stopped")
        r = c.post(f"/api/jobs/{job_id}/run", json={"dry_run": False})
        assert r.status_code == 409 and "Reproducir sin láser" in r.json()["detail"]


@pytest.mark.parametrize("dry_run", [True, False])
def test_piece_outside_the_table_is_refused_in_both_modes(tmp_path, dry_run):
    with Client(create_app(tmp_path, lambda: FakeRobot(time_scale=200.0))) as c:
        assert c.put("/api/robot/laser-output", json=LASER).status_code == 200
        assert c.post("/api/table/calibrate", json=CALIBRATION).status_code == 200
        doc_id = upload(c)
        job_id = c.post("/api/jobs/plan", json={"document_id": doc_id,
                                               "placement": {"dx": 950, "dy": 10, "rot_deg": 0},
                                               "layer_recipes": {"CORTE": STEEL}}).json()["job_id"]
        r = c.post(f"/api/jobs/{job_id}/run", json={"dry_run": dry_run})
        assert r.status_code == 409 and r.json()["detail"] == "La pieza no cabe en la mesa."


def test_corrupt_document_is_422_and_can_be_deleted(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        doc_id = upload(c)
        (tmp_path / "documents" / f"{doc_id}.json").write_text("{bad")
        calls = [
            c.get(f"/api/documents/{doc_id}"),
            c.get(f"/api/documents/{doc_id}/export.dxf"),
            c.post(f"/api/documents/{doc_id}/contours", json={"kind": "circle", "c": [0, 0], "r": 1}),
        ]
        assert all(r.status_code == 422 and "bórrelo" in r.json()["detail"] for r in calls)
        assert c.delete(f"/api/documents/{doc_id}").status_code == 200
        assert c.get(f"/api/documents/{doc_id}").status_code == 404


def test_empty_document_and_open_contour_needs_confirmation(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        empty = c.post("/api/documents/empty", json={"name": "Pieza"}).json()
        assert empty["name"] == "Pieza" and empty["contours"] == [] and empty["bounds"] is None
        assert c.post("/api/documents/empty").json()["name"] == "Documento nuevo"

        c.put("/api/robot/laser-output", json=LASER)
        c.post("/api/table/calibrate", json=CALIBRATION)
        doc_id = empty["id"]
        c.post(f"/api/documents/{doc_id}/contours", json={"kind": "line", "a": [0, 0], "b": [50, 0], "layer": "CORTE"})
        body = {"document_id": doc_id, "layer_recipes": {"CORTE": STEEL}}
        assert c.post("/api/jobs/plan", json=body).json()["summary"]["contours"] == 0
        confirmed = c.post("/api/jobs/plan", json={**body, "confirm_open": ["c1"]}).json()
        assert confirmed["summary"]["contours"] == 1


def test_evicted_plan_says_it_expired_and_a_sent_job_still_answers(tmp_path):
    robot = FakeRobot(time_scale=200.0)
    with Client(create_app(tmp_path, lambda: robot)) as c:
        doc_id = upload(c)
        never_sent = plan_and_calibrate(c, doc_id)
        sent = plan_and_calibrate(c, doc_id)
        assert c.post(f"/api/jobs/{sent}/run", json={"dry_run": True}).status_code == 200
        wait_state(c, sent, "done")
        for _ in range(MAX_PLANS):
            plan_and_calibrate(c, doc_id)

        r = c.post(f"/api/jobs/{never_sent}/run", json={"dry_run": True})
        assert r.status_code == 404 and r.json()["detail"] == "El plan caducó; vuelva a planear."
        assert c.get(f"/api/jobs/{sent}").json()["state"] == "done"
        assert c.post(f"/api/jobs/{sent}/stop").status_code == 200


@pytest.mark.parametrize("patch", [{"move": [5, 5]}, {"rotate_deg": 30}])
def test_patch_keeps_the_direction_of_a_clockwise_circle(tmp_path, patch):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        doc_id = upload(c)
        c.post(f"/api/documents/{doc_id}/contours", json={"kind": "arc", "c": [50, 50], "r": 10, "start": 0,
                                                          "end": 360, "ccw": False, "layer": "CORTE"})
        contour = c.patch(f"/api/documents/{doc_id}/contours/c2", json=patch).json()["contours"][-1]
        assert contour["segments"][0]["ccw"] is False


@pytest.mark.parametrize("body", [
    {"kind": "arc", "c": [0, 0], "r": 5, "start": 0, "end": 720},
    {"kind": "arc", "c": [0, 0], "r": 5, "start": 10, "end": 10},
    {"kind": "circle", "c": [0, 0], "r": 1, "layer": "a\nb"},
])
def test_invalid_drawing_is_422(tmp_path, body):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        doc_id = upload(c)
        assert c.post(f"/api/documents/{doc_id}/contours", json=body).status_code == 422


def test_text_dxf_errors_are_spanish(tmp_path, monkeypatch):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        bad = c.post("/api/documents", files={"file": ("x.dxf", b"0\nSECTION\n2\nENTITIES\n0\nENDSEC\nxx\n", "application/dxf")})
        assert bad.status_code == 422 and bad.json()["detail"] == "El archivo DXF no es válido."

        def binary(*args, **kwargs):
            raise UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte")

        monkeypatch.setattr(documents_api, "read_dxf", binary)
        r = c.post("/api/documents", files={"file": ("x.dxf", b"\xff", "application/dxf")})
        assert r.status_code == 422 and r.json()["detail"] == "El archivo no es un DXF de texto válido."


@pytest.mark.parametrize("method", ["post", "put", "delete"])
def test_unknown_api_route_is_404_json_for_any_method(tmp_path, method, monkeypatch):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html></html>")
    monkeypatch.setattr(app_module, "WEB_DIST", dist)  # con la web servida, la ruta comodín da 405 sin el cambio
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        r = getattr(c, method)("/api/lo-que-sea")
        assert r.status_code == 404 and r.json() == {"detail": "Ruta no encontrada."}


def test_outputs_used_by_a_job_are_halted_at_the_next_start(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot(time_scale=200.0))) as c:
        tool_id = c.post("/api/recipes/tools", json=tool_recipe(5)).json()["id"]
        material = {"name": "Inox", "material": "inox", "thickness_mm": 3, "tool_recipe_id": tool_id,
                    "feed_mm_s": 10, "pierce_delay_ms": 100, "safe_z": 30, "pierce_z": 8, "cut_z": 6,
                    "kerf_mm": 0.1, "corner_tolerance_mm": 0.05, "lead_in_mm": 0}
        material_id = c.post("/api/recipes/materials", json=material).json()["id"]
        c.put("/api/robot/laser-output", json={"port": 5, "kind": "ctrl"})  # la salida que corta
        c.post("/api/table/calibrate", json=CALIBRATION)
        doc_id = upload(c)
        job_id = c.post("/api/jobs/plan", json={"document_id": doc_id, "placement": {"dx": 10, "dy": 10, "rot_deg": 0},
                                               "layer_recipes": {"CORTE": material_id}}).json()["job_id"]
        assert c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True}).status_code == 200
        wait_state(c, job_id, "done")

    robot = FakeRobot()
    robot.connect()
    robot.set_do(5, "ctrl_box", 1)  # usada por un trabajo: se apaga
    robot.set_do(7, "ctrl_box", 1)  # puerto genérico ajeno: se queda como estaba
    with Client(create_app(tmp_path, lambda: robot)) as c:
        assert c.get("/api/robot/status").json()["ctrl_do"] == 1 << 7


def test_run_resends_the_frame_or_answers_503(tmp_path):
    robot = FakeRobot(time_scale=200.0)
    with Client(create_app(tmp_path, lambda: robot)) as c:
        job_id = plan_and_calibrate(c, upload(c))
        def refuse(*_args):
            raise RobotError(-2, "sin conexión")

        robot.set_wobj = refuse
        r = c.post(f"/api/jobs/{job_id}/run", json={"dry_run": True})
        assert r.status_code == 503 and r.json()["detail"] == "No se pudo enviar el marco de la mesa al robot."


def test_frame_is_retried_once_when_the_robot_was_not_ready(tmp_path, monkeypatch):
    monkeypatch.setattr(app_module, "FRAME_RETRY_S", 0.05)
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        c.post("/api/table/calibrate", json=CALIBRATION)
    late = LateRobot()
    with Client(create_app(tmp_path, lambda: late)):
        end = time.monotonic() + 2
        while late.table_frame is None and time.monotonic() < end:
            time.sleep(0.01)
    assert late.table_frame is not None


def test_shutdown_stops_the_executor_heartbeat(tmp_path):
    app = create_app(tmp_path, lambda: FakeRobot())
    with Client(app):
        beat = app.state.services.executor._beat
        assert beat.is_alive()
    assert not beat.is_alive()


def test_export_names_the_file_with_a_safe_name_or_the_document_id(tmp_path):
    with Client(create_app(tmp_path, lambda: FakeRobot())) as c:
        named = c.post("/api/documents/empty", json={"name": "Pieza 1/ñ (a)"}).json()
        r = c.get(f"/api/documents/{named['id']}/export.dxf")
        assert r.headers["content-disposition"] == 'attachment; filename="Pieza1a.dxf"'
        blank = c.post("/api/documents/empty", json={"name": "ñ/ "}).json()
        r = c.get(f"/api/documents/{blank['id']}/export.dxf")
        assert r.headers["content-disposition"] == f'attachment; filename="{blank["id"]}.dxf"'
