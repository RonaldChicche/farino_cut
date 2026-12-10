# Especificación de Farino Cut

Contexto: interfaz web para cortar con un brazo FAIRINO FR10 (láser) rutas tomadas de archivos DXF. Piezas planas sobre mesa plana. Lee primero `docs/notas-de-diseno.md`. Diagramas: https://claude.ai/artifact/1Wcdm5ck6dATMiPp3Ms2vr

## Reglas del proyecto

- Documentación y comentarios en español. Nombres de código (módulos, funciones, variables, tipos, endpoints, claves JSON) en inglés.
- Comentarios al mínimo: solo el porqué que no se deduce leyendo.
- Pocas pruebas, solo de comportamiento que importa. Líneas de prueba menores que las de código. Ninguna prueba toca el robot real.
- Nada de este proyecto se conecta al robot real durante el desarrollo. Todo se desarrolla contra `FakeRobot`. El adaptador `fairino.py` es un borrador sin probar.
- Seguridad: el software no es la seguridad (paro de emergencia cableado). El ejecutor nunca esquiva `estop`.
- Un solo trabajo activo a la vez. Reintentar una orden no mueve el brazo dos veces (los trabajos tienen ID e idempotencia).
- Unidades: mm y grados. Coordenadas de la mesa: origen en P1, X hacia P2, Z hacia arriba, plano z=0.
- Backend: Python con uv (`cd server && uv run pytest`). Frontend: React, TypeScript, Vite, Tailwind, shadcn/ui (`cd web && npm run build`). No instalar dependencias sin motivo; usa las ya presentes.

## Estructura del servidor (`server/src/server/`)

```
geometry/  model.py dxf.py join.py order.py placement.py drawing.py
cell/      table.py              # marco de la mesa desde 3 puntos; tamaño; límites
recipes/   models.py store.py    # recetas de material y de herramienta, JSON en data/
planning/  steps.py translator.py estimate.py
robot/     port.py fake.py fairino.py
job/       executor.py
api/       documents.py table.py recipes.py jobs.py robot.py ws.py
app.py
```

`data/` (carpeta en `server/`, ignorada por git) guarda documentos, `table.json`, `recipes.json`.

## Modelos (JSON, claves en inglés)

Segmentos: `{"type":"line","a":[x,y],"b":[x,y]}` y `{"type":"arc","c":[x,y],"r":r,"start":deg,"end":deg,"ccw":true}`. Círculo completo: `{"type":"circle","c":[x,y],"r":r}`.

Contorno: `{"id":"c1","layer":"0","closed":true,"segments":[...],"approx":false}`. `approx` es true si venía de spline o elipse y se aplanó (tolerancia 0,05 mm).

Documento: `{"id":"d1","name":"...","contours":[...],"layers":["0","CORTE_5MM"],"bounds":[xmin,ymin,xmax,ymax]}`.

Receta de herramienta: `{"id","name","tool_id":int,"do_port":int,"do_kind":"ctrl_box"|"tool","on_delay_ms","off_delay_ms","tcp_offset":[6 floats]}`. `do_port` y `do_kind` están obsoletos para el corte: no encienden nada. La salida que enciende el corte es la del láser de la mesa. Se siguen leyendo para compatibilidad con recetas antiguas. `tool_id` y `on_delay_ms` sí se usan.

Receta de material: `{"id","name","material","thickness_mm","tool_recipe_id","feed_mm_s","pierce_delay_ms","safe_z","pierce_z","cut_z","kerf_mm","corner_tolerance_mm","lead_in_mm"}`.

Mesa: `{"size_mm":[w,h],"frame":{"pose":[6 floats]|null,"wobj_id":int},"points":[[6],[6],[6]]|null,"tool_orientation":[rx,ry,rz],"laser_output":{"do_port":int,"do_kind":"ctrl_box"|"tool"}|null}`. El láser se configura con `/api/robot/laser-output` (ver «Contrato de paro, jog y láser»); en `GET /api/table` aparece en el formato de las recetas (`do_kind` `ctrl_box`), y un `PUT /api/table` no lo cambia. La mesa se lee de `table.json` una vez y se cachea: solo `save` la invalida (el sondeo del robot no vuelve a leer el archivo).

