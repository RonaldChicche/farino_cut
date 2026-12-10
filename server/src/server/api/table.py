import math
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from server.api.state import FRAME_UNSENT_WARNING, Services, get_services
from server.cell.table import FrameRef, Table, TableFrame, frame_from_points

MAX_SIZE_MM = 10_000.0
MAX_TILT_DEG = 15.0
Vec6 = Annotated[list[float], Field(min_length=6, max_length=6)]

router = APIRouter(prefix="/api/table")


class CalibrateIn(BaseModel):
    points: tuple[Vec6, Vec6, Vec6]
    frame: Literal["base", "table"] = "base"  # marco en que se leyeron los puntos
    tool_recipe_id: str | None = Field(default=None, max_length=64)  # herramienta con la que se leyeron


@router.get("")
def get_table(s: Services = Depends(get_services)) -> Table:
    return s.table.get()


@router.put("")
def save_table(body: Table, s: Services = Depends(get_services)) -> Table:
    with s.ops_lock:
        if s.executor.active() is not None:
            raise HTTPException(409, "Hay un trabajo activo: no se cambia la mesa.")
        # El marco solo cambia con la calibración: así siempre coincide con el del robot.
        current = s.table.get()
        if body.frame != current.frame or body.points != current.points:
            raise HTTPException(422, "El marco solo cambia con la calibración (POST /api/table/calibrate).")
        if not all(0 < v <= MAX_SIZE_MM for v in body.size_mm):
            raise HTTPException(422, "El tamaño de la mesa debe estar entre 0 y 10 000 mm.")
        saved = current.model_copy(update={"size_mm": body.size_mm, "tool_orientation": body.tool_orientation})
        s.table.save(saved)
    return saved


def _tilt_warnings(frame: TableFrame) -> list[str]:
    # Mesa válida aunque esté inclinada (el marco sale de 3 puntos): solo se avisa.
    tilt = math.degrees(math.acos(min(1.0, frame.rotation[2][2])))
    if tilt <= MAX_TILT_DEG:
        return []
    return [f"La mesa está muy inclinada respecto a la base ({tilt:.0f}°): "
            "compruebe que el brazo alcance todos sus puntos con la herramienta hacia abajo."]


@router.post("/calibrate")
def calibrate(body: CalibrateIn, s: Services = Depends(get_services)) -> dict:
    if body.frame != "base":
        raise HTTPException(422, "Los puntos de calibración deben leerse en el marco base (frame=base).")
    with s.ops_lock:
        if s.executor.active() is not None:
            raise HTTPException(409, "Hay un trabajo activo: no se calibra la mesa.")
        try:
            frame = frame_from_points(*body.points)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        # La calibración usa la herramienta activa en el robot: no se aplica otra en silencio.
        if body.tool_recipe_id is not None and (s.active_tool is None or s.active_tool.id != body.tool_recipe_id):
            raise HTTPException(409, "La herramienta activa no es la elegida. Aplique la herramienta y vuelva a capturar los puntos")
        # El robot debe confirmar la herramienta que se dice haber usado (no solo el registro del servidor).
        if body.tool_recipe_id is not None and s.robot.state().tool_id != s.active_tool.tool_id:
            raise HTTPException(409, "El robot no confirma la herramienta elegida. Aplíquela de nuevo y vuelva a capturar los puntos")
        current = s.table.get()
        saved = current.model_copy(update={
            "frame": FrameRef(pose=frame.pose, wobj_id=current.frame.wobj_id),
            "points": [list(p) for p in body.points],
        })
        # Primero el archivo: si falla, el robot conserva el marco de table.json.
        s.table.save(saved)
        try:
            s.robot.set_wobj(current.frame.wobj_id, frame)
        except Exception as exc:
            s.frame_unsent = True  # table_warning en GET /robot/status hasta el próximo envío
            raise HTTPException(503, FRAME_UNSENT_WARNING) from exc
        s.frame_unsent = False
    return {**saved.model_dump(), "warnings": _tilt_warnings(frame)}
