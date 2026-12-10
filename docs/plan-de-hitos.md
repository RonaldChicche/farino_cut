# Plan de hitos de Farino Cut

Estado al 19 nov 2026. Diagramas y arquitectura: https://claude.ai/artifact/1Wcdm5ck6dATMiPp3Ms2vr. Contratos: `especificacion.md`.

## Resumen: 5 hitos de software y 4 etapas con el robot

Los agentes pueden hacer los 5 hitos de software. Las 4 etapas con el robot las haces tú en el taller, con el FR10 delante. Nada de lo que se probó hasta ahora tocó un robot real.

| | Qué | Quién | Estado |
|---|---|---|---|
| H1 | Núcleo geométrico: leer DXF, unir contornos, orden de corte, colocación, dibujo rápido, marco de la mesa con 3 puntos | Agentes | Hecho |
| H2 | Recetas, traductor (contornos → pasos), robot falso, adaptador del FR10 (borrador), ejecutor | Agentes | Hecho |
| H3 | API: documentos, mesa y calibración, recetas, robot, trabajos, WebSocket y puesto único de control | Agentes | Hecho |
| H4 | Interfaz: base y las cinco pantallas, con modo solo vista | Agentes | Hecho |
| H5 | Integración: servidor y web juntos con robot falso, flujo completo, comprobación en navegador | Agentes | Hecho; falta la prueba final en navegador |
| R1 | Conectar al FR10, jog, tool, calibrar la mesa con 3 puntos | Tú con apoyo | Pendiente |
| R2 | Mediciones sin láser y en alto (lista de 12, en estado-y-continuacion.md) | Tú con apoyo | Pendiente |
| R3 | Vigilante de hardware del láser (relé o placa) | Quien cablea | Pendiente, obligatorio antes del láser |
| R4 | Primer corte real en material de desecho, ajuste de recetas | Tú | Pendiente |

## Cómo se trabaja cada hito

1. Haiku escribe contra la especificación, con pruebas.
2. Sonnet revisa sin editar, reproduce los defectos con scripts.
3. Haiku corrige los hallazgos.
4. Opus revisa el hito completo y da un veredicto (LISTO, LISTO CON CAMBIOS, NO LISTO).
5. Haiku aplica los cambios obligatorios del veredicto.

Hasta ahora, cada revisión de Sonnet y de Opus encontró defectos reales, incluidos varios que dejaban el láser encendido. La revisión es la parte que más valor ha dado.

## Detalle por hito

### H1 Núcleo geométrico (hecho)
- Entradas: LINE, ARC, CIRCLE, LWPOLYLINE y POLYLINE con bulge, SPLINE y ELLIPSE aplanados, bloques (INSERT y MINSERT), unidades del DXF, capas apagadas o invisibles omitidas.
- Contornos: unión por extremos, orientación, profundidad de anidamiento (agujeros antes que exterior).
- Mesa: marco desde 3 puntos con validaciones (mesa espejada, puntos casi alineados).
- 24 pruebas. Revisado por Sonnet y Opus, cambios aplicados.
- Falta: nada pendiente conocido. No hubo una segunda pasada de Opus tras sus cambios obligatorios.

### H2 Recetas, traductor y ejecutor (hecho)
- Recetas de material y de herramienta, en JSON con escritura atómica.
- Traductor: ciclo por contorno (lift, travel, plunge, encender, esperar, cortar, apagar, subir), blend según tangencia, círculos como dos arcos de 180°, contornos abiertos solo con confirmación.
- Ejecutor: un trabajo a la vez, idempotente por `(job_id, dry_run)`, cola de 3 órdenes con `mc_queue_len`, barreras antes de encender, verificación de la salida con telemetría fresca, vigilancia de movimiento, stop y `halt_all`, celda bloqueada si la salida no se confirma apagada.
- Adaptador del FR10: borrador sin probar contra el robot real.
- 68 pruebas. Revisado por Sonnet (partes A y B) y Opus (hito).
- Falta: una segunda revisión de Sonnet sobre los cambios de seguridad aplicados tras Opus. Sin ella, esos cambios solo tienen las pruebas de Haiku.

### H3 API (hecho)
- Documentos: subir DXF, dibujo rápido, mover, rotar o borrar contornos, exportar DXF.
- Mesa: tamaño y calibración, envía el marco al robot.
- Recetas: altas, bajas y cambios.
- Robot: estado, pose, jog, `POST /robot/stop` sin necesitar el trabajo, desbloqueo de la celda.
- Trabajos: planear, simular, cortar, pausar, reanudar, parar.
- WebSocket: eventos numerados que no bloquean al ejecutor.
- Seguridad de arranque y cierre: apagar todas las salidas.
- Revisado por Sonnet y Opus (dos rondas), correcciones aplicadas por Sonnet. 235 pruebas.
- Añadido tras decisiones del dueño: salida única del láser configurable, puesto único de control (solo vista para los demás), Stop desde cualquier dispositivo que corta también el jog, sin «rearmar celda».

