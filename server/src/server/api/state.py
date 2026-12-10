"""Estado compartido de la API: servicios, almacenes JSON en data/ y planes recientes en memoria."""

import json
import logging
import os
import re
import tempfile
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path

from fastapi import Request

from server.api.jog import JogDeadman
from server.api.session import ControlSession
from server.api.ws import EventHub
from server.cell.table import Table
from server.geometry.model import Contour, Document
from server.job.executor import Executor
from server.planning.translator import Plan
from server.recipes.models import DigitalOutput, ToolRecipe
from server.recipes.store import RecipeStore
from server.robot.port import DoKind, RobotPort, RobotState, read_do

log = logging.getLogger(__name__)

MAX_PLANS = 20
MAX_EVICTED_PLANS = 1000
DEFAULT_TABLE_SIZE_MM = (1000.0, 1000.0)
STALE_AFTER_S = 1.0
STALE_STATE_MESSAGE = "El robot no envía estado nuevo; no se puede empezar."
FRAME_UNSENT_WARNING = "El marco no se pudo enviar al robot; el próximo corte lo reenvía."
_DOC_ID = re.compile(r"[0-9a-f]{32}")


class CorruptDocument(Exception):
    pass


class StoreUnavailable(Exception):
    """Un almacén que no se pudo abrir: cada uso responde 503 con su motivo."""


class UnavailableStore:
    def __init__(self, message: str) -> None:
        self._message = message

    def __getattr__(self, name: str):
        raise StoreUnavailable(self._message)


def write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-", suffix=path.suffix)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


class DocumentStore:
    """Un documento por archivo JSON en data/documents/."""

    def __init__(self, directory: Path) -> None:
        self._dir = directory
        self._lock = threading.Lock()

    def get(self, doc_id: str) -> Document | None:
        if not _DOC_ID.fullmatch(doc_id):
            return None
        path = self._dir / f"{doc_id}.json"
        if not path.exists():
            return None
        try:
            return Document.model_validate_json(path.read_text(encoding="utf-8"))
        except ValueError as exc:
            raise CorruptDocument("El documento está dañado: bórrelo y vuelva a subir el DXF.") from exc

    def save(self, doc: Document) -> None:
        with self._lock:
            self._write(doc)

    def delete(self, doc_id: str) -> bool:
        if not _DOC_ID.fullmatch(doc_id):
            return False
        with self._lock:
            path = self._dir / f"{doc_id}.json"
            if not path.exists():
                return False
            path.unlink()
            return True

    def update(self, doc_id: str, change: Callable[[Document], Document]) -> Document | None:
        with self._lock:
            doc = self.get(doc_id)
            if doc is None:
                return None
            updated = change(doc)
            self._write(updated)
            return updated

    def _write(self, doc: Document) -> None:
        write_atomic(self._dir / f"{doc.id}.json", doc.model_dump_json(indent=2))


class TableStore:
    """Mesa en data/table.json. La mesa sin guardar se devuelve con valores por defecto.

    La mesa se lee una vez y se cachea: el sondeo del robot (cada 100 ms) no toca el archivo.
    Solo save() la cambia y así invalida la caché.
    """

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()
        self._cached: Table | None = None

    def get(self) -> Table:
        cached = self._cached
        if cached is None:
            cached = self._cached = self._read()
        return cached

    def _read(self) -> Table:
        if not self._path.exists():
            return Table(size_mm=DEFAULT_TABLE_SIZE_MM)
        try:
            return Table.model_validate_json(self._path.read_text(encoding="utf-8"))
        except ValueError as exc:
            log.warning("table.json no es válido; se usa la mesa por defecto: %s", exc)
            return Table(size_mm=DEFAULT_TABLE_SIZE_MM)

    def warning(self) -> str | None:
        """Aviso si table.json existe y no se puede leer; la mesa se usa por defecto."""
        if not self._path.exists():
            return None
        try:
            Table.model_validate_json(self._path.read_text(encoding="utf-8"))
            return None
        except ValueError:
            return "table.json está dañado: se usa la mesa por defecto. Revise la mesa y vuelva a calibrarla."

    def save(self, table: Table) -> None:
        with self._lock:
            write_atomic(self._path, table.model_dump_json(indent=2))
            self._cached = table


@dataclass(frozen=True)
class OutputRef:
    """Salida de la caja o de herramienta que algún trabajo ha usado (puerto y tipo)."""

    do_port: int
    do_kind: DoKind
    on_delay_ms: int = 0


