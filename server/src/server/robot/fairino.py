"""Adaptador del SDK FAIRINO. Borrador: no está probado en el robot real.

Las poses llegan en el marco de la mesa: se convierten a la base con el marco de set_wobj y se envían con user=0.
Una sola conexión RPC, serializada con un candado (el ServerProxy no es seguro entre hilos).
Si el SDK se queda atrapado en su bucle de reintentos, el stop puede no llegar: la protección real es el vigilante de hardware.
"""

import logging
import os
import sys
import threading
import time
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from server.cell.table import TableFrame, base_to_table, table_pose_to_base
from server.robot.port import DoKind, RobotError, RobotState

log = logging.getLogger(__name__)

CALL_TIMEOUT_S = 5.0
SAFE_TIMEOUT_S = 0.5  # canal de parada: espera corta aunque el SDK esté ocupado
CONNECT_TIMEOUT_S = 10.0  # la construcción del RPC del SDK tarda ~1 s
PAUSE_CONFIRM_S = 1.0
RESUME_CONFIRM_S = 1.0
TOOL_CONFIRM_S = 1.0
ACC_MM_S2 = 200.0  # no medido en el FR10
OVL_PERCENT = 100.0
JOG_MAX_DIS = 5.0  # mm o grados por orden de jog (la API renueva la orden cada ~100 ms)
JOG_REF_BASE = 2  # StartJOG: 0 articulaciones, 2 base; nb 1..6 = x, y, z, rx, ry, rz
JOG_ACC_PERCENT = 100.0
ROBOT_STATE_STOPPED = 1
ROBOT_STATE_RUNNING = 2
ROBOT_STATE_PAUSED = 3
ERR_TIMEOUT = -4
ERR_NOT_CONNECTED = -2
ERR_LINK_FAILED = -8
ERR_PAUSE = -1
ERR_RESUME = -1
ERR_NO_FRAME = -3
ERR_FRAMES = -5
ERR_ABANDONED = -6


@dataclass
class _Call:
    """Una llamada al SDK en cola: `gen` es la generación de paradas vista al enviarla."""
    safe: bool
    gen: int
    abandoned: threading.Event = field(default_factory=threading.Event)


