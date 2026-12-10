"""Todas las respuestas de error tienen la forma {"detail": "mensaje en español"}."""

import logging
import re
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from server.api.state import CorruptDocument, StoreUnavailable
from server.robot.port import RobotError

log = logging.getLogger(__name__)
_SPANISH_HINT = re.compile(r"[áéíóúñ¿¡]|^(el|la|los|las|un|una|falta|no|hay|se|sin|con|ya|la)\b", re.IGNORECASE)


def spanish_or(message: str, generic: str) -> str:
    """El texto de una excepción interna solo llega a la web si está en español; si no, un mensaje genérico."""
    return message if _SPANISH_HINT.search(message) else generic


_ENGLISH_DEFAULTS = {"Not Found": "Ruta no encontrada.", "Method Not Allowed": "Método no permitido."}
_SKIP_LOC = ("body", "query", "path", "form")


def _spanish_validation(errors: list[dict[str, Any]]) -> str:
    texts = []
    for err in errors:
        field = next((str(p) for p in reversed(err.get("loc", ())) if p not in _SKIP_LOC and not isinstance(p, int)), "dato")
        if err["type"] == "missing":
            texts.append(f"Falta el campo «{field}».")
        elif err["type"] == "value_error":
            texts.append(str(err["msg"]).removeprefix("Value error, "))
        else:
            texts.append(f"Valor no válido en «{field}».")
    return " ".join(dict.fromkeys(texts)) or "Datos no válidos."


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        if isinstance(exc.detail, dict):  # detalle estructurado (p. ej. puesto de control)
            return JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers)
        detail = _ENGLISH_DEFAULTS.get(exc.detail, exc.detail) if isinstance(exc.detail, str) else str(exc.detail)
        return JSONResponse({"detail": detail}, status_code=exc.status_code, headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse({"detail": _spanish_validation(exc.errors())}, status_code=422)

    @app.exception_handler(RobotError)
    async def robot_error(request: Request, exc: RobotError) -> JSONResponse:
        log.warning("Error del robot (código %s): %s", exc.code, exc.message)
        detail = f"El robot no respondió (código {exc.code}). Compruebe la conexión e inténtelo de nuevo."
        return JSONResponse({"detail": detail}, status_code=503)

    @app.exception_handler(StoreUnavailable)
    async def store_unavailable(request: Request, exc: StoreUnavailable) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=503)

    @app.exception_handler(CorruptDocument)
    async def corrupt_document(request: Request, exc: CorruptDocument) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.exception_handler(OSError)
    async def disk_error(request: Request, exc: OSError) -> JSONResponse:
        return JSONResponse({"detail": "No se pudo acceder a data/: revise la carpeta y sus permisos."}, status_code=503)

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        return JSONResponse({"detail": "Error interno del servidor."}, status_code=500)
