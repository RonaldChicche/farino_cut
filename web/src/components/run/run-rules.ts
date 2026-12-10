import {
  CircleCheck,
  ClipboardList,
  Flame,
  LockKeyhole,
  OctagonX,
  Pause,
  Route,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react'
import { ApiError } from '@/api'
import type { ScreenId } from '@/layout/routes'
import type { LaserReading } from '@/lib/laser'
import type { JobState, ProgressEvent } from '@/types'

// Estados en los que el trabajo se mueve o puede moverse.
export const ACTIVE_JOB_STATES: ReadonlySet<JobState> = new Set<JobState>([
  'verified',
  'dry_run',
  'cutting',
  'paused',
  'resuming',
])

// El reloj avanza solo mientras el trabajo se mueve: en pausa se queda quieto.
export const CLOCK_JOB_STATES: ReadonlySet<JobState> = new Set<JobState>(['verified', 'dry_run', 'cutting', 'resuming'])

export type Tone = 'ok' | 'warn' | 'danger' | 'active' | 'muted'

// Colores por tono; el texto siempre dice el estado, el color solo acompaña.
export const TONE_BOX: Record<Tone, string> = {
  ok: 'border-emerald-600/50 bg-emerald-500/10 text-emerald-800 dark:border-emerald-400/50 dark:text-emerald-300',
  warn: 'border-amber-600/60 bg-amber-500/10 text-amber-800 dark:border-amber-400/60 dark:text-amber-300',
  danger: 'border-destructive bg-destructive/10 text-destructive',
  active: 'border-primary bg-primary/15 text-foreground',
  muted: 'border-border bg-muted text-muted-foreground',
}

export interface StateView {
  label: string
  detail: string
  tone: Tone
  icon: LucideIcon
}

// Lo que la pantalla sabe además del trabajo para titular el estado.
export interface StateFacts {
  // La alarma de salida de este trabajo se reconoció con un desbloqueo.
  acked: boolean
  laser: LaserReading
  // Alarma de salida sin trabajo en pantalla (p. ej. tras recargar, con la salida sin confirmar).
  unconfirmed: boolean
  cellLocked: boolean
}

const NO_FACTS: StateFacts = { acked: false, laser: 'unknown', unconfirmed: false, cellLocked: false }

export function stateView(progress: ProgressEvent | null, facts: StateFacts = NO_FACTS): StateView {
  if (!progress) {
    // Sin trabajo en pantalla, una celda bloqueada tampoco se da por «Preparado»: la salida no está confirmada.
    if (facts.unconfirmed || facts.cellLocked) {
      return {
        label: 'SALIDA NO CONFIRMADA',
        detail: facts.unconfirmed
          ? 'El último trabajo terminó sin confirmar que la salida quedó apagada. Compruebe el láser a mano.'
          : 'La celda está bloqueada y no hay confirmación de salida apagada. Compruebe el láser a mano.',
        tone: 'danger',
        icon: facts.cellLocked && !facts.unconfirmed ? LockKeyhole : TriangleAlert,
      }
    }
    return {
      label: 'Preparado',
      detail: 'El plan está listo. Nada se ha enviado al robot.',
      tone: 'muted',
      icon: ClipboardList,
    }
  }
  switch (progress.state) {
    case 'ready':
      return { label: 'Preparado', detail: 'Trabajo creado. Falta simular o cortar.', tone: 'muted', icon: ClipboardList }
    case 'verified':
      return { label: 'Verificado', detail: 'Robot y mesa comprobados.', tone: 'active', icon: ShieldCheck }
    case 'dry_run':
      return { label: 'Simulando', detail: 'Recorrido sin láser.', tone: 'active', icon: Route }
    case 'cutting':
      return { label: 'Cortando', detail: 'Corte real en curso.', tone: 'active', icon: Flame }
    case 'paused':
      return { label: 'Pausado', detail: 'El movimiento está detenido. Reanude para seguir.', tone: 'warn', icon: Pause }
    case 'resuming':
      return { label: 'Reanudando', detail: 'Volviendo al movimiento.', tone: 'active', icon: RefreshCw }
    case 'done':
      return progress.dry_run
        ? { label: 'Simulación terminada', detail: 'El recorrido llegó al final sin láser.', tone: 'ok', icon: CircleCheck }
        : { label: 'Terminado', detail: 'El corte llegó al final.', tone: 'ok', icon: CircleCheck }
    case 'stopped':
      if (progress.output_off === true) {
        return { label: 'Detenido', detail: 'El trabajo se paró y la salida quedó apagada.', tone: 'danger', icon: OctagonX }
      }
      // Tras desbloquear con la alarma reconocida y la telemetría apagada, la parada ya no está sin confirmar.
      if (facts.acked && facts.laser === 'off') {
        return {
          label: 'Detenido',
          detail: 'Salida apagada según la telemetría; alarma reconocida al desbloquear.',
          tone: 'warn',
          icon: OctagonX,
        }
      }
      // Sin confirmación del ejecutor de que la salida quedó apagada, la parada no se da por confirmada.
      return { label: 'Parada sin confirmar', detail: 'Parada enviada; la salida no está confirmada apagada.', tone: 'danger', icon: OctagonX }
    case 'fault':
      return { label: 'Falla', detail: 'El trabajo se detuvo por un fallo.', tone: 'danger', icon: TriangleAlert }
  }
}

export const isTerminal = (progress: ProgressEvent | null): boolean =>
  progress !== null && (progress.state === 'done' || progress.state === 'stopped' || progress.state === 'fault')

// Lo que sabe la pantalla para decidir qué puede lanzar el operador.
export interface RunFacts {
  hasPlan: boolean
  // El plan visible es el recuperado del servidor: no se puede lanzar de nuevo desde aquí.
  recovered: boolean
  fits: boolean
  // El plan tiene contornos que cortar (sin recetas por capa sale vacío).
  hasContours: boolean
  table: 'loading' | 'uncalibrated' | 'ready'
  robotFresh: boolean
  robotConnected: boolean
  estop: boolean
  cellLocked: boolean
  // La salida del láser no está configurada: sin ella no se sabe si el láser se apaga.
  laserUnconfigured: boolean
  jobActive: boolean
  // Este plan ya tuvo una simulación o un corte: el servidor no lo vuelve a lanzar.
  dryStarted: boolean
  dryDone: boolean
  realStarted: boolean
}

// Motivo que impide lanzar; `screen` es la pantalla donde se arregla, si la hay.
export interface Blocker {
  text: string
  screen: ScreenId | null
}

export interface RunGate {
  canSimulate: boolean
  canCut: boolean
  simulateHint: string | null
  cutHint: string | null
  blocker: Blocker | null
}

// Primer motivo que impide cualquier orden de movimiento; null si no hay ninguno.
function blockerOf(f: RunFacts): Blocker | null {
  if (!f.hasPlan) {
    if (f.recovered) {
      return f.jobActive
        ? { text: 'Hay un trabajo en curso.', screen: null }
        : { text: 'Este trabajo se recuperó tras recargar la página. Para cortar otro, vuelva a planear.', screen: 'colocar' }
    }
    return { text: 'Planee el corte en Colocar.', screen: 'colocar' }
  }
  if (!f.hasContours) {
    return { text: 'El plan no tiene contornos que cortar. Asigne recetas por capa en Colocar.', screen: 'colocar' }
  }
  if (f.table === 'loading') return { text: 'Cargando la mesa.', screen: null }
  if (f.table === 'uncalibrated') {
    return { text: 'La mesa no está calibrada: no se puede simular ni cortar.', screen: 'mesa' }
  }
  if (!f.fits) return { text: 'La pieza no cabe en la mesa.', screen: 'colocar' }
  if (f.estop) return { text: 'Paro de emergencia activo.', screen: null }
  if (f.cellLocked) return { text: 'La celda está bloqueada.', screen: null }
  if (f.laserUnconfigured) {
    return { text: 'La salida del láser no está configurada: configúrela en Mesa.', screen: 'mesa' }
  }
  if (!f.robotFresh) return { text: 'El estado del robot es antiguo: no se puede lanzar nada.', screen: null }
  if (!f.robotConnected) return { text: 'El robot no está conectado.', screen: null }
  if (f.jobActive) return { text: 'Hay un trabajo en curso.', screen: null }
  return null
}

// «Cortar» solo después de una simulación completa del mismo plan.
export function runGate(f: RunFacts): RunGate {
  const blocker = blockerOf(f)
  const blockerText = blocker?.text ?? null
  const replan = 'Vuelva a planear en Colocar.'

  let simulateHint = blockerText
  if (!blocker && f.realStarted) simulateHint = `Este plan ya se cortó. ${replan}`
  else if (!blocker && f.dryStarted) simulateHint = `Este plan ya se simuló. ${replan}`

  let cutHint = blockerText
  if (!blocker) {
    if (f.realStarted) cutHint = `Este plan ya se cortó. ${replan}`
    else if (!f.dryStarted) cutHint = 'Primero reproduzca sin láser y espere a que termine.'
    else if (!f.dryDone) cutHint = `La simulación no terminó bien. ${replan}`
  }
  return {
    canSimulate: simulateHint === null,
    canCut: cutHint === null,
    simulateHint,
    cutHint,
    blocker,
  }
}

export interface RunFailure {
  message: string
  // El servidor pide volver a planear: se muestra el enlace a Colocar.
  replan: boolean
  status: number
}

export function runFailure(e: unknown): RunFailure {
  const message = e instanceof Error ? e.message : 'Error desconocido.'
  const status = e instanceof ApiError ? e.status : 0
  const replan = /vuelva a simular|La mesa cambió|caducó|vuelva a planear/i.test(message)
  return { message, replan, status }
}

// Alarma: la salida no se pudo confirmar apagada. Se muestra aunque no haya plan en memoria.
// Un desbloqueo exitoso reconoce la alarma del trabajo `ackJobId`; un trabajo distinto la vuelve a mostrar.
// La marca sin trabajo que trae el servidor la añade la pantalla (ver RunScreen).
export function outputAlarm(progress: ProgressEvent | null, ackJobId: string | null): boolean {
  return progress?.output_off === false && progress.job_id !== ackJobId
}

// Texto del estado de la salida en el resumen final. Manda siempre la telemetría actual: el último
// estado guardado del trabajo solo decide si falta confirmación, nunca si la salida está encendida o apagada.
export function outputSummary(
  progress: ProgressEvent,
  laser: LaserReading,
  acked: boolean,
): { text: string; tone: Tone } {
  if (progress.dry_run) return { text: 'Simulación: el láser no se enciende.', tone: 'muted' }
  if (laser === 'on') return { text: 'Encendida según la telemetría actual.', tone: 'danger' }
  if (progress.output_off === false && !acked) {
    return { text: 'NO confirmada apagada. Compruebe el láser a mano.', tone: 'danger' }
  }
  if (laser === 'off') {
    if (progress.output_off === true) return { text: 'Apagada y confirmada.', tone: 'ok' }
    return {
      text: acked
        ? 'Apagada según la telemetría actual; alarma reconocida al desbloquear.'
        : 'Apagada según la telemetría actual; sin confirmación del ejecutor.',
      tone: 'warn',
    }
  }
  // Sin telemetría fresca nunca se dice «apagada», aunque el ejecutor la confirmara al terminar.
  return {
    text:
      progress.output_off === true
        ? 'Salida desconocida ahora: el ejecutor la confirmó apagada al terminar. Compruebe el láser a mano.'
        : 'Salida desconocida: sin telemetría reciente. Compruebe el láser a mano.',
    tone: 'warn',
  }
}



export function cellUnlockAdvice(robotConnected: boolean): string {
  return robotConnected
    ? 'Desbloquee la celda cuando haya comprobado la salida.'
    : 'Primero reconecte el robot y luego desbloquee la celda.'
}
