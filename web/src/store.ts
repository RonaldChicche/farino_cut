import { create } from 'zustand'
import { api, ApiError, errorMessage, onNotController } from '@/api'
import { events, type LinkStatus } from '@/ws'
import { laserReading, ROBOT_FRESH_MS } from '@/lib/laser'
import { samePlacement } from '@/lib/placed-view'
import { loadLayerRecipes, pruneLayerRecipes, saveLayerRecipes } from '@/lib/layer-recipes'
import { controlHint, deviceLabel, INITIAL_SESSION, isViewOnly, youAreController, type SessionState } from '@/lib/session-rules'
import { TERMINAL_JOB_STATES } from '@/types'
import type {
  CalibrateRequest,
  ContourPatch,
  CutDocument,
  DrawSpec,
  DxfUnits,
  JobPlanDetail,
  JobStatus,
  LaserOutput,
  MaterialRecipe,
  PlacedView,
  Placement,
  PlanResponse,
  ProgressEvent,
  RobotState,
  RobotStatus,
  ServerEvent,
  SessionController,
  SessionInfo,
  TableConfig,
  ToolRecipe,
} from '@/types'

const DOCUMENT_KEY = 'farino-cut-document'
const PLAN_GONE_MESSAGE = 'El servidor se reinició y el plan ya no existe. Vuelva a planear.'
const TABLE_CHANGED_MESSAGE = 'La mesa cambió desde que se planeó. Vuelva a planear.'
// Alarma reconocida sin trabajo asociado (se reconoció tras reconectar, con la salida sin confirmar).
const NO_JOB_ACK = ''

// Sube con cada cambio de entrada del plan: un plan en vuelo con entradas viejas se descarta.
let planVersion = 0

// Recuerda el documento actual para reabrirlo al recargar; sin id, lo olvida.
function rememberDocument(id: string | null): void {
  try {
    if (id) localStorage.setItem(DOCUMENT_KEY, id)
    else localStorage.removeItem(DOCUMENT_KEY)
  } catch {
    // Sin persistencia: al recargar no se reabre el documento.
  }
}

function savedDocumentId(): string | null {
  try {
    return localStorage.getItem(DOCUMENT_KEY)
  } catch {
    return null
  }
}

// Documento sin recetas guardadas o con las que siguen existiendo. Sin lista de materiales aún, no se poda.
function restoredLayers(documentId: string, materials: MaterialRecipe[]): Record<string, string> {
  const saved = loadLayerRecipes(documentId)
  return materials.length > 0 ? pruneLayerRecipes(saved, materials) : saved
}

// Sube con cada estado de sesión aplicado (evento WS, claim/release, 409): un GET /session más viejo se descarta.
let sessionEpoch = 0

// Una lectura es nueva si llegó un paquete nuevo respecto a la anterior; el servidor marca «stale» si la telemetría se congeló.
const isFreshReading = (prev: RobotState | null, next: RobotState): boolean => {
  if (next.stale) return false
  if (!prev) return true
  // El timestamp es el reloj de cada lectura (cambia aunque el paquete sea el mismo): solo sirve sin contador de paquetes.
  const hasPacketCounter = next.frame_cnt !== undefined || next.packet_time !== undefined
  if (hasPacketCounter) return next.frame_cnt !== prev.frame_cnt || next.packet_time !== prev.packet_time
  return next.timestamp !== prev.timestamp
}

export interface CellState {
  locked: boolean
  reason: string | null
}

// Plan de un trabajo que el servidor no tiene en memoria. `errorStatus` decide si se reintenta al reconectar.
export interface RecoveryState {
  jobId: string
  detail: JobPlanDetail | null
  error: string | null
  errorStatus: number | null
}

export interface StopResult {
  jobId: string | null
  // False: la parada se envió pero el trabajo sigue en curso; se espera el evento terminal.
  confirmed: boolean
  // True solo si la salida está confirmada apagada (por el ejecutor o por la telemetría sin trabajo).
  outputOff: boolean
}

