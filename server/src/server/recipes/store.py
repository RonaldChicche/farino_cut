import json
import os
import tempfile
import threading
import uuid
from pathlib import Path

from server.recipes.models import MaterialRecipe, ToolRecipe

DEFAULT_PATH = Path(__file__).resolve().parents[3] / "data" / "recipes.json"


def _example_recipes() -> tuple[dict[str, ToolRecipe], dict[str, MaterialRecipe]]:
    # Valores de ejemplo, no medidos en el FR10.
    laser = ToolRecipe(
        id="laser-ejemplo",
        name="Láser de ejemplo",
        tool_id=1,
        do_port=0,
        do_kind="ctrl_box",
        on_delay_ms=50,
        off_delay_ms=50,
        tcp_offset=[0.0, 0.0, 150.0, 0.0, 0.0, 0.0],
    )
    steel = MaterialRecipe(
        id="acero-5mm-ejemplo",
        name="Acero 5 mm (ejemplo)",
        material="acero al carbono",
        thickness_mm=5.0,
        tool_recipe_id=laser.id,
        feed_mm_s=8.0,
        pierce_delay_ms=800,
        safe_z=30.0,
        pierce_z=8.0,
        cut_z=6.0,
        kerf_mm=0.2,
        corner_tolerance_mm=0.05,
        lead_in_mm=2.0,
    )
    aluminum = MaterialRecipe(
        id="aluminio-2mm-ejemplo",
        name="Aluminio 2 mm (ejemplo)",
        material="aluminio",
        thickness_mm=2.0,
        tool_recipe_id=laser.id,
        feed_mm_s=15.0,
        pierce_delay_ms=300,
        safe_z=30.0,
        pierce_z=5.0,
        cut_z=3.0,
        kerf_mm=0.15,
        corner_tolerance_mm=0.05,
        lead_in_mm=2.0,
    )
    return {laser.id: laser}, {steel.id: steel, aluminum.id: aluminum}


class RecipeStore:
    """Recetas de herramienta y material en un único archivo JSON."""

    def __init__(self, path: Path = DEFAULT_PATH) -> None:
        self._path = Path(path)
        self._lock = threading.Lock()
        if self._path.exists():
            self._tools, self._materials = self._load()
        else:
            self._tools, self._materials = _example_recipes()
            self._write(self._tools, self._materials)

    def list_tools(self) -> list[ToolRecipe]:
        return [t.model_copy() for t in self._tools.values()]

    def get_tool(self, recipe_id: str) -> ToolRecipe | None:
        tool = self._tools.get(recipe_id)
        return tool.model_copy() if tool else None

    def save_tool(self, recipe: ToolRecipe) -> ToolRecipe:
        with self._lock:
            recipe = recipe.model_copy(update={"id": recipe.id or uuid.uuid4().hex})
            tools = {**self._tools, recipe.id: recipe}
            self._write(tools, self._materials)
            self._tools = tools
            return recipe.model_copy()

    def delete_tool(self, recipe_id: str) -> bool:
        with self._lock:
            if recipe_id not in self._tools:
                return False
            if any(m.tool_recipe_id == recipe_id for m in self._materials.values()):
                raise ValueError("herramienta en uso por una receta de material")
            tools = {k: v for k, v in self._tools.items() if k != recipe_id}
            self._write(tools, self._materials)
            self._tools = tools
            return True

    def list_materials(self) -> list[MaterialRecipe]:
        return [m.model_copy() for m in self._materials.values()]

    def get_material(self, recipe_id: str) -> MaterialRecipe | None:
        material = self._materials.get(recipe_id)
        return material.model_copy() if material else None

    def save_material(self, recipe: MaterialRecipe) -> MaterialRecipe:
        with self._lock:
            if recipe.tool_recipe_id not in self._tools:
                raise ValueError("La herramienta indicada no existe.")
            recipe = recipe.model_copy(update={"id": recipe.id or uuid.uuid4().hex})
            materials = {**self._materials, recipe.id: recipe}
            self._write(self._tools, materials)
            self._materials = materials
            return recipe.model_copy()

    def delete_material(self, recipe_id: str) -> bool:
        with self._lock:
            if recipe_id not in self._materials:
                return False
            materials = {k: v for k, v in self._materials.items() if k != recipe_id}
            self._write(self._tools, materials)
            self._materials = materials
            return True

    def _load(self) -> tuple[dict[str, ToolRecipe], dict[str, MaterialRecipe]]:
        # No se sobrescribe el archivo dañado: se avisa y el operador lo revisa.
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            tools = {t["id"]: ToolRecipe.model_validate(t) for t in data["tools"]}
            materials = {m["id"]: MaterialRecipe.model_validate(m) for m in data["materials"]}
        except (ValueError, KeyError, TypeError) as exc:
            raise self._corrupt(exc) from exc
        for m in materials.values():
            if m.tool_recipe_id not in tools:
                raise self._corrupt(f"material {m.id} apunta a herramienta inexistente")
        return tools, materials

    def _corrupt(self, reason: object) -> RuntimeError:
        return RuntimeError(f"recipes.json dañado: {self._path}: {reason}")

    def _write(
        self,
        tools: dict[str, ToolRecipe],
        materials: dict[str, MaterialRecipe],
    ) -> None:
        data = {
            "tools": [t.model_dump() for t in tools.values()],
            "materials": [m.model_dump() for m in materials.values()],
        }
        self._path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self._path.parent, prefix=".recipes-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.flush()
                os.fsync(f.fileno())
            # mkstemp crea el archivo con 0600; el resto del proyecto lo espera legible.
            os.chmod(tmp, 0o644)
            os.replace(tmp, self._path)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise
        dir_fd = os.open(self._path.parent, os.O_RDONLY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
