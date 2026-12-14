from dataclasses import dataclass
from typing import Literal, Protocol

from server.cell.table import TableFrame

DoKind = Literal["ctrl_box", "tool"]

# Jog: una pulsación recorre como mucho un paso (mm o grados); soltar o el hombre muerto paran antes.
JOG_DEFAULT_STEP = 20.0
JOG_MAX_STEP_MM = 100.0
JOG_MAX_STEP_DEG = 45.0


class RobotError(Exception):
    def __init__(self, code: int, message: str = "") -> None:
        super().__init__(f"robot error {code}: {message}" if message else f"robot error {code}")
        self.code = code
        self.message = message


@dataclass(frozen=True)
class RobotState:
    connected: bool
    tcp: list[float]
    motion_done: bool
    estop: bool
    safety_code: int
    tool_on: bool
    timestamp: float  # time.monotonic() de la lectura
    queue_len: int  # órdenes de movimiento pendientes
    ctrl_do: int  # máscara de salidas de la caja (bit = puerto)
    tool_do: int  # máscara de salidas de herramienta (bit = puerto)
    packet_time: float | None  # epoch local del paquete, corregido al conectar; None si no es fiable
    frame_cnt: int  # contador monotónico de paquetes nuevos observados
    main_code: int  # código de fallo principal del controlador (0 = sin fallo)
    sub_code: int
    collision: bool  # detección de colisión activa
    enabled: bool  # robot habilitado (rbtEnableState)
    tool_id: int = 0  # herramienta activa en el controlador (pkg.tool)


def read_do(state: RobotState, port: int, kind: DoKind) -> int:
    mask = state.ctrl_do if kind == "ctrl_box" else state.tool_do
    return (mask >> port) & 1


class RobotPort(Protocol):
    def connect(self) -> None: ...
    def disconnect(self) -> None: ...
    def state(self) -> RobotState: ...
    def pose(self, frame: str = "table") -> list[float]: ...
    def move_l(self, pose: list[float], vel_mm_s: float, blend_r: float) -> None: ...
    def move_c(self, via: list[float], to: list[float], vel_mm_s: float, blend_r: float) -> None: ...
    def circle(self, via: list[float], to: list[float], vel_mm_s: float) -> None: ...
    def set_do(self, port: int, kind: DoKind, value: int) -> None: ...
    def set_speed(self, percent: float) -> None: ...
    def stop(self) -> None: ...
    def pause(self) -> None: ...
    def resume(self) -> None: ...
    # `restart`: pulsación nueva, se manda la orden aunque sea el mismo eje y sentido.
    def jog(self, axis: int, direction: int, speed: float, step: float = JOG_DEFAULT_STEP,
            restart: bool = False) -> None: ...
    def jog_stop(self) -> None: ...
    def set_tool(self, tool_id: int, offset: list[float]) -> None: ...
    def set_wobj(self, wobj_id: int, frame: TableFrame) -> None: ...
