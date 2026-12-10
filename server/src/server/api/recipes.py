from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from server.api.state import Services, get_services
from server.recipes.models import MaterialRecipe, ToolRecipe

router = APIRouter(prefix="/api/recipes")


class Ok(BaseModel):
    ok: bool = True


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


@router.put("/tools/{recipe_id}")
def update_tool(recipe_id: str, body: ToolRecipe, s: Services = Depends(get_services)) -> ToolRecipe:
    _refuse_missing(s.recipes.get_tool(recipe_id))
    return s.recipes.save_tool(body.model_copy(update={"id": recipe_id}))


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
