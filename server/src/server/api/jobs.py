import re
from collections.abc import Callable
from contextvars import ContextVar
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from starlette.types import ASGIApp, Receive, Scope, Send

from server.api.errors import spanish_or
from server.api.state import STALE_STATE_MESSAGE, OutputRef, PlanRecord, Services, get_services
from server.cell.table import Table, frame_from_points
from server.geometry.model import Contour
from server.geometry.placement import Placement, fits_table, place_contours
from server.job.executor import CellLocked, CellStopped, JobBusy, JobConfig
from server.planning.estimate import PLUNGE_SPEED_MM_S, TRAVEL_SPEED_MM_S
from server.planning.translator import plan

router = APIRouter(prefix="/api/jobs")
_RUN_PATH = re.compile(r"/api/jobs/[^/]+/run")
PLAN_INVALID = "El plan no es válido: revise las capas, las recetas y la colocación."
LASER_UNSET = "La salida del láser no está configurada. Defínala en Mesa."
# Contador de paradas de celda al llegar «Cortar»: el handler puede empezar mucho después.
STOP_COUNT: ContextVar[int | None] = ContextVar("stop_count", default=None)


class StopMarkMiddleware:
    """ASGI puro: anota el contador de paradas cuando llega la orden de corte."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        services = getattr(scope.get("app"), "state", None)
        services = getattr(services, "services", None)
        if (scope["type"] != "http" or scope["method"] != "POST" or services is None
                or not _RUN_PATH.fullmatch(scope["path"])):
            await self.app(scope, receive, send)
            return
        token = STOP_COUNT.set(services.executor.stop_count())
        try:
            await self.app(scope, receive, send)
        finally:
            STOP_COUNT.reset(token)


class PlacementIn(BaseModel):
    dx: float = Field(default=0.0, ge=-10_000, le=10_000, allow_inf_nan=False)
    dy: float = Field(default=0.0, ge=-10_000, le=10_000, allow_inf_nan=False)
    rot_deg: float = Field(default=0.0, ge=-360, le=360, allow_inf_nan=False)


class PlanIn(BaseModel):
    document_id: str = Field(min_length=1, max_length=64)
    placement: PlacementIn = Field(default_factory=PlacementIn)
    layer_recipes: dict[str, str] = Field(default_factory=dict, max_length=200)
    confirm_open: list[str] = Field(default_factory=list, max_length=1000)


class RunIn(BaseModel):
    dry_run: bool = False


def _record(s: Services, job_id: str) -> PlanRecord:
    record = s.plans.get(job_id)
    if record is None:
        if s.plans.expired(job_id):
            raise HTTPException(404, "El plan caducó; vuelva a planear.")
        raise HTTPException(404, "Trabajo no encontrado.")
    return record


def _status(s: Services, job_id: str) -> dict[str, Any]:
    snap = s.executor.status(job_id)
    if snap is not None:
        return snap
    record = _record(s, job_id)
    # Plan no enviado al ejecutor: se muestra como listo.
    return {
        "job_id": job_id, "state": "ready", "dry_run": None, "step_index": 0, "done_index": 0,
        "total": len(record.plan.steps), "contour_index": 0, "contours_total": len(record.plan.contours),
        "tcp": [0.0] * 6, "tool_on": False, "output_off": None, "elapsed_s": 0.0,
        "eta_s": record.plan.summary.time_s, "reason": None,
    }


def _act(s: Services, job_id: str, action: Callable[[str], dict | None]) -> dict[str, Any]:
    # El ejecutor conoce también los trabajos olvidados por el registro: parar siempre funciona.
    result = action(job_id)
    return result if result is not None else _status(s, job_id)


@router.post("/plan")
def plan_job(body: PlanIn, s: Services = Depends(get_services)) -> dict[str, Any]:
    doc = s.documents.get(body.document_id)
    if doc is None:
        raise HTTPException(404, "Documento no encontrado.")
    placed: list[Contour] = place_contours(doc.contours, Placement(**body.placement.model_dump()))
    try:
        result = plan(
            placed,
            body.layer_recipes,
            s.recipes.list_materials(),
            s.recipes.list_tools(),
            s.table.get().size_mm,
            body.confirm_open,
        )
    except ValueError as exc:
        raise HTTPException(422, spanish_or(str(exc), PLAN_INVALID)) from exc
    if result.contours and s.laser_ref() is None:
        raise HTTPException(409, LASER_UNSET)
    cut_ids = {c.contour_id for c in result.contours}
    tool = s.recipes.get_tool(result.tool_recipe_id) if result.tool_recipe_id else None
    job_id = uuid4().hex
    s.plans.add(job_id, PlanRecord(plan=result, cut=[c for c in placed if c.id in cut_ids], tool=tool,
                                   placed=placed))
    return {
        "job_id": job_id,
        "steps": [step.model_dump() for step in result.steps],
        "summary": result.summary.model_dump(),
        "warnings": result.warnings,
        "skipped_open": result.skipped_open,
        "contours": [c.model_dump() for c in result.contours],
    }


def _dry_run_done(s: Services, job_id: str, record: PlanRecord) -> bool:
    # Hasta el primer corte real, el último envío de este job_id es el dry_run.
    if True not in record.started:
        return False
    snap = s.executor.status(job_id)
    return snap is not None and snap["state"] == "done"


def send_frame(s: Services, table: Table) -> None:
    try:
        s.robot.set_wobj(table.frame.wobj_id, frame_from_points(*table.points))
    except Exception as exc:
        s.frame_unsent = True
        raise HTTPException(503, "No se pudo enviar el marco de la mesa al robot.") from exc
    s.frame_unsent = False


@router.post("/{job_id}/run")
def run_job(job_id: str, body: RunIn, s: Services = Depends(get_services)) -> dict[str, Any]:
    # El contador es el de la llegada (lo anota StopMarkMiddleware): una parada posterior hace que start rechace.
    stop_count = STOP_COUNT.get()
    if stop_count is None:
        stop_count = s.executor.stop_count()
    record = _record(s, job_id)
    with s.ops_lock:
        if body.dry_run in record.started and not s.executor.retryable(job_id, body.dry_run):
            return _status(s, job_id)
        # Con telemetría congelada el ejecutor no vería el movimiento: se rechaza antes de tocar el robot.
        if s.freshness.is_stale(s.robot.state()):
            raise HTTPException(409, STALE_STATE_MESSAGE)
        if record.tool is None:
            raise HTTPException(409, "El plan no tiene contornos que cortar.")
        laser = s.laser_ref()
        if laser is None:
            raise HTTPException(409, LASER_UNSET)
        table = s.table.get()
        if table.frame.pose is None or table.points is None:
            raise HTTPException(409, "La mesa no está calibrada.")
        if not fits_table(record.cut, table.size_mm):
            raise HTTPException(409, "La pieza no cabe en la mesa.")
        if not body.dry_run and not _dry_run_done(s, job_id, record):
            raise HTTPException(409, "Primero ejecute «Reproducir sin láser» y espere a que termine.")
        if not body.dry_run and table != record.dry_table:
            raise HTTPException(409, "La mesa cambió desde que se planeó. Vuelva a planear y a simular.")
        # Antes de tocar el robot: no se cambia la herramienta ni el marco de un trabajo en marcha.
        if s.executor.active() is not None:
            raise HTTPException(409, "Ya hay un trabajo activo.")
        if s.executor.cell_status()["cell_locked"]:
            raise HTTPException(423, "La celda está bloqueada: confirme la salida antes de cortar.")
        # La salida del láser enciende el corte; la do_port de la receta queda obsoleta.
        cut_output = OutputRef(laser.do_port, laser.do_kind, on_delay_ms=record.tool.on_delay_ms)
        try:
            config = JobConfig.from_plan(
                record.plan,
                record.tool,
                cut_output=cut_output,
                orientation=tuple(table.tool_orientation),
                travel_mm_s=TRAVEL_SPEED_MM_S,
                plunge_mm_s=PLUNGE_SPEED_MM_S,
                dry_run=body.dry_run,
            )
        except ValueError as exc:
            raise HTTPException(422, spanish_or(str(exc), PLAN_INVALID)) from exc
        send_frame(s, table)
        s.apply_tool(record.tool)
        s.jog.cancel()
        s.robot.jog_stop()
        try:
            s.outputs.add(laser.do_port, laser.do_kind)
        except OSError as exc:
            raise HTTPException(503, "No se pudo guardar outputs.json: el trabajo no se envió.") from exc
        try:
            snap = dict(s.executor.start(job_id, config, stop_count=stop_count))
        except CellStopped as exc:
            raise HTTPException(409, "Se pidió parar la celda; reintente.") from exc
        except CellLocked as exc:
            raise HTTPException(423, f"La celda está bloqueada: {exc}") from exc
        except JobBusy as exc:
            raise HTTPException(409, spanish_or(str(exc), "Ya hay un trabajo activo.")) from exc
        except ValueError as exc:
            raise HTTPException(422, spanish_or(str(exc), PLAN_INVALID)) from exc
        record.started.add(body.dry_run)
        if body.dry_run:
            record.dry_table = table
    return snap


@router.get("/{job_id}/plan")
def get_plan(job_id: str, s: Services = Depends(get_services)) -> dict[str, Any]:
    record = s.plans.get(job_id)
    if record is None:
        raise HTTPException(404, "El plan caducó; vuelva a planear.")
    cut_ids = [pc.contour_id for pc in record.plan.contours]
    cut_set = set(cut_ids)
    return {
        "steps": [step.model_dump() for step in record.plan.steps],
        "contours": [c.model_dump() for c in record.plan.contours],
        "summary": record.plan.summary.model_dump(),
        "warnings": record.plan.warnings,
        "skipped_open": record.plan.skipped_open,
        # Todos los colocados del documento; «cut» dice cuáles corta el trabajo.
        "placed_contours": [{**c.model_dump(), "cut": c.id in cut_set} for c in record.placed],
        "cut_contour_ids": cut_ids,
    }


@router.get("/current")
def current_job(s: Services = Depends(get_services)) -> dict[str, str | None]:
    return {"job_id": s.executor.active() or s.plans.last_id()}


@router.get("/{job_id}")
def get_job(job_id: str, s: Services = Depends(get_services)) -> dict[str, Any]:
    return _status(s, job_id)


@router.post("/{job_id}/stop")
def stop_job(job_id: str, s: Services = Depends(get_services)) -> dict[str, Any]:
    # Como POST /robot/stop: sube el contador de paradas, así un «Cortar» aún no arrancado se rechaza.
    s.jog.halt()
    result = s.executor.halt_all(s.halt_tools(), reason="parada del operador", empty_ok=True)
    try:
        return _status(s, job_id)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        # Id desconocido o plan caducado: la parada ya se hizo; se responde con su resultado, no con un 404.
        return {"job_id": job_id, "state": None, "output_off": result["output_off"],
                "reason": result["reason"], "cell_locked": result["cell_locked"], "halt_job_id": result["job_id"]}


@router.post("/{job_id}/pause")
def pause_job(job_id: str, s: Services = Depends(get_services)) -> dict[str, Any]:
    return _act(s, job_id, lambda j: s.executor.pause(j))


@router.post("/{job_id}/resume")
def resume_job(job_id: str, s: Services = Depends(get_services)) -> dict[str, Any]:
    return _act(s, job_id, lambda j: s.executor.resume(j))