Paso del traductor: `{"i":n,"contour":k,"op":...}` con `op` en:
- `travel` `{"to":[x,y]}` viaje rápido a altura segura
- `plunge` `{"z":z}` baja a `pierce_z` o `cut_z`
- `tool_on`, `tool_off`, `wait` `{"ms":n}`
- `line` `{"to":[x,y],"blend":mm}`
- `arc` `{"via":[x,y],"to":[x,y],"blend":mm}`
- `circle` `{"via":[x,y],"to":[x,y]}`
- `lift` `{"z":z}`

`blend` es 0 o muy pequeño en esquinas reales (usar `corner_tolerance_mm`) y mayor o igual a 0 en uniones tangentes (nunca -1, que bloquea).

## Puerto del robot (`robot/port.py`)

`RobotPort` (Protocol): `connect()`, `disconnect()`, `state() -> RobotState`, `pose() -> list[float]`, `move_l(pose, vel_mm_s, blend_r)`, `move_c(via, to, vel_mm_s, blend_r)`, `circle(via, to, vel_mm_s)`, `set_do(port, kind, value)`, `set_speed(percent)`, `stop()`, `pause()`, `resume()`, `jog(axis, direction, speed)`, `jog_stop()`, `set_tool(id, offset)`, `set_wobj(id, pose)`.

`RobotState`: `connected, tcp:[6], motion_done:bool, estop:bool, safety_code:int, tool_on:bool, timestamp:float`.

`FakeRobot` simula el movimiento en el tiempo con una velocidad configurable, cuenta las órdenes en vuelo y permite inyectar fallos: caída de conexión, `estop`, movimiento que no llega. `FairinoRobot` importa el SDK de forma perezosa desde `FARINO_SDK_PATH` y envuelve las llamadas (`MoveL`, `MoveC`, `Circle`, `SetDO`, `SetToolDO`, `StopMotion`, `PauseMotion`, `ResumeMotion`, `GetActualTCPPose`, `SetToolCoord`, `SetWObjCoord`, `StartJOG`). Es un borrador: no se prueba.

## Ejecutor (`job/executor.py`)

- Estados: `ready, verified, dry_run, cutting, paused, done, fault, stopped`.
- Un candado global y trabajos idempotentes por `job_id`.
- Máximo 3 órdenes de movimiento sin confirmar a la vez.
- En `dry_run` se omiten `tool_on` (la salida no cambia nunca).
- `stop`, fallo, `estop` o pérdida de estado: `robot.stop()`, `set_do(..., 0)`, estado `stopped` o `fault`.
- Cada ciclo llama a un gancho `heartbeat()` (hoy un stub; mañana alimenta al vigilante de hardware). Si no hay estado fresco del robot, no llama al heartbeat.
- Eventos de progreso: `{"type":"progress","job_id","state","step_index","done_index","total","contour_index","contours_total","tcp","tool_on","output_off","dry_run","elapsed_s","eta_s","reason"}`.
- `done_index` son los pasos confirmados como alcanzados, no los enviados. Se confirma un envío cuando la cola está vacía, el brazo quieto en el último destino y llega un paquete posterior al envío. Mientras hay pasos enviados sin confirmar, `done_index` es el primero de ellos (límite conservador: nunca cuenta de más). Sin pendientes es `step_index`, y al terminar en `done` vale `total`.
- `eta_s` cuenta desde `done_index`, así que los pasos en vuelo cuentan como pendientes.
- `tool_on` y `tool_off` usan siempre la salida del láser configurado en la mesa. Es la única salida que el trabajo verifica al terminar y al parar. Sin láser configurado no se planea, simula ni corta un trabajo que use láser.
- Textos del motivo de fallo en español. El detalle técnico (excepción) va al log, nunca al motivo.

