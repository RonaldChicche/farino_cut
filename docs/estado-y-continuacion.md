# Estado y continuación del flujo de agentes

Lee esto primero al retomar. Complementa a `especificacion.md` (contratos, incluye «Contrato de paro, jog y láser» y «Puesto único de control»), `plan-de-hitos.md` (hitos y etapas con el robot) y `notas-de-diseno.md`. Diagramas: https://claude.ai/artifact/1Wcdm5ck6dATMiPp3Ms2vr (sin actualizar a las últimas decisiones).

## Estado al 19 nov 2026

Los 5 hitos de software (H1 a H5) están escritos, revisados por Sonnet y por Opus, y con las correcciones aplicadas. Verificado por el coordinador: 235 pruebas del servidor pasan, la web compila, oxlint limpio, 31 + 43 pruebas de comportamiento de la web en scratch pasan. Todo con el robot falso; nada se probó contra un robot real.

Queda una última prueba de Sonnet en navegador (dos pestañas, puesto único, Stop, jog, cabecera con celda bloqueada, salida única del láser). Si su informe trae defectos ALTA o MEDIA, se corrigen con Sonnet y se repite una prueba corta. Cuando eso termine, el software está listo para la etapa R1.

## Decisiones del dueño (no reabrir)

- El movimiento lo hace el SDK desde el servidor, sin Lua.
- «Reproducir sin láser» es obligatorio antes del primer corte de cada trabajo.
- **Stop** siempre visible, al primer toque, **desde cualquier dispositivo**, y también corta el jog. `POST /robot/stop` funciona sin conocer el trabajo.
- **No hay «Rearmar celda»**: no se añade enclavamiento tras un Stop (decisión 19 nov 2026). El operador decide con la simulación obligatoria y la confirmación de dos pasos de «Cortar».
- **El láser es UNA sola salida digital configurable** (Mesa → «Salida del láser»). Esa salida es la única que enciende y apaga el corte, y el indicador «LÁSER ENCENDIDO» se calcula solo de ese bit con telemetría fresca. Sin configurarla no se planea, simula ni corta con láser. El `do_port` de las recetas de herramienta queda obsoleto (se sigue leyendo por compatibilidad).
- **Control desde un solo puesto**: el primero que actúa controla; los demás ven todo en vivo en modo solo vista con aviso y botón «Tomar el control». Stop funciona desde todos. Con un trabajo activo no se puede soltar ni tomar el control por la fuerza.
- Receta de material apunta a receta de herramienta. Un trabajo usa una sola herramienta.
- Piezas planas sobre mesa plana. Entrada DXF y dibujo rápido dentro de la app.
- El adaptador del FR10 convierte las poses de la mesa a la base y las envía con `user=0`.
- Fuera de v1: kerf, lead-in, niveles o biseles, DWG, sensor de fuerza, parada por pérdida de comunicación del controlador, atajos de teclado.
- No se enciende el láser real sin el vigilante de hardware (R3). El software no es la seguridad; la parada de emergencia física sí.
- Stack: servidor Python con uv, FastAPI y ezdxf; web con React, TypeScript, Vite, Tailwind y shadcn/ui.

## Pendiente para el dueño

1. Etapas con el robot R1 a R4 (ver `plan-de-hitos.md`).
2. El SDK v2.1.6 (firmware 3.8.6) ya está en `fr10_programming/edge/vendor/fairino/Robot.py`; arrancar con `FARINO_SDK_PATH` apuntando a esa carpeta y confirmar que las funciones que usa `robot/fairino.py` existen con la firma esperada.
3. Decidir si el nombre del archivo exportado debe conservar acentos (hoy se limpia a ASCII).
4. Git: `server/` tiene su repo (creado por `uv init`); la raíz `farino_cut/` no es repositorio. Falta un `.gitignore` en `web/` y `server/` para `dist/`, `node_modules/` y `data/`.
5. `server/pyproject.toml` pide Python 3.14 como mínimo; confirmar que es lo que quieres en el taller.
6. Antes de R3, el cableado del vigilante de hardware: el servidor ya tiene el latido (hilo con telemetría fresca) pero el relé o la placa no existe.

## Límites conocidos del software

