import { useState } from 'react'
import { Button, buttonVariants } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { errorMessage } from '@/api'
import { formatMm } from '@/lib/contour-info'
import { formatDuration } from '@/lib/duration'
import { LaserUnconfiguredNotice } from '@/components/LaserUnconfiguredNotice'
import { LASER_UNCONFIGURED_HINT, laserBlocksCutting } from '@/lib/laser'
import { humanWarning, plural } from '@/lib/spanish'
import { cn } from '@/lib/utils'
import { TERMINAL_JOB_STATES } from '@/types'
import { useAppStore } from '@/store'

export function PlanPanel() {
  const document = useAppStore((s) => s.document)
  const toolRecipes = useAppStore((s) => s.toolRecipes)
  const plan = useAppStore((s) => s.plan)
  const confirmOpen = useAppStore((s) => s.confirmOpen)
  const setConfirmOpen = useAppStore((s) => s.setConfirmOpen)
  const planJob = useAppStore((s) => s.planJob)
  const planNotice = useAppStore((s) => s.planNotice)
  const jobRunning = useAppStore(
    (s) => s.activeJobId !== null || (s.progress !== null && !TERMINAL_JOB_STATES.has(s.progress.state)),
  )
  const robot = useAppStore((s) => s.robot)
  const layerRecipes = useAppStore((s) => s.layerRecipes)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const runPlan = async () => {
    setBusy(true)
    setError(null)
    try {
      await planJob()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // Confirmar o quitar un contorno abierto replanifica con la lista nueva.
  const toggleOpen = (contourId: string, checked: boolean) => {
    const next = checked ? [...confirmOpen, contourId] : confirmOpen.filter((id) => id !== contourId)
    setConfirmOpen(next)
    void runPlan()
  }

  if (!document) return null

  // Hay contornos que cortar con láser: con plan, los del plan; sin plan, los de capas con receta.
  const hasContours = plan
    ? plan.contours.length > 0
    : document.contours.some((contour) => Boolean(layerRecipes[contour.layer]))
  const laserMissing = laserBlocksCutting(robot, hasContours)

  // Los contornos se nombran por su número en el documento, nunca por su id interno.
  const contourLabel = (contourId: string) => {
    const index = document.contours.findIndex((contour) => contour.id === contourId)
    const contour = document.contours[index]
    return contour ? `Contorno ${index + 1} · capa ${contour.layer}` : 'Contorno sin localizar'
  }
  const toolNames = plan
    ? [...new Set(plan.contours.map((item) => item.tool_recipe_id))].map(
        (id) => toolRecipes.find((tool) => tool.id === id)?.name ?? 'Receta no encontrada',
      )
    : []

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5" aria-label="Planear el corte">
      <h2 className="text-lg font-semibold tracking-tight">Planear</h2>
      {planNotice && (
        <p role="alert" className="rounded-lg border border-amber-600/60 bg-amber-500/10 px-3 py-2 text-sm font-medium">
          {planNotice}
        </p>
      )}
      {laserMissing && <LaserUnconfiguredNotice />}
      <Button className="h-11 text-base" disabled={busy || jobRunning || laserMissing} onClick={() => void runPlan()}>
        {busy ? 'Planeando…' : 'Planear'}
      </Button>
      {laserMissing && <p className="text-sm text-muted-foreground">{LASER_UNCONFIGURED_HINT}</p>}
      {jobRunning && (
        <p className="text-sm text-muted-foreground">Hay un trabajo en curso: no se puede planear hasta que termine.</p>
      )}

      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {plan && (
        <div className="flex flex-col gap-4" aria-live="polite">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Largo de corte</dt>
            <dd className="tabular-nums">{formatMm(plan.summary.length_mm)}</dd>
            <dt className="text-muted-foreground">Tiempo estimado</dt>
            <dd className="tabular-nums">{formatDuration(plan.summary.time_s)}</dd>
            <dt className="text-muted-foreground">Contornos</dt>
            <dd className="tabular-nums">{plan.summary.contours}</dd>
            <dt className="text-muted-foreground">Herramienta</dt>
            <dd>{toolNames.length > 0 ? toolNames.join(', ') : 'Ninguna'}</dd>
          </dl>

          {!plan.summary.fits_table && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              La pieza no cabe en la mesa: el trabajo no se podrá cortar.
            </p>
          )}

          {plan.contours.length === 0 && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              El plan sale con 0 contornos: ninguna capa con receta tiene contornos que cortar. Asigne una receta de
              material a cada capa que quiera cortar.
            </p>
          )}

          {plan.warnings.length > 0 && (
            <ul className="flex flex-col gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
              {plan.warnings.map((warning) => (
                <li key={warning} className="[overflow-wrap:anywhere]">
                  {humanWarning(warning)}
                </li>
              ))}
            </ul>
          )}

          {plan.skipped_open.length > 0 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">
                {plural(plan.skipped_open.length, 'contorno abierto omitido', 'contornos abiertos omitidos')}
              </legend>
              {plan.skipped_open.map((contourId) => (
                <label key={contourId} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                  <Checkbox
                    checked={confirmOpen.includes(contourId)}
                    disabled={busy}
                    onCheckedChange={(checked) => toggleOpen(contourId, checked)}
                  />
                  Cortar {contourLabel(contourId)} (abierto)
                </label>
              ))}
            </fieldset>
          )}

          <a href="#ejecutar" className={cn(buttonVariants({ variant: 'default' }), 'h-11 px-4 text-base')}>
            Ir a Ejecutar
          </a>
        </div>
      )}
    </section>
  )
}
