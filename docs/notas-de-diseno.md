# Farino Cut: notas de diseño

Diagramas y arquitectura completa: https://claude.ai/artifact/1Wcdm5ck6dATMiPp3Ms2vr

## Estructura

- `server/`: Python con uv. FastAPI, ezdxf. Geometría, traductor, ejecutor y adaptador del SDK de FAIRINO.
- `web/`: React, TypeScript, Vite, Tailwind y shadcn/ui. Se compila a archivos estáticos que sirve el servidor.
- El navegador solo muestra y manda transformaciones. Las rutas se calculan en el servidor.

## Decisiones

- El movimiento lo hace el SDK desde el servidor. No se genera Lua.
- «Reproducir sin láser» antes de cada primer corte: mismas llamadas, sin encender la salida.
- Stop en la app más el paro de emergencia cableado.
- Receta de material apunta a receta de herramienta.
- Entrada DXF y dibujo rápido dentro de la app. Piezas planas sobre mesa plana.
- Seguridad del láser ante pérdida de conexión: vigilante de hardware, cola corta de movimientos y cable directo. La parada por pérdida de comunicación del controlador se descartó.

## Uniones entre tramos (a medir en el FR10, sin láser)

Problema: en las pruebas del glambot `motion_done` volvió a 1 unos 0,3 s entre tramos `MoveL` con blend de 10 mm. No se sabe si el brazo se detenía.

En una esquina real la velocidad baja a casi cero con cualquier método. En un tramo tangente no hace falta parar.

Opciones, de la más simple a la más controlada:

1. `MoveL`/`MoveC` con `blendR >= 0` (no bloquea). Tangentes sin parada; en esquinas, radio de centésimas de mm como tolerancia por receta.
2. `MoveCart` con `blendT` (suavizado por tiempo, 0 a 500 ms).
3. `MoveC` y `Circle` para arcos y círculos: una sola orden por arco.
4. `NewSplineStart/NewSplinePoint` para curvas libres. No sirve donde la esquina es exacta.
5. `ServoCart` con `ServoMoveStart/End`: el PC manda una pose cada 8 ms. Control total de trayectoria y velocidad. Exige envío regular. Si el flujo se corta el robot debería frenar (no comprobado en 3.8.6).
6. `LoadTrajectoryLA` / `LoadTrajectoryJ`: trayectoria subida al controlador. Sin evaluar.
7. `SetOaccScale`: más aceleración acorta el frenado en esquinas.

Prueba de la etapa 4: cuadrado con esquinas y círculo, registrando la velocidad del TCP. Define si el hueco es de la señal o del movimiento y cuál opción se usa.

## Monitoreo de la ruta

La pantalla Ejecutar muestra, sobre el dibujo de la pieza:

- Hecho (un color), en curso (resaltado), pendiente (tenue).
- Posición actual del TCP (`GetActualTCPPose`) sobre la ruta.
- Contorno N de M, tramo actual, tiempo transcurrido y restante estimado.
- Estado de la salida (encendida o apagada) y del paro de emergencia.

Fuente del avance: el índice del paso que el ejecutor envió y confirmó, más el estado del robot. Se empuja al navegador por WebSocket (`/api/ws`). La pose del TCP se usa para dibujar la posición; el avance por contornos sale del ejecutor, no de la pose.

## Comandos

```
cd server && uv run server        # API en http://127.0.0.1:8000
cd web && npm run dev             # interfaz, con proxy a /api
cd server && uv run pytest
```

## Pendiente para fases siguientes

- Sensor de fuerza: ver las funciones `FT_*` del SDK (calibración automática de la mesa y altura).
- Confirmar que cada función exista en el SDK 2.1.6 del firmware 3.8.6.
