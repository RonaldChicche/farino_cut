from typing import Literal

from pydantic import BaseModel, Field, model_validator

DoKind = Literal["ctrl_box", "tool"]


def check_port(do_kind: str, do_port: int) -> None:
    limit = 1 if do_kind == "tool" else 15
    if not 0 <= do_port <= limit:
        target = "herramienta" if do_kind == "tool" else "caja de control"
        raise ValueError(f"El puerto de salida de la {target} debe estar entre 0 y {limit}.")


class DigitalOutput(BaseModel):
    """Salida digital de la caja o de herramienta (mismo formato que las recetas)."""

    do_port: int = Field(ge=0)
    do_kind: DoKind

    @model_validator(mode="after")
    def port_in_range(self) -> "DigitalOutput":
        check_port(self.do_kind, self.do_port)
        return self


class ToolRecipe(BaseModel):
    id: str = ""
    name: str
    tool_id: int = Field(ge=0)
    do_port: int = Field(ge=0)
    do_kind: DoKind
    on_delay_ms: int = Field(ge=0)
    off_delay_ms: int = Field(ge=0)
    tcp_offset: list[float] = Field(min_length=6, max_length=6)

    @model_validator(mode="after")
    def port_in_range(self) -> "ToolRecipe":
        check_port(self.do_kind, self.do_port)
        return self


class MaterialRecipe(BaseModel):
    id: str = ""
    name: str
    material: str
    thickness_mm: float = Field(gt=0)
    tool_recipe_id: str
    feed_mm_s: float = Field(gt=0)
    pierce_delay_ms: int = Field(ge=0)
    safe_z: float = Field(ge=0)
    pierce_z: float = Field(ge=0)
    cut_z: float = Field(ge=0)
    kerf_mm: float = Field(ge=0)
    corner_tolerance_mm: float = Field(ge=0)
    lead_in_mm: float = Field(ge=0)

    @model_validator(mode="after")
    def heights_are_ordered(self) -> "MaterialRecipe":
        if not self.safe_z >= self.pierce_z >= self.cut_z:
            raise ValueError("Las alturas deben cumplir: altura segura ≥ altura de perforación ≥ altura de corte.")
        return self