## API (FastAPI, prefijo `/api`)

- `POST /documents` (multipart DXF) → documento. `GET /documents/{id}`. `POST /documents/{id}/contours` (dibujo rápido: `{"kind":"rect"|"circle"|"polyline"|"line"|"arc", ...parámetros}`). `PATCH /documents/{id}/contours/{cid}` (mover, rotar, borrar, cambiar capa). `GET /documents/{id}/export.dxf`.
- `GET|PUT /table`. `POST /table/calibrate` con `{"points":[p1,p2,p3]}` calcula el marco por álgebra vectorial (origen, eje X, plano XY) y lo guarda. `GET /robot/pose`. `POST /robot/jog`, `POST /robot/jog/stop`.
- `GET|POST|PUT|DELETE /recipes/materials` y `/recipes/tools`.
- Robot: `GET /robot/status`, `GET /robot/pose`, `POST /robot/connect` (reconecta en reposo), `POST /robot/tool {tool_recipe_id}` (aplica la herramienta), `POST /robot/unlock` (desbloquea la celda si las salidas se leen en 0), `GET|PUT /robot/laser-output`.
- Documento colocado: `POST /documents/{id}/placed {placement, layer_recipes?}` devuelve `{contours, bounds, fits_table, fits_cut}`. `fits_cut` mira solo las capas con receta (lo que el plan corta); sin `layer_recipes` es igual a `fits_table`.
- Estado del robot (`GET /robot/status` y el evento WS `robot`): telemetría más `stale` (true si no llegan paquetes nuevos durante 1 s) y `stale_for_s` (segundos sin paquete nuevo, con reloj local).
- Eventos `{"type":"skipped","job_id","step_index","op","reason":"dry_run"}`: el paso se omitió (el láser no se enciende en simulación). Forman parte de la secuencia de progreso.
- `POST /jobs/plan` con `{"document_id","placement":{"dx","dy","rot_deg"},"layer_recipes":{"capa":"material_recipe_id"}}` → `{"job_id","steps","summary":{"length_mm","time_s","contours","fits_table":bool}}`.
- `POST /jobs/{id}/run` `{"dry_run":bool}`, `POST /jobs/{id}/stop|pause|resume`, `GET /jobs/{id}`.
- `GET /robot/status`. WebSocket `/api/ws` emite eventos de progreso y estado del robot, cada uno con `seq`.
- El corte real exige que el mismo `job_id` haya completado antes un `dry_run` en estado `done`. Un `dry_run` o un corte con la pieza fuera de la mesa se rechaza con 409.
- `POST /api/documents/empty`, `DELETE /api/documents/{id}`.
- Variables de entorno: `FARINO_ROBOT=fake|fairino` (por defecto `fake`), `FARINO_ROBOT_IP`, `FARINO_SDK_PATH`.

## Formas de las peticiones (contrato fijado por el frontend, `web/src/types.ts` y `web/src/api.ts`)

- Pasos planos: `{"i":0,"contour":1,"op":"line","to":[x,y],"blend":0}`; los parámetros van junto a `op`.
- WebSocket: `{"type":"progress",...}` y `{"type":"robot","state":{...}}`.
- Estado de un trabajo (`GET /jobs/{id}`, `run`, `stop`): los campos del evento de progreso sin `type`.
- Dibujo rápido (`POST /documents/{id}/contours`): `line {a,b}`, `rect {x,y,w,h,radius}`, `circle {c,r}`, `arc {c,r,start,end,ccw}`, `polyline {points,closed}`, más `layer`. Devuelve el documento.
- Parche de contorno (`PATCH`): `move [dx,dy]`, `rotate_deg`, `layer`, `delete`. Devuelve el documento.
- Documento vacío: `POST /api/documents/empty` con cuerpo opcional `{"name"?: string}` (por defecto «Documento nuevo») crea un documento sin contornos (`bounds` null, unidades mm) y lo devuelve. Permite empezar una pieza desde cero con el dibujo rápido.
- Parada de la celda: `POST /robot/stop` detiene el robot y apaga la salida sin necesitar un `job_id` (funciona tras recargar la página). `GET /robot/status` incluye `active_job_id` (o null) y el estado del trabajo activo. Stop en la interfaz actúa al primer toque; la confirmación de dos pasos se usa solo en «Cortar» y «Reanudar».
- Jog: `{axis, direction: 1|-1, speed, epoch?: int}`. `GET /robot/pose` devuelve un arreglo de 6 números.
- Recetas: `PUT` y `DELETE` en `/recipes/materials/{id}` y `/recipes/tools/{id}`.

