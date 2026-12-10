"""WebSocket /api/ws: reparte eventos a todos los clientes sin bloquear al ejecutor."""

import asyncio
import itertools
from collections import deque
from typing import Any

from fastapi import APIRouter, WebSocket

from server.api.session import client_id_of

QUEUE_MAX = 64
SEND_TIMEOUT_S = 2.0  # un cliente que no lee no puede bloquear el cierre del servidor

router = APIRouter()


class _Client:
    """Cola de un cliente en orden de secuencia. Solo queda el último evento «robot» pendiente."""

    def __init__(self, client_id: str | None = None) -> None:
        self.client_id = client_id
        self._items: deque[dict[str, Any] | None] = deque()
        self._robot: dict[str, Any] | None = None
        self._wake = asyncio.Event()

    def put(self, event: dict[str, Any]) -> bool:
        """False si el cliente tiene demasiados eventos sin leer."""
        if event["type"] == "robot":
            if self._robot is not None:
                self._items.remove(self._robot)
            self._robot = event
        elif len(self._items) >= QUEUE_MAX:
            return False
        self._items.append(event)
        self._wake.set()
        return True

    def close(self) -> None:
        self._items.clear()
        self._robot = None
        self._items.append(None)
        self._wake.set()

    async def get(self) -> dict[str, Any] | None:
        while not self._items:
            self._wake.clear()
            await self._wake.wait()
        event = self._items.popleft()
        if event is not None and event is self._robot:
            self._robot = None
        return event


class EventHub:
    """Una cola por cliente. Un cliente que no sigue el ritmo se desconecta."""

    def __init__(self) -> None:
        self._clients: set[_Client] = set()
        self._seq = itertools.count(1)

    def subscribe(self, client_id: str | None = None) -> _Client:
        client = _Client(client_id)
        self._clients.add(client)
        return client

    def unsubscribe(self, client: _Client) -> None:
        self._clients.discard(client)

    def publish(self, event: dict) -> None:
        # Solo se llama desde el bucle de eventos: el número de secuencia es monótono.
        event["seq"] = next(self._seq)
        for client in list(self._clients):
            if not client.put(_for_client(event, client)):
                self._clients.discard(client)
                client.close()

    def publish_to(self, client: _Client, event: dict) -> None:
        """Evento solo para un cliente (p. ej. el estado del puesto al conectar)."""
        event["seq"] = next(self._seq)
        client.put(_for_client(event, client))


def _for_client(event: dict, client: _Client) -> dict:
    """El evento «session» dice a cada conexión si ella es la que controla."""
    if event["type"] != "session":
        return event
    controller = event["controller"]
    mine = controller is not None and controller["client_id"] == client.client_id
    return {**event, "controller": None if controller is None else {**controller, "is_you": mine},
            "you_are_controller": mine}


@router.websocket("/api/ws")
async def events(socket: WebSocket) -> None:
    services = socket.app.state.services
    hub: EventHub = services.hub
    client_id = client_id_of(socket.query_params.get("client"))
    await socket.accept()
    client = hub.subscribe(client_id)
    hub.publish_to(client, {"type": "session", "controller": services.session.snapshot(client_id)["controller"]})
    services.session.socket_opened(client_id)
    try:
        while True:
            event = await client.get()
            if event is None:
                await asyncio.wait_for(socket.close(code=1013), SEND_TIMEOUT_S)
                break
            await asyncio.wait_for(socket.send_json(event), SEND_TIMEOUT_S)
    except Exception:
        pass  # cliente caído o lento: se limpia abajo
    finally:
        hub.unsubscribe(client)
        services.session.socket_closed(client_id)
