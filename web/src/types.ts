// Modelos JSON de docs/especificacion.md. Las claves son las del servidor.

export type Point = [number, number]
export type Vec6 = [number, number, number, number, number, number]
export type Bounds = [number, number, number, number]

export interface LineSegment {
  type: 'line'
  a: Point
  b: Point
}

export interface ArcSegment {
  type: 'arc'
  c: Point
  r: number
  start: number
  end: number
  ccw: boolean
}

export interface CircleSegment {
  type: 'circle'
  c: Point
  r: number
  ccw: boolean
}

export type Segment = LineSegment | ArcSegment | CircleSegment

export interface Contour {
  id: string
  layer: string
  closed: boolean
  segments: Segment[]
  approx: boolean
}

// Unidades del documento: las que usó la importación (la del archivo o la elegida).
export type DxfUnit = 'mm' | 'in' | 'ft' | 'cm' | 'm'

export interface CutDocument {
  id: string
  name: string
  contours: Contour[]
  layers: string[]
  bounds: Bounds | null
  units: DxfUnit
  // Entidades del DXF que no se pudieron leer.
  skipped: number
}

// Opciones de importación; 'auto' no envía el campo y el servidor lo lee de $INSUNITS.
export type DxfUnits = 'auto' | 'mm' | 'in' | 'ft' | 'cm' | 'm'

export type DoKind = 'ctrl_box' | 'tool'

export interface ToolRecipe {
  id: string
  name: string
  tool_id: number
  do_port: number
  do_kind: DoKind
  on_delay_ms: number
  off_delay_ms: number
  tcp_offset: Vec6
}

export interface MaterialRecipe {
  id: string
  name: string
  material: string
  thickness_mm: number
  tool_recipe_id: string
  feed_mm_s: number
  pierce_delay_ms: number
  safe_z: number
  pierce_z: number
  cut_z: number
  kerf_mm: number
  corner_tolerance_mm: number
  lead_in_mm: number
}

export interface TableConfig {
  size_mm: [number, number]
  frame: {
    pose: Vec6 | null
    wobj_id: number
  }
  points: [Vec6, Vec6, Vec6] | null
  // Orientación del marco; se envía siempre al guardar para no perder una personalizada.
  tool_orientation: [number, number, number]
}

// Los campos del paso van al mismo nivel que `op`, según el traductor.
interface StepBase {
  i: number
  contour: number
}

export type StepOp =
  | { op: 'travel'; to: Point }
  | { op: 'plunge'; z: number }
  | { op: 'tool_on' }
  | { op: 'tool_off' }
  | { op: 'wait'; ms: number }
  | { op: 'line'; to: Point; blend: number }
  | { op: 'arc'; via: Point; to: Point; blend: number }
  | { op: 'circle'; via: Point; to: Point }
  | { op: 'lift'; z: number }

export type Step = StepBase & StepOp

export interface RobotState {
  connected: boolean
  tcp: Vec6
  motion_done: boolean
  estop: boolean
  safety_code: number
  tool_on: boolean
  // Reloj monotónico del servidor: no es comparable con la hora del navegador.
  timestamp: number
  // El servidor marca la telemetría como antigua cuando no llegan paquetes nuevos.
  stale?: boolean
  // Segundos desde el último estado nuevo, cuando el servidor lo calcula.
  stale_for_s?: number
  // Campos del puerto que la interfaz todavía no muestra.
  queue_len?: number
  ctrl_do?: number
  tool_do?: number
  packet_time?: number | null
  frame_cnt?: number
  main_code?: number
  sub_code?: number
  collision?: boolean
  enabled?: boolean
  // Salida única del láser (contrato nuevo): puerto y tipo; null si no está configurada.
  laser_output?: LaserOutput | null
  // Calculado en el servidor solo desde ese bit con telemetría fresca; null si no se puede saber.
  laser_on?: boolean | null
  // Salida que no se confirmó apagada: la celda queda bloqueada con o sin trabajo.
  output_unconfirmed?: boolean
  // Último trabajo planeado o activo del titular; null si no hay.
  current_job_id?: string | null
}

export interface LaserOutput {
  port: number
  kind: 'ctrl' | 'tool'
}

export interface OutputTestResult extends LaserOutput {
  seen_on: boolean
}

export type JobState =
  | 'ready'
  | 'verified'
  | 'dry_run'
  | 'cutting'
  | 'paused'
  | 'resuming'
  | 'done'
  | 'fault'
  | 'stopped'

// Estados de los que un trabajo ya no sale por sí solo.
export const TERMINAL_JOB_STATES: ReadonlySet<JobState> = new Set<JobState>(['done', 'fault', 'stopped'])

// Todo evento del WebSocket lleva número de secuencia del servidor.
export interface WsEventBase {
  seq: number
}

export interface ProgressEvent extends WsEventBase {
  type: 'progress'
  job_id: string
  state: JobState
  step_index: number
  total: number
  contour_index: number
  contours_total: number
  tcp: Vec6
  tool_on: boolean
  elapsed_s: number
  eta_s: number
  // Opcionales: el servidor no los manda en todos los eventos.
  dry_run?: boolean
  output_off?: boolean | null
  reason?: string | null
  // Pasos confirmados por el robot; lo posterior no se da por hecho.
  done_index?: number
}