## Frontend (`web/src/`)

Aplicación de una sola página con barra lateral. Pantallas: Documento (ver y editar contornos, dibujo rápido, capas), Mesa (tamaño y asistente de calibración con 3 puntos y jog), Colocar (la pieza sobre la mesa a escala, desplazar y rotar con valores numéricos y arrastre, aviso si no cabe), Recetas (material y herramienta), Ejecutar (vista previa, «Reproducir sin láser», «Cortar», Pausa, Stop siempre visibles, monitoreo hecho/en curso/pendiente con la posición del TCP, contorno N de M, tiempo restante, estado de la salida y del paro).

Requisitos: responsive y usable con pantalla táctil, tema claro y oscuro, shadcn/ui y Tailwind, lienzo SVG con zoom y arrastre, estado con Zustand, tipos TypeScript que reflejan los modelos de arriba, un cliente de API y un cliente WebSocket con reconexión.

## Decisiones de alcance (v1)

- La compensación del ancho de corte (kerf) queda fuera de la primera versión. `kerf_mm` se guarda en la receta pero el traductor no desplaza contornos. El traductor sí usa la orientación del contorno y la profundidad (exterior o agujero) para elegir el sentido de corte y el lado de la entrada.
- Un contorno abierto no se corta sin confirmación explícita: el plan lo marca con un aviso y no lo incluye hasta que se confirme.
- Las unidades del DXF se leen de `$INSUNITS` y se convierten a mm; el usuario puede cambiarlas al subir el archivo. La rotación de la colocación es alrededor del origen del documento.
- Los puntos que recibe el robot van en el marco de la mesa con `user = wobj_id`. En H5 y en el robot real hay que confirmar que la cinemática inversa respeta ese marco; si no, el adaptador convierte a la base con `user=0`. `vel` del SDK es porcentaje salvo con `velAccParamMode=1` (mm/s); el adaptador lo maneja.
- Segmentos de spline aplanada: el traductor fusiona tramos casi colineales y convierte en línea los arcos de flecha diminuta antes de generar pasos.

## Decisiones tras la revisión de H2

- **Marcos de coordenadas:** el `RobotPort` recibe poses en el marco de la mesa. El adaptador real las convierte a la base con el marco calibrado y las envía con `user=0` (la cinemática inversa del SDK toma la base). Lo que lea del robot (`tl_cur_pos`) también lo compara en la base. No se depende de que la cinemática respete `user=wobj_id`.
- **Cola:** el control del límite de 3 usa `mc_queue_len`. Si en el robot real no sirve (con Lua valía 0), se activa el modo `QUEUE_MODE=drain` (variable de entorno) que vacía la cola cada 3 órdenes (el brazo se detiene entre ellas).
- **Plan:** `plan()` expone `contours` (k, contour_id, material_id, tool_recipe_id, feed_mm_s) y `tool_recipe_id`; un trabajo usa una sola herramienta (si no, error). `confirm_open: list[str]` incluye contornos abiertos confirmados. `JobConfig.from_plan(plan, ...)`.
- **Ejecutor:** la idempotencia es por `(job_id, dry_run)`; «Reproducir sin láser» y después «Cortar» con el mismo `job_id` es el flujo normal y debe cortar. `stop`, `halt_all` y `pause` no esperan a una llamada lenta del robot. Con la salida encendida hay vigilancia de movimiento: si el TCP no avanza ~X mm en ~0,3 s, se aborta.
- **Servidor (H3):** `halt_all` al arrancar y al cerrar (lifespan, SIGTERM, atexit); un estado terminal con `output_off=False` bloquea la celda hasta que un operador lo confirme. `on_event` no bloquea (`loop.call_soon_threadsafe`); los eventos llevan número de secuencia; un hilo consulta el estado del robot y emite `{"type":"robot"}`; los endpoints que llaman al ejecutor son síncronos (`def`). Jog, `set_tool` y `set_wobj` se rechazan con un trabajo activo.
- **Lead-in:** en v1 se perfora sobre el contorno; `lead_in_mm` se guarda sin usarse.

