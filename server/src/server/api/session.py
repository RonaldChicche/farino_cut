"""Puesto único de control: un dispositivo manda; los demás miran. Stop y jog/stop son de todos.

El titular se identifica con la cabecera X-Client-Id (en el WebSocket, ?client=). Un solo lock protege
el titular y las conexiones. Las notificaciones salen con el lock tomado: `notify` no bloquea.
"""

import logging
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.routing import Match
from starlette.types import ASGIApp, Message, Receive, Scope, Send

log = logging.getLogger(__name__)

CLIENT_HEADER = "X-Client-Id"
DISCONNECT_GRACE_S = 5.0
TAKEOVER_S = 60.0  # titular sin WebSocket con el trabajo en pausa: cualquiera puede reclamar
MISSING_ID = "Falta el identificador del dispositivo"
NOT_CONTROLLER = "Este dispositivo está en modo solo vista: controla otro dispositivo."
JOB_BUSY = "Hay un trabajo activo: no se puede tomar el control."
JOG_BUSY = "El otro dispositivo está moviendo el brazo. Inténtelo cuando termine."
RELEASE_BUSY = "Hay un trabajo activo: no se puede soltar el control. Pare o termine el trabajo primero."
MUTATING = {"POST", "PUT", "PATCH", "DELETE"}
# Siempre permitidas: parar es de cualquiera y no cambia quién controla. «placed» es una vista
# calculada (POST sin efectos): tampoco reclama el control.
EXEMPT = re.compile(r"/api/(session(/claim|/release)?|robot/stop|robot/jog/stop|jobs/[^/]+/stop|documents/[^/]+/placed)")

router = APIRouter(prefix="/api/session")


class SessionDenied(Exception):
    def __init__(self, status: int, detail: str | dict) -> None:
        super().__init__(str(detail))
        self.status = status
        self.detail = detail


class ClaimIn(BaseModel):
    label: str | None = Field(default=None, max_length=60)
    force: bool = False