export interface AppState {
  link: LinkStatus
  // Quién controla la celda (ver lib/session-rules). `known` es falso sin respuesta del servidor.
  session: SessionState
  // Pide GET /session y lo guarda; sin esa ruta en el servidor, la sesión queda sin conocer.
  refreshSession: () => Promise<void>
  // Toma el control. Con force, solo sin trabajo activo (lo decide el servidor).
  claimControl: (force?: boolean) => Promise<void>
  releaseControl: () => Promise<void>
  document: CutDocument | null
  table: TableConfig | null
  materialRecipes: MaterialRecipe[]
  toolRecipes: ToolRecipe[]
  placement: Placement
  // Vista colocada del documento actual (contornos y ajuste a la mesa).
  placedView: PlacedView | null
  layerRecipes: Record<string, string>
  // Contornos abiertos que el operador confirmó cortar.
  confirmOpen: string[]
  plan: PlanResponse | null
  robot: RobotState | null
  // performance.now() de la última lectura del robot recibida en este navegador.
  robotAt: number | null
  cell: CellState
  activeJobId: string | null
  activeToolRecipeId: string | null
  tableWarning: string | null
  // Último trabajo planeado o activo del titular (`current_job_id` del servidor); un visor recupera su plan.
  currentJobId: string | null
  refreshCurrentJob: () => Promise<void>
  // Parada pedida y aún sin estado terminal del trabajo.
  stopPending: boolean
  // Sube con cada parada de la celda: el jog local se corta al verlo.
  jogStopSignal: number
  // Hay un jog de mantener pulsado en curso (lo marca useJog).
  jogging: boolean
  setJogging: (jogging: boolean) => void
  // Panel lateral de jog de Mesa (uno solo para las dos calibraciones).
  jogPanelOpen: boolean
  setJogPanelOpen: (open: boolean) => void
  // Salida única del láser configurada en el servidor; null si no hay.
  laserOutput: LaserOutput | null
  loadLaserOutput: () => Promise<void>
  saveLaserOutput: (output: LaserOutput) => Promise<void>
  progress: ProgressEvent | null
  // performance.now() del último progreso recibido: para extrapolar el tiempo entre eventos.
  progressAt: number | null
  // Plan de un trabajo que no está en memoria (tras recargar). Error si el servidor no lo tiene.
  recovery: RecoveryState | null
  // Unidades pedidas en la última importación; null si no hubo ninguna en esta sesión.
  lastImportUnits: DxfUnits | null
  // Alarma «salida no confirmada» reconocida por un desbloqueo exitoso: id del trabajo, o NO_JOB_ACK.
  outputAlarmAckJobId: string | null
  // Trabajo que estaba en curso al caer la conexión y que el servidor ya no conoce.
  lostJobId: string | null
  // Aviso cuando el plan en memoria se descartó porque el servidor ya no lo tiene.
  planNotice: string | null