class OutputLog:
    """outputs.json: salidas usadas alguna vez. Se apagan al arrancar y al cerrar. No depende de las recetas."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()
        self._corrupt = False
        self._outputs = self._load()

    def list(self) -> list[OutputRef]:
        with self._lock:
            return list(self._outputs.values())

    @property
    def corrupt(self) -> bool:
        return self._corrupt

    def add(self, port: int, kind: DoKind) -> None:
        with self._lock:
            if self._corrupt:
                raise StoreUnavailable("outputs.json está dañado: repárelo y reinicie el servidor antes de enviar trabajos.")
            key = (kind, port)
            if key in self._outputs:
                return
            outputs = {**self._outputs, key: OutputRef(port, kind)}
            write_atomic(self._path, json.dumps({"outputs": [
                {"do_port": o.do_port, "do_kind": o.do_kind} for o in outputs.values()
            ]}, indent=2))
            self._outputs = outputs

    def _load(self) -> dict[tuple[str, int], OutputRef]:
        if not self._path.exists():
            return {}
        try:
            rows = json.loads(self._path.read_text(encoding="utf-8"))["outputs"]
            return {(r["do_kind"], r["do_port"]): OutputRef(r["do_port"], r["do_kind"]) for r in rows}
        except (OSError, ValueError, KeyError, TypeError) as exc:
            log.warning("outputs.json no es válido: %s", exc)
            self._corrupt = True
            return {}


@dataclass
class PlanRecord:
    plan: Plan
    cut: list[Contour]  # contornos colocados que el plan corta
    tool: ToolRecipe | None
    placed: list[Contour]  # todos los contornos colocados del documento (cortados o no)
    started: set[bool] = field(default_factory=set)  # dry_run ya enviados al ejecutor
    dry_table: Table | None = None  # mesa con la que se hizo el dry_run: un corte real exige la misma


class PlanRegistry:
    """Los últimos MAX_PLANS planes. Un trabajo en marcha sigue en el ejecutor aunque se olvide aquí."""

    def __init__(self) -> None:
        self._plans: OrderedDict[str, PlanRecord] = OrderedDict()
        self._evicted: OrderedDict[str, None] = OrderedDict()
        self._lock = threading.Lock()

    def add(self, job_id: str, record: PlanRecord) -> None:
        with self._lock:
            self._plans[job_id] = record
            while len(self._plans) > MAX_PLANS:
                old, _ = self._plans.popitem(last=False)
                self._evicted[old] = None
            while len(self._evicted) > MAX_EVICTED_PLANS:
                self._evicted.popitem(last=False)

    def get(self, job_id: str) -> PlanRecord | None:
        with self._lock:
            return self._plans.get(job_id)

    def last_id(self) -> str | None:
        """Último trabajo planeado (el que la web debe mostrar a un dispositivo que mira)."""
        with self._lock:
            return next(reversed(self._plans), None)

    def expired(self, job_id: str) -> bool:
        with self._lock:
            return job_id in self._evicted


class RobotFreshness:
    """Cuánto hace que el robot no envía paquetes nuevos, con reloj monotónico local."""

    def __init__(self, limit_s: float = STALE_AFTER_S, clock: Callable[[], float] = time.monotonic) -> None:
        self._limit = limit_s
        self._clock = clock
        self._lock = threading.Lock()
        self._key: tuple[int, float | None] | None = None
        self._since = 0.0

    def fields(self, state: RobotState) -> dict:
        """Estado del robot con «stale» y «stale_for_s». Llamar en cada lectura."""
        now = self._clock()
        key = (state.frame_cnt, state.packet_time)
        with self._lock:
            if key != self._key:
                self._key = key
                self._since = now
            age = now - self._since
        return {**asdict(state), "stale": age >= self._limit, "stale_for_s": round(age, 3)}

    def is_stale(self, state: RobotState) -> bool:
        return self.fields(state)["stale"]


@dataclass
class Services:
    robot: RobotPort
    executor: Executor
    recipes: RecipeStore | UnavailableStore
    documents: DocumentStore
    table: TableStore
    plans: PlanRegistry
    hub: EventHub
    outputs: OutputLog
    jog: JogDeadman
    session: ControlSession
    freshness: RobotFreshness = field(default_factory=RobotFreshness)
    ops_lock: threading.Lock = field(default_factory=threading.Lock)  # jog, calibrado y arranque de trabajos
    active_tool: ToolRecipe | None = None  # última herramienta enviada al robot
    frame_unsent: bool = False  # el marco de table.json no llegó al robot en el último intento

    def apply_tool(self, tool: ToolRecipe) -> None:
        self.robot.set_tool(tool.tool_id, tool.tcp_offset)
        self.active_tool = tool

    def laser_ref(self) -> OutputRef | None:
        """Salida configurada del láser (mesa), o None si no hay. Es la única que enciende el corte."""
        laser = self.table.get().laser_output
        return OutputRef(laser.do_port, laser.do_kind) if laser is not None else None

    def halt_tools(self) -> list[OutputRef]:
        """Salidas a apagar y a exigir en unlock: el láser configurado y las de outputs.json.

        Los puertos de las recetas de herramienta ya no cuentan: el corte solo usa la salida de la mesa.
        """
        merged: dict[tuple[str, int], OutputRef] = {}
        laser = self.laser_ref()
        if laser is not None:
            merged[(laser.do_kind, laser.do_port)] = laser
        for out in self.outputs.list():
            merged.setdefault((out.do_kind, out.do_port), out)
        return list(merged.values())

    def robot_fields(self, state: RobotState) -> dict:
        """Estado del robot tal como lo recibe la web: telemetría, celda y láser (puerto y encendido)."""
        fields = self.freshness.fields(state)
        laser = self.table.get().laser_output
        laser_on = None
        if laser is not None and state.connected and not fields["stale"]:
            laser_on = bool(read_do(state, laser.do_port, laser.do_kind))
        cell = self.executor.cell_status()
        return {
            **fields,
            "laser_output": laser_api(laser),
            "laser_on": laser_on,
            "cell_locked": cell["cell_locked"],
            "cell_reason": cell["reason"],
            "output_unconfirmed": cell["output_unconfirmed"],
            "current_job_id": self.executor.active() or self.plans.last_id(),
            "active_tool": self.active_tool.id if self.active_tool else None,
            "active_tool_recipe_id": self.active_tool.id if self.active_tool else None,
        }


def laser_api(laser: DigitalOutput | None) -> dict | None:
    """Forma de la API del láser: kind «ctrl» o «tool» (las recetas usan «ctrl_box»)."""
    if laser is None:
        return None
    return {"port": laser.do_port, "kind": "ctrl" if laser.do_kind == "ctrl_box" else "tool"}


def get_services(request: Request) -> Services:
    return request.app.state.services
