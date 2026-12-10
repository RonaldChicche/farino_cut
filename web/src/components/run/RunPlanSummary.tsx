import { formatMm } from '@/lib/contour-info'
import { formatDuration } from '@/lib/duration'
import { humanWarning, plural } from '@/lib/spanish'
import type { PlanSummary } from '@/types'

interface RunPlanSummaryProps {
  summary: PlanSummary
  toolNames: string[]
  contoursInPlan: number
  warnings: string[]
  skippedOpen: string[]
}

export function RunPlanSummary({ summary, toolNames, contoursInPlan, warnings, skippedOpen }: RunPlanSummaryProps) {
  return (
    <section aria-label="Resumen del plan" className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5">
      <h2 className="text-lg font-semibold tracking-tight">Resumen del plan</h2>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Largo de corte</dt>
        <dd className="tabular-nums">{formatMm(summary.length_mm)}</dd>
        <dt className="text-muted-foreground">Tiempo estimado</dt>
        <dd className="tabular-nums">{formatDuration(summary.time_s)}</dd>
        <dt className="text-muted-foreground">Contornos</dt>
        <dd className="tabular-nums">{plural(contoursInPlan, 'contorno', 'contornos')}</dd>
        {skippedOpen.length > 0 && (
          <>
            <dt className="text-muted-foreground">Sin cortar</dt>
            <dd className="tabular-nums">{plural(skippedOpen.length, 'abierto sin confirmar', 'abiertos sin confirmar')}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Herramienta</dt>
        <dd>{toolNames.length > 0 ? toolNames.join(', ') : 'Ninguna'}</dd>
      </dl>
      {warnings.length > 0 && (
        <ul className="flex flex-col gap-2 rounded-lg border border-amber-600/60 bg-amber-500/10 px-3 py-2 text-sm">
          {warnings.map((warning) => (
            <li key={warning} className="[overflow-wrap:anywhere]">
              {humanWarning(warning)}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