## Decisiones tras la revisión de Opus del servidor (H3)

- **Herramienta:** la receta de herramienta se aplica de verdad. `POST /api/robot/tool {tool_recipe_id}` llama a `set_tool(tool_id, tcp_offset)`; el `run` lo hace antes de arrancar y el ejecutor verifica `pkg.tool`: si el paquete aún trae la herramienta anterior espera paquetes nuevos hasta `POSE_TIMEOUT_S` y, si no coincide, termina en `fault` reintentable («Vuelva a pulsar para reintentar…»): el mismo `job_id` puede volver a enviarse con `run`. La calibración de la mesa se hace con la herramienta de la receta activa (la punta como TCP), no con la brida. Se rechaza con 409 si hay un trabajo activo.
- **Pose:** `GET /api/robot/pose?frame=base|table` (por defecto `table`). La calibración lee siempre en `base`, para no componer un marco nuevo sobre el viejo.
- **Reconexión:** `POST /api/robot/connect` reconecta el robot en reposo (con trabajo activo se rechaza con 409).
- **Jog:** el cliente renueva `POST /api/robot/jog {axis, direction, speed}` cada ~100 ms mientras el botón está pulsado; si el servidor no recibe una renovación en 300 ms ejecuta `jog_stop` (hombre muerto en el servidor). `POST /robot/jog/stop` de cualquier dispositivo termina la pulsación del titular (ver «Jog y época»). x, y, z mueven el TCP en el marco base (`ref=2`), rx, ry, rz giran; paso máximo pequeño (5 mm o 5°). El robot falso mueve el TCP en jog.
- **Plan de un trabajo:** `GET /api/jobs/{id}/plan` devuelve pasos, contornos y resumen del trabajo, y los contornos colocados (`placed_contours`), para que Ejecutar pueda dibujar el avance tras recargar la página. El registro guarda también la mesa del dry-run (tamaño, puntos, `tool_orientation`); un corte real se rechaza con 409 si cambió.
- **Colocación compartida:** `POST /api/documents/{id}/placed {placement}` devuelve `{contours, bounds, fits_table}` con la misma función que usa el plan, para que el cliente no duplique la matemática.
- **Parada de celda enclavada:** `Executor.halt_all` sube un contador de paradas; `start(job_id, config, stop_count=...)` rechaza el trabajo si el contador cambió (`CellStopped`, 409 «Se pidió parar la celda; reintente.»). `halt_all([])` no declara `output_off=True` (la API pasa `empty_ok`: sin láser configurado ni salidas usadas no hay nada que apagar y no bloquea). `lock_cell(reason)` bloquea la celda a mano; el arranque la bloquea si `outputs.json` no se puede leer (reinicie el servidor tras repararlo). Un `recipes.json` dañado ya no bloquea: las salidas de las recetas no se apagan ni se exigen.
- **Cola:** con `FARINO_ROBOT=fairino` el valor por defecto de `QUEUE_MODE` es `drain` hasta medir `mc_queue_len` (R2). La vigilancia de movimiento no depende de `queue_len`: usa «hay destino pendiente» y paquetes nuevos.
- **Estados:** `JobState` incluye `resuming`. Los eventos y respuestas de trabajo llevan `dry_run`, `output_off` y `reason`. El cliente trata los eventos `type:"skipped"` como parte de la secuencia.
- **WebSocket:** los eventos `robot` se unen por cliente (queda solo el último) para que un cliente lento no reciba estados antiguos.

