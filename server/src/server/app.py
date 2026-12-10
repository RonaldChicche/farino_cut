"""API y web de Farino Cut. Al arrancar y al cerrar, todas las salidas quedan apagadas."""

import asyncio
import atexit
import logging
import os
import signal
import threading
import time
from collections.abc import Callable
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse

from server.api import documents, jobs, recipes, robot, table
from server.api import session as session_api
from server.api.errors import install_error_handlers
from server.api.jog import JogDeadman
from server.api.jobs import StopMarkMiddleware
from server.api.session import ControlMiddleware, ControlSession
from server.api.state import (
    DocumentStore, OutputLog, PlanRegistry, Services, TableStore, UnavailableStore,
)
from server.api.ws import EventHub, router as ws_router
from server.cell.table import frame_from_points
from server.job.executor import Executor
from server.recipes.store import RecipeStore
from server.robot import make_robot
from server.robot.port import RobotPort, RobotState

log = logging.getLogger(__name__)

SERVER_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = SERVER_DIR / "data"
WEB_DIST = SERVER_DIR.parent / "web" / "dist"
ROBOT_POLL_S = 0.1
UNKNOWN_OUTPUTS_REASON = ("No se pudo leer outputs.json; apague la herramienta a mano, repare el archivo, "
                          "reinicie el servidor y desbloquee la celda.")
FRAME_RETRY_S = 2.0
_DISCONNECTED = RobotState(
    connected=False, tcp=[0.0] * 6, motion_done=False, estop=False, safety_code=0, tool_on=False,
    timestamp=0.0, queue_len=0, ctrl_do=0, tool_do=0, packet_time=None, frame_cnt=0,
    main_code=0, sub_code=0, collision=False, enabled=False,
)


def create_app(data_dir: Path = DATA_DIR, robot_factory: Callable[[], RobotPort] = make_robot) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        loop = asyncio.get_running_loop()
        events: asyncio.Queue = asyncio.Queue()
        hub = EventHub()

        def emit(event: dict) -> None:
            # Desde hilos del ejecutor y del sondeo: nunca bloquea.
            try:
                loop.call_soon_threadsafe(events.put_nowait, event)
            except RuntimeError:  # el bucle ya se cerró
                pass

        robot = robot_factory()
        try:
            robot.connect()
        except Exception:
            log.exception("No se pudo conectar al robot al arrancar")
        executor = Executor(robot, on_event=emit)
        outputs = OutputLog(data_dir / "outputs.json")
        _halt_early(executor, outputs)  # antes de los almacenes: no depende de recipes.json

        opened = False
        try:
            stores = _open_stores(data_dir)
            opened = True
        finally:
            if not opened:
                _halt_early(executor, outputs)
                _safe_disconnect(robot)
        jog = JogDeadman(robot)
        session = ControlSession(emit, job_busy=lambda: executor.active() is not None, jog_busy=jog.active,
                                 job_paused=lambda: _job_paused(executor))
        services = Services(robot=robot, executor=executor, hub=hub, outputs=outputs,
                            plans=PlanRegistry(), jog=jog, session=session, **stores)
        app.state.services = services
        # Sin outputs.json legible no se sabe qué salidas apagar: la celda queda bloqueada.
        if outputs.corrupt:
            executor.lock_cell(UNKNOWN_OUTPUTS_REASON)
        halt(services, "arranque del servidor")
        frame_retry = _restore_frame(services)

        fan_out = asyncio.create_task(_fan_out(events, hub))
        stop_poll = threading.Event()
        poller = threading.Thread(target=_poll_robot, args=(robot, emit, stop_poll, services.robot_fields), daemon=True)
        poller.start()
        restore_exit_guard = _guard_exit(services)
        try:
            yield
        finally:
            restore_exit_guard()
            if frame_retry is not None:
                frame_retry.cancel()
            services.jog.close()
            services.session.close()
            stop_poll.set()
            poller.join(timeout=1)
            _safe_halt(services, "cierre del servidor")
            executor.close()
            fan_out.cancel()
            _safe_disconnect(robot)

    app = FastAPI(title="Farino Cut", lifespan=lifespan)
    install_error_handlers(app)

    @app.get("/api/health")
    def health() -> dict:
        return {"ok": True}

    for module in (documents, table, recipes, jobs, robot, session_api):
        app.include_router(module.router)
    app.include_router(ws_router)
    app.add_middleware(StopMarkMiddleware)
    app.add_middleware(ControlMiddleware)

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def unknown_api(path: str) -> None:
        raise HTTPException(404, "Ruta no encontrada.")

    if (WEB_DIST / "index.html").is_file():
        _serve_web(app)
    return app


