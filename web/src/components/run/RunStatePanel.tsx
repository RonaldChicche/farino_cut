import { Flame, LockKeyhole, PowerOff, TriangleAlert, CircleHelp } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatClock } from '@/lib/duration'
import { ROBOT_FRESH_MS, type LaserReading } from '@/lib/laser'
import { ACTIVE_JOB_STATES, CLOCK_JOB_STATES, TONE_BOX, stateView, type StateView } from '@/components/run/run-rules'
import type { ProgressEvent } from '@/types'

interface RunStatePanelProps {
  progress: ProgressEvent | null
  // performance.now() del último progreso; entre eventos el tiempo se extrapola mientras corre.
  progressAt: number | null
  nowMs: number
  robotFresh: boolean
  // null: todavía no hay lectura del robot.
  estop: boolean | null
  // Salida según la telemetría del robot; nunca según el trabajo.
  laser: LaserReading
  // La telemetría dice apagada, pero el ejecutor no confirmó la salida y la alarma no está reconocida.
  outputUnconfirmed: boolean
  // La alarma de salida de este trabajo se reconoció con un desbloqueo.
  acked: boolean
  // La salida del láser no está configurada en el servidor: no hay forma de saber si está encendida.
  laserUnconfigured: boolean
  cellLocked: boolean
  cellReason: string | null
  linkOpen: boolean
  // El servidor ya no conoce el trabajo que estaba en curso.
  lost: boolean
}

const LOST_VIEW: StateView = {
  label: 'Trabajo perdido',
  detail: 'El servidor ya no conoce este trabajo.',
  tone: 'danger',
  icon: TriangleAlert,
}

export function RunStatePanel({
  progress,
  progressAt,
  nowMs,
  robotFresh,
  estop,
  laser,
  outputUnconfirmed,
  acked,
  laserUnconfigured,
  cellLocked,
  cellReason,
  linkOpen,
  lost,
}: RunStatePanelProps) {
  const view = lost ? LOST_VIEW : stateView(progress, { acked, laser, unconfirmed: outputUnconfirmed, cellLocked })
  const Icon = view.icon
  // El reloj solo avanza con el enlace abierto y mientras el trabajo se mueve; en pausa se queda quieto.
  const ticking = !lost && linkOpen && progress !== null && CLOCK_JOB_STATES.has(progress.state)
  const since = ticking && progressAt !== null ? (nowMs - progressAt) / 1000 : 0
  const showClock = !lost && progress !== null && ACTIVE_JOB_STATES.has(progress.state)
  const elapsed = progress ? progress.elapsed_s + since : 0
  const remaining = showClock && progress ? Math.max(0, progress.eta_s - since) : null

  return (
    <section aria-label="Estado del trabajo" className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5">
      <div role="status" aria-live="polite" className={cn('flex items-start gap-3 rounded-xl border-2 p-4', TONE_BOX[view.tone])}>
        <Icon className="mt-0.5 size-7 shrink-0" strokeWidth={2} />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-2xl font-bold tracking-tight">{view.label}</p>
          <p className="text-sm">{view.detail}</p>
        </div>
      </div>

      <LaserIndicator
        laser={laser}
        dryRun={progress?.dry_run === true}
        outputUnconfirmed={outputUnconfirmed}
        laserUnconfigured={laserUnconfigured}
        cellLocked={cellLocked}
        cellReason={cellReason}
      />

      {!robotFresh && (
        <p role="alert" className="rounded-lg border border-amber-600/60 bg-amber-500/10 px-3 py-2 text-sm font-medium text-amber-800 dark:text-amber-300">
          Estado del robot antiguo: no llega un dato desde hace más de {ROBOT_FRESH_MS / 1000} s. El brazo puede estar en otra posición.
        </p>
      )}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
        <Metric label="Contorno" value={progress ? `${progress.contour_index} de ${progress.contours_total}` : '—'} />
        <Metric label="Paso" value={progress ? `${progress.step_index + 1} de ${progress.total}` : '—'} />
        <Metric label="Transcurrido" value={progress ? formatClock(elapsed) : '—'} />
        <Metric label="Restante" value={remaining === null ? '—' : formatClock(remaining)} />
        <Metric label="Paro de emergencia" value={estop === null ? '—' : estop ? 'ACTIVO' : 'libre'} danger={estop === true} />
        <Metric label="Celda" value={cellLocked ? 'bloqueada' : 'libre'} danger={cellLocked} />
      </dl>

      {progress?.reason && (
        <p className="text-sm">
          <span className="text-muted-foreground">Último motivo: </span>
          <span className="font-medium">{progress.reason}</span>
        </p>
      )}
    </section>
  )
}

// La salida se lee solo de la telemetría: sin telemetría fresca es «desconocida», nunca «apagado».
function LaserIndicator({
  laser,
  dryRun,
  outputUnconfirmed,
  laserUnconfigured,
  cellLocked,
  cellReason,
}: {
  laser: LaserReading
  dryRun: boolean
  outputUnconfirmed: boolean
  laserUnconfigured: boolean
  cellLocked: boolean
  cellReason: string | null
}) {
  const lock = cellLocked ? (
    <p className="flex items-center gap-2 text-sm font-medium">
      <LockKeyhole className="size-4 shrink-0" />
      <span className="[overflow-wrap:anywhere]">Celda bloqueada: {cellReason ?? 'motivo desconocido'}</span>
    </p>
  ) : null

  if (laser === 'on') {
    return (
      <div role="alert" className="flex flex-col gap-2 rounded-xl bg-alarm px-4 py-4 text-alarm-foreground">
        <div className="flex items-center gap-3">
          <Flame className="size-8 shrink-0" strokeWidth={2} />
          <p className="text-2xl font-extrabold tracking-wide">LÁSER ENCENDIDO</p>
        </div>
        {lock}
      </div>
    )
  }
  if (laser === 'unknown') {
    return (
      <div role="status" className={cn('flex flex-col gap-2 rounded-xl border-2 px-4 py-3', TONE_BOX.warn)}>
        <div className="flex items-center gap-3">
          <CircleHelp className="size-6 shrink-0" />
          <p className="text-lg font-bold">{laserUnconfigured ? 'Salida del láser sin configurar' : 'Salida desconocida'}</p>
        </div>
        <p className="text-sm">
          {laserUnconfigured
            ? 'Configure la salida del láser en Mesa. Sin ella no se puede confirmar que el láser esté apagado.'
            : 'Sin telemetría reciente del robot. No se puede confirmar que el láser esté apagado.'}
        </p>
        {lock}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted px-4 py-3 text-foreground">
      <div className="flex items-center gap-3">
        <PowerOff className="size-6 shrink-0" />
        <p className="text-lg font-semibold">Láser apagado</p>
      </div>
      {dryRun && <p className="text-sm text-muted-foreground">Simulación: el láser no se enciende y el recorrido va 20 mm más alto, en el aire.</p>}
      {outputUnconfirmed && (
        <p className="text-sm font-semibold text-destructive">
          La telemetría marca apagado, pero el ejecutor no confirmó la salida. Compruébelo a mano.
        </p>
      )}
      {lock}
    </div>
  )
}

function Metric({ label, value, danger = false }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('truncate text-lg font-semibold tabular-nums', danger && 'text-destructive')}>{value}</dd>
    </div>
  )
}