class FairinoRobot:
    def __init__(self, ip: str = "192.168.58.2") -> None:
        self._ip = ip
        self._rpc: Any = None
        self._sdk_lock = threading.Lock()
        self._pool = ThreadPoolExecutor(max_workers=2)
        self._safe_pool = ThreadPoolExecutor(max_workers=1)
        self._connect_pool = ThreadPoolExecutor(max_workers=1)
        self._gen_lock = threading.Lock()
        self._gen = 0  # sube con cada llamada de parada: las órdenes no seguras anteriores ya no se ejecutan
        self._failed = False
        self._state_lock = threading.Lock()
        self._seq = 0
        self._last_raw: int | None = None
        self._clock_offset: float | None = None  # hora local - hora del robot, medida al conectar
        self._tool_id = 0
        self._frame: TableFrame | None = None
        self._tool_outs: frozenset[tuple[int, DoKind]] = frozenset()  # salidas escritas: tool_on si alguna está en 1
        self._jog_key: tuple[int, int] | None = None  # (eje, sentido) del jog activo
        self._moving_at_pause = True  # sin pausa previa se exige RUNNING al reanudar

    def connect(self) -> None:
        if self._rpc is not None and not self._link_down():
            return
        self._teardown()
        sdk_path = os.environ.get("FARINO_SDK_PATH")
        if sdk_path and sdk_path not in sys.path:
            sys.path.insert(0, sdk_path)
        try:
            from Robot import RPC
        except ImportError as e:
            log.warning("SDK del robot no disponible en FARINO_SDK_PATH: %s", e)
            raise RobotError(ERR_NOT_CONNECTED, "No se pudo conectar al robot: falta el SDK del controlador (revise FARINO_SDK_PATH).") from e
        RPC.is_conect = True
        future = self._connect_pool.submit(RPC, self._ip)
        try:
            self._rpc = future.result(timeout=CONNECT_TIMEOUT_S)
        except FutureTimeout as e:
            # El objeto puede terminar de construirse después: se cierra para no dejar hilos huérfanos.
            self._failed = True
            future.add_done_callback(_close_late_rpc)
            raise RobotError(ERR_TIMEOUT, "timeout al crear el RPC del SDK") from e
        self._failed = False
        epoch = self._epoch(self._rpc.robot_state_pkg)
        self._clock_offset = None if epoch is None else time.time() - epoch

    def disconnect(self) -> None:
        self._teardown()

    def state(self) -> RobotState:
        rpc = self._rpc
        pkg = getattr(rpc, "robot_state_pkg", None) if rpc is not None else None
        if pkg is None or isinstance(pkg, type):  # antes del primer paquete (o durante CloseRPC)
            return self._empty_state()
        with self._state_lock:
            raw = int(pkg.frame_cnt)
            if raw != self._last_raw:
                self._last_raw = raw
                self._seq += 1
            seq = self._seq
        ctrl = (int(pkg.cl_dgt_output_h) << 8) | int(pkg.cl_dgt_output_l)
        tool = int(pkg.tl_dgt_output_l)
        tool_on = any(((ctrl if kind == "ctrl_box" else tool) >> port) & 1 for port, kind in self._tool_outs)
        unsafe = pkg.safety_stop0_state == 1 or pkg.safety_stop1_state == 1
        return RobotState(
            connected=not self._link_down(),
            tcp=self._to_table_tcp(list(pkg.tl_cur_pos)),
            motion_done=bool(pkg.motion_done),
            estop=bool(pkg.EmergencyStop),
            safety_code=99 if unsafe else 0,
            tool_on=tool_on,
            timestamp=time.monotonic(),
            queue_len=int(pkg.mc_queue_len),
            ctrl_do=ctrl,
            tool_do=tool,
            packet_time=self._packet_time(pkg),
            frame_cnt=seq,
            main_code=int(pkg.main_code),
            sub_code=int(pkg.sub_code),
            collision=int(pkg.collisionState) == 1,
            enabled=int(pkg.rbtEnableState) == 1,
            tool_id=int(pkg.tool),
        )

    def pose(self, frame: str = "table") -> list[float]:
        """TCP en el marco pedido: «base» sin convertir (calibración) o «table» con el marco guardado."""
        if self._link_down():
            raise RobotError(ERR_NOT_CONNECTED, "sin conexión")
        if frame not in ("base", "table"):
            raise ValueError(f"marco desconocido: {frame!r} (usa base o table)")
        pkg = self._pkg()
        if pkg is None:
            raise RobotError(ERR_NOT_CONNECTED, "sin paquete de estado")
        base_tcp = list(pkg.tl_cur_pos)
        return base_tcp if frame == "base" else self._to_table_tcp(base_tcp)

    def move_l(self, pose: list[float], vel_mm_s: float, blend_r: float) -> None:
        self._motion("MoveL", self._to_base(pose), self._tool_id, 0,
                     vel=vel_mm_s, acc=ACC_MM_S2, ovl=OVL_PERCENT, blendR=self._blend(blend_r), velAccParamMode=1)

    def move_c(self, via: list[float], to: list[float], vel_mm_s: float, blend_r: float) -> None:
        self._motion("MoveC", self._to_base(via), self._tool_id, 0, self._to_base(to), self._tool_id, 0,
                     vel_p=vel_mm_s, acc_p=ACC_MM_S2, vel_t=vel_mm_s, acc_t=ACC_MM_S2,
                     ovl=OVL_PERCENT, blendR=self._blend(blend_r), velAccParamMode=1)

    def circle(self, via: list[float], to: list[float], vel_mm_s: float) -> None:
        # blendR=0: con -1 el SDK bloquea hasta llegar.
        self._motion("Circle", self._to_base(via), self._tool_id, 0, self._to_base(to), self._tool_id, 0,
                     vel_p=vel_mm_s, acc_p=ACC_MM_S2, vel_t=vel_mm_s, acc_t=ACC_MM_S2,
                     ovl=OVL_PERCENT, blendR=0.0, velAccParamMode=1)

    def set_do(self, port: int, kind: DoKind, value: int) -> None:
        name = "SetToolDO" if kind == "tool" else "SetDO"
        # Sin bloqueo en ambos valores: la lectura posterior confirma el cambio.
        self._cmd(name, port, value, 0, 1, _safe=value == 0)
        self._tool_outs = self._tool_outs | {(port, kind)}  # reasignación: state() lee sin candado

    def set_speed(self, percent: float) -> None:
        self._cmd("SetSpeed", int(percent))

    def stop(self) -> None:
        self._cmd("StopMotion", _safe=True)

    def pause(self) -> None:
        self._moving_at_pause = self._is_moving(self._pkg())
        self._cmd("PauseMotion")
        end = time.monotonic() + PAUSE_CONFIRM_S
        while time.monotonic() < end:
            st = self._robot_state()
            if st in (ROBOT_STATE_PAUSED, ROBOT_STATE_STOPPED):  # brazo quieto: pausa cumplida
                return
            time.sleep(0.02)
        raise RobotError(ERR_PAUSE, "pausa no confirmada por el estado del robot")

    def resume(self) -> None:
        before = self._raw_frame()
        self._cmd("ResumeMotion")  # un retorno None no basta: se verifica con un paquete posterior
        end = time.monotonic() + RESUME_CONFIRM_S
        while time.monotonic() < end:
            pkg = self._pkg()
            if pkg is not None and int(pkg.frame_cnt) != before and self._resumed(pkg):
                return
            time.sleep(0.02)
        raise RobotError(ERR_RESUME, "reanudación no confirmada por el estado del robot")

    def jog(self, axis: int, direction: int, speed: float) -> None:
        # Base (ref=2); axis 0..5 = x, y, z, rx, ry, rz; dir 0 negativo, 1 positivo; vel en porcentaje.
        key = (axis, 1 if direction >= 0 else -1)
        if self._jog_key is not None and self._jog_key != key:
            self.jog_stop()  # un StartJOG nuevo sin parar el anterior puede comportarse mal en el robot real
        self._jog_key = key
        self._cmd("StartJOG", JOG_REF_BASE, axis + 1, 0 if direction < 0 else 1, JOG_MAX_DIS,
                  vel=speed, acc=JOG_ACC_PERCENT)

    def jog_stop(self) -> None:
        self._cmd("ImmStopJOG", _safe=True)
        self._jog_key = None

    def set_tool(self, tool_id: int, offset: list[float]) -> None:
        self._tool_id = tool_id  # antes del comando: un movimiento entre medias falla por marco (cerrado)
        self._cmd("SetToolCoord", tool_id, list(offset), 0, 0, tool_id, 0)
        self._wait_tool(tool_id)

    def _wait_tool(self, tool_id: int) -> None:
        end = time.monotonic() + TOOL_CONFIRM_S
        while time.monotonic() < end:
            pkg = self._pkg()
            if pkg is not None and int(pkg.tool) == tool_id:
                return
            time.sleep(0.02)
        raise RobotError(ERR_FRAMES, f"herramienta {tool_id} no confirmada por el estado del robot")

    def set_wobj(self, wobj_id: int, frame: TableFrame) -> None:
        # El marco se guarda aquí: las poses se convierten a la base en cada movimiento.
        self._frame = frame

    # Internos

    def _link_down(self) -> bool:
        rpc = self._rpc
        if rpc is None or self._failed:
            return True
        return not getattr(rpc, "is_conect", True) or getattr(rpc, "reconnect_flag", False)

    def _teardown(self) -> None:
        if self._rpc is None:
            return
        if self._sdk_lock.locked():
            # CloseRPC quedaría delante de las órdenes de parada encoladas: con el SDK ocupado no se cierra.
            raise RobotError(ERR_NOT_CONNECTED, "SDK ocupado: no se cierra ni reconecta el RPC")
        try:
            self._call(self._rpc.CloseRPC, safe=True)
        except RobotError as e:
            raise RobotError(ERR_NOT_CONNECTED, "RPC anterior sigue activo: no se crea otro") from e
        self._rpc = None
        self._failed = False

    def _robot_state(self) -> int:
        pkg = self._rpc.robot_state_pkg
        return -1 if isinstance(pkg, type) else int(pkg.robot_state)

    def _raw_frame(self) -> int:
        pkg = self._pkg()
        return -1 if pkg is None else int(pkg.frame_cnt)

    def _pkg(self) -> Any:
        """Último paquete de estado del SDK, o None si aún no hay ninguno."""
        pkg = getattr(self._rpc, "robot_state_pkg", None)
        return None if pkg is None or isinstance(pkg, type) else pkg

    @staticmethod
    def _is_moving(pkg: Any) -> bool:
        """Movimiento en curso o cola pendiente. Sin paquete se asume que sí."""
        if pkg is None:
            return True
        return int(pkg.robot_state) == ROBOT_STATE_RUNNING or int(pkg.motion_done) == 0 or int(pkg.mc_queue_len) > 0

    def _resumed(self, pkg: Any) -> bool:
        """Reanudado: si había movimiento, RUNNING; si el brazo estaba quieto, cualquier estado que no sea pausa."""
        st = int(pkg.robot_state)
        return st == ROBOT_STATE_RUNNING if self._moving_at_pause else st != ROBOT_STATE_PAUSED

    def _empty_state(self) -> RobotState:
        with self._state_lock:
            seq = self._seq
        return RobotState(
            connected=False, tcp=[0.0] * 6, motion_done=False, estop=False, safety_code=0, tool_on=False,
            timestamp=time.monotonic(), queue_len=0, ctrl_do=0, tool_do=0, packet_time=None, frame_cnt=seq,
            main_code=0, sub_code=0, collision=False, enabled=False,
        )

    def _to_base(self, pose: list[float]) -> list[float]:
        if self._frame is None:
            raise RobotError(ERR_NO_FRAME, "marco de mesa no definido: llamar a set_wobj")
        return table_pose_to_base(self._frame, list(pose[:6]))

    def _to_table_tcp(self, base_tcp: list[float]) -> list[float]:
        # La posición se devuelve en el marco de la mesa; la orientación queda en base (el ejecutor usa solo xyz).
        if self._frame is None:
            return base_tcp
        return [*base_to_table(self._frame, base_tcp[0], base_tcp[1], base_tcp[2]), *base_tcp[3:6]]

    def _check_frames(self) -> None:
        pkg = self._rpc.robot_state_pkg
        if isinstance(pkg, type):
            raise RobotError(ERR_FRAMES, "paquete de estado no disponible")
        if int(pkg.user) != 0 or int(pkg.tool) != self._tool_id:
            raise RobotError(ERR_FRAMES, f"marco inesperado: user={pkg.user} tool={pkg.tool}")

    def _motion(self, name: str, *args: Any, **kwargs: Any) -> None:
        self._check_frames()
        self._cmd(name, *args, **kwargs)

    @staticmethod
    def _epoch(pkg: Any) -> float | None:
        """Hora del paquete como epoch sin corregir. None si el paquete no es válido."""
        if isinstance(pkg, type):
            return None
        try:
            return datetime(pkg.year, pkg.mouth, pkg.day, pkg.hour, pkg.minute, pkg.second,
                            pkg.millisecond * 1000).timestamp()
        except ValueError:
            return None

    def _packet_time(self, pkg: Any) -> float | None:
        epoch = self._epoch(pkg)
        if epoch is None or self._clock_offset is None:
            return None
        return epoch + self._clock_offset

    @staticmethod
    def _blend(blend_r: float) -> float:
        # Nunca -1: el SDK bloquea hasta llegar.
        return max(0.0, float(blend_r))

    def _call(self, fn: Callable[..., Any], *args: Any, safe: bool = False, **kwargs: Any) -> Any:
        """Ejecuta una llamada del SDK bajo el candado y con timeout. Sin reintentos.

        Las órdenes no seguras (movimientos, encender) expiradas o anteriores a una parada no se ejecutan
        al liberarse el candado. Las seguras (parada, apagado) siempre se ejecutan.
        """
        name = getattr(fn, "__name__", "llamada")
        with self._gen_lock:
            if safe:
                self._gen += 1
            call = _Call(safe=safe, gen=self._gen)

        def locked() -> Any:
            with self._sdk_lock:
                if not call.safe and (call.abandoned.is_set() or call.gen != self._gen):
                    raise RobotError(ERR_ABANDONED, f"{name} descartada: expirada o anterior a una parada")
                return fn(*args, **kwargs)

        pool = self._safe_pool if safe else self._pool
        timeout = SAFE_TIMEOUT_S if safe else CALL_TIMEOUT_S
        try:
            return pool.submit(locked).result(timeout=timeout)
        except FutureTimeout as e:
            # El SDK no se puede cancelar: la tarea queda abandonada y el enlace, fallido.
            call.abandoned.set()
            self._failed = True
            raise RobotError(ERR_TIMEOUT, f"timeout en {name}") from e

    def _cmd(self, name: str, *args: Any, _safe: bool = False, **kwargs: Any) -> Any:
        rpc = self._rpc
        if rpc is None:
            raise RobotError(ERR_NOT_CONNECTED, "sin conexión")
        if self._failed and not _safe:
            raise RobotError(ERR_LINK_FAILED, "enlace fallido tras timeout: reconectar antes de mover")
        ret = self._call(getattr(rpc, name), *args, safe=_safe, **kwargs)
        code, value = ret if isinstance(ret, tuple) else (ret, None)
        if code not in (None, 0):
            raise RobotError(int(code), name)
        return value


def _close_late_rpc(future: Future) -> None:
    """Cierra un RPC que terminó de construirse después de expirar el connect."""
    if future.cancelled() or future.exception() is not None:
        return

    def close() -> None:
        try:
            future.result().CloseRPC()
        except Exception:
            pass

    threading.Thread(target=close, daemon=True).start()