  startRealtime: () => () => void
  refreshRobot: () => Promise<void>
  // Parada de la celda. Confirmada si el trabajo ya no está en curso.
  stopRobot: () => Promise<StopResult>
  unlockCell: () => Promise<void>
  connectRobot: () => Promise<void>
  applyTool: (toolRecipeId: string) => Promise<void>
  // Reabre el último documento guardado; si ya no existe, olvida la referencia.
  restoreDocument: () => Promise<void>
  loadDocument: (id: string) => Promise<void>
  uploadDocument: (file: File, units: DxfUnits) => Promise<void>
  setDocument: (document: CutDocument) => void
  // Quita el documento de la sesión (tras borrarlo en el servidor) y su plan, colocación y capas.
  clearDocument: () => void
  // Crea un documento vacío («Documento nuevo») y lo deja activo.
  newDocument: () => Promise<void>
  // Crea un documento vacío si no hay ninguno.
  addContour: (draw: DrawSpec) => Promise<void>
  patchContour: (contourId: string, patch: ContourPatch) => Promise<void>
  loadTable: () => Promise<void>
  saveTable: (table: TableConfig) => Promise<void>
  // Devuelve los avisos del servidor (vacío si no hay).
  calibrateTable: (request: CalibrateRequest) => Promise<string[]>
  loadRecipes: () => Promise<void>
  // Con id, actualiza; sin id, crea.
  saveMaterialRecipe: (id: string | null, recipe: Omit<MaterialRecipe, 'id'>) => Promise<void>
  deleteMaterialRecipe: (id: string) => Promise<void>
  saveToolRecipe: (id: string | null, recipe: Omit<ToolRecipe, 'id'>) => Promise<void>
  deleteToolRecipe: (id: string) => Promise<void>
  setPlacement: (patch: Partial<Placement>) => void
  // Pide al servidor la vista colocada con las recetas por capa; se descarta si algo cambió mientras tanto.
  previewPlacement: () => Promise<void>
  setLayerRecipe: (layer: string, recipeId: string) => void
  setConfirmOpen: (contourIds: string[]) => void
  // Devuelve null si el documento o la colocación cambiaron mientras se planificaba.
  planJob: () => Promise<PlanResponse | null>
  // Ejecutar: lanza el plan en memoria (simulación o corte), o pausa, reanuda y recupera el plan de un trabajo.
  runJob: (dryRun: boolean) => Promise<void>
  pauseJob: () => Promise<void>
  resumeJob: () => Promise<void>
  recoverPlan: (jobId: string) => Promise<void>
}

// Modo solo vista: otro dispositivo controla la celda. Los controles que cambian algo se deshabilitan; Stop no.
export const selectIsViewOnly = (s: AppState): boolean => isViewOnly(s.session)
export const useIsViewOnly = (): boolean => useAppStore(selectIsViewOnly)
// Motivo por el que lo que cambia algo está bloqueado por la sesión (solo vista o comprobando); null si no.
export const selectControlHint = (s: AppState): string | null => controlHint(s.session)
export const selectIsBlocked = (s: AppState): boolean => controlHint(s.session) !== null
export const useIsBlocked = (): boolean => useAppStore((s) => controlHint(s.session) !== null)
export const useControlHint = (): string | null => useAppStore(selectControlHint)
// Hay un trabajo activo o en curso (lo mismo que impide planear o soltar el control).
export const selectJobRunning = (s: AppState): boolean =>
  s.activeJobId !== null || (s.progress !== null && !TERMINAL_JOB_STATES.has(s.progress.state))

// Refresco periódico de seguridad de /robot/status mientras la celda figura bloqueada.
export const CELL_POLL_MS = 5000
export const shouldPollCell = (locked: boolean): boolean => locked