// Paso omitido (por ejemplo, la salida en un «Reproducir sin láser»). Va en la secuencia, no se muestra.
export interface SkippedEvent extends WsEventBase {
  type: 'skipped'
  job_id: string
  step_index: number
  op: string
  reason: string
}

// Respuesta de GET /robot/status: el estado del robot más el trabajo activo, si lo hay.
export interface RobotStatus extends RobotState {
  active_job_id: string | null
  active_job: JobStatus | null
  // Celda bloqueada tras un fallo hasta que un operador la desbloquea.
  cell_locked: boolean
  cell_reason: string | null
  output_unconfirmed?: boolean
  active_tool_recipe_id?: string | null
  table_warning?: string | null
}

export interface RobotEvent extends WsEventBase {
  type: 'robot'
  state: RobotState
}

// Quién controla la celda. `since` llega del servidor; puede ser texto de fecha o un número.
export interface SessionController {
  client_id: string
  label: string
  since: string | number
  // Si el servidor lo manda, manda sobre `you_are_controller`.
  is_you?: boolean
}

// GET /api/session y el evento WS «session» (sin número de secuencia: es un estado, no un hecho ordenado).
export interface SessionInfo {
  controller: SessionController | null
  you_are_controller: boolean
}

export interface SessionEvent extends SessionInfo {
  type: 'session'
}

export type ServerEvent = ProgressEvent | RobotEvent | SessionEvent

// Todo lo que llega por el WebSocket; los «skipped» solo cuentan para la secuencia.
export type SocketEvent = ServerEvent | SkippedEvent

export interface Placement {
  dx: number
  dy: number
  rot_deg: number
}

export interface PlanRequest {
  document_id: string
  placement: Placement
  layer_recipes: Record<string, string>
  // Contornos abiertos que el operador confirma cortar.
  confirm_open: string[]
}

export interface PlanSummary {
  length_mm: number
  time_s: number
  contours: number
  fits_table: boolean
}

// Un contorno del plan, en el orden de corte (k).
export interface PlanContour {
  k: number
  contour_id: string
  material_id: string
  tool_recipe_id: string
  feed_mm_s: number
}

export interface PlanResponse {
  job_id: string
  steps: Step[]
  summary: PlanSummary
  contours: PlanContour[]
  warnings: string[]
  // Contornos abiertos que no se cortan hasta que se confirmen.
  skipped_open: string[]
}

// Forma del estado de un trabajo: los mismos campos que el evento de progreso, sin tipo ni secuencia.
export type JobStatus = Omit<ProgressEvent, 'type' | 'seq'>

// GET /jobs/{id}/plan: el plan del trabajo y los contornos ya colocados.
export interface JobPlanDetail {
  steps: Step[]
  contours: PlanContour[]
  summary: PlanSummary
  warnings: string[]
  skipped_open: string[]
  placed_contours: PlacedContour[]
  // Ids de los contornos que el trabajo corta.
  cut_contour_ids: string[]
}

// Contorno colocado. `cut` lo manda el plan; la vista previa de Colocar no lo trae.
export interface PlacedContour extends Contour {
  cut?: boolean
}

// POST /documents/{id}/placed: contornos colocados y ajuste a la mesa.
// fits_table mira todo el documento; fits_cut, solo las capas con receta cuando se mandaron.
export interface PlacedPreview {
  contours: PlacedContour[]
  bounds: Bounds | null
  fits_table: boolean
  fits_cut: boolean
}

// Vista colocada con la colocación y las recetas con que se calculó: si cambian, la vista es vieja.
export interface PlacedView extends PlacedPreview {
  documentId: string
  placement: Placement
  layerRecipes: Record<string, string>
  // Tamaño de la mesa con que se calculó: otra mesa invalida la vista.
  tableKey: string
}

export type PoseFrame = 'base' | 'table' | 'flange'

// POST /recipes/tools/calibrate-tcp: offset calculado; no se guarda ni se aplica.
export interface TcpCalibrationResult {
  tcp_offset: Vec6
  reference: [number, number, number]
  residual_rms_mm: number
  residual_max_mm: number
  residuals_mm: number[]
  spread_deg: number
  warnings: string[]
}

export interface CalibrateRequest {
  points: [Vec6, Vec6, Vec6]
  frame: 'base'
  tool_recipe_id?: string | null
}

// POST /table/calibrate: la tabla calculada más avisos opcionales del servidor.
export type CalibrateResult = TableConfig & { warnings?: string[] }

export type DrawSpec =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; radius: number; layer?: string }
  | { kind: 'circle'; c: Point; r: number; layer?: string }
  | { kind: 'polyline'; points: Point[]; closed: boolean; layer?: string }
  | { kind: 'line'; a: Point; b: Point; layer?: string }
  | { kind: 'arc'; c: Point; r: number; start: number; end: number; ccw: boolean; layer?: string }

export interface ContourPatch {
  move?: Point
  rotate_deg?: number
  layer?: string
  delete?: boolean
}

// POST /robot/stop: resultado de la salida y de la celda tras la parada.
export type StopResponse = RobotStatus & {
  halt?: { output_off: boolean; job_id: string | null }
}

export interface JogResponse {
  epoch?: number
}

export type JogAxis = 'x' | 'y' | 'z' | 'rx' | 'ry' | 'rz'
