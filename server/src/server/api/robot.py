import logging
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StrictInt, model_validator

from server.api.jobs import send_frame
from server.api.state import FRAME_UNSENT_WARNING, Services, StoreUnavailable, get_services, laser_api
from server.recipes.models import DigitalOutput, check_port
from server.robot.port import JOG_DEFAULT_STEP, JOG_MAX_STEP_DEG, JOG_MAX_STEP_MM, read_do

AXES = {"x": 0, "y": 1, "z": 2, "rx": 3, "ry": 4, "rz": 5}
LASER_KINDS = {"ctrl": "ctrl_box", "tool": "tool"}
JOG_MESSAGES = {
    "jog_cancelled": "El jog se canceló por una parada. Suelte y vuelva a pulsar",
    "jog_expired": "El jog expiró por falta de renovación. Suelte y vuelva a pulsar",
}

log = logging.getLogger(__name__)
PULSE_S = 0.5  # duración fija de la prueba de una salida: no la decide el cliente
CONNECT_FAILED = "No se pudo conectar al robot. Compruebe el cable y la alimentación e inténtelo de nuevo."

router = APIRouter(prefix="/api/robot")


class JogIn(BaseModel):
    axis: Literal["x", "y", "z", "rx", "ry", "rz"]
    direction: Literal[1, -1]
    speed: float = Field(gt=0, le=100, allow_inf_nan=False)
    epoch: int | None = Field(default=None, ge=0)  # época recibida en la última respuesta de jog
    start: bool = False  # primera petición de una pulsación nueva (tras silencio, parada o caducidad)
    # Paso: lo máximo que recorre una pulsación (mm en X/Y/Z, grados en Rx/Ry/Rz). Soltar para antes.
    step: float = Field(default=JOG_DEFAULT_STEP, gt=0, le=JOG_MAX_STEP_MM, allow_inf_nan=False)

    @model_validator(mode="after")
    def rotation_step_in_range(self) -> "JogIn":
        if self.axis.startswith("r") and self.step > JOG_MAX_STEP_DEG:
            raise ValueError(f"El paso de una rotación no puede pasar de {JOG_MAX_STEP_DEG:g}°.")
        return self


class ToolIn(BaseModel):
    tool_recipe_id: str = Field(min_length=1, max_length=64)


class LaserIn(BaseModel):
    port: StrictInt = Field(ge=0)
    kind: Literal["ctrl", "tool"]  # literal exacto: no se admiten mayúsculas ni equivalentes

    @model_validator(mode="after")
    def port_in_range(self) -> "LaserIn":
        check_port(LASER_KINDS[self.kind], self.port)
        return self


def _status(s: Services) -> dict:
    state = s.robot.state()
    active = s.executor.active()
    return {
        **s.robot_fields(state),
        "active_job_id": active,
        "active_job": s.executor.status(active) if active else None,
        # Trabajo en marcha, o el último planeado: un dispositivo que solo mira lo ve aquí.
        "current_job_id": active or s.plans.last_id(),
        "table_warning": s.table.warning() or (FRAME_UNSENT_WARNING if s.frame_unsent else None),
    }


def _refuse_if_busy(s: Services, message: str) -> None:
    if s.executor.active() is not None:
        raise HTTPException(409, message)


@router.get("/status")
def status(s: Services = Depends(get_services)) -> dict:
    return _status(s)


@router.get("/pose")
def pose(frame: Literal["base", "table", "flange"] = "table", s: Services = Depends(get_services)) -> list[float]:
    return list(s.robot.pose(frame=frame))


@router.post("/jog")
def jog(body: JogIn, s: Services = Depends(get_services)):
    with s.ops_lock:
        _refuse_if_busy(s, "Hay un trabajo activo: no se mueve el brazo a mano.")
        if s.executor.cell_status()["cell_locked"]:
            raise HTTPException(423, "La celda está bloqueada: confirme la salida antes de mover el brazo.")
        refused = s.jog.renew(AXES[body.axis], body.direction, body.speed, epoch=body.epoch, start=body.start,
                              step=body.step)
        if refused is not None:
            return JSONResponse(status_code=409, content={"detail": {"code": refused, "message": JOG_MESSAGES[refused]}})
    return {"ok": True, "epoch": s.jog.epoch}


@router.post("/jog/stop")
def jog_stop(s: Services = Depends(get_services)) -> dict:
    # Termina la pulsación del titular aunque la orden venga de otro dispositivo: solo `start` reabre el jog.
    s.jog.end_press()
    s.robot.jog_stop()
    return {"ok": True}


@router.post("/stop")
def stop(s: Services = Depends(get_services)) -> dict:
    # Primero el jog (rechaza renovaciones aunque la parada de celda tarde) y luego la parada de celda.
    s.jog.halt()
    result = s.executor.halt_all(s.halt_tools(), reason="parada del operador", empty_ok=True)
    return {**_status(s), "halt": {"output_off": result["output_off"], "job_id": result["job_id"]}}


@router.get("/laser-output")
def get_laser_output(s: Services = Depends(get_services)) -> dict | None:
    return laser_api(s.table.get().laser_output)


