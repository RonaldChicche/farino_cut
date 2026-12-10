from clients import Client

from server.app import app


def test_health():
    assert Client(app).get("/api/health").json() == {"ok": True}