### H4 Interfaz
- Base hecha: tipos, cliente de API y WebSocket, estado, lienzo SVG con zoom, estructura con botón Stop siempre visible, cinco pantallas vacías. Revisada por Sonnet, correcciones aplicadas. No revisada aún por Opus.
- Pantallas pendientes:
  1. Documento: ver contornos y capas, editar, dibujo rápido con medidas.
  2. Mesa: tamaño y asistente de 3 puntos con jog.
  3. Colocar: la pieza sobre la mesa a escala, desplazar y rotar con valores y arrastre, aviso si no cabe.
  4. Recetas: material y herramienta.
  5. Ejecutar: vista previa, «Reproducir sin láser», «Cortar» con confirmación, pausa y stop, monitoreo hecho/en curso/pendiente con la posición del TCP, tiempo restante, estado de la salida y del paro.
- Esto es lo más grande que queda. Se divide en dos o tres entregas para que cada revisión sea manejable.

### H5 Integración
- Servidor y web juntos con el robot falso y un DXF real tuyo.
- Flujo completo: abrir, colocar, planear, simular, cortar, parar a mitad.
- Revisión en navegador en escritorio y móvil, tema claro y oscuro.
- Servir el build de la web desde FastAPI y dejar instrucciones de arranque para el taller.
- Revisión final de Opus del conjunto.

## Etapas con el robot

### R1 Conectar y calibrar
- El SDK v2.1.6 (firmware 3.8.6) ya está en `fr10_programming/edge/vendor/fairino/`; apuntar `FARINO_SDK_PATH` ahí y comprobar que cada función usada exista con la firma esperada.
- Jog, definir el tool, calibrar la mesa con 3 puntos y comparar con `ComputeWObjCoordWithPoints`.

### R2 Mediciones sin láser y en alto (lista priorizada de Opus)
1. Un `MoveL` con `user` distinto de 0: ¿llega al punto del marco de la mesa? ¿En qué marco viene `tl_cur_pos`?
2. `mc_queue_len` con 5 `MoveL` seguidos y `blendR ≥ 0`: ¿sube de 0? Si no, usar `QUEUE_MODE=drain`.
3. Fallo a mitad de cola (punto inalcanzable o límite articular): `main_code`, `sub_code`, si se vacía la cola y cuánto tarda en verse.
4. `SetDO` con `block` 0 y 1: latencia hasta que aparece en el paquete, en movimiento, en pausa y tras `StopMotion`.
5. `PauseMotion` y `ResumeMotion`, quieto y en movimiento: valores de `robot_state` y distancia de frenado.
6. `StopMotion` y `SetDO(0)` desde otro hilo con un `MoveL` en curso, y un segundo proxy al puerto 20003.
7. Desconectar el cable con órdenes en cola: cuántas se completan, cuánto bloquean las llamadas.
8. Velocidad real (`actual_TCP_CmpSpeed`) con `velAccParamMode=1`, en un cuadrado y un círculo, y caídas de velocidad con blend 0,05 y 0,5. Decide si el blend alcanza o hay que pasar a `ServoCart`.
9. Frecuencia de los paquetes de estado y lecturas de pose corruptas.

### R3 Vigilante de hardware del láser
- Una placa o relé temporizado en la cadena de habilitación del láser. El servidor le manda un latido solo mientras recibe estado fresco del robot. Sin latido, corta el láser en menos de 300 ms.
- Es la protección ante caída de red, servidor colgado o proceso muerto. El software solo no puede apagar la salida en esos casos.
- No se enciende el láser real sin esto.

### R4 Primer corte real
- Material de desecho, formas simples (cuadrado, círculo).
- Ajustar avance, espera de perforado y tolerancia de esquina de cada receta.
- Los valores de las recetas de ejemplo no están medidos en el FR10.

## Fuera de alcance por ahora
- Compensación del ancho de corte (kerf). El campo existe en la receta y no se aplica.
- Entrada con lead-in. El campo existe y no se usa.
- Piezas con nivel o relieve, biseles.
- DWG (solo DXF).
- Calibración automática con sensor de fuerza (funciones `FT_*` del SDK).
- Parada por pérdida de comunicación del controlador (se descartó).

## Decisiones del dueño del 19 nov 2026
- Stop también bloquea el jog; no existe «Rearmar celda».
- El láser es una sola salida digital configurable, y de ella sale el indicador.
- Control desde un solo puesto; Stop desde cualquiera; sin atajos de teclado por ahora.

## Riesgos abiertos
- El adaptador del FR10 solo se probó contra un SDK falso. Puede funcionar en el robot falso y no en el real.
- Las pausas entre tramos (0,3 s medidas en el glambot) pueden aparecer también aquí. R2 lo decide.
- Si el SDK queda atrapado en sus reintentos, el stop puede no llegar. Mitigación: el vigilante de hardware.
- Los dos hitos ya cerrados tuvieron cambios después de la última revisión de Opus, sin una pasada final.
