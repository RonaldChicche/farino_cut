"""Ejecutor de trabajos: recorre los pasos de un plan y mueve el robot por el puerto.

Los candados (job.lock, self._lock) solo protegen campos. Nunca se mantienen durante una llamada
al robot ni durante el callback on_event; así la parada no espera a un movimiento lento.
"""

import itertools
import logging
import math
import os
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Any, Protocol

from server.planning.estimate import eta_table
from server.planning.steps import MOTION_OPS, Step
from server.planning.translator import Plan
from server.recipes.models import ToolRecipe
from server.robot.port import DoKind, RobotPort, RobotState, read_do

log = logging.getLogger(__name__)

MAX_IN_FLIGHT = 3
FRESH_S = 0.5
STALE_S = 1.0
HEARTBEAT_EVERY_S = 0.1
EVENT_EVERY_S = 0.5
BARRIER_OPS = {"tool_on", "tool_off", "wait"}
TERMINAL = {"done", "fault", "stopped"}
OFF_RETRIES = 3
SETTLE_READS = 3
TARGET_TOL_MM = 0.5
DEFAULT_OUTPUT_VERIFY_S = 1.0
WATCHDOG_S = 1.0  # en una esquina viva el FR10 frena casi a cero: con 0,3 s saltaba en pleno corte
WATCHDOG_MM = 0.5
DRY_RUN_AIR_MM = 20.0  # «Reproducir sin láser» va en el aire: misma ruta, todas las alturas +20 mm
HALT_BUDGET_S = 3.0  # tope global de una parada de salidas, aunque el SDK esté colgado
END_BUDGET_S = 1.5  # tope de la confirmación de la salida al terminar un trabajo
POSE_TIMEOUT_S = 2.0
KEEP_FINISHED = 50
QUEUE_MODES = ("queue_len", "drain")


class ToolOutput(Protocol):
    do_port: int
    do_kind: DoKind
    on_delay_ms: int


class JobBusy(RuntimeError):
    pass


class CellLocked(RuntimeError):
    pass


class CellStopped(RuntimeError):
    pass


class _Abort(Exception):
    def __init__(self, state: str, reason: str, halt: bool = True, retry: bool = False) -> None:
        super().__init__(reason)
        self.state = state
        self.reason = reason
        self.retry = retry  # el fallo es transitorio: el mismo job_id puede volver a enviarse
        # halt: apagar la salida y parar el robot. En arranque con estop no se envía nada.
        self.halt = halt


@dataclass(frozen=True)
class JobConfig:
    steps: list[Step]
    tool: ToolOutput  # salida que enciende el corte: el láser configurado en la mesa
    feed_mm_s_by_contour: dict[int, float]
    travel_mm_s: float
    plunge_mm_s: float
    orientation: tuple[float, float, float]
    tool_id: int  # herramienta del controlador que debe estar activa (receta de herramienta)
    dry_run: bool = False

    @classmethod
    def from_plan(cls, plan: Plan, tool_recipe: ToolRecipe, *, cut_output: ToolOutput,
                  orientation: tuple[float, float, float], travel_mm_s: float, plunge_mm_s: float,
                  dry_run: bool = False) -> "JobConfig":
        """Un trabajo usa una sola herramienta: todos los contornos deben apuntar a la receta dada.

        La salida de corte la fija la mesa (láser), no la receta: la do_port de la receta queda obsoleta.
        """
        used = {c.tool_recipe_id for c in plan.contours}
        if plan.tool_recipe_id:
            used.add(plan.tool_recipe_id)
        if used and used != {tool_recipe.id}:
            raise ValueError(f"el plan usa herramientas {sorted(used)}; un trabajo admite una sola")
        return cls(
            steps=list(plan.steps),
            tool=cut_output,
            feed_mm_s_by_contour={c.k: c.feed_mm_s for c in plan.contours},
            travel_mm_s=travel_mm_s,
            plunge_mm_s=plunge_mm_s,
            orientation=orientation,
            tool_id=tool_recipe.tool_id,
            dry_run=dry_run,
        )


@dataclass
class _Job:
    job_id: str
    config: JobConfig
    contour_pos: dict[int, int]
    eta: list[float]
    lock: Any = field(default_factory=threading.RLock)
    state: str = "ready"
    step_index: int = 0
    contour_index: int = 0
    tcp: list[float] = field(default_factory=lambda: [0.0] * 6)
    tool_on: bool = False
    resume_tool_on: bool = False
    pause_pending: bool = False
    output_off: bool | None = None
    started: float = 0.0
    finished_at: float = 0.0
    reason: str | None = None
    pending: deque[int] = field(default_factory=deque)  # pasos enviados y aún no confirmados como alcanzados
    z: float = 0.0
    xy: list[float] = field(default_factory=lambda: [0.0, 0.0])
    last_target: list[float] | None = None
    send_frames: list[int] = field(default_factory=list)  # frame leído tras cada envío aún no reflejado
    sent_since_drain: int = 0  # órdenes enviadas desde el último drenaje (modo drain)
    last_send_frame: int = -1
    frame_key: tuple[Any, ...] | None = None
    frame_seen_at: float = 0.0  # último cambio de paquete (monotónico)
    watch_ref: tuple[list[float], float, int] | None = None  # (TCP, instante, frame_cnt) de referencia
    pending_abort: tuple[str, str] | None = None
    retryable: bool = False  # terminó en fallo transitorio (herramienta aún no reflejada): se puede reenviar
    settle_good: int = 0  # paquetes nuevos consecutivos que confirman el movimiento
    settle_last: int = -1
    halt_epoch: int = 0  # sube con cada parada o halt; resume lo compara tras cada escritura
    last_event: float = 0.0
    paused: threading.Event = field(default_factory=threading.Event)
    stop_requested: threading.Event = field(default_factory=threading.Event)
    done: threading.Event = field(default_factory=threading.Event)


