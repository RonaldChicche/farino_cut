"""Cliente de pruebas: cada petición viene de un dispositivo con X-Client-Id (por defecto «pruebas»)."""

from fastapi.testclient import TestClient


def Client(app, client_id: str = "pruebas") -> TestClient:  # noqa: N802
    return TestClient(app, headers={"X-Client-Id": client_id})