## Contrato de paro, jog y láser (servidor → web)

Esta sección fija el contrato que consume la web. Los nombres de campo son los del código.

**Paro sin enclavamiento.** `POST /robot/stop` no obliga a rearmar la celda: el operador puede volver a mover el brazo cuando quiera, salvo que una salida no se haya confirmado apagada (entonces la celda queda bloqueada hasta `POST /robot/unlock`). No existe «Rearmar celda».

**Jog y época (`epoch`).** El servidor mantiene un contador de época. Cada parada (`POST /robot/stop`, `POST /robot/jog/stop`, parada de un trabajo, `unlock`, arranque) la sube, marca la pulsación interrumpida y cancela el jog activo; sea cual sea el dispositivo que la pide. Respuesta de `POST /robot/jog` aceptado:

```json
{"ok": true, "epoch": 3}
```

- Cuerpo: `{axis, direction, speed, epoch?, start?}`. `start: true` marca la primera petición de cada pulsación nueva (la web lo manda siempre en la primera petición). Su `epoch` se ignora y la respuesta devuelve la época actual.
- Una petición sin `start` con `epoch` tras un silencio de más de 300 ms se rechaza con `jog_expired`. Para reanudar hace falta `start: true`.
- Una renovación (dentro de los 300 ms de la anterior aceptada) con `epoch` distinto del actual, o cualquier petición con `epoch` (o renovación sin él) de una pulsación interrumpida por una parada (`/robot/stop`, `/robot/jog/stop`, `/jobs/{id}/stop`), se rechaza con `jog_cancelled`, incluida una renovación en vuelo que llega después de `jog/stop`. Tras una parada solo `start: true` reabre el jog.

```json
HTTP 409
{"detail": {"code": "jog_cancelled", "message": "El jog se canceló por una parada. Suelte y vuelva a pulsar"}}
{"detail": {"code": "jog_expired", "message": "El jog expiró por falta de renovación. Suelte y vuelva a pulsar"}}
```

- Compatibilidad: las peticiones sin `start` ni `epoch` (clientes antiguos) se tratan como antes: una renovación dentro de la ventana sigue, y una petición tras el silencio es una pulsación nueva. Esto deja abierto el hueco para esos clientes; la web nueva manda `epoch` o `start` y queda cubierta.
- `POST /robot/jog/stop` nunca falla por época ni por titular: lo puede llamar cualquier dispositivo y corta el jog del titular.

**Parada.** `POST /robot/stop` devuelve el estado de `GET /robot/status` más:

```json
{"halt": {"output_off": true, "job_id": null}, "cell_locked": false}
```

`output_off` es true solo si la telemetría fresca posterior al apagado confirma la salida en 0; sin evidencia fresca es false (y la celda se bloquea). `job_id` es el trabajo que se paró, o null. Es repetible sin riesgo: repetir la parada vuelve a apagar y confirmar las salidas. No devuelve siempre el mismo `job_id`: si el trabajo termina entre dos paradas, la segunda da `job_id: null`. `POST /jobs/{id}/stop` con un id desconocido o caducado también hace la parada y responde con su resultado (`{"job_id": id, "state": null, "output_off": …, "reason": …, "cell_locked": …}`), no 404.

**Estado del robot (`GET /robot/status` y evento WS `{"type":"robot","state":{...}}`).** Campos nuevos además de la telemetría, `stale` y `stale_for_s`:

```json
{
  "laser_output": {"port": 3, "kind": "ctrl"},
  "laser_on": false,
  "output_unconfirmed": false,
  "cell_locked": false,
  "cell_reason": null,
  "current_job_id": "e4f5…",
  "active_tool": "b1c2…",
  "active_tool_recipe_id": "b1c2…"
}
```