class _Idle:
    """Plazo por inactividad: se reinicia cuando cambia la cola o el TCP avanza, o mientras hay pausa."""

    def __init__(self, limit_s: float, mm: float) -> None:
        self._limit = limit_s
        self._mm = mm
        self._queue: int | None = None
        self._tcp: list[float] | None = None
        self._at = time.monotonic()

    def expired(self, s: RobotState, paused: bool) -> bool:
        moved = self._tcp is None or math.dist(s.tcp[:3], self._tcp[:3]) >= self._mm
        if paused or s.queue_len != self._queue or moved:
            self._queue, self._tcp, self._at = s.queue_len, list(s.tcp), time.monotonic()
            return False
        return time.monotonic() - self._at > self._limit


def default_queue_mode() -> str:
    """QUEUE_MODE manda. Sin variable, con FARINO_ROBOT=fairino se usa drain hasta medir mc_queue_len (R2)."""
    mode = os.environ.get("QUEUE_MODE")
    if mode:
        return mode
    return "drain" if os.environ.get("FARINO_ROBOT") == "fairino" else "queue_len"


class Executor:
    def __init__(
        self,
        robot: RobotPort,
        *,
        heartbeat: Callable[[], None] = lambda: None,
        on_event: Callable[[dict[str, Any]], None] = lambda event: None,
        poll_s: float = 0.02,
        confirm_timeout_s: float = 30.0,
        output_verify_s: float = DEFAULT_OUTPUT_VERIFY_S,
        queue_mode: str | None = None,
        watchdog_s: float = WATCHDOG_S,
        watchdog_mm: float = WATCHDOG_MM,
    ) -> None:
        self._robot = robot
        self._heartbeat = heartbeat
        self._on_event = on_event
        self._poll_s = poll_s
        self._confirm_timeout_s = confirm_timeout_s
        self._output_verify_s = output_verify_s
        self._watchdog_s = watchdog_s
        self._watchdog_mm = watchdog_mm
        self._queue_mode = queue_mode or default_queue_mode()
        if self._queue_mode not in QUEUE_MODES:
            raise ValueError(f"QUEUE_MODE desconocido: {self._queue_mode!r}")
        self._lock = threading.Lock()
        self._seq_lock = threading.Lock()
        self._counter = itertools.count(1)
        self._jobs: OrderedDict[tuple[str, bool], _Job] = OrderedDict()
        self._latest: dict[str, _Job] = {}
        self._active: _Job | None = None
        self._stops = 0  # sube con cada halt_all: un start con un contador anterior se rechaza
        self._locked_reason: str | None = None
        self._locked_outputs: set[tuple[int, str]] | None = None  # salidas que bloquearon la celda
        self._output_unconfirmed = False  # la celda se bloqueó porque una salida no se confirmó apagada
        self._closed = threading.Event()
        self._beat = threading.Thread(target=self._heartbeat_loop, daemon=True)
        self._beat.start()

    # API pública

    def close(self) -> None:
        """Detiene el hilo de latido. No para trabajos: eso lo hace halt_all."""
        self._closed.set()
        self._beat.join(2.0)

    def stop_count(self) -> int:
        """Número de paradas de celda hasta ahora. Leerlo al recibir una orden de marcha y pasarlo a start."""
        with self._lock:
            return self._stops

    def start(self, job_id: str, config: JobConfig, *, stop_count: int | None = None) -> dict[str, Any]:
        key = (job_id, config.dry_run)
        with self._lock:
            if stop_count is not None and stop_count != self._stops:
                raise CellStopped("Se pidió parar la celda; reintente.")
            old = self._jobs.get(key)
            if old is not None and old.retryable and old.done.is_set() and self._active is None:
                del self._jobs[key]  # fallo transitorio: el mismo job_id se vuelve a lanzar
                old = None
            if old is not None:
                return self._snapshot(old)
            if self._locked_reason is not None:
                raise CellLocked(self._locked_reason)
            if self._active is not None:
                raise JobBusy(f"ya hay un trabajo activo: {self._active.job_id}")
            ids = list(dict.fromkeys(s.contour for s in config.steps))
            missing = [c for c in ids if c not in config.feed_mm_s_by_contour]
            if missing:
                raise ValueError(f"falta el avance de los contornos {missing}")
            eta = eta_table(config.steps, config.feed_mm_s_by_contour, config.travel_mm_s, config.plunge_mm_s)
            job = _Job(
                job_id=job_id,
                config=config,
                eta=eta,
                contour_pos={c: i + 1 for i, c in enumerate(ids)},
            )
            self._jobs[key] = job
            self._latest[job_id] = job
            self._active = job
            self._evict_finished()
        threading.Thread(target=self._run, args=(job,), daemon=True).start()
        return self._snapshot(job)

    def retryable(self, job_id: str, dry_run: bool) -> bool:
        """True si el último envío de este job_id terminó en un fallo transitorio y puede repetirse."""
        with self._lock:
            job = self._jobs.get((job_id, dry_run))
        return job is not None and job.retryable and job.done.is_set()

    def status(self, job_id: str) -> dict[str, Any] | None:
        job = self._latest.get(job_id)
        return self._snapshot(job) if job else None

    def wait(self, job_id: str, timeout: float | None = None) -> dict[str, Any]:
        job = self._latest[job_id]
        job.done.wait(timeout)
        return self._snapshot(job)

    def active(self) -> str | None:
        with self._lock:
            return self._active.job_id if self._active is not None else None

    def cell_status(self) -> dict[str, Any]:
        with self._lock:
            return {"cell_locked": self._locked_reason is not None, "reason": self._locked_reason,
                    "output_unconfirmed": self._output_unconfirmed}

    def stop(self, job_id: str) -> dict[str, Any] | None:
        job = self._active_job(job_id)
        if job is None:
            return self.status(job_id)
        self._request_stop(job)
        return self._snapshot(job)

    def halt_all(self, tools: Iterable[ToolOutput], reason: str = "parada de celda",
                 empty_ok: bool = False) -> dict[str, Any]:
        """Parada de celda sin job_id: para el trabajo activo si lo hay y apaga todas las salidas.

        Sin salidas conocidas no hay confirmación: la celda queda bloqueada, salvo con empty_ok
        (la API: sin láser configurado ni salidas usadas no hay nada que apagar).
        """
        tools = list(tools)
        with self._lock:
            self._stops += 1
            job = self._active
        if job is not None:
            self._mark_stop(job, "stopped", reason)
        off = self._halt_outputs(tools, empty_ok=empty_ok)
        if job is not None:
            self._set_off_flags(job, off)
        if not off:
            self._lock_cell(f"{reason}: salida no confirmada apagada", tools, output=True)
        return {"job_id": job.job_id if job else None, "state": job.state if job else None,
                "output_off": off, "reason": reason, "cell_locked": not off}

    def lock_cell(self, reason: str) -> None:
        """Bloquea la celda a mano (p. ej. almacenes dañados al arrancar). Solo unlock_cell lo levanta."""
        self._lock_cell(reason, [], output=False)

    def unlock_cell(self, tools: Iterable[ToolOutput]) -> bool:
        """Desbloquea la celda si las salidas que la bloquearon están en la lista y se leen en 0."""
        tools = list(tools)
        if not tools:
            return False
        with self._lock:
            locked = self._locked_outputs or set()
        if not locked <= {(t.do_port, t.do_kind) for t in tools}:
            return False
        ok = all([self._confirm(t, 0) for t in tools])
        if ok:
            with self._lock:
                self._locked_reason = None
                self._locked_outputs = None
                self._output_unconfirmed = False
        return ok

    def pause(self, job_id: str) -> dict[str, Any] | None:
        job = self._active_job(job_id)
        if job is None:
            return self.status(job_id)
        with job.lock:
            if job.state == "resuming":
                job.pause_pending = True
                mode = "pending"
            elif job.state in ("cutting", "dry_run") and not job.paused.is_set():
                job.paused.set()
                job.resume_tool_on = job.tool_on
                mode = "pause"
            else:
                return self._snapshot(job)
        try:
            self._robot.pause()
            if mode == "pause":
                self._enter_pause(job)
        except Exception as e:
            if isinstance(e, _Abort):
                reason = e.reason
            else:
                log.exception("Fallo al pausar el robot (trabajo %s)", job.job_id)
                reason = "No se pudo pausar el robot."
            self._request_stop(job, "fault", reason)
            return self._snapshot(job)
        if mode == "pause":
            self._set_state(job, "paused")
        return self._snapshot(job)

    def resume(self, job_id: str) -> dict[str, Any] | None:
        job = self._active_job(job_id)
        if job is None:
            return self.status(job_id)
        with job.lock:
            if job.state != "paused" or job.stop_requested.is_set():
                return self._snapshot(job)
            job.state = "resuming"
            job.pause_pending = False
            need_on = job.resume_tool_on
            job.resume_tool_on = False
            epoch = job.halt_epoch
        self._emit(job)
        try:
            if need_on:
                # Comprobación justo antes de encender: una parada previa ya apagó y no se vuelve a encender.
                if self._interrupted(job, epoch):
                    return self._reclaim(job)
                self._write(job, 1)
                with job.lock:
                    job.tool_on = True
                if not self._confirm(job.config.tool, 1):
                    raise _Abort("fault", "la salida no cambió al reanudar")
                if self._interrupted(job, epoch):
                    return self._reclaim(job)
                # Espera del on_delay sin candado: una pausa o parada durante ella se registra.
                job.stop_requested.wait(job.config.tool.on_delay_ms / 1000)
            if self._interrupted(job, epoch):
                return self._reclaim(job)
            if job.pause_pending:
                self._enter_pause(job)
                return self._snapshot(job)
            self._robot.resume()
            if self._interrupted(job, epoch):  # parada llegada durante robot.resume: el brazo vuelve a parar
                return self._reclaim(job)
            if job.pause_pending:  # pausa llegada durante robot.resume: el brazo vuelve a pausa
                self._robot.pause()
                self._enter_pause(job)
                return self._snapshot(job)
            with job.lock:
                job.paused.clear()
            self._set_state(job, "dry_run" if job.config.dry_run else "cutting")
        except Exception as e:
            if isinstance(e, _Abort):
                reason = e.reason
            else:
                log.exception("Fallo al reanudar el robot (trabajo %s)", job.job_id)
                reason = "No se pudo reanudar el robot."
            self._request_stop(job, "fault", reason)
        return self._snapshot(job)

    def _interrupted(self, job: _Job, epoch: int) -> bool:
        """True si hubo una parada, un halt o un fin del trabajo desde que resume capturó la época."""
        with job.lock:
            return job.halt_epoch != epoch or job.stop_requested.is_set() or job.done.is_set()

    def _reclaim(self, job: _Job) -> dict[str, Any]:
        """Parada durante la reanudación: apaga la salida y detiene el brazo."""
        self._halt(job)
        return self._snapshot(job)

    # Hilo del trabajo

    def _run(self, job: _Job) -> None:
        job.started = time.monotonic()
        outcome: tuple[str, str | None] = ("fault", "fallo inesperado")
        try:
            self._body(job)
            if job.stop_requested.is_set():
                raise _Abort(*(job.pending_abort or ("stopped", "parada solicitada")))
            self._end_outputs(job)
            outcome = ("done", None)
        except _Abort as a:
            outcome = (a.state, a.reason)
            job.retryable = a.retry
            self._mark_stop(job, a.state, a.reason)  # antes del apagado: un resume en curso lo ve y no enciende
            if a.halt:
                self._safe_halt(job)
        except BaseException:
            log.exception("Fallo inesperado en el trabajo %s", job.job_id)
            outcome = ("fault", "Fallo inesperado al cortar: revise el registro del servidor.")
            self._mark_stop(job, "fault", outcome[1])
            self._safe_halt(job)
        finally:
            self._finish(job, *outcome)

    def _body(self, job: _Job) -> None:
        self._verify(job)
        self._set_state(job, "verified")
        self._set_state(job, "dry_run" if job.config.dry_run else "cutting")
        self._execute(job)

    def _verify(self, job: _Job) -> None:
        state = self._read(job, preflight=True)
        if not state.motion_done or state.queue_len:
            raise _Abort("fault", "el robot ya se está moviendo")
        # La herramienta recién aplicada puede no estar aún en el paquete leído: se espera un paquete posterior.
        deadline = time.monotonic() + POSE_TIMEOUT_S
        while state.tool_id != job.config.tool_id:
            if time.monotonic() > deadline:
                raise _Abort("fault", f"El robot aún informa la herramienta {state.tool_id} y la receta usa la "
                                      f"{job.config.tool_id}. Vuelva a pulsar para reintentar; si persiste, "
                                      "aplique la herramienta y vuelva a planear.", halt=False, retry=True)
            time.sleep(self._poll_s)
            state = self._read(job, preflight=True)
        # Salidas apagadas antes de mover, en cualquier modo.
        for out in self._outputs(job):
            try:
                self._robot.set_do(out.do_port, out.do_kind, 0)
            except Exception as e:
                log.exception("No se pudo apagar la salida antes de empezar: %s", e)
                raise _Abort("fault", "No se pudo apagar la salida antes de empezar.") from e
            if not self._confirm(out, 0):
                raise _Abort("fault", "salida no confirmada apagada antes de empezar")
        pose = self._settled_pose(job)
        job.tcp = list(pose)
        job.xy = list(pose[:2])
        job.z = pose[2]

    def _settled_pose(self, job: _Job) -> list[float]:
        """Pose inicial: tres paquetes nuevos coherentes (dentro de TARGET_TOL_MM entre sí)."""
        window: deque[list[float]] = deque(maxlen=3)
        last = None
        deadline = time.monotonic() + POSE_TIMEOUT_S
        while True:
            s = self._read(job, preflight=True)
            if s.frame_cnt != last:
                last = s.frame_cnt
                window.append(list(s.tcp))
                if len(window) == 3 and all(math.dist(p[:3], window[0][:3]) <= TARGET_TOL_MM for p in window):
                    return window[-1]
            if time.monotonic() > deadline:
                raise _Abort("fault", "pose inicial no estable", halt=False)
            time.sleep(self._poll_s)

    def _execute(self, job: _Job) -> None:
        steps = job.config.steps
        for k, step in enumerate(steps):
            self._checkpoint(job)
            job.step_index = step.i
            job.contour_index = job.contour_pos[step.contour]
            self._emit(job)
            nxt = steps[k + 1].op if k + 1 < len(steps) else None
            # Barreras: el brazo llegó y la cola está vacía antes de encender o apagar.
            if step.op in BARRIER_OPS or (step.op in ("plunge", "lift") and nxt in BARRIER_OPS):
                self._drain(job)
            self._do_step(job, step)
        self._drain(job)
        if job.tool_on:
            self._tool_off(job)

    def _do_step(self, job: _Job, step: Step) -> None:
        if step.op in MOTION_OPS:
            self._motion(job, step)
        elif step.op == "tool_on":
            self._tool_on(job, step)
        elif step.op == "tool_off":
            self._tool_off(job)
        elif step.op == "wait":
            self._sleep(job, step.ms / 1000)

    def _motion(self, job: _Job, step: Step) -> None:
        cfg = job.config
        o = cfg.orientation
        speed = self._speed(cfg, step)

        def pt(xy: list[float]) -> list[float]:
            return [xy[0], xy[1], job.z, *o]

        state = self._read(job)
        if self._queue_mode == "drain":  # no depende de la telemetría de la cola
            if job.sent_since_drain >= MAX_IN_FLIGHT:
                self._drain(job)
        elif self._queued(job, state) >= MAX_IN_FLIGHT:
            self._wait_until(job, lambda s: self._queued(job, s) < MAX_IN_FLIGHT,
                             "movimiento no confirmado a tiempo")
        if job.stop_requested.is_set():
            raise _Abort(*(job.pending_abort or ("stopped", "parada solicitada")))
        if step.op == "travel":
            tgt = pt(step.to)
            self._robot.move_l(tgt, speed, 0.0)
            job.xy = list(step.to)
        elif step.op in ("plunge", "lift"):
            # Sin láser nunca se baja a la mesa: raspar la herramienta no prueba nada.
            job.z = step.z + (DRY_RUN_AIR_MM if cfg.dry_run else 0.0)
            tgt = pt(job.xy)
            self._robot.move_l(tgt, speed, 0.0)
        elif step.op == "line":
            tgt = pt(step.to)
            self._robot.move_l(tgt, speed, step.blend)
            job.xy = list(step.to)
        elif step.op == "arc":
            tgt = pt(step.to)
            self._robot.move_c(pt(step.via), tgt, speed, step.blend)
            job.xy = list(step.to)
        else:  # circle
            tgt = pt(step.to)
            self._robot.circle(pt(step.via), tgt, speed)
            job.xy = list(step.to)
        f = self._robot.state().frame_cnt
        job.send_frames.append(f)
        job.sent_since_drain += 1
        job.last_send_frame = max(job.last_send_frame, f)
        job.last_target = tgt
        with job.lock:
            job.pending.append(step.i)
        if job.stop_requested.is_set():  # parada llegada durante el envío: se detiene de nuevo
            self._try(self._robot.stop)

    @staticmethod
    def _speed(cfg: JobConfig, step: Step) -> float:
        if step.op == "travel":
            return cfg.travel_mm_s
        if step.op in ("plunge", "lift"):
            return cfg.plunge_mm_s
        return cfg.feed_mm_s_by_contour[step.contour]

    def _tool_on(self, job: _Job, step: Step) -> None:
        if job.config.dry_run:
            self._on_event({"type": "skipped", "job_id": job.job_id, "step_index": step.i,
                            "op": "tool_on", "reason": "dry_run"})
            return
        while True:
            self._checkpoint(job)
            self._write(job, 1)
            with job.lock:
                job.tool_on = True
            if not self._confirm(job.config.tool, 1):
                raise _Abort("fault", "la salida no cambió")
            # Post-chequeo: una parada o pausa llegada durante la escritura apaga de nuevo.
            if job.stop_requested.is_set() or job.paused.is_set():
                self._write(job, 0)
                with job.lock:
                    job.tool_on = False
                if not self._confirm(job.config.tool, 0):
                    raise _Abort("fault", "la salida no cambió al apagar")
                continue
            return

    def _tool_off(self, job: _Job) -> None:
        self._write(job, 0)
        with job.lock:
            job.tool_on = False
        if not self._confirm(job.config.tool, 0):
            raise _Abort("fault", "la salida no cambió al apagar")

    def _sleep(self, job: _Job, seconds: float) -> None:
        left = seconds
        while left > 0:
            self._checkpoint(job)
            step = min(self._poll_s, left)
            time.sleep(step)
            left -= step

    def _drain(self, job: _Job) -> None:
        """Espera a que la cola esté vacía y el brazo quieto en el destino, con telemetría posterior al envío."""
        idle = _Idle(self._confirm_timeout_s, self._watchdog_mm)
        good, last = 0, None
        while good < SETTLE_READS:
            s = self._read(job)
            if s.frame_cnt != last:  # solo cuenta paquetes nuevos
                last = s.frame_cnt
                ok = (s.frame_cnt > job.last_send_frame and s.queue_len == 0 and s.motion_done
                      and self._at_target(job, s))
                good = good + 1 if ok else 0
            if idle.expired(s, job.paused.is_set()):
                raise _Abort("fault", "movimiento no confirmado a tiempo")
            self._maybe_emit(job)
            time.sleep(self._poll_s)
        job.send_frames.clear()
        job.sent_since_drain = 0

    @staticmethod
    def _at_target(job: _Job, s: RobotState) -> bool:
        if job.last_target is None:
            return True
        return math.dist(s.tcp[:3], job.last_target[:3]) <= TARGET_TOL_MM

    @staticmethod
    def _queued(job: _Job, s: RobotState) -> int:
        """Órdenes en cola según telemetría. Solo en modo queue_len: con mc_queue_len no fiable se usa drain."""
        return s.queue_len + len(job.send_frames)

    @staticmethod
    def _target_pending(job: _Job, s: RobotState) -> bool:
        """Hay destino pendiente: el último destino enviado está lejos del TCP."""
        return job.last_target is not None and math.dist(s.tcp[:3], job.last_target[:3]) > TARGET_TOL_MM

    def _wait_until(self, job: _Job, done: Callable[[RobotState], bool], reason: str) -> None:
        idle = _Idle(self._confirm_timeout_s, self._watchdog_mm)
        while True:
            state = self._read(job)
            if done(state):
                return
            if idle.expired(state, job.paused.is_set()):
                raise _Abort("fault", reason)
            self._maybe_emit(job)
            time.sleep(self._poll_s)

    def _checkpoint(self, job: _Job) -> None:
        self._read(job)
        while job.paused.is_set():
            self._maybe_emit(job)
            time.sleep(self._poll_s)
            self._read(job)

    def _read(self, job: _Job, preflight: bool = False) -> RobotState:
        """Lee el estado y aplica las condiciones de parada. Sin estado nuevo durante STALE_S, fault."""
        if not preflight and job.stop_requested.is_set():
            state, reason = job.pending_abort or ("stopped", "parada solicitada")
            raise _Abort(state, reason)
        state = self._robot.state()
        self._observe(job, state)
        self._confirm_motion(job, state)
        job.tcp = list(state.tcp)
        fault = self._fault_of(state, preflight)
        if fault is not None:
            raise _Abort("fault", fault[0], halt=fault[1])
        if time.monotonic() - job.frame_seen_at > STALE_S:
            raise _Abort("fault", "telemetría del robot sin cambios")
        self._watch(job, state)
        return state

    @staticmethod
    def _fault_of(state: RobotState, preflight: bool) -> tuple[str, bool] | None:
        """Motivo de fallo y si hay que apagar. En arranque con estop no se envía nada."""
        if not state.connected:
            return "sin conexión con el robot", not preflight
        if state.estop:
            if preflight:
                return "paro de emergencia activo: no se envía nada", False
            return "paro de emergencia (estop)", True
        if state.safety_code:
            return f"código de seguridad {state.safety_code}", True
        if state.main_code:
            return f"fallo del controlador {state.main_code}/{state.sub_code}", True
        if state.collision:
            return "colisión detectada", True
        if not state.enabled:
            return "robot no habilitado", True
        return None

    def _watch(self, job: _Job, state: RobotState) -> None:
        """Vigilancia: con la salida encendida, destino pendiente y sin avance en la ventana, aborta."""
        if not (job.tool_on and not job.paused.is_set() and self._target_pending(job, state)):
            job.watch_ref = None
            return
        now = time.monotonic()
        tcp = list(state.tcp)
        if job.watch_ref is None or math.dist(tcp[:3], job.watch_ref[0][:3]) >= self._watchdog_mm:
            job.watch_ref = (tcp, now, state.frame_cnt)
            return
        _, ref_at, ref_frame = job.watch_ref
        # Dos paquetes nuevos sin avance: con telemetría lenta (~0,35 s) no se aborta entre paquetes.
        if now - ref_at >= self._watch_window_s(job.config) and state.frame_cnt - ref_frame >= 2:
            raise _Abort("fault", "movimiento detenido con la salida encendida")

    def _watch_window_s(self, cfg: JobConfig) -> float:
        """Tiempo para avanzar 2·watchdog_mm al avance mínimo del trabajo (a 2 mm/s, 0,5 s)."""
        feeds = [f for f in cfg.feed_mm_s_by_contour.values() if f > 0]
        if not feeds:
            return self._watchdog_s
        return max(self._watchdog_s, 2 * self._watchdog_mm / min(feeds))

    def _observe(self, job: _Job, s: RobotState) -> None:
        """Registra cuándo cambió por última vez el paquete (por contador y por hora del paquete)."""
        key = (s.frame_cnt, s.packet_time)
        if key != job.frame_key:
            job.frame_key = key
            job.frame_seen_at = time.monotonic()
            # Envíos anteriores al paquete nuevo ya están reflejados en queue_len.
            job.send_frames = [f for f in job.send_frames if f >= s.frame_cnt]

    def _confirm_motion(self, job: _Job, s: RobotState) -> None:
        """Pasos confirmados: cola vacía, brazo quieto en el último destino, SETTLE_READS paquetes nuevos seguidos."""
        with job.lock:
            if not job.pending:
                job.settle_good, job.settle_last = 0, -1
                return
            if s.frame_cnt == job.settle_last:
                return
            job.settle_last = s.frame_cnt
            ok = (s.frame_cnt > job.last_send_frame and s.queue_len == 0 and s.motion_done
                  and self._at_target(job, s))
            job.settle_good = job.settle_good + 1 if ok else 0
            if job.settle_good >= SETTLE_READS:
                job.pending.clear()
                job.settle_good = 0

    @staticmethod
    def _done_index(job: _Job) -> int:
        """Pasos confirmados: el primero aún no confirmado; sin pendientes, el paso en curso. Llamar con job.lock."""
        if job.state == "done":
            return len(job.config.steps)
        return job.pending[0] if job.pending else job.step_index

    def _outputs(self, job: _Job) -> list[ToolOutput]:
        """Salidas cuyo apagado se verifica: la del corte (láser)."""
        return [job.config.tool]

    # Salida y parada

    def _write(self, job: _Job, value: int) -> None:
        tool = job.config.tool
        self._robot.set_do(tool.do_port, tool.do_kind, value)

    def _confirm(self, tool: ToolOutput, value: int) -> bool:
        """Confirma con un paquete posterior a la escritura y la salida en el valor esperado."""
        try:
            f0 = self._robot.state().frame_cnt
        except Exception:
            return False
        end = time.monotonic() + self._output_verify_s
        while time.monotonic() < end:
            try:
                s = self._robot.state()
                if s.connected and s.frame_cnt > f0 and read_do(s, tool.do_port, tool.do_kind) == value:
                    return True
            except Exception:
                pass
            time.sleep(self._poll_s)
        return False

    def _halt_outputs(self, tools: list[ToolOutput], budget_s: float | None = None, halt_robot: bool = True,
                      empty_ok: bool = False) -> bool:
        """Para el robot y apaga cada salida con reintentos. True solo si todas se confirman en 0.

        Con tope global (HALT_BUDGET_S por defecto): si el SDK se cuelga, devuelve False y el intento sigue en segundo plano.
        """
        budget = HALT_BUDGET_S if budget_s is None else budget_s
        result = {"off": False}

        def run() -> None:
            result["off"] = self._halt_steps(tools, halt_robot, empty_ok)

        worker = threading.Thread(target=run, daemon=True)
        worker.start()
        worker.join(budget)
        return result["off"] if not worker.is_alive() else False

    def _halt_steps(self, tools: list[ToolOutput], halt_robot: bool, empty_ok: bool = False) -> bool:
        if halt_robot:  # primero el canal de parada del jog, luego el movimiento; después las salidas
            self._try(self._robot.jog_stop)
            self._try(self._robot.stop)
        if not tools:  # sin salidas conocidas no hay confirmación posible
            return empty_ok
        all_off = True
        for tool in tools:
            ok = False
            for _ in range(OFF_RETRIES):
                written = self._try(lambda t=tool: self._robot.set_do(t.do_port, t.do_kind, 0))
                if written and self._confirm(tool, 0):
                    ok = True
                    break
            all_off = all_off and ok
        return all_off

    def _halt(self, job: _Job) -> None:
        self._set_off_flags(job, self._halt_outputs(self._outputs(job)))

    def _end_outputs(self, job: _Job) -> None:
        """Fin normal: apaga la salida y la confirma con telemetría nueva. Sin confirmación, la celda se bloquea."""
        off = self._halt_outputs(self._outputs(job), budget_s=END_BUDGET_S, halt_robot=False)
        self._set_off_flags(job, off)

    def _safe_halt(self, job: _Job) -> None:
        try:
            self._halt(job)
        except BaseException:
            pass

    def _set_off_flags(self, job: _Job, off: bool) -> None:
        with job.lock:
            job.tool_on = not off
            job.output_off = off

    def _request_stop(self, job: _Job, state: str = "stopped", reason: str = "parada solicitada") -> None:
        self._mark_stop(job, state, reason)
        self._halt(job)

    @staticmethod
    def _mark_stop(job: _Job, state: str, reason: str) -> None:
        """Pide la parada. El primer motivo se conserva: una parada del operador no pasa a fallo después."""
        with job.lock:
            if not job.stop_requested.is_set():
                job.pending_abort = (state, reason)
            job.stop_requested.set()
            job.halt_epoch += 1

    def _enter_pause(self, job: _Job) -> None:
        """Apaga la salida al pausar (si estaba encendida) y deja el trabajo en pausa."""
        with job.lock:
            was_on = job.tool_on
            job.resume_tool_on = was_on
        if was_on:
            self._write(job, 0)
            with job.lock:
                job.tool_on = False
            if not self._confirm(job.config.tool, 0):
                raise _Abort("fault", "salida no confirmada apagada al pausar")
        self._set_state(job, "paused")

    def _lock_cell(self, reason: str, tools: Iterable[ToolOutput], *, output: bool) -> None:
        """Bloquea la celda y guarda las salidas que deben leerse en 0 para desbloquearla.

        output: la causa es una salida no confirmada apagada (no un almacén dañado).
        """
        with self._lock:
            self._locked_reason = self._locked_reason or reason
            self._locked_outputs = (self._locked_outputs or set()) | {(t.do_port, t.do_kind) for t in tools}
            self._output_unconfirmed = self._output_unconfirmed or output

    def _try(self, fn: Callable[[], None]) -> bool:
        try:
            fn()
            return True
        except Exception:
            try:
                self._robot.connect()
                fn()
                return True
            except Exception:
                return False

    # Estado, eventos y limpieza

    def _set_state(self, job: _Job, state: str) -> None:
        with job.lock:
            if job.state in TERMINAL:
                return
            job.state = state
        self._emit(job)

    def _finish(self, job: _Job, state: str, reason: str | None) -> None:
        try:
            with job.lock:
                if job.state not in TERMINAL:
                    job.state = state
                job.reason = reason
                job.finished_at = time.monotonic()
                off = job.output_off
            with self._lock:
                if self._active is job:
                    self._active = None
            if off is False:
                self._lock_cell(f"el trabajo terminó con la salida encendida: {reason}",
                                self._outputs(job), output=True)
            self._emit(job)
        finally:
            job.done.set()

    def _active_obj(self) -> _Job | None:
        with self._lock:
            return self._active

    def _active_job(self, job_id: str) -> _Job | None:
        active = self._active_obj()
        return active if active is not None and active.job_id == job_id else None

    def _evict_finished(self) -> None:
        """Conserva solo los últimos KEEP_FINISHED trabajos terminados (llamar con self._lock tomado)."""
        done = [k for k, j in self._jobs.items() if j.done.is_set()]
        for k in done[:max(0, len(done) - KEEP_FINISHED)]:
            job = self._jobs.pop(k)
            if self._latest.get(k[0]) is job:
                del self._latest[k[0]]

    def _snapshot(self, job: _Job) -> dict[str, Any]:
        end = job.finished_at or time.monotonic()
        with job.lock:
            done = self._done_index(job)
        # El tiempo restante cuenta desde el primer paso no confirmado: incluye los enviados en vuelo.
        eta_s = 0.0 if job.state in TERMINAL else round(job.eta[done], 3)
        return {
            "job_id": job.job_id,
            "state": job.state,
            "dry_run": job.config.dry_run,
            "step_index": job.step_index,
            "done_index": done,
            "total": len(job.config.steps),
            "contour_index": job.contour_index,
            "contours_total": len(job.contour_pos),
            "tcp": list(job.tcp),
            "tool_on": job.tool_on,
            "output_off": job.output_off,
            "elapsed_s": round(end - job.started, 3) if job.started else 0.0,
            "eta_s": eta_s,
            "reason": job.reason,
        }

    def _emit(self, job: _Job) -> None:
        """Emite un evento con número de secuencia. Nunca se llama con un candado tomado."""
        with self._seq_lock:
            seq = next(self._counter)
        try:
            self._on_event({"type": "progress", "seq": seq, **self._snapshot(job)})
        except Exception:
            pass  # un fallo en el callback no detiene el trabajo
        job.last_event = time.monotonic()

    def _maybe_emit(self, job: _Job) -> None:
        if time.monotonic() - job.last_event >= EVENT_EVERY_S:
            self._emit(job)

    def _heartbeat_loop(self) -> None:
        """Llama al gancho cada ~100 ms mientras el paquete del trabajo activo sea fresco."""
        while not self._closed.wait(HEARTBEAT_EVERY_S):
            job = self._active_obj()
            if job is not None and time.monotonic() - job.frame_seen_at < FRESH_S:
                try:
                    self._heartbeat()
                except Exception:
                    pass


# Mediciones pendientes en el robot real (propuestas por la revisión; ninguna se ha hecho todavía):
# 1. Marco con wobj: que la cinemática inversa con user=0 y la conversión de table_pose_to_base coincidan con la mesa.
# 2. mc_queue_len: que refleje la cola real (con Lua valía 0); si no sirve, QUEUE_MODE=drain.
# 3. Fallo a mitad de cola: qué pasa con las órdenes restantes y con el estado al provocar un fallo.
# 4. SetDO con block 0 y block 1: cuándo se aplica cada salida respecto al movimiento.
# 5. Pausa y reanudación: si robot_state pasa a 3 y vuelve a 2, y si la reanudación conserva la trayectoria.
# 6. StopMotion llamado desde otro hilo mientras hay un movimiento en curso.
# 7. Corte de cable con órdenes en cola: que el brazo se detenga y la salida quede en estado conocido.
# 8. Velocidad real con velAccParamMode=1 (mm/s) en un cuadrado y un círculo, medida con el TCP.
# 9. Frecuencia real de los paquetes de estado y si frame_cnt cambia en cada paquete.