export const useAppStore = create<AppState>()((set, get) => {
  // Cualquier cambio de entrada invalida el plan mostrado.
  const invalidatePlan = (patch: Partial<AppState>) => {
    planVersion += 1
    if (patch.document !== undefined) rememberDocument(patch.document?.id ?? null)
    set({ ...patch, plan: null })
  }

  const refreshQuietly = () => {
    get().refreshRobot().catch(() => undefined)
  }

  // Estado completo desde el servidor: robot, sesión y trabajo actual.
  const resync = () => {
    refreshQuietly()
    void refreshSession()
    get().refreshCurrentJob().catch(() => undefined)
  }

  // El servidor no conoce el plan (p. ej. se reinició): se quita del estado y se avisa.
  const discardPlan = (jobId: string) => {
    if (get().plan?.job_id !== jobId) return
    planVersion += 1
    set({ plan: null, planNotice: PLAN_GONE_MESSAGE })
  }

  // La mesa cambió: el plan dejó de valer (el corte real lo rechazaría). Las órdenes en vuelo también caducan.
  const markTableChanged = () => {
    planVersion += 1
    if (get().plan) set({ plan: null, planNotice: TABLE_CHANGED_MESSAGE })
  }

  // Las recetas por capa son del documento actual: se recuerdan en este navegador.
  const applyLayerRecipes = (layerRecipes: Record<string, string>) => {
    const documentId = get().document?.id
    if (documentId) saveLayerRecipes(documentId, layerRecipes)
    invalidatePlan({ layerRecipes })
  }

  // La salida solo se confirma apagada con el estado del ejecutor del trabajo, o con telemetría fresca sin trabajo.
  const outputConfirmedOff = (jobId: string | null): boolean => {
    const { progress, robot, robotAt } = get()
    if (jobId) return progress?.job_id === jobId && progress.output_off === true
    const fresh = robotAt !== null && performance.now() - robotAt <= ROBOT_FRESH_MS
    return laserReading(robot, fresh) === 'off'
  }

  // Estado de un trabajo desde una respuesta. No pisa un evento más nuevo del mismo trabajo y modo.
  const applyJobStatus = (status: JobStatus) => {
    const current = get().progress
    if (current && current.job_id === status.job_id && current.dry_run === status.dry_run && current.elapsed_s > status.elapsed_s) {
      return
    }
    const terminal = TERMINAL_JOB_STATES.has(status.state)
    set({
      progress: { type: 'progress', seq: 0, ...status },
      progressAt: performance.now(),
      activeJobId: terminal ? (get().activeJobId === status.job_id ? null : get().activeJobId) : status.job_id,
    })
  }

  // Una salida que vuelve a quedar sin confirmar es una alarma nueva: el reconocimiento anterior ya no vale.
  const ackAfter = (prev: RobotState | null, next: RobotState): Partial<AppState> =>
    next.output_unconfirmed === true && prev?.output_unconfirmed !== true ? { outputAlarmAckJobId: null } : {}

  // Estado completo del robot: la fuente de verdad es el servidor.
  const applyStatus = (status: RobotStatus) => {
    const job = status.active_job
    set({
      ...ackAfter(get().robot, status),
      ...(status.current_job_id !== undefined ? { currentJobId: status.current_job_id } : {}),
      robot: status,
      robotAt: isFreshReading(get().robot, status) ? performance.now() : get().robotAt,
      activeJobId: status.active_job_id,
      cell: { locked: status.cell_locked, reason: status.cell_reason },
      activeToolRecipeId: status.active_tool_recipe_id ?? null,
      tableWarning: status.table_warning ?? null,
      // Sin trabajo, o con el trabajo ya terminado, la parada queda confirmada.
      stopPending: get().stopPending && job !== null && !TERMINAL_JOB_STATES.has(job.state),
    })
    if (job) {
      applyJobStatus(job)
      return
    }
    // Sin trabajo activo pero con un progreso no terminal (se perdió el evento final): se pide el estado final.
    const last = get().progress
    if (last && !TERMINAL_JOB_STATES.has(last.state)) {
      api.jobs.get(last.job_id).then(applyJobStatus).catch(() => undefined)
    }
  }

  // Tras reconectar: el servidor manda. Si el trabajo no terminal ya no existe, se avisa.
  const reconcileAfterReconnect = async () => {
    const pending = get().progress
    const pendingId = pending && !TERMINAL_JOB_STATES.has(pending.state) ? pending.job_id : null
    const status = await api.robot.status()
    applyStatus(status)
    const plan = get().plan
    if (plan) {
      try {
        await api.jobs.plan(plan.job_id)
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) discardPlan(plan.job_id)
      }
    }
    // Un plan recuperado que falló por otra causa que «no existe» se vuelve a pedir.
    const recovery = get().recovery
    if (status.active_job_id && recovery?.jobId === status.active_job_id && !recovery.detail && recovery.errorStatus !== 404) {
      await get().recoverPlan(recovery.jobId)
    }
    if (!pendingId || status.active_job_id === pendingId) return
    try {
      applyJobStatus(await api.jobs.get(pendingId))
    } catch (e) {
      // Sin progreso no terminal: no queda trabajo en curso, ni pausa ni bloqueo de «Cortar».
      if (e instanceof ApiError && e.status === 404) set({ lostJobId: pendingId, progress: null, progressAt: null })
    }
  }

  const applySession = (info: SessionInfo) => {
    sessionEpoch += 1
    set({
      session: {
        controller: info.controller,
        you_are_controller: youAreController(info),
        known: true,
        supported: true,
      },
    })
  }

  // Un 409 de control trae el titular: se aplica directo; sin él, se pide la sesión.
  const applyHolder = (holder: SessionController | null) => {
    if (holder) applySession({ controller: holder, you_are_controller: false })
    else void refreshSession()
  }

  const refreshSession = async () => {
    const epoch = sessionEpoch
    try {
      const info = await api.session.get()
      // Llegó un evento o una respuesta más nueva mientras tanto: esta lectura ya es vieja.
      if (epoch !== sessionEpoch) return
      applySession(info)
    } catch (e) {
      // Servidor sin la ruta de sesión: se trabaja como antes, sin modo solo vista.
      if (e instanceof ApiError && e.status === 404 && epoch === sessionEpoch) {
        set({ session: { ...INITIAL_SESSION, supported: false } })
      }
    }
  }

  // La respuesta de claim/release es el estado de sesión: se aplica sin otra petición.
  const applySessionResponse = (info: SessionInfo | undefined) => {
    if (info && typeof info === 'object' && 'you_are_controller' in info) applySession(info)
    else return refreshSession()
  }

  const createEmptyDocument = async (): Promise<CutDocument> => {
    const document = await api.documents.createEmpty()
    invalidatePlan({ document, layerRecipes: {}, confirmOpen: [], lastImportUnits: null })
    return document
  }

  return {
    link: 'closed',
    session: INITIAL_SESSION,
    refreshSession,
    claimControl: async (force = false) => {
      const label = deviceLabel(navigator.userAgent, navigator.maxTouchPoints, window.innerWidth)
      await applySessionResponse(await api.session.claim(force ? { label, force: true } : { label }))
    },
    releaseControl: async () => {
      await applySessionResponse(await api.session.release())
    },
    document: null,
    table: null,
    materialRecipes: [],
    toolRecipes: [],
    placement: { dx: 0, dy: 0, rot_deg: 0 },
    placedView: null,
    layerRecipes: {},
    confirmOpen: [],
    plan: null,
    robot: null,
    robotAt: null,
    cell: { locked: false, reason: null },
    activeJobId: null,
    activeToolRecipeId: null,
    tableWarning: null,
    currentJobId: null,
    refreshCurrentJob: async () => {
      try {
        set({ currentJobId: (await api.jobs.current()).job_id })
      } catch {
        // Servidor sin esa ruta: se usa el `current_job_id` del estado del robot.
      }
    },
    stopPending: false,
    jogStopSignal: 0,
    jogging: false,
    setJogging: (jogging) => set({ jogging }),
    jogPanelOpen: false,
    setJogPanelOpen: (jogPanelOpen) => set({ jogPanelOpen }),
    laserOutput: null,
    loadLaserOutput: async () => {
      try {
        set({ laserOutput: await api.robot.laserOutput() })
      } catch (e) {
        // Servidor sin esa ruta: la salida queda sin configurar y la pantalla lo dice.
        if (!(e instanceof ApiError && (e.status === 404 || e.status === 405))) throw e
      }
    },
    saveLaserOutput: async (output) => {
      applyStatus(await api.robot.setLaserOutput(output))
      set({ laserOutput: output })
    },
    progress: null,
    progressAt: null,
    recovery: null,
    lastImportUnits: null,
    outputAlarmAckJobId: null,
    lostJobId: null,
    planNotice: null,

    startRealtime: () => {
      const onEvent = (event: ServerEvent) => {
        if (event.type === 'session') {
          applySession(event)
          return
        }
        if (event.type === 'robot') {
          set({
            ...ackAfter(get().robot, event.state),
            ...(event.state.current_job_id !== undefined ? { currentJobId: event.state.current_job_id } : {}),
            robot: event.state,
            robotAt: isFreshReading(get().robot, event.state) ? performance.now() : get().robotAt,
          })
          return
        }
        // Un progreso no terminal de otra pestaña o de antes de recargar también marca el trabajo activo.
        const terminal = TERMINAL_JOB_STATES.has(event.state)
        set({
          progress: event,
          progressAt: performance.now(),
          activeJobId: terminal ? (get().activeJobId === event.job_id ? null : get().activeJobId) : event.job_id,
        })
        if (get().stopPending && terminal) set({ stopPending: false })
        // Un fallo o una parada puede bloquear la celda: se pide el estado completo.
        if (event.state === 'fault' || event.state === 'stopped') refreshQuietly()
      }
      const offEvents = events.subscribe(onEvent)
      // Cada apertura del WS vuelve a pedir el estado: el servidor es la fuente de verdad.
      const offStatus = events.onStatus((link) => {
        set({ link })
        if (link === 'open') {
          void refreshSession()
          get().refreshCurrentJob().catch(() => undefined)
          reconcileAfterReconnect().catch(() => undefined)
        }
      })
      // Un 409 de control (otro dispositivo es el titular): se aplica el titular que manda el servidor o se pide la sesión.
      const offNotController = onNotController(applyHolder)
      // Un hueco de secuencia perdió algún estado (p. ej. el desbloqueo de la celda): se vuelve a pedir todo.
      const offGap = events.onGap(() => resync())
      // Seguridad: con la celda bloqueada en pantalla, el estado se repite cada pocos segundos aunque el WS calle.
      const poll = window.setInterval(() => {
        if (shouldPollCell(get().cell.locked)) resync()
      }, CELL_POLL_MS)
      events.start()
      refreshQuietly()
      void refreshSession()
      return () => {
        offEvents()
        offStatus()
        offNotController()
        offGap()
        window.clearInterval(poll)
        events.stop()
      }
    },

    refreshRobot: async () => {
      applyStatus(await api.robot.status())
    },

    stopRobot: async () => {
      // Solo cuenta el trabajo que seguía en curso al pulsar: el estado de uno ya terminado no dice nada de esta parada.
      const current = get().progress
      const jobId = get().activeJobId ?? (current && !TERMINAL_JOB_STATES.has(current.state) ? current.job_id : null)
      set({ stopPending: true, jogStopSignal: get().jogStopSignal + 1 })
      try {
        const response = await api.robot.stop()
        applyStatus(response)
        // La celda bloqueada tras la parada manda: la salida no se da por confirmada.
        const outputOff =
          response.cell_locked !== true &&
          response.output_unconfirmed !== true &&
          response.laser_on !== true &&
          (response.halt?.output_off ?? outputConfirmedOff(jobId))
        return { jobId, confirmed: !get().stopPending, outputOff }
      } catch (e) {
        if (e instanceof ApiError && e.timedOut) {
          // El estado puede haber cambiado igual: se vuelve a pedir sin esperar al WebSocket.
          refreshQuietly()
          return { jobId, confirmed: false, outputOff: false }
        }
        set({ stopPending: false })
        throw e
      }
    },

    unlockCell: async () => {
      // La alarma visible en el momento del desbloqueo es la que se reconoce, si el servidor deja la celda libre.
      // La pantalla muestra después la telemetría actual de la salida, no el estado de ese trabajo.
      const alarmed = get().progress
      const hadAlarm = alarmed?.output_off === false || get().robot?.output_unconfirmed === true
      const status = await api.robot.unlock()
      applyStatus(status)
      if (!status.cell_locked && hadAlarm) set({ outputAlarmAckJobId: alarmed?.job_id ?? NO_JOB_ACK })
    },

    connectRobot: async () => {
      applyStatus(await api.robot.connect())
    },

    applyTool: async (toolRecipeId) => {
      applyStatus(await api.robot.tool(toolRecipeId))
    },

    restoreDocument: async () => {
      const id = savedDocumentId()
      if (!id || get().document) return
      try {
        await get().loadDocument(id)
      } catch (e) {
        // Solo un 404 prueba que el documento ya no existe; otros errores dejan la referencia.
        if (e instanceof ApiError && e.status === 404) rememberDocument(null)
      }
    },

    loadDocument: async (id) => {
      const document = await api.documents.get(id)
      invalidatePlan({
        document,
        layerRecipes: restoredLayers(document.id, get().materialRecipes),
        confirmOpen: [],
      })
    },

    uploadDocument: async (file, units) => {
      // Los datos de la importación anterior dejan de valer desde que empieza la subida.
      set({ lastImportUnits: null })
      const document = await api.documents.upload(file, units)
      invalidatePlan({ document, layerRecipes: {}, confirmOpen: [], lastImportUnits: units })
    },

    setDocument: (document) => invalidatePlan({ document }),

    clearDocument: () => {
      const documentId = get().document?.id
      if (documentId) saveLayerRecipes(documentId, {})
      invalidatePlan({ document: null, placedView: null, layerRecipes: {}, confirmOpen: [] })
    },

    newDocument: async () => {
      await createEmptyDocument()
    },

    addContour: async (draw) => {
      const current = get().document ?? (await createEmptyDocument())
      const document = await api.documents.addContour(current.id, draw)
      invalidatePlan({ document })
    },

    patchContour: async (contourId, patch) => {
      const current = get().document
      if (!current) throw new Error('No hay documento cargado.')
      const document = await api.documents.patchContour(current.id, contourId, patch)
      invalidatePlan({ document })
    },

    loadTable: async () => {
      set({ table: await api.table.get() })
    },

    saveTable: async (table) => {
      set({ table: await api.table.save(table) })
      markTableChanged()
    },

    calibrateTable: async (request) => {
      const { warnings, ...table } = await api.table.calibrate(request)
      set({ table })
      markTableChanged()
      return warnings ?? []
    },

    loadRecipes: async () => {
      const [materialRecipes, toolRecipes] = await Promise.all([
        api.recipes.materials.list(),
        api.recipes.tools.list(),
      ])
      set({ materialRecipes, toolRecipes })
      // Una receta borrada en otra pestaña o antes de recargar deja de ser una capa cortable.
      const { layerRecipes } = get()
      const pruned = pruneLayerRecipes(layerRecipes, materialRecipes)
      if (Object.keys(pruned).length !== Object.keys(layerRecipes).length) applyLayerRecipes(pruned)
    },

    saveMaterialRecipe: async (id, recipe) => {
      if (id) await api.recipes.materials.update(id, recipe)
      else await api.recipes.materials.create(recipe)
      await get().loadRecipes()
    },

    deleteMaterialRecipe: async (id) => {
      await api.recipes.materials.remove(id)
      // Quita la receta de las capas que la usaban: el plan dejaría de ser válido.
      const layerRecipes = Object.fromEntries(
        Object.entries(get().layerRecipes).filter(([, recipeId]) => recipeId !== id),
      )
      applyLayerRecipes(layerRecipes)
      await get().loadRecipes()
    },

    saveToolRecipe: async (id, recipe) => {
      if (id) await api.recipes.tools.update(id, recipe)
      else await api.recipes.tools.create(recipe)
      await get().loadRecipes()
      // Un offset nuevo en la herramienta activa la desactiva en el servidor: el estado lo refleja ya.
      if (id) await get().refreshRobot().catch(() => undefined)
    },

    deleteToolRecipe: async (id) => {
      await api.recipes.tools.remove(id)
      await get().loadRecipes()
    },

    setPlacement: (patch) =>
      invalidatePlan({ placement: { ...get().placement, ...patch } }),

    previewPlacement: async () => {
      const { document, placement, layerRecipes, table } = get()
      if (!document) {
        set({ placedView: null })
        return
      }
      const documentId = document.id
      const tableKey = table ? table.size_mm.join('x') : ''
      // Las recetas se comparan por identidad: cada cambio de capa crea un objeto nuevo.
      const stillCurrent = () => {
        const current = get()
        return (
          current.document?.id === documentId &&
          samePlacement(current.placement, placement) &&
          current.layerRecipes === layerRecipes &&
          (current.table ? current.table.size_mm.join('x') : '') === tableKey
        )
      }
      try {
        const preview = await api.documents.placed(documentId, placement, layerRecipes)
        if (!stillCurrent()) return
        set({ placedView: { documentId, placement: { ...placement }, layerRecipes, tableKey, ...preview } })
      } catch (e) {
        // Un fallo no deja la vista anterior: no se puede afirmar «cabe» para otra colocación.
        if (stillCurrent()) set({ placedView: null })
        // En solo vista la petición sale igual y el servidor responde 409 not_controller (la trata como lectura): se descarta, no es un error de la pantalla.
        if (e instanceof ApiError && e.code === 'not_controller') return
        throw e
      }
    },

    setLayerRecipe: (layer, recipeId) => {
      const layerRecipes = { ...get().layerRecipes }
      // Vacío = sin receta: la capa se quita en lugar de enviar una cadena vacía.
      if (recipeId) layerRecipes[layer] = recipeId
      else delete layerRecipes[layer]
      applyLayerRecipes(layerRecipes)
    },

    setConfirmOpen: (contourIds) => invalidatePlan({ confirmOpen: contourIds }),

    planJob: async () => {
      const { document, placement, layerRecipes, confirmOpen, activeJobId, progress } = get()
      if (!document) throw new Error('No hay documento cargado.')
      // Planear vacía el estado del trabajo que se mueve: con un trabajo en curso no se planea.
      if (activeJobId !== null || (progress !== null && !TERMINAL_JOB_STATES.has(progress.state))) {
        throw new Error('Hay un trabajo en curso: no se puede planear hasta que termine.')
      }
      const version = planVersion
      const plan = await api.jobs.createPlan({
        document_id: document.id,
        placement,
        layer_recipes: layerRecipes,
        confirm_open: confirmOpen,
      })
      if (version !== planVersion || get().document?.id !== document.id) return null
      // Un plan nuevo cierra el trabajo recuperado y el aviso de trabajo perdido.
      set({ plan, progress: null, progressAt: null, recovery: null, lostJobId: null, planNotice: null })
      return plan
    },

    runJob: async (dryRun) => {
      const plan = get().plan
      if (!plan) throw new Error('No hay plan: planee el corte en Colocar.')
      set({ lostJobId: null })
      try {
        applyJobStatus(await api.jobs.run(plan.job_id, dryRun))
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) discardPlan(plan.job_id)
        throw e
      }
      refreshQuietly()
    },

    pauseJob: async () => {
      const jobId = get().activeJobId ?? get().progress?.job_id
      if (!jobId) throw new Error('No hay trabajo en curso.')
      applyJobStatus(await api.jobs.pause(jobId))
    },

    resumeJob: async () => {
      const jobId = get().activeJobId ?? get().progress?.job_id
      if (!jobId) throw new Error('No hay trabajo en curso.')
      applyJobStatus(await api.jobs.resume(jobId))
    },

    recoverPlan: async (jobId) => {
      try {
        const detail = await api.jobs.plan(jobId)
        set({ recovery: { jobId, detail, error: null, errorStatus: null } })
      } catch (e) {
        set({
          recovery: { jobId, detail: null, error: errorMessage(e), errorStatus: e instanceof ApiError ? e.status : null },
        })
      }
    },
  }
})