- `output_unconfirmed` es true cuando la celda está bloqueada porque una salida no se confirmó apagada, tenga o no trabajo activo. Vuelve a false al desbloquear con éxito.
- `active_tool` es el id de la receta de herramienta aplicada al robot (o null). `active_tool_recipe_id` es el mismo valor, por compatibilidad.
- `laser_on` es true/false solo con telemetría fresca y con el láser configurado. En otro caso (sin configurar, sin conexión o `stale`) es null.

**Láser (una sola salida configurable).**

- `GET /api/robot/laser-output` → `{"port": 3, "kind": "ctrl"}` o `null`. `kind` es `ctrl` (caja de control) o `tool` (herramienta).
- `PUT /api/robot/laser-output` con `{"port": 3, "kind": "ctrl"}` guarda la salida en `table.json` y devuelve el estado completo del robot (`/robot/status`). Valida el rango (`ctrl` 0 a 15, `tool` 0 a 1) y los tipos de forma estricta (`port` entero, `kind` exactamente `ctrl` o `tool`; 422 si no). Se rechaza con 409 si hay un trabajo activo, si la celda está bloqueada (una salida sin confirmar: desbloquee primero) o si `table.json` está dañado. La salida se registra en `outputs.json` antes de guardarse, para que se apague al arrancar.
- Las salidas a apagar y a exigir en `unlock` (`halt_tools`) son el láser configurado y las de `outputs.json`; los puertos de las recetas de herramienta ya no cuentan. La verificación de apagado al empezar, pausar, terminar o parar un trabajo (`_outputs`) cubre solo la salida del láser; la parada de celda (`halt_all`) incluye las dos (láser y `outputs.json`).
- Sin salida del láser configurada, `POST /api/jobs/plan` (si el plan tiene contornos) y `POST /api/jobs/{id}/run` (simular o cortar) responden 409: «La salida del láser no está configurada. Defínala en Mesa.». El desplazamiento (jog) sigue funcionando.
- Estado del trabajo actual: `current_job_id` en `GET /api/robot/status` y en el evento WS `robot` es el trabajo en marcha o, si no hay, el último planeado (o null). `GET /api/jobs/current` → `{"job_id": id|null}` con el mismo criterio. Así un dispositivo que solo mira descubre el plan y puede pedir `GET /api/jobs/{id}/plan`.

**Calibración y herramienta.** `POST /api/table/calibrate` acepta `tool_recipe_id` opcional. Si viene y no es la herramienta activa (`active_tool`), responde:

```json
HTTP 409
{"detail": "La herramienta activa no es la elegida. Aplique la herramienta y vuelva a capturar los puntos"}
```

No se aplica la herramienta en silencio: antes hay que llamar a `POST /api/robot/tool`. Sin `tool_recipe_id`, la calibración usa la activa.

**Plan.** Un trabajo planeado y no lanzado muestra `"dry_run": null` (no `false`). Un corte real con la mesa cambiada desde el plan responde 409 «La mesa cambió desde que se planeó. Vuelva a planear y a simular.»

**Mensajes.** Todos los mensajes de error para el usuario están en español y no incluyen texto de excepción crudo.

## Puesto único de control

Un solo dispositivo controla el corte a la vez. Los demás miran. Stop es de todos.

**Identificación.** Cada pestaña o dispositivo genera un id aleatorio y lo manda en la cabecera `X-Client-Id` de todas sus peticiones HTTP, y en el WebSocket como `?client=<id>`.

**Titular (lease).** Lo guarda `api/session.py` en memoria, con un solo lock. `GET /api/session`:

```json
{"controller": {"client_id": "a1b2", "label": "Tableta del taller", "since": 1795071509.75, "is_you": false}, "you_are_controller": false}
```

`controller` es null si el puesto está libre. `controller.is_you` y `you_are_controller` se calculan para el dispositivo que pregunta (en el WebSocket, por conexión). `client_id` se sigue publicando.

**Reclamar y soltar.**

- `POST /api/session/claim` con cuerpo opcional `{"label"?: str, "force"?: bool}` (la etiqueta tiene 60 caracteres como máximo). Toma el control si está libre, si ya es tuyo, o si el titular no tiene WebSocket conectado y ha pasado la gracia. Respuesta 200: `{"controller": {...}, "you_are_controller": true}`.
- Si otro dispositivo controla con WebSocket abierto, o en gracia, responde 409:

