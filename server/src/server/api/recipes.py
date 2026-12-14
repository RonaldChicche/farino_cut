import math

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from server.api.state import Services, get_services
from server.cell.tcp import MAX_POINTS, MIN_POINTS, solve_tcp
from server.recipes.models import MaterialRecipe, ToolRecipe

router = APIRouter(prefix="/api/recipes")


class Ok(BaseModel):
    ok: bool = True


Pose6 = list[float]


class TcpCalibrationIn(BaseModel):
    # Poses de la brida en la base (GET /api/robot/pose?frame=flange) tocando la misma referencia.
    poses: list[Pose6] = Field(min_length=MIN_POINTS, max_length=MAX_POINTS)
    # Brida con el haz perpendicular a la mesa; sin ella la herramienta no gira respecto a la brida.
    perpendicular: Pose6 | None = None


class TcpCalibrationOut(BaseModel):
    tcp_offset: list[float]
    reference: list[float]
    residual_rms_mm: float
    residual_max_mm: float
    residuals_mm: list[float]
    spread_deg: float
    warnings: list[str]


def _refuse_missing(found) -> None:
    if found is None:
        raise HTTPException(404, "Receta no encontrada.")


def _store_error(exc: ValueError) -> HTTPException:
    return HTTPException(422, str(exc))


@router.get("/tools")
def list_tools(s: Services = Depends(get_services)) -> list[ToolRecipe]:
    return s.recipes.list_tools()


@router.post("/tools")
def create_tool(body: ToolRecipe, s: Services = Depends(get_services)) -> ToolRecipe:
    return s.recipes.save_tool(body.model_copy(update={"id": ""}))


@router.post("/tools/calibrate-tcp")
def calibrate_tcp(body: TcpCalibrationIn) -> TcpCalibrationOut:
    """Calcula el offset del TCP; no guarda nada ni mueve el robot."""
    poses = body.poses + ([body.perpendicular] if body.perpendicular is not None else [])
    if any(len(p) != 6 or not all(math.isfinite(v) for v in p) for p in poses):
        raise HTTPException(422, "Cada pose son 6 números finitos: x, y, z, rx, ry, rz.")
    try:
        result = solve_tcp(body.poses, body.perpendicular)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return TcpCalibrationOut(
        tcp_offset=result.offset,
        reference=result.reference,
        residual_rms_mm=result.residual_rms_mm,
        residual_max_mm=result.residual_max_mm,
        residuals_mm=result.residuals_mm,
        spread_deg=result.spread_deg,
        warnings=result.warnings,
    )


@router.put("/tools/{recipe_id}")
def update_tool(recipe_id: str, body: ToolRecipe, s: Services = Depends(get_services)) -> ToolRecipe:
    _refuse_missing(s.recipes.get_tool(recipe_id))
    with s.ops_lock:
        saved = s.recipes.save_tool(body.model_copy(update={"id": recipe_id}))
        active = s.active_tool
        if active is not None and active.id == recipe_id and (
            active.tool_id != saved.tool_id or active.tcp_offset != saved.tcp_offset
        ):
            # El robot tiene el offset viejo: la herramienta deja de contar como activa hasta aplicarla otra vez.
            s.active_tool = None
    return saved


@router.delete("/tools/{recipe_id}")
def delete_tool(recipe_id: str, s: Services = Depends(get_services)) -> Ok:
    try:
        deleted = s.recipes.delete_tool(recipe_id)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    if not deleted:
        raise HTTPException(404, "Receta no encontrada.")
    return Ok()


@router.get("/materials")
def list_materials(s: Services = Depends(get_services)) -> list[MaterialRecipe]:
    return s.recipes.list_materials()


@router.post("/materials")
def create_material(body: MaterialRecipe, s: Services = Depends(get_services)) -> MaterialRecipe:
    try:
        return s.recipes.save_material(body.model_copy(update={"id": ""}))
    except ValueError as exc:
        raise _store_error(exc) from exc


@router.put("/materials/{recipe_id}")
def update_material(recipe_id: str, body: MaterialRecipe, s: Services = Depends(get_services)) -> MaterialRecipe:
    _refuse_missing(s.recipes.get_material(recipe_id))
    try:
        return s.recipes.save_material(body.model_copy(update={"id": recipe_id}))
    except ValueError as exc:
        raise _store_error(exc) from exc


@router.delete("/materials/{recipe_id}")
def delete_material(recipe_id: str, s: Services = Depends(get_services)) -> Ok:
    if not s.recipes.delete_material(recipe_id):
        raise HTTPException(404, "Receta no encontrada.")
    return Ok()
