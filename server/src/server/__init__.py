import os

import uvicorn


def main() -> None:
    # Recargar con la celda en marcha reiniciaría el servidor: solo con FARINO_RELOAD=1.
    uvicorn.run(
        "server.app:app",
        host="127.0.0.1",
        port=8000,
        reload=os.environ.get("FARINO_RELOAD") == "1",
        timeout_graceful_shutdown=3,
    )
