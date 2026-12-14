import type {
  CalibrateRequest,
  CalibrateResult,
  ContourPatch,
  CutDocument,
  DrawSpec,
  DxfUnits,
  JobPlanDetail,
  JogResponse,
  LaserOutput,
  OutputTestResult,
  SessionController,
  SessionInfo,
  StopResponse,
  JobStatus,
  JogAxis,
  MaterialRecipe,
  PlacedPreview,
  Placement,
  PlanRequest,
  PlanResponse,
  PoseFrame,
  TcpCalibrationResult,
  RobotStatus,
  TableConfig,
  ToolRecipe,
  Vec6,
} from '@/types'
import { clientId } from '@/client-id'

const BASE = '/api'
const DEFAULT_TIMEOUT_MS = 8000
// La parada espera al hilo del robot: un corte lento no debe parecer un fallo.
const STOP_TIMEOUT_MS = 6000
export const STOP_UNCONFIRMED_MESSAGE = 'Parada enviada, estado sin confirmar.'
const PLAN_EXPIRED_MESSAGE = 'El plan caducó; vuelva a planear.'
const JOB_NOT_FOUND_MESSAGE = 'Trabajo no encontrado.'

const FALLBACK_BY_STATUS: Record<number, string> = {
  404: 'No encontrado.',
  409: 'El estado actual no permite esta acción.',
  422: 'Hay un dato no válido. Revise los valores e inténtelo de nuevo.',
  423: 'Celda bloqueada.',
  500: 'Error interno del servidor.',
  503: 'El robot o el almacenamiento no están disponibles.',
}

export class ApiError extends Error {
  readonly status: number
  // Vencimiento de la espera: el servidor puede haber actuado igual.
  readonly timedOut: boolean
  // Código de error del servidor cuando lo manda (p. ej. «jog_cancelled», «not_controller»).
  readonly code: string | null
  // Titular del control cuando el servidor lo manda en un 409 de control.
  readonly controller: SessionController | null

  constructor(
    status: number,
    message: string,
    timedOut = false,
    code: string | null = null,
    controller: SessionController | null = null,
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.timedOut = timedOut
    this.code = code
    this.controller = controller
  }
}

// Textos fijos para los códigos de control: el operador no ve mensajes técnicos del servidor.
const CONTROL_CODE_MESSAGE: Record<string, string> = {
  not_controller: 'Este dispositivo está en modo solo vista: controla otro dispositivo.',
  controller_busy: 'Otro dispositivo controla el corte.',
  controller_busy_job: 'Hay un trabajo en curso: no se puede tomar el control ahora.',
  controller_busy_jog: 'El otro dispositivo está moviendo el brazo (jog): no se puede tomar el control ahora.',
  jog_expired: 'Suelte y vuelva a pulsar.',
}

// Se avisa a quien escuche cuando el servidor rechaza una orden por no ser el titular (para refrescar la sesión).
// Recibe el titular que el servidor mandó en el 409, si lo mandó.
type NotControllerListener = (holder: SessionController | null) => void
const notControllerListeners = new Set<NotControllerListener>()
export function onNotController(listener: NotControllerListener): () => void {
  notControllerListeners.add(listener)
  return () => {
    notControllerListeners.delete(listener)
  }
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : 'Error desconocido.'
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

interface SendInit {
  json?: unknown
  form?: FormData
  timeoutMs?: number
  // Texto para un 404 sin `detail` útil; el `detail` del servidor siempre gana.
  notFound?: string
}

// Cabecera con el id de esta pestaña: el servidor decide por ella quién controla la celda.
function requestHeaders(hasJson: boolean): Record<string, string> {
  return hasJson ? { 'X-Client-Id': clientId(), 'Content-Type': 'application/json' } : { 'X-Client-Id': clientId() }
}

async function send<T>(method: Method, path: string, init: SendInit = {}): Promise<T> {
  const hasJson = init.json !== undefined
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), init.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(BASE + path, {
      method,
      headers: requestHeaders(hasJson),
      body: init.form ?? (hasJson ? JSON.stringify(init.json) : undefined),
      signal: controller.signal,
    })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new ApiError(0, 'El servidor no respondió a tiempo.', true)
    }
    throw new ApiError(0, 'No hay conexión con el servidor.')
  } finally {
    window.clearTimeout(timer)
  }
  if (!res.ok) {
    const { message, code, controller: holder } = await errorOf(res, init.notFound)
    if (code === 'not_controller' || code === 'controller_busy') {
      notControllerListeners.forEach((listener) => listener(holder))
    }
    throw new ApiError(res.status, message, false, code, holder)
  }
  const text = await res.text()
  return (text.length === 0 ? undefined : JSON.parse(text)) as T
}

