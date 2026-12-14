import math
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Any, Literal

from server.cell.table import _mat_mul, _rot_deg, _rpy_deg, base_to_table, table_to_base
from server.robot.port import DoKind, RobotError, RobotState

Pose = list[float]


@dataclass
class _Order:
    kind: Literal["line", "arc", "circle"]
    via: Pose | None
    end: Pose
    vel: float


class FakeRobot:
    """Robot simulado. Avanza el tiempo al consultarlo, sin hilos ni esperas.

    El TCP se guarda en base, como en el robot real: las órdenes llegan en el marco de la mesa
    y state() y pose("table") lo devuelven en la mesa. La orientación no se convierte (el ejecutor solo usa xyz).
    La telemetría (state) es un paquete que se refresca cada vez que pasa lag_s;
    entre refrescos se devuelve el mismo paquete con el mismo frame_cnt.
    """

    def __init__(self, time_scale: float = 1.0, tool_output: tuple[int, DoKind] = (0, "ctrl_box"),
                 jog_mm_s: float = 50.0, jog_deg_s: float = 30.0) -> None:
        self.time_scale = time_scale
        self.tool_output = tool_output
        self.jog_mm_s = jog_mm_s  # velocidad de jog al 100 %
        self.jog_deg_s = jog_deg_s
        self.do_log: list[tuple[int, DoKind, int]] = []
        self.writes: list[tuple[int, int, Pose]] = []  # (valor, órdenes pendientes, tcp) en cada escritura
        self.moves_sent = 0
        self.max_in_flight = 0
        self.empty_at: list[int] = []  # moves_sent en cada vez que la cola llega a 0
        self.ctrl_do = 0
        self.tool_do = 0
        self.tool_id = 0
        self.tool_offset: Pose = [0.0] * 6
        self.table_frame = None
        # Inyectores
        self.lag_s = 0.0
        self.safety_code = 0
        self.main_code = 0
        self.sub_code = 0
        self.collision = False
        self.enabled = True
        self.has_packet_time = True
        self._frozen_outputs = False
        self._frozen_state = False
        self._fail_do: int | None = None
        self._frame = 0
        self._pkt: dict[str, Any] | None = None
        self._pkt_at = 0.0
        self._dropped = False
        self._reconnectable = False
        self._lock = threading.RLock()
        self._queue: deque[_Order] = deque()
        self._current: _Order | None = None
        self._origin: Pose = [0.0] * 6
        self._duration = 0.0
        self._elapsed = 0.0
        self._last = time.monotonic()
        self._tcp: Pose = [0.0] * 6
        self._jog: tuple[int, int, float] | None = None  # (eje, sentido, velocidad %)
        self._connected = False
        self._estop = False
        self._paused = False
        self._stalled = False

    # Fallos inyectables

    def drop_connection(self, reconnectable: bool = False) -> None:
        """Corta el enlace. connect() no lo restaura salvo con reconnectable=True."""
        with self._lock:
            self._advance()
            self._connected = False
            self._dropped = True
            self._reconnectable = reconnectable
            self._halt_motion()

    def trigger_estop(self) -> None:
        with self._lock:
            self._advance()
            self._estop = True
            self._halt_motion()

    def stall_motion(self) -> None:
        with self._lock:
            self._advance()
            self._stalled = True

    def freeze_outputs(self) -> None:
        """Las escrituras de salida se registran pero no cambian la lectura."""
        with self._lock:
            self._frozen_outputs = True

    def freeze_state(self) -> None:
        """La telemetría deja de refrescarse: siempre el mismo paquete."""
        with self._lock:
            self._frozen_state = True

    def thaw_state(self) -> None:
        with self._lock:
            self._frozen_state = False

    def fail_set_do(self, value: int | None) -> None:
        """Las escrituras con ese valor lanzan RobotError (None desactiva)."""
        with self._lock:
            self._fail_do = value

    # Puerto

    def connect(self) -> None:
        with self._lock:
            if self._dropped and not self._reconnectable:
                raise RobotError(-2, "enlace caído")
            self._advance()
            self._connected = True
            self._dropped = False

    def disconnect(self) -> None:
        self.drop_connection(reconnectable=True)

    def state(self) -> RobotState:
        with self._lock:
            self._advance()
            now = time.monotonic()
            if self._pkt is None or (not self._frozen_state and now - self._pkt_at >= self.lag_s):
                self._refresh(now)
            return RobotState(**self._pkt, frame_cnt=self._frame)

    def pose(self, frame: str = "table") -> list[float]:
        with self._lock:
            self._require_connected()
            self._advance()
            if frame == "base":
                return list(self._tcp)
            if frame == "table":
                return self._table_tcp()
            if frame == "flange":
                return _flange_from_tcp(self._tcp, self.tool_offset)
        raise ValueError(f"marco desconocido: {frame!r} (usa base, table o flange)")

    def move_l(self, pose: list[float], vel_mm_s: float, blend_r: float) -> None:
        self._enqueue(_Order("line", None, self._base(pose), vel_mm_s))

    def move_c(self, via: list[float], to: list[float], vel_mm_s: float, blend_r: float) -> None:
        self._enqueue(_Order("arc", self._base(via), self._base(to), vel_mm_s))

    def circle(self, via: list[float], to: list[float], vel_mm_s: float) -> None:
        self._enqueue(_Order("circle", self._base(via), self._base(to), vel_mm_s))

    def set_do(self, port: int, kind: DoKind, value: int) -> None:
        with self._lock:
            self._require_connected()
            self._advance()
            if value == self._fail_do:
                raise RobotError(-1, "escritura rechazada")
            self.do_log.append((port, kind, value))
            self.writes.append((value, self._pending(), self._table_tcp()))
            if self._frozen_outputs:
                return
            bit = 1 << port
            if kind == "ctrl_box":
                self.ctrl_do = (self.ctrl_do | bit) if value else (self.ctrl_do & ~bit)
            else:
                self.tool_do = (self.tool_do | bit) if value else (self.tool_do & ~bit)

    def set_speed(self, percent: float) -> None:
        with self._lock:
            self._require_connected()

    def stop(self) -> None:
        with self._lock:
            self._require_connected()
            self._advance()
            self._halt_motion()
            self._paused = False
            self._stalled = False

    def pause(self) -> None:
        with self._lock:
            self._require_connected()
            self._advance()
            self._paused = True

    def resume(self) -> None:
        with self._lock:
            self._require_connected()
            self._advance()
            self._paused = False

    def jog(self, axis: int, direction: int, speed: float, step: float = 20.0, restart: bool = False) -> None:
        with self._lock:
            self._require_connected()
            self._advance()
            if self._estop:
                raise RobotError(99, "estop activo")
            if self._jog is not None and self._jog[:2] != (axis, direction):
                self.jog_stop()
            self._jog = (axis, direction, speed)

    def jog_stop(self) -> None:
        with self._lock:
            self._advance()
            self._jog = None

    def set_tool(self, tool_id: int, offset: list[float]) -> None:
        with self._lock:
            self._require_connected()
            self.tool_id = tool_id
            self.tool_offset = list(offset)

    def set_wobj(self, wobj_id: int, frame) -> None:
        with self._lock:
            self._require_connected()
            self.table_frame = frame

    # Internos

    def _base(self, pose: Pose) -> Pose:
        """Posición de la mesa a base (la orientación se copia tal cual)."""
        if self.table_frame is None:
            return list(pose)
        x, y, z = table_to_base(self.table_frame, pose[0], pose[1], pose[2])
        return [x, y, z, *pose[3:6]]

    def _table_tcp(self) -> Pose:
        if self.table_frame is None:
            return list(self._tcp)
        x, y, z = base_to_table(self.table_frame, *self._tcp[:3])
        return [x, y, z, *self._tcp[3:6]]

    def _refresh(self, now: float) -> None:
        self._frame += 1
        pending = self._pending()
        self._pkt = dict(
            connected=self._connected,
            tcp=self._table_tcp(),
            motion_done=pending == 0,
            estop=self._estop,
            safety_code=self.safety_code,
            tool_on=bool(self._bit(*self.tool_output)),
            timestamp=now,
            queue_len=pending,
            ctrl_do=self.ctrl_do,
            tool_do=self.tool_do,
            packet_time=time.time() if self.has_packet_time else None,
            main_code=self.main_code,
            sub_code=self.sub_code,
            collision=self.collision,
            enabled=self.enabled,
            tool_id=self.tool_id,
        )
        self._pkt_at = now

    def _bit(self, port: int, kind: DoKind) -> int:
        mask = self.ctrl_do if kind == "ctrl_box" else self.tool_do
        return (mask >> port) & 1

    def _pending(self) -> int:
        return len(self._queue) + (self._current is not None)

    def _require_connected(self) -> None:
        if not self._connected:
            raise RobotError(-2, "sin conexión")

    def _enqueue(self, order: _Order) -> None:
        with self._lock:
            self._require_connected()
            if self._estop:
                raise RobotError(99, "estop activo")
            self._advance()
            self._queue.append(order)
            self._advance()
            self.moves_sent += 1
            self.max_in_flight = max(self.max_in_flight, self._pending())

    def _halt_motion(self) -> None:
        self._queue.clear()
        self._current = None
        self._elapsed = 0.0
        self._jog = None

    def _moving(self) -> bool:
        return self._connected and not self._paused and not self._stalled and not self._estop

    def _begin(self) -> None:
        self._current = self._queue.popleft()
        self._origin = list(self._tcp)
        self._duration = self._length(self._current) / max(self._current.vel, 1e-9)

    def _length(self, order: _Order) -> float:
        if order.kind == "line":
            return math.dist(self._origin[:3], order.end[:3])
        seg = math.dist(self._origin[:3], order.via[:3]) + math.dist(order.via[:3], order.end[:3])
        return 2 * seg if order.kind == "circle" else seg

    def _step_jog(self, dt: float) -> None:
        axis, direction, speed = self._jog
        rate = self.jog_mm_s if axis < 3 else self.jog_deg_s
        self._tcp[axis] += direction * max(0.0, min(speed, 100.0)) / 100.0 * rate * dt

    def _advance(self) -> None:
        """Avanza la simulación desde la última llamada; solo cuenta el tiempo en movimiento."""
        now = time.monotonic()
        dt = (now - self._last) * self.time_scale
        self._last = now
        if not self._moving():
            return
        if self._jog is not None and self._current is None and not self._queue:
            self._step_jog(dt)
            return
        if self._current is None:
            self._elapsed = 0.0
            if self._queue:
                self._begin()
            return
        self._elapsed += dt
        while self._current is not None and self._elapsed >= self._duration:
            self._elapsed -= self._duration
            self._tcp = list(self._current.end)
            self._current = None
            if self._queue:
                self._begin()
            else:
                self.empty_at.append(self.moves_sent)
        if self._current is not None:
            f = self._elapsed / self._duration if self._duration > 0 else 1.0
            self._tcp = [o + (e - o) * f for o, e in zip(self._origin, self._current.end)]


def _flange_from_tcp(tcp: list[float], offset: list[float]) -> list[float]:
    """Brida en la base: TCP compuesto con la inversa del offset de la herramienta."""
    rt = _rot_deg(*offset[3:6])
    rf = _mat_mul(_rot_deg(*tcp[3:6]), [[rt[j][i] for j in range(3)] for i in range(3)])
    p = [tcp[i] - sum(rf[i][k] * offset[k] for k in range(3)) for i in range(3)]
    return [*p, *_rpy_deg(rf)]