```json
{"detail": {"code": "controller_busy", "message": "Otro dispositivo controla el corte («Tableta del taller»). Pida que lo suelte.", "controller": {"client_id": "a1b2", "label": "Tableta del taller", "since": 1795071509.75}}}
```

- Con `force: true` se toma el control aunque esté ocupado, solo si no hay jog activo. Con jog activo, 409 `controller_busy_jog` («El otro dispositivo está moviendo el brazo. Inténtelo cuando termine.»).
- Con trabajo activo, cualquier reclamación de quien no es titular responde 409 `controller_busy_job`, con `force` o sin él. Excepciones: el último titular puede reclamar si el puesto quedó sin titular, y cualquiera puede reclamar si el titular lleva más de 60 s sin WebSocket con el trabajo en pausa:

```json
{"detail": {"code": "controller_busy_job", "message": "Hay un trabajo activo: no se puede tomar el control.", "controller": {...}}}
```

- `POST /api/session/release` libera si eres el titular (si no, responde el estado sin cambios). Con trabajo activo responde 409 `job_busy` («Hay un trabajo activo: no se puede soltar el control…»): un trabajo en curso nunca queda sin nadie que lo pause o pare.

**Peticiones que cambian estado.** Todo `POST`, `PUT`, `PATCH` y `DELETE` de `/api/` exige ser el titular. Si no lo eres, 409:

```json
{"detail": {"code": "not_controller", "message": "Este dispositivo está en modo solo vista: controla otro dispositivo.", "controller": {...}}}
```

- Si no hay titular, la primera petición que cambia estado con `X-Client-Id` lo reclama automáticamente (sigue la regla de trabajo activo).
- Sin `X-Client-Id`, una petición que cambia estado responde 400: `{"detail": "Falta el identificador del dispositivo"}`.
- Siempre permitidas a cualquiera: todos los `GET`, `POST /api/robot/stop`, `POST /api/robot/jog/stop`, `POST /api/jobs/{id}/stop`, `POST /api/session/claim|release`, y `POST /api/documents/{id}/placed`. Parar no cambia quién controla. `placed` es una vista calculada: no reclama el control. Una ruta que no existe (404/405) o una petición con datos no válidos (422) tampoco reclaman el control automáticamente.
- `POST /api/jobs/plan` sí cambia estado (guarda el plan) y exige ser el titular. Un dispositivo que solo mira ve el plan con `GET /api/jobs/current` y `GET /api/jobs/{id}/plan`.

**Desconexión y gracia.** Cuando se cierra el último WebSocket del titular, la liberación se programa a 5 s (`DISCONNECT_GRACE_S`). Si el mismo id vuelve a conectar antes, el control se conserva. Mientras dura la gracia, otro dispositivo recibe `controller_busy`. Con un trabajo activo la gracia no libera el control.

**Evento WebSocket.** `{"type": "session", "controller": {...}|null, "you_are_controller": bool, "seq": n}`. Se emite al conectar cada conexión (con su propio `you_are_controller`), al cambiar el titular, al cambiar solo su etiqueta y al liberarlo por gracia. `controller.is_you` y `you_are_controller` se calculan por conexión.

**Registro.** Reclamar, soltar, reclamar por la fuerza, reclamación automática y liberación por gracia se escriben en el log del servidor.

## Hitos

1. **H1 Núcleo geométrico:** `geometry/` completo, `cell/table.py`.
2. **H2 Recetas, traductor y ejecutor:** `recipes/`, `planning/`, `robot/`, `job/`.
3. **H3 API:** `api/`, `app.py`, almacenamiento en `data/`.
4. **H4 Frontend:** estructura, tipos, cliente, las cinco pantallas.
5. **H5 Integración:** servidor y web juntos con `FakeRobot`, flujo completo de punta a punta.