// Fragmentos típicos de mensajes técnicos en inglés: nunca se muestran al operador.
const ENGLISH_LEAK =
  /Value error|Input should|field required|Field required|Traceback|\bException\b|\b(?:not found|internal server error|bad request|unprocessable entity|method not allowed|service unavailable|none ?type|key ?error|type ?error)\b/i

const isSpanish = (text: string) => text.trim().length > 0 && !ENGLISH_LEAK.test(text)

function detailCode(detail: unknown): string | null {
  if (typeof detail === 'object' && detail !== null) {
    const code = (detail as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return null
}

interface ErrorBody {
  message: string
  code: string | null
  controller: SessionController | null
}

// Titular de un 409 de control: `detail.controller` con client_id, label y since.
function controllerOf(detail: unknown): SessionController | null {
  if (typeof detail !== 'object' || detail === null) return null
  const holder = (detail as { controller?: unknown }).controller
  if (typeof holder !== 'object' || holder === null) return null
  const { client_id, label, since } = holder as Record<string, unknown>
  if (typeof client_id !== 'string') return null
  return {
    client_id,
    label: typeof label === 'string' ? label : '',
    since: typeof since === 'string' || typeof since === 'number' ? since : '',
  }
}

// Mensaje y código de un cuerpo de error. `detail` puede ser texto, `{message, code}` o una lista de
// validación de FastAPI; solo el texto en español llega al operador, el resto usa el mensaje por estado.
export function messageFromBody(body: unknown, fallback: string): ErrorBody {
  const record = typeof body === 'object' && body !== null ? (body as { detail?: unknown; code?: unknown }) : {}
  const code = typeof record.code === 'string' ? record.code : detailCode(record.detail)
  const controller = controllerOf(record.detail)
  if (code !== null && CONTROL_CODE_MESSAGE[code]) return { message: CONTROL_CODE_MESSAGE[code], code, controller }
  const { detail } = record
  if (typeof detail === 'string' && isSpanish(detail)) return { message: detail, code, controller }
  if (typeof detail === 'object' && detail !== null) {
    const message = (detail as { message?: unknown }).message
    if (typeof message === 'string' && isSpanish(message)) return { message, code, controller }
  }
  return { message: fallback, code, controller }
}

async function errorOf(res: Response, notFound?: string): Promise<ErrorBody> {
  const fallback =
    res.status === 404 && notFound ? notFound : (FALLBACK_BY_STATUS[res.status] ?? `Error ${res.status} del servidor.`)
  try {
    return messageFromBody(await res.json(), fallback)
  } catch {
    // Respuesta sin JSON: se usa el texto por estado.
    return { message: fallback, code: null, controller: null }
  }
}

async function detailOf(res: Response, notFound?: string): Promise<string> {
  return (await errorOf(res, notFound)).message
}

// Órdenes de movimiento: si vence la espera, el servidor pudo ejecutar la orden igual.
const ORDER_TIMEOUT_MESSAGE = 'La orden puede haberse ejecutado; revise el estado.'

async function orderSent<T>(pending: Promise<T>): Promise<T> {
  try {
    return await pending
  } catch (e) {
    if (e instanceof ApiError && e.timedOut) throw new ApiError(0, ORDER_TIMEOUT_MESSAGE, true)
    throw e
  }
}

const json = (body: unknown) => ({ json: body })
const enc = encodeURIComponent

// Nombre de descarga del DXF: el del documento, sin caracteres no válidos en archivos.
export function dxfFileName(name: string): string {
  const base = name
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.dxf$/i, '')
    .slice(0, 120)
    .trim()
  return `${base || 'documento'}.dxf`
}

export const api = {
  // Control de la celda: quién manda. GET no pide control; claim/release son los únicos cambios de titular.
  session: {
    get(): Promise<SessionInfo> {
      return send('GET', '/session')
    },
    // Sin force, toma el control si está libre o es de un dispositivo desconectado. Con force, solo sin trabajo.
    claim(options: { label?: string; force?: boolean } = {}): Promise<SessionInfo> {
      return send('POST', '/session/claim', json(options))
    },
    release(): Promise<SessionInfo> {
      return send('POST', '/session/release')
    },
  },

  documents: {
    upload(file: File, units: DxfUnits = 'auto'): Promise<CutDocument> {
      const form = new FormData()
      // Campo multipart «file», el que espera POST /documents.
      form.append('file', file)
      // El servidor no acepta 'auto': sin campo, lee las unidades del archivo.
      if (units !== 'auto') form.append('units', units)
      return send('POST', '/documents', { form })
    },
    // Sin nombre, el servidor usa «Documento nuevo».
    createEmpty(name?: string): Promise<CutDocument> {
      return send('POST', '/documents/empty', json({ name }))
    },
    get(id: string): Promise<CutDocument> {
      return send('GET', `/documents/${enc(id)}`)
    },
    addContour(id: string, draw: DrawSpec): Promise<CutDocument> {
      return send('POST', `/documents/${enc(id)}/contours`, json(draw))
    },
    patchContour(id: string, contourId: string, patch: ContourPatch): Promise<CutDocument> {
      return send('PATCH', `/documents/${enc(id)}/contours/${enc(contourId)}`, json(patch))
    },
    remove(id: string): Promise<void> {
      return send('DELETE', `/documents/${enc(id)}`)
    },
    // Contornos colocados y ajuste a la mesa, con la misma matemática que el plan.
    // Con recetas por capa, fits_cut mira solo las capas que se cortan.
    placed(id: string, placement: Placement, layerRecipes?: Record<string, string>): Promise<PlacedPreview> {
      return send('POST', `/documents/${enc(id)}/placed`, json({ placement, layer_recipes: layerRecipes }))
    },
    // El servidor pone el id en Content-Disposition: el nombre se fuerza desde el cliente con un blob.
    async exportDxf(id: string, name: string): Promise<void> {
      let res: Response
      try {
        res = await fetch(`${BASE}/documents/${enc(id)}/export.dxf`, { headers: requestHeaders(false) })
      } catch {
        throw new ApiError(0, 'No hay conexión con el servidor.')
      }
      if (!res.ok) throw new ApiError(res.status, await detailOf(res))
      const url = URL.createObjectURL(await res.blob())
      const link = window.document.createElement('a')
      link.href = url
      link.download = dxfFileName(name)
      link.click()
      // Revocar en el mismo turno puede cancelar la descarga en algunos navegadores.
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    },
  },

  table: {
    get(): Promise<TableConfig> {
      return send('GET', '/table')
    },
    save(table: TableConfig): Promise<TableConfig> {
      return send('PUT', '/table', json(table))
    },
    calibrate(request: CalibrateRequest): Promise<CalibrateResult> {
      return send('POST', '/table/calibrate', json(request))
    },
  },

  robot: {
    status(): Promise<RobotStatus> {
      return send('GET', '/robot/status')
    },
    // Parada de la celda: no depende de un job_id. Puede volver con el trabajo aún «cutting».
    async stop(): Promise<StopResponse> {
      try {
        return await send<StopResponse>('POST', '/robot/stop', { timeoutMs: STOP_TIMEOUT_MS })
      } catch (e) {
        if (e instanceof ApiError && e.timedOut) throw new ApiError(0, STOP_UNCONFIRMED_MESSAGE, true)
        throw e
      }
    },
    pose(frame: PoseFrame = 'table'): Promise<Vec6> {
      return send('GET', `/robot/pose?frame=${enc(frame)}`)
    },
    // `start` solo en la primera petición de cada pulsación; `epoch` en las renovaciones. Sin ninguno de los dos,
    // el servidor responde 409 «jog_cancelled» si ya se cortó.
    // `step`: lo máximo que recorre la pulsación (mm o grados); sin él, el servidor usa su paso por defecto.
    jog(
      axis: JogAxis,
      direction: 1 | -1,
      speed: number,
      options: { start?: boolean; epoch?: number; step?: number } = {},
    ): Promise<JogResponse> {
      return send(
        'POST',
        '/robot/jog',
        json({
          axis,
          direction,
          speed,
          ...(options.start ? { start: true } : {}),
          ...(options.epoch === undefined ? {} : { epoch: options.epoch }),
          ...(options.step === undefined ? {} : { step: options.step }),
        }),
      )
    },
    jogStop(): Promise<void> {
      return send('POST', '/robot/jog/stop')
    },
    // Salida única del láser: null si no está configurada.
    laserOutput(): Promise<LaserOutput | null> {
      return send('GET', '/robot/laser-output')
    },
    setLaserOutput(output: LaserOutput): Promise<RobotStatus> {
      return send('PUT', '/robot/laser-output', json(output))
    },
    // Enciende la salida medio segundo y la apaga. seen_on: la telemetría la vio encendida.
    outputTest(output: LaserOutput): Promise<OutputTestResult> {
      return send('POST', '/robot/output-test', json(output))
    },
    tool(toolRecipeId: string): Promise<RobotStatus> {
      return send('POST', '/robot/tool', json({ tool_recipe_id: toolRecipeId }))
    },
    connect(): Promise<RobotStatus> {
      return send('POST', '/robot/connect')
    },
    // Quita el bloqueo de celda tras una confirmación del operador.
    unlock(): Promise<RobotStatus> {
      return send('POST', '/robot/unlock')
    },
  },

  recipes: {
    materials: {
      list(): Promise<MaterialRecipe[]> {
        return send('GET', '/recipes/materials')
      },
      create(recipe: Omit<MaterialRecipe, 'id'>): Promise<MaterialRecipe> {
        return send('POST', '/recipes/materials', json(recipe))
      },
      update(id: string, recipe: Omit<MaterialRecipe, 'id'>): Promise<MaterialRecipe> {
        return send('PUT', `/recipes/materials/${enc(id)}`, json(recipe))
      },
      remove(id: string): Promise<void> {
        return send('DELETE', `/recipes/materials/${enc(id)}`)
      },
    },
    tools: {
      list(): Promise<ToolRecipe[]> {
        return send('GET', '/recipes/tools')
      },
      create(recipe: Omit<ToolRecipe, 'id'>): Promise<ToolRecipe> {
        return send('POST', '/recipes/tools', json(recipe))
      },
      update(id: string, recipe: Omit<ToolRecipe, 'id'>): Promise<ToolRecipe> {
        return send('PUT', `/recipes/tools/${enc(id)}`, json(recipe))
      },
      remove(id: string): Promise<void> {
        return send('DELETE', `/recipes/tools/${enc(id)}`)
      },
      // Offset del TCP a partir de poses de la brida tocando la misma referencia; no guarda nada.
      calibrateTcp(poses: Vec6[], perpendicular: Vec6 | null): Promise<TcpCalibrationResult> {
        return send('POST', '/recipes/tools/calibrate-tcp', json({ poses, perpendicular }))
      },
    },
  },

  jobs: {
    // POST /jobs/plan: crea el plan y devuelve su job_id.
    createPlan(body: PlanRequest): Promise<PlanResponse> {
      return send('POST', '/jobs/plan', json(body))
    },
    // GET /jobs/{id}/plan: pasos, contornos y contornos colocados del plan.
    plan(jobId: string): Promise<JobPlanDetail> {
      return send('GET', `/jobs/${enc(jobId)}/plan`, { notFound: PLAN_EXPIRED_MESSAGE })
    },
    // Último trabajo planeado o activo del titular; null si no hay.
    async current(): Promise<{ job_id: string | null }> {
      const body = await send<{ job_id?: string | null } | undefined>('GET', '/jobs/current')
      return { job_id: typeof body?.job_id === 'string' ? body.job_id : null }
    },
    get(id: string): Promise<JobStatus> {
      return send('GET', `/jobs/${enc(id)}`, { notFound: JOB_NOT_FOUND_MESSAGE })
    },
    run(id: string, dryRun: boolean): Promise<JobStatus> {
      return orderSent(send('POST', `/jobs/${enc(id)}/run`, { ...json({ dry_run: dryRun }), notFound: PLAN_EXPIRED_MESSAGE }))
    },
    stop(id: string): Promise<JobStatus> {
      return send('POST', `/jobs/${enc(id)}/stop`, { notFound: JOB_NOT_FOUND_MESSAGE })
    },
    pause(id: string): Promise<JobStatus> {
      return orderSent(send('POST', `/jobs/${enc(id)}/pause`, { notFound: JOB_NOT_FOUND_MESSAGE }))
    },
    resume(id: string): Promise<JobStatus> {
      return orderSent(send('POST', `/jobs/${enc(id)}/resume`, { notFound: JOB_NOT_FOUND_MESSAGE }))
    },
  },
}
