import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Annotated

from pydantic import BaseModel, Field

from server.recipes.models import DigitalOutput

Vec3 = tuple[float, float, float]

MIN_SPAN_MM = 50.0
Angle = Annotated[float, Field(ge=-360, le=360, allow_inf_nan=False)]


class FrameRef(BaseModel):
    pose: list[float] | None = None
    wobj_id: int = 0


class Table(BaseModel):
    size_mm: tuple[float, float]
    frame: FrameRef = Field(default_factory=FrameRef)
    points: list[list[float]] | None = None
    tool_orientation: list[Angle] = Field(default=[180.0, 0.0, 0.0], min_length=3, max_length=3)
    laser_output: DigitalOutput | None = None  # salida que enciende el láser; se configura en /api/robot/laser-output


@dataclass(frozen=True)
class TableFrame:
    rotation: list[list[float]]
    pose: list[float]


def frame_from_points(p1: Sequence[float], p2: Sequence[float], p3: Sequence[float]) -> TableFrame:
    origin = _xyz(p1)
    direction = _sub(_xyz(p2), origin)
    if _norm(direction) < MIN_SPAN_MM:
        raise ValueError("P1 y P2 deben estar separados al menos 50 mm")
    x_axis = _unit(direction)
    cross = _cross(x_axis, _sub(_xyz(p3), origin))
    if _norm(cross) < MIN_SPAN_MM:
        raise ValueError("P3 debe estar a al menos 50 mm de la recta P1-P2")
    z_axis = _unit(cross)
    if z_axis[2] <= 0:
        raise ValueError("P3 está a la derecha de P1→P2: la mesa quedaría espejada")
    y_axis = _cross(z_axis, x_axis)
    rotation = [[x_axis[i], y_axis[i], z_axis[i]] for i in range(3)]
    rx, ry, rz = _rpy_deg(rotation)
    return TableFrame(rotation=rotation, pose=[*origin, rx, ry, rz])


def table_to_base(frame: TableFrame, x: float, y: float, z: float = 0.0) -> list[float]:
    local = (x, y, z)
    return [
        frame.pose[i] + sum(frame.rotation[i][k] * local[k] for k in range(3))
        for i in range(3)
    ]


def base_to_table(frame: TableFrame, x: float, y: float, z: float) -> list[float]:
    d = _sub((x, y, z), _xyz(frame.pose[:3]))
    return [sum(frame.rotation[j][i] * d[j] for j in range(3)) for i in range(3)]


def table_pose_to_base(frame: TableFrame, pose: Sequence[float]) -> list[float]:
    x, y, z = table_to_base(frame, pose[0], pose[1], pose[2])
    rot = _mat_mul(frame.rotation, _rot_deg(pose[3], pose[4], pose[5]))
    return [x, y, z, *_rpy_deg(rot)]


def _rot_deg(rx: float, ry: float, rz: float) -> list[list[float]]:
    # R = Rz(rz) * Ry(ry) * Rx(rx), con grados
    ax, ay, az = (math.radians(v) for v in (rx, ry, rz))
    cx, sx, cy, sy, cz, sz = math.cos(ax), math.sin(ax), math.cos(ay), math.sin(ay), math.cos(az), math.sin(az)
    rx_m = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]]
    ry_m = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]
    rz_m = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]]
    return _mat_mul(rz_m, _mat_mul(ry_m, rx_m))


def _mat_mul(a: list[list[float]], b: list[list[float]]) -> list[list[float]]:
    return [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]


def _rpy_deg(r: list[list[float]]) -> tuple[float, float, float]:
    ry = math.asin(max(-1.0, min(1.0, -r[2][0])))
    if abs(math.cos(ry)) > 1e-9:
        rx = math.atan2(r[2][1], r[2][2])
        rz = math.atan2(r[1][0], r[0][0])
    else:
        rx = math.atan2(-r[1][2], r[1][1])
        rz = 0.0
    return (math.degrees(rx), math.degrees(ry), math.degrees(rz))


def _xyz(p: Sequence[float]) -> Vec3:
    return (float(p[0]), float(p[1]), float(p[2]))


def _sub(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _cross(a: Vec3, b: Vec3) -> Vec3:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _norm(a: Vec3) -> float:
    return math.sqrt(a[0] ** 2 + a[1] ** 2 + a[2] ** 2)


def _unit(a: Vec3) -> Vec3:
    n = _norm(a)
    if n == 0:
        raise ValueError("vector de longitud cero")
    return (a[0] / n, a[1] / n, a[2] / n)
