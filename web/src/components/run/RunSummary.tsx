import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { formatDuration } from '@/lib/duration'
import { TONE_BOX, outputSummary, stateView } from '@/components/run/run-rules'
import type { LaserReading } from '@/lib/laser'
import type { ProgressEvent } from '@/types'

interface RunSummaryProps {
  progress: ProgressEvent
  // Lectura actual de la salida (telemetría del robot).
  laser: LaserReading
  // La alarma de este trabajo se reconoció tras un desbloqueo.
  acked: boolean
}

// Cierre de un trabajo que ya no se mueve: estado, motivo, tiempo, salida y vuelta a planear.
export function RunSummary({ progress, laser, acked }: RunSummaryProps) {
  const view = stateView(progress, { acked, laser, unconfirmed: false, cellLocked: false })
  const output = outputSummary(progress, laser, acked)
  const Icon = view.icon

  return (
    <section aria-label="Resumen del trabajo" className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5">
      <div className={cn('flex items-center gap-3 rounded-xl border-2 p-4', TONE_BOX[view.tone])}>
        <Icon className="size-7 shrink-0" strokeWidth={2} />
        <p className="text-xl font-bold">Trabajo: {view.label}</p>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Motivo</dt>
        <dd>{progress.reason ?? (progress.state === 'done' ? 'Completado.' : 'Sin motivo registrado.')}</dd>
        <dt className="text-muted-foreground">Tiempo total</dt>
        <dd className="tabular-nums">{formatDuration(progress.elapsed_s)}</dd>
        <dt className="text-muted-foreground">Salida</dt>
        <dd className={output.tone === 'danger' ? 'font-semibold text-destructive' : undefined}>{output.text}</dd>
      </dl>
      <a href="#colocar" className={cn(buttonVariants({ variant: 'default' }), 'h-14 text-lg')}>
        Volver a planear
      </a>
    </section>
  )
}
