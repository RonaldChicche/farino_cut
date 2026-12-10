import json

import pytest

from pydantic import ValidationError

from server.recipes import store as store_module
from server.recipes.models import ToolRecipe
from server.recipes.store import RecipeStore


def test_do_port_range_depends_on_do_kind():
    base = {"name": "x", "tool_id": 1, "on_delay_ms": 0, "off_delay_ms": 0, "tcp_offset": [0.0] * 6}
    ToolRecipe(**base, do_port=15, do_kind="ctrl_box")
    with pytest.raises(ValidationError):
        ToolRecipe(**base, do_port=2, do_kind="tool")


def test_store_seeds_saves_reloads_and_writes_atomically(tmp_path, monkeypatch):
    path = tmp_path / "sub" / "recipes.json"
    store = RecipeStore(path)
    assert len(store.list_tools()) == 1 and len(store.list_materials()) == 2

    store.list_tools()[0].name = "mutada"
    assert store.list_tools()[0].name != "mutada"

    tool = store.save_tool(store.list_tools()[0].model_copy(update={"id": "", "name": "nueva"}))
    assert tool.id
    assert RecipeStore(path).get_tool(tool.id) == tool

    def failing_replace(src, dst):
        raise OSError("disco lleno")

    monkeypatch.setattr(store_module.os, "replace", failing_replace)
    with pytest.raises(OSError):
        store.save_tool(tool.model_copy(update={"id": "", "name": "otra"}))

    assert len(json.loads(path.read_text(encoding="utf-8"))["tools"]) == 2
    assert list(path.parent.glob(".recipes-*.tmp")) == []


def test_damaged_or_dangling_recipes_file_raises_without_overwriting(tmp_path):
    path = tmp_path / "recipes.json"
    path.write_text("{no es json", encoding="utf-8")
    with pytest.raises(RuntimeError, match="recipes.json dañado"):
        RecipeStore(path)
    assert path.read_text(encoding="utf-8") == "{no es json"

    path = tmp_path / "ok.json"
    RecipeStore(path)
    data = json.loads(path.read_text(encoding="utf-8"))
    data["tools"] = []
    path.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(RuntimeError, match="herramienta inexistente"):
        RecipeStore(path)
