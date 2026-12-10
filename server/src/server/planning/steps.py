from typing import Annotated, Literal

from pydantic import BaseModel, Field

Point = list[float]


class _Base(BaseModel):
    i: int
    contour: int


class Travel(_Base):
    op: Literal["travel"] = "travel"
    to: Point


class Plunge(_Base):
    op: Literal["plunge"] = "plunge"
    z: float


class Lift(_Base):
    op: Literal["lift"] = "lift"
    z: float


class ToolOn(_Base):
    op: Literal["tool_on"] = "tool_on"


class ToolOff(_Base):
    op: Literal["tool_off"] = "tool_off"


class Wait(_Base):
    op: Literal["wait"] = "wait"
    ms: int


class Line(_Base):
    op: Literal["line"] = "line"
    to: Point
    blend: float = 0.0


class Arc(_Base):
    op: Literal["arc"] = "arc"
    via: Point
    to: Point
    blend: float = 0.0


class Circle(_Base):
    op: Literal["circle"] = "circle"
    via: Point
    to: Point


Step = Annotated[
    Travel | Plunge | Lift | ToolOn | ToolOff | Wait | Line | Arc | Circle,
    Field(discriminator="op"),
]

MOTION_OPS = {"travel", "plunge", "lift", "line", "arc", "circle"}
