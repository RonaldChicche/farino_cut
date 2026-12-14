"""Hombre muerto del jog: sin renovación a tiempo, el servidor para el brazo.

Una pulsación es una serie de renovaciones separadas menos de JOG_TIMEOUT_S. Una parada (halt o jog/stop)
sube la época y rechaza las renovaciones de la pulsación en curso.

Una pulsación nueva arranca con `start` (la web lo manda en la primera petición). Una petición con
`epoch` y sin `start` nunca reanuda un jog caducado o interrumpido. Las peticiones sin `start` ni
`epoch` son de clientes antiguos y se tratan como pulsaciones nuevas tras un silencio.
"""

import logging
import threading
import time
from collections.abc import Callable

from server.robot.port import JOG_DEFAULT_STEP, RobotPort

JOG_TIMEOUT_S = 0.3
CANCELLED = "jog_cancelled"
EXPIRED = "jog_expired"

log = logging.getLogger(__name__)


class JogDeadman:
    def __init__(self, robot: RobotPort, timeout_s: float = JOG_TIMEOUT_S,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._robot = robot
        self._timeout = timeout_s
        self._clock = clock
        self._lock = threading.Lock()
        self._timer: threading.Timer | None = None
        self._generation = 0  # un temporizador vencido tarde no para un jog renovado
        self._epoch = 0  # sube con cada parada: las renovaciones de antes no reanudan el jog
        self._halted = False  # la pulsación en curso fue interrumpida por una parada
        self._press_at: float | None = None  # última renovación aceptada: marca la ventana de renovación

    @property
    def epoch(self) -> int:
        with self._lock:
            return self._epoch

    def active(self) -> bool:
        """True mientras hay un jog en marcha (su temporizador no ha vencido)."""
        with self._lock:
            return self._timer is not None

    def renew(self, axis: int, direction: int, speed: float, epoch: int | None = None,
              start: bool = False, step: float = JOG_DEFAULT_STEP) -> str | None:
        """Mueve el jog. None si se acepta; si no, el código del rechazo.

        «jog_cancelled»: la pulsación fue interrumpida por una parada (Stop o jog/stop).
        «jog_expired»: la pulsación caducó por silencio, sin parada. En ambos casos solo `start` reabre el jog.
        """
        with self._lock:
            now = self._clock()
            renewal = self._press_at is not None and now - self._press_at <= self._timeout
            if start:
                self._halted = False
            elif self._halted and (renewal or epoch is not None):
                return CANCELLED  # parada vigente: ni la renovación en vuelo ni una época vieja la reanudan
            elif renewal:
                if epoch is not None and epoch != self._epoch:
                    return CANCELLED
            elif epoch is not None:
                return EXPIRED  # caducó por silencio: para reanudar hace falta start
            else:
                self._halted = False  # cliente sin start ni época: pulsación nueva, como antes
            self._press_at = now
            self._cancel()
            gen = self._generation
            # El temporizador va primero: si el robot falla al mover, el jog también se para.
            self._timer = threading.Timer(self._timeout, self._expire, args=(gen,))
            self._timer.daemon = True
            self._timer.start()
        # Fuera del candado: un robot colgado no retrasa cancel ni la parada de celda.
        self._robot.jog(axis, direction, speed, step=step, restart=start)
        with self._lock:
            stopped_meanwhile = gen != self._generation
        if stopped_meanwhile:
            # Una parada llegó mientras el jog se enviaba: el brazo no debe seguir.
            self._stop_robot()
        return None

    def end_press(self) -> None:
        """POST /robot/jog/stop de cualquier dispositivo: termina la pulsación. Solo `start` reabre el jog."""
        self.halt()

    def halt(self) -> None:
        """Parada: sube la época, marca la pulsación interrumpida y cancela el temporizador."""
        with self._lock:
            self._epoch += 1
            self._halted = True
            self._cancel()

    def cancel(self) -> None:
        with self._lock:
            self._cancel()

    def close(self) -> None:
        self.cancel()

    def _cancel(self) -> None:
        self._generation += 1
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None

    def _expire(self, generation: int) -> None:
        with self._lock:
            if generation != self._generation:
                return
            self._timer = None
        self._stop_robot()

    def _stop_robot(self) -> None:
        try:
            self._robot.jog_stop()
        except Exception:
            log.exception("No se pudo parar el jog")