def _open_stores(data_dir: Path) -> dict:
    return {
        "recipes": _open_recipes(data_dir / "recipes.json"),
        "documents": DocumentStore(data_dir / "documents"),
        "table": TableStore(data_dir / "table.json"),
    }


def _open_recipes(path: Path) -> RecipeStore | UnavailableStore:
    # Un recipes.json dañado no impide arrancar: la API de recetas y planes responde 503.
    try:
        return RecipeStore(path)
    except Exception:
        log.exception("No se pudo abrir %s", path)
        return UnavailableStore("recipes.json está dañado o no se puede leer: revise data/ y reinicie el servidor.")


def _job_paused(executor: Executor) -> bool:
    active = executor.active()
    snap = executor.status(active) if active else None
    return snap is not None and snap["state"] == "paused"


def halt(services: Services, reason: str) -> dict:
    services.jog.halt()
    return services.executor.halt_all(services.halt_tools(), reason=reason, empty_ok=True)


def _halt_early(executor: Executor, outputs: OutputLog) -> None:
    # Sin salidas conocidas no hay nada que confirmar: el apagado de las recetas lo hace halt() después.
    if not outputs.list():
        return
    try:
        executor.halt_all(outputs.list(), reason="arranque del servidor")
    except Exception:
        log.exception("Fallo al apagar las salidas al arrancar")


def _safe_halt(services: Services, reason: str) -> None:
    try:
        halt(services, reason)
    except Exception:
        log.exception("Fallo al apagar las salidas (%s)", reason)


def _safe_disconnect(robot: RobotPort) -> None:
    try:
        robot.disconnect()
    except Exception:
        log.exception("Error al desconectar el robot")


def _restore_frame(services: Services) -> threading.Timer | None:
    # El adaptador del robot guarda el marco solo en memoria: se recupera de table.json.
    # Si el robot aún no conectó, se reintenta una vez; el cierre cancela el reintento.
    if _apply_frame(services):
        return None
    retry = threading.Timer(FRAME_RETRY_S, _apply_frame, args=(services,))
    retry.daemon = True
    retry.start()
    return retry


def _apply_frame(services: Services) -> bool:
    with services.ops_lock:
        try:
            table_cfg = services.table.get()
            if table_cfg.points is None:
                return True
            services.robot.set_wobj(table_cfg.frame.wobj_id, frame_from_points(*table_cfg.points))
            return True
        except Exception:
            log.exception("No se pudo restaurar el marco de la mesa en el robot")
            return False


async def _fan_out(events: asyncio.Queue, hub: EventHub) -> None:
    while True:
        hub.publish(await events.get())


def _poll_robot(robot: RobotPort, emit: Callable[[dict], None], stop: threading.Event,
                robot_fields: Callable[[RobotState], dict]) -> None:
    while not stop.wait(ROBOT_POLL_S):
        try:
            state = robot.state()
        except Exception:
            state = replace(_DISCONNECTED, timestamp=time.monotonic())
        emit({"type": "robot", "state": robot_fields(state)})


def _guard_exit(services: Services) -> Callable[[], None]:
    """Apaga las salidas si el proceso termina sin pasar por el lifespan (atexit, SIGTERM)."""

    def at_exit() -> None:
        _safe_halt(services, "salida del proceso")

    atexit.register(at_exit)
    main_thread = threading.current_thread() is threading.main_thread()
    previous = signal.getsignal(signal.SIGTERM) if main_thread else None

    if main_thread:
        def on_term(signum, frame) -> None:
            worker = threading.Thread(target=_safe_halt, args=(services, "SIGTERM"), daemon=True)
            worker.start()
            worker.join(timeout=5)
            if callable(previous):
                previous(signum, frame)  # uvicorn cierra con gracia y repite el lifespan
            else:
                signal.signal(signum, signal.SIG_DFL)
                os.kill(os.getpid(), signum)

        signal.signal(signal.SIGTERM, on_term)

    def restore() -> None:
        atexit.unregister(at_exit)
        if main_thread:
            signal.signal(signal.SIGTERM, previous if previous is not None else signal.SIG_DFL)

    return restore


def _serve_web(app: FastAPI) -> None:
    dist = WEB_DIST.resolve()

    @app.get("/{path:path}", include_in_schema=False)
    def web(path: str) -> FileResponse:
        if path == "api" or path.startswith("api/"):
            raise HTTPException(404, "Ruta no encontrada.")
        target = (dist / path).resolve()
        if path and target.is_file() and dist in target.parents:
            return FileResponse(target)
        return FileResponse(dist / "index.html")


app = create_app()