- `done_index` («hecho») se confirma cuando la cola queda vacía en el último destino: es conservador, no exacto por paso. Depende de la medición de `mc_queue_len` (R2).
- El modo `drain` (por defecto con fairino) detiene el brazo cada 3 órdenes con el láser encendido: puede dejar marca de quemadura. Se mide en R2 y se decide entre `queue_len` o `ServoCart`.
- Un cliente antiguo sin `start` ni `epoch` en `/robot/jog` conserva el hueco de «pulsación nueva tras silencio»; la web nueva no lo tiene.
- Un dispositivo solo-HTTP (sin WebSocket) no cuenta como titular conectado.
- Un `422` en una ruta mutante emite dos eventos `session` (reclamar y soltar).
- Un visor en modo solo vista ve su propio documento y colocación (guardados en su navegador); el trabajo en curso lo ve en vivo en Ejecutar y el plan vía `GET /jobs/{id}/plan` con `current_job_id`.
- Sin `BroadcastChannel`: la pestaña duplicada se resuelve borrando el id de `sessionStorage` al cargar.
- Hay una excepción documentada en el apagado: sin láser configurado y sin `outputs.json`, `halt_all(empty_ok=True)` no bloquea la celda al arrancar.

## Mediciones con el robot real (R2, lista de Opus)

1. `MoveL` con `user` distinto de 0: ¿llega al punto del marco? ¿En qué marco viene `tl_cur_pos`?
2. `mc_queue_len` con 5 `MoveL` y `blendR ≥ 0`: ¿sube de 0? Si no, `QUEUE_MODE=drain`.
3. Fallo a mitad de cola: `main_code`, `sub_code`, si se vacía la cola y cuánto tarda en verse.
4. `SetDO` con `block` 0 y 1: latencia hasta el paquete, en movimiento, en pausa y tras `StopMotion`.
5. `PauseMotion`/`ResumeMotion`, quieto y en movimiento: `robot_state` y distancia de frenado.
6. `StopMotion` y `SetDO(0)` desde otro hilo con un `MoveL` en curso, y un segundo proxy al puerto 20003.
7. Cable desconectado con órdenes en cola: cuántas se completan, cuánto bloquean las llamadas.
8. Velocidad real (`actual_TCP_CmpSpeed`) con `velAccParamMode=1`, en cuadrado y círculo; caídas con blend 0,05 y 0,5. ¿Blend alcanza o `ServoCart`?
9. Frecuencia de paquetes de estado, `frame_cnt` y lecturas de pose corruptas (afecta a «stale» 1 s servidor / 2 s cliente y a `done_index`).
10. `StartJOG` ref 2/8 y `ImmStopJOG`: latencia por wifi frente a la renovación de 100 ms y el hombre muerto de 300 ms; que el paso máximo (5 mm / 5°) limite de verdad el movimiento si se pierde una parada.
11. `pose(frame=base)` con la herramienta aplicada: ¿da la punta? Comparar con `ComputeWObjCoordWithPoints`; calibrar con y sin «Aplicar herramienta».
12. Velocidades reales de viaje y bajada (`TRAVEL_SPEED_MM_S`, `PLUNGE_SPEED_MM_S`): hoy la ETA sale de valores supuestos.

## Cómo se trabajó (proceso aprendido)

- Haiku escribe, Sonnet revisa en navegador/scripts, Opus revisa hitos, y las correcciones tras la revisión de Opus las aplica Sonnet. Cada revisión encontró defectos reales de seguridad; no la saltes.
- Agente nuevo por tanda; no reutilices uno que acumuló más de 300 mil tokens.
- Un agente por carpeta (servidor / web) en paralelo con un contrato escrito; scratch propio por agente; el coordinador verifica la suite y el build él mismo.
- Los agentes escriben sus scripts de prueba en el scratchpad, no en el repo.

## Comandos

```
cd server && uv run pytest -q     # pruebas del servidor
cd server && uv run server        # API en http://127.0.0.1:8000 (FARINO_RELOAD=1 para recargar)
cd web && npm run build           # compilar
cd web && npm run dev             # desarrollo, con proxy a /api
npx oxlint src --ignore-pattern 'src/components/ui/**'
```

Variables de entorno: `FARINO_ROBOT=fake|fairino` (por defecto `fake`), `FARINO_ROBOT_IP`, `FARINO_SDK_PATH`, `QUEUE_MODE=queue_len|drain`, `FARINO_RELOAD=1`.

## Qué decir al retomar

«Lee docs/estado-y-continuacion.md. Falta (si no se hizo) la prueba final en navegador y, después, las etapas R1 a R4 con el robot, que son mías. Detente y avísame antes de cualquier cosa que toque el robot real.»