def client_id_of(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value if 0 < len(value) <= 64 else None


@dataclass
class _Holder:
    client_id: str
    label: str | None
    since: float


class ControlSession:
    def __init__(self, notify: Callable[[dict[str, Any]], None], *, job_busy: Callable[[], bool],
                 jog_busy: Callable[[], bool], grace_s: float | None = None,
                 clock: Callable[[], float] = time.time, job_paused: Callable[[], bool] = lambda: False,
                 takeover_s: float = TAKEOVER_S) -> None:
        self._notify = notify
        self._job_busy = job_busy
        self._job_paused = job_paused
        self._jog_busy = jog_busy
        self._takeover_s = takeover_s
        self._grace_s = DISCONNECT_GRACE_S if grace_s is None else grace_s
        self._clock = clock
        self._lock = threading.Lock()
        self._holder: _Holder | None = None
        self._last_holder: str | None = None  # el último titular: con trabajo activo puede reclamar de nuevo
        self._gone_since: float | None = None  # desde cuándo el titular no tiene WebSocket (reloj de la sesión)
        self._sockets: dict[str, int] = {}  # WebSockets abiertos por identificador
        self._grace: threading.Timer | None = None  # liberación pendiente del titular desconectado
        self._grace_token: object | None = None  # el temporizador vigente; uno cancelado tarde no libera

    def snapshot(self, client_id: str | None) -> dict[str, Any]:
        with self._lock:
            return self._view(client_id)

    def guard(self, client_id: str | None) -> tuple[int, Any] | None:
        """Permiso para una petición que cambia estado. Sin titular, la reclama (el primero que actúa controla)."""
        return self.check(client_id)[0]

    def check(self, client_id: str | None) -> tuple[tuple[int, Any] | None, _Holder | None]:
        """Como guard; además devuelve el titular creado si la petición reclamó el control automáticamente."""
        if client_id is None:
            return (400, MISSING_ID), None
        with self._lock:
            if self._holder is None:
                if self._job_busy() and client_id != self._last_holder:
                    return (409, self._detail("controller_busy_job", JOB_BUSY, client_id)), None
                self._set_holder(_Holder(client_id, None, self._clock()))
                log.info("Control reclamado automáticamente por %s", client_id)
                self._changed()
                return None, self._holder
            if self._holder.client_id == client_id:
                return None, None
            return (409, self._detail("not_controller", NOT_CONTROLLER, client_id)), None

    def revert_auto(self, holder: _Holder) -> None:
        """Deshace un reclamo automático cuando la petición no llegó a ejecutarse (ruta inexistente, datos no válidos)."""
        with self._lock:
            if self._holder is holder and not self._job_busy():
                self._holder = None
                self._gone_since = None
                self._changed()

    def claim(self, client_id: str, label: str | None, force: bool) -> dict[str, Any]:
        with self._lock:
            holder = self._holder
            if holder is not None and holder.client_id == client_id:
                if label is not None and label != holder.label:
                    holder.label = label
                    self._changed()
                return self._view(client_id)
            if self._job_busy():
                if not self._takeover_allowed(client_id):
                    raise SessionDenied(409, self._detail("controller_busy_job", JOB_BUSY, client_id))
            elif holder is not None:
                busy = self._sockets.get(holder.client_id, 0) > 0 or self._grace is not None
                if force and self._jog_busy():
                    raise SessionDenied(409, self._detail("controller_busy_jog", JOG_BUSY, client_id))
                if busy and not force:
                    shown = holder.label or "sin nombre"
                    message = f"Otro dispositivo controla el corte («{shown}»). Pida que lo suelte."
                    raise SessionDenied(409, self._detail("controller_busy", message, client_id))
            if holder is not None:
                log.warning("Control tomado por %s a %s (force=%s)", client_id, holder.client_id, force)
            self._cancel_grace()
            self._set_holder(_Holder(client_id, label, self._clock()))
            log.info("Control reclamado por %s («%s»)", client_id, label or "sin nombre")
            self._changed()
            return self._view(client_id)

    def release(self, client_id: str | None) -> dict[str, Any]:
        with self._lock:
            if self._holder is not None and self._holder.client_id == client_id:
                if self._job_busy():
                    raise SessionDenied(409, self._detail("job_busy", RELEASE_BUSY, client_id))
                self._holder = None
                self._gone_since = None
                self._cancel_grace()
                log.info("Control liberado por %s", client_id)
                self._changed()
            return self._view(client_id)

    def _takeover_allowed(self, client_id: str) -> bool:
        """Con trabajo activo solo reclama el último titular, o cualquiera si el titular lleva demasiado fuera con el trabajo en pausa."""
        holder = self._holder
        if holder is None:
            return client_id == self._last_holder
        gone = self._gone_since is not None and self._clock() - self._gone_since > self._takeover_s
        return gone and self._job_paused()

    def _set_holder(self, holder: _Holder) -> None:
        self._holder = holder
        self._last_holder = holder.client_id
        self._gone_since = None if self._sockets.get(holder.client_id, 0) > 0 else self._clock()

    def socket_opened(self, client_id: str | None) -> None:
        if client_id is None:
            return
        with self._lock:
            self._sockets[client_id] = self._sockets.get(client_id, 0) + 1
            if self._holder is not None and self._holder.client_id == client_id:
                self._gone_since = None
                if self._grace_token is not None:
                    self._cancel_grace()  # volvió el titular con la misma identificación

    def socket_closed(self, client_id: str | None) -> None:
        if client_id is None:
            return
        with self._lock:
            left = self._sockets.get(client_id, 0) - 1
            if left > 0:
                self._sockets[client_id] = left
                return
            self._sockets.pop(client_id, None)
            holder = self._holder
            if holder is not None and holder.client_id == client_id:
                self._gone_since = self._clock()
            if holder is not None and holder.client_id == client_id and self._grace is None:
                token = object()
                timer = threading.Timer(self._grace_s, self._grace_expired, args=(client_id, token))
                timer.daemon = True
                self._grace, self._grace_token = timer, token
                timer.start()

    def close(self) -> None:
        with self._lock:
            self._cancel_grace()

    def _grace_expired(self, client_id: str, token: object) -> None:
        with self._lock:
            if self._grace_token is not token:
                return
            self._grace, self._grace_token = None, None
            holder = self._holder
            if holder is not None and holder.client_id == client_id and self._sockets.get(client_id, 0) == 0:
                if self._job_busy():
                    # Con un trabajo activo el control no se pierde: alguien debe poder pausar o parar.
                    log.warning("El titular %s se desconectó con un trabajo activo: conserva el control", client_id)
                    return
                self._holder = None
                log.info("Control liberado: %s no volvió a conectar", client_id)
                self._changed()

    def _cancel_grace(self) -> None:
        if self._grace is not None:
            self._grace.cancel()
        self._grace, self._grace_token = None, None

    def _public(self, client_id: str | None = None) -> dict[str, Any] | None:
        h = self._holder
        if h is None:
            return None
        return {"client_id": h.client_id, "label": h.label, "since": h.since,
                "is_you": client_id is not None and client_id == h.client_id}

    def _view(self, client_id: str | None) -> dict[str, Any]:
        return {"controller": self._public(client_id),
                "you_are_controller": self._holder is not None and self._holder.client_id == client_id}

    def _detail(self, code: str, message: str, client_id: str | None = None) -> dict[str, Any]:
        return {"code": code, "message": message, "controller": self._public(client_id)}

    def _changed(self) -> None:
        self._notify({"type": "session", "controller": self._public()})


def _header(scope: Scope) -> str | None:
    for key, value in scope.get("headers", []):
        if key == b"x-client-id":
            return value.decode("latin-1")
    return None


class ControlMiddleware:
    """ASGI puro: las peticiones que cambian estado pasan por el titular del puesto de control."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        if (scope["type"] != "http" or scope["method"] not in MUTATING or not path.startswith("/api/")
                or EXEMPT.fullmatch(path)):
            await self.app(scope, receive, send)
            return
        app = scope.get("app")
        services = getattr(getattr(app, "state", None), "services", None)
        if services is None or not _route_exists(app, scope):
            await self.app(scope, receive, send)  # ruta inexistente: 404/405 sin reclamar el control
            return
        denied, auto = services.session.check(client_id_of(_header(scope)))
        if denied is not None:
            status, detail = denied
            await JSONResponse({"detail": detail}, status_code=status)(scope, receive, send)
            return
        if auto is None:
            await self.app(scope, receive, send)
            return

        async def watch(message: Message) -> None:
            # Datos no válidos (422) o ruta que desapareció (404): el reclamo automático se deshace.
            if message["type"] == "http.response.start" and message["status"] in (404, 405, 422):
                services.session.revert_auto(auto)
            await send(message)

        await self.app(scope, receive, watch)


def _route_exists(app: Any, scope: Scope) -> bool:
    for route in app.router.routes:
        if getattr(route, "path", None) in _CATCH_ALL:
            continue
        match, _ = route.matches(scope)
        if match is Match.FULL:
            return True
    return False


_CATCH_ALL = {"/api/{path:path}", "/{path:path}"}


def _session(request: Request) -> ControlSession:
    return request.app.state.services.session


def _client(request: Request) -> str | None:
    return client_id_of(request.headers.get(CLIENT_HEADER))


@router.get("")
def get_session(request: Request) -> dict[str, Any]:
    return _session(request).snapshot(_client(request))


@router.post("/claim")
def claim(request: Request, body: ClaimIn | None = None) -> dict[str, Any]:
    client_id = _client(request)
    if client_id is None:
        raise HTTPException(400, MISSING_ID)
    body = body or ClaimIn()
    try:
        return _session(request).claim(client_id, body.label, body.force)
    except SessionDenied as exc:
        raise HTTPException(exc.status, exc.detail) from exc


@router.post("/release")
def release(request: Request) -> dict[str, Any]:
    client_id = _client(request)
    if client_id is None:
        raise HTTPException(400, MISSING_ID)
    try:
        return _session(request).release(client_id)
    except SessionDenied as exc:
        raise HTTPException(exc.status, exc.detail) from exc