@router.put("/laser-output")
def put_laser_output(body: LaserIn, s: Services = Depends(get_services)) -> dict:
    with s.ops_lock:
        _refuse_if_busy(s, "Hay un trabajo activo: no se cambia la salida del láser.")
        if s.executor.cell_status()["cell_locked"]:
            raise HTTPException(409, "La celda está bloqueada: desbloquéela antes de cambiar la salida del láser.")
        if s.table.warning():
            raise HTTPException(409, "table.json está dañado: repárelo o recalibre antes de cambiar la salida del láser.")
        current = s.table.get()
        laser = DigitalOutput(do_port=body.port, do_kind=LASER_KINDS[body.kind])
        try:
            s.outputs.add(laser.do_port, laser.do_kind)  # antes de guardar: todo láser configurado se apaga al arrancar
        except OSError as exc:
            raise HTTPException(503, "No se pudo guardar outputs.json: la salida del láser no se cambió.") from exc
        s.table.save(current.model_copy(update={"laser_output": laser}))
    return _status(s)


@router.post("/output-test")
def output_test(body: LaserIn, s: Services = Depends(get_services)) -> dict:
    """Enciende una salida medio segundo y la apaga, para que el operador vea qué enciende.

    La salida se registra en outputs.json antes de encenderla: la parada y el arranque la apagan.
    Si no se puede apagar, la celda queda bloqueada.
    """
    kind = LASER_KINDS[body.kind]
    with s.ops_lock:
        _refuse_if_busy(s, "Hay un trabajo activo: no se prueban salidas.")
        if s.executor.cell_status()["cell_locked"]:
            raise HTTPException(409, "La celda está bloqueada: desbloquéela antes de probar una salida.")
        try:
            s.outputs.add(body.port, kind)
        except (OSError, StoreUnavailable) as exc:
            raise HTTPException(503, "No se pudo registrar la salida: no se encendió nada.") from exc
        try:
            s.robot.set_do(body.port, kind, 1)
        except Exception as exc:
            log.warning("Prueba de salida: no se pudo encender %s %s: %s", kind, body.port, exc)
            _pulse_off(s, body.port, kind)
            raise HTTPException(503, "El robot no respondió: compruebe la conexión e inténtelo de nuevo.") from exc
        seen_on = False
        end = time.monotonic() + PULSE_S
        while time.monotonic() < end:
            state = s.robot.state()
            seen_on = seen_on or (state.connected and bool(read_do(state, body.port, kind)))
            time.sleep(0.05)
        if not _pulse_off(s, body.port, kind):
            raise HTTPException(503, "No se pudo confirmar que la salida se apagó: la celda quedó bloqueada.")
    return {"port": body.port, "kind": body.kind, "seen_on": seen_on}


def _pulse_off(s: Services, port: int, kind: str) -> bool:
    """Apaga la salida de la prueba; si falla, bloquea la celda (unlock exige leerla en 0)."""
    try:
        s.robot.set_do(port, kind, 0)
        return True
    except Exception as exc:
        log.warning("Prueba de salida: no se pudo apagar %s %s: %s", kind, port, exc)
        s.executor.lock_cell("prueba de salida: no se confirmó apagada")
        return False


@router.post("/tool")
def set_tool(body: ToolIn, s: Services = Depends(get_services)) -> dict:
    with s.ops_lock:
        _refuse_if_busy(s, "Hay un trabajo activo: no se cambia la herramienta.")
        tool = s.recipes.get_tool(body.tool_recipe_id)
        if tool is None:
            raise HTTPException(404, "Receta no encontrada.")
        s.apply_tool(tool)
    return _status(s)


@router.post("/connect")
def connect(s: Services = Depends(get_services)) -> dict:
    with s.ops_lock:
        _refuse_if_busy(s, "Hay un trabajo activo: no se reconecta el robot.")
        s.jog.halt()
        try:
            state = s.robot.state()
            if state.connected and s.freshness.is_stale(state):
                # «Conectado» con telemetría congelada: la sesión no sirve, se abre otra.
                s.robot.disconnect()
        except Exception as exc:
            log.warning("Sesión anterior del robot no se pudo cerrar; se abre otra igual: %s", exc)
        try:
            s.robot.connect()
        except Exception as exc:
            log.warning("No se pudo conectar al robot: %s", exc)
            raise HTTPException(503, CONNECT_FAILED) from exc
        # Sesión nueva: lo que quedó en la vieja (un corte de cable) se para y las salidas se confirman en 0.
        s.executor.halt_all(s.halt_tools(), reason="reconexión del robot", empty_ok=True)
        # El adaptador guarda el marco y la herramienta solo en memoria: se vuelven a enviar.
        table = s.table.get()
        if table.points is not None:
            send_frame(s, table)
        if s.active_tool is not None:
            s.apply_tool(s.active_tool)
    return _status(s)


@router.post("/unlock")
def unlock(s: Services = Depends(get_services)) -> dict:
    s.jog.halt()
    with s.ops_lock:
        _refuse_if_busy(s, "Hay un trabajo activo: no se desbloquea la celda.")
        # Un timeout del SDK deja el enlace fallido: sin reconectar, las salidas no se pueden confirmar.
        if getattr(s.robot, "_failed", False):
            raise HTTPException(409, "El enlace con el robot falló por un timeout. Reconecte el robot (POST /robot/connect) y luego desbloquee la celda.")
        tools = s.halt_tools()
        if not tools:
            raise HTTPException(409, "No hay salidas conocidas que confirmar: configure la salida del láser, o repare outputs.json y reinicie el servidor tras repararlo.")
        if not s.executor.unlock_cell(tools):
            raise HTTPException(409, "Las salidas no se confirman apagadas: la celda sigue bloqueada.")
    return _status(s)
