import { useEffect, useMemo, useState } from 'react'
import { Play } from 'lucide-react'
import { errorMessage } from '@/api'
import { ScreenEmpty } from '@/components/ScreenEmpty'
import { RunBanners } from '@/components/run/RunBanners'
import { RunControls } from '@/components/run/RunControls'
import { RunPathCanvas } from '@/components/run/RunPathCanvas'
import { RunPlanSummary } from '@/components/run/RunPlanSummary'
import { RunStatePanel } from '@/components/run/RunStatePanel'
import { RunSummary } from '@/components/run/RunSummary'
import { isTerminal, outputAlarm, runFailure, runGate, type RunFailure } from '@/components/run/run-rules'
import { ROBOT_FRESH_MS, laserBlocksCutting, laserReading, laserUnconfigured } from '@/lib/laser'
import { isCurrentPlacedView } from '@/lib/placed-view'
import { useNowMs } from '@/lib/useNowMs'
import { useAppStore, useIsViewOnly } from '@/store'
import type { Bounds, Contour, PlanContour, PlanSummary, Step, Vec6 } from '@/types'

// Lo que dibuja y lanza la pantalla: el plan en memoria o el recuperado del servidor.
interface RunSource {
  jobId: string
  steps: Step[]
  contours: PlanContour[]
  summary: PlanSummary
  warnings: string[]
  skippedOpen: string[]
  placed: Contour[]
  placedBounds: Bounds | null
}

export function RunScreen() {
  const document = useAppStore((s) => s.document)
  const plan = useAppStore((s) => s.plan)
  const placedView = useAppStore((s) => s.placedView)
  const placement = useAppStore((s) => s.placement)
  const layerRecipes = useAppStore((s) => s.layerRecipes)
  const table = useAppStore((s) => s.table)
  const toolRecipes = useAppStore((s) => s.toolRecipes)
  const progress = useAppStore((s) => s.progress)
  const progressAt = useAppStore((s) => s.progressAt)
  const robot = useAppStore((s) => s.robot)
  const robotAt = useAppStore((s) => s.robotAt)
  const cell = useAppStore((s) => s.cell)
  const link = useAppStore((s) => s.link)
  const activeJobId = useAppStore((s) => s.activeJobId)
  const recovery = useAppStore((s) => s.recovery)
  const lostJobId = useAppStore((s) => s.lostJobId)
  const outputAlarmAckJobId = useAppStore((s) => s.outputAlarmAckJobId)
  const planNotice = useAppStore((s) => s.planNotice)
  const loadTable = useAppStore((s) => s.loadTable)
  const loadRecipes = useAppStore((s) => s.loadRecipes)
  const refreshRobot = useAppStore((s) => s.refreshRobot)
  const recoverPlan = useAppStore((s) => s.recoverPlan)
  const currentJobId = useAppStore((s) => s.currentJobId)
  const refreshCurrentJob = useAppStore((s) => s.refreshCurrentJob)
  const viewOnly = useIsViewOnly()
  const runJob = useAppStore((s) => s.runJob)
  const pauseJob = useAppStore((s) => s.pauseJob)
  const resumeJob = useAppStore((s) => s.resumeJob)

  const now = useNowMs()
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<RunFailure | null>(null)

  // Al montar (también tras recargar): mesa, recetas y estado del robot con el trabajo activo.
  useEffect(() => {
    loadTable().catch((e: unknown) => setLoadError(errorMessage(e)))
    loadRecipes().catch((e: unknown) => setLoadError(errorMessage(e)))
    refreshRobot().catch(() => undefined)
    refreshCurrentJob().catch(() => undefined)
  }, [loadTable, loadRecipes, refreshRobot, refreshCurrentJob])

  // Un visor ve el trabajo del puesto de control: el activo o, sin ninguno, el último planeado por el titular.
  const wantedJobId = activeJobId ?? (viewOnly ? currentJobId : null)

  // Trabajo a la vista sin plan en memoria (recarga o visor): se recupera el plan del servidor una vez.
  useEffect(() => {
    if (!wantedJobId || plan?.job_id === wantedJobId || recovery?.jobId === wantedJobId) return
    recoverPlan(wantedJobId).catch(() => undefined)
  }, [wantedJobId, plan, recovery, recoverPlan])

  const planSource = useMemo((): RunSource | null => {
    if (!plan) return null
    const placed = isCurrentPlacedView(placedView, document?.id ?? null, placement, layerRecipes, table ? table.size_mm.join('x') : '') ? placedView : null
    return {
      jobId: plan.job_id,
      steps: plan.steps,
      contours: plan.contours,
      summary: plan.summary,
      warnings: plan.warnings,
      skippedOpen: plan.skipped_open,
      placed: placed?.contours ?? [],
      placedBounds: placed?.bounds ?? null,
    }
  }, [plan, document, placedView, placement, layerRecipes, table])

  const recoveredSource = useMemo((): RunSource | null => {
    if (!recovery?.detail) return null
    const detail = recovery.detail
    return {
      jobId: recovery.jobId,
      steps: detail.steps,
      contours: detail.contours,
      summary: detail.summary,
      warnings: detail.warnings,
      skippedOpen: detail.skipped_open,
      placed: detail.placed_contours,
      placedBounds: null,
    }
  }, [recovery])

  // Con un trabajo a la vista se muestra el plan que lo lanzó; el recuperado se conserva hasta planear de nuevo.
  // Un trabajo terminado que no es el del plan en memoria no cambia el recorrido: manda el plan.
  const foreignTerminal = progress !== null && isTerminal(progress) && plan !== null && progress.job_id !== plan.job_id
  const jobKey = activeJobId ?? (viewOnly && currentJobId ? currentJobId : null) ?? (foreignTerminal && plan ? plan.job_id : (progress?.job_id ?? null))
  const fromPlan = planSource !== null && (jobKey === null || planSource.jobId === jobKey)
  const source = fromPlan
    ? planSource
    : recoveredSource !== null && (jobKey === null || recoveredSource.jobId === jobKey)
      ? recoveredSource
      : null
  const hasPlan = source !== null && source === planSource
  const recovered = source !== null && !hasPlan

  // El servidor manda: un trabajo activo puede no tener progreso si se volvió a planear durante el corte.
  const jobActive = (progress !== null && !isTerminal(progress)) || activeJobId !== null
  const own = source && progress?.job_id === source.jobId ? progress : null
  const dryStarted = own?.dry_run === true
  const dryDone = dryStarted && own?.state === 'done'
  const realStarted = own !== null && own.dry_run === false
  const tableState = table === null ? 'loading' : table.frame.pose !== null && table.points !== null ? 'ready' : 'uncalibrated'
  const robotFresh = robotAt !== null && now - robotAt <= ROBOT_FRESH_MS
  const estop = robot?.estop ?? null
  // La salida se lee solo de la telemetría del robot; sin lectura fresca es «desconocida», nunca «apagada».
  const laser = laserReading(robot, robotFresh)
  // El TCP es el del robot ahora; con telemetría vieja no se dibuja (no se congela en la última posición).
  const robotTcp: Vec6 | null = robot && robotFresh && robot.connected ? robot.tcp : null
  // Alarma de salida: la del trabajo visible o la que el servidor marca sin trabajo, si no se reconoció.
  // El servidor pone `output_unconfirmed` a false al desbloquear: manda él, no el reconocimiento local.
  const serverUnconfirmed = robot?.output_unconfirmed === true
  const alarm = outputAlarm(progress, outputAlarmAckJobId) || serverUnconfirmed

  const gate = runGate({
    hasPlan,
    recovered,
    fits: source?.summary.fits_table ?? false,
    hasContours: (source?.contours.length ?? 0) > 0,
    table: tableState,
    robotFresh,
    robotConnected: robot?.connected ?? false,
    estop: estop ?? true,
    cellLocked: cell.locked,
    laserUnconfigured: laserUnconfigured(robot),
    jobActive,
    dryStarted,
    dryDone,
    realStarted,
  })
  const canResume = robotFresh && estop === false
  const resumeHint = canResume ? null : 'Reanudar necesita datos recientes del robot y sin paro de emergencia.'
  // Tras un desbloqueo exitoso la alarma de este trabajo queda reconocida: el resumen muestra la telemetría actual.
  const acked = progress !== null && outputAlarmAckJobId === progress.job_id
  const terminal = isTerminal(progress)
  const recoveryError = wantedJobId && recovery?.jobId === wantedJobId ? recovery.error : null

  const toolNames = source
    ? [...new Set(source.contours.map((item) => item.tool_recipe_id))].map(
        (id) => toolRecipes.find((tool) => tool.id === id)?.name ?? 'Receta no encontrada',
      )
    : []

  const act = async (action: () => Promise<void>) => {
    setBusy(true)
    setFailure(null)
    try {
      await action()
    } catch (e) {
      setFailure(runFailure(e))
      refreshRobot().catch(() => undefined)
    } finally {
      setBusy(false)
    }
  }

  const showable = source !== null || progress !== null || wantedJobId !== null || cell.locked || lostJobId !== null
  if (!showable) {
    return (
      <>
        {planNotice && (
          <p role="alert" className="mb-6 rounded-lg border border-amber-600/60 bg-amber-500/10 px-3 py-2 text-sm font-medium">
            {planNotice}
          </p>
        )}
        <ScreenEmpty
          step={5}
          title="Ejecutar"
          icon={Play}
          hints={['Reproducir sin láser', 'Cortar', 'Pausa']}
        >
          Todavía no hay un plan para cortar. Importe o dibuje una pieza, colóquela sobre la mesa y planee el corte
          en Colocar. Después volverá aquí para simular y cortar.{' '}
          <a href="#colocar" className="inline-flex min-h-11 items-center font-medium underline">
            Ir a Colocar
          </a>
        </ScreenEmpty>
      </>
    )
  }

  const canvasMessage = source
    ? table
      ? null
      : 'Cargando la mesa.'
    : wantedJobId && !recoveryError
      ? 'Cargando el recorrido del trabajo activo.'
      : 'Sin recorrido: el plan de este trabajo no está disponible.'

  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <p className="text-sm font-semibold tracking-wider text-muted-foreground uppercase">Paso 5 de 5</p>
        <h1 className="text-4xl font-semibold tracking-tight">Ejecutar</h1>
        <p className="max-w-prose text-muted-foreground">
          Revise el recorrido, reprodúzcalo sin láser y solo entonces corte.
        </p>
      </header>

      {loadError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          No se pudo cargar la mesa o las recetas: {loadError}
        </p>
      )}

      <RunBanners
        table={tableState}
        fits={source ? source.summary.fits_table : null}
        estop={estop === true}
        outputAlarm={alarm}
        cellLocked={cell.locked}
        cellReason={cell.reason}
        recoveryError={recoveryError}
        planNotice={planNotice}
        linkDown={link !== 'open'}
        lostJob={lostJobId !== null}
        laserMissing={laserBlocksCutting(robot, source === null || source.contours.length > 0)}
        robotConnected={robot?.connected ?? false}
      />

      {/* Móvil: estado y resultado, lienzo y acciones. Escritorio: el resultado arriba a la derecha, sin desplazarse. */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start">
        <div className="order-1 flex min-w-0 flex-col gap-5 lg:col-start-2 lg:row-start-1">
          <div className="order-1 lg:order-2">
            <RunStatePanel
              progress={progress}
              progressAt={progressAt}
              nowMs={now}
              robotFresh={robotFresh}
              estop={estop}
              laser={laser}
              outputUnconfirmed={alarm}
              acked={acked}
              laserUnconfigured={laserUnconfigured(robot)}
              cellLocked={cell.locked}
              cellReason={cell.reason}
              linkOpen={link === 'open'}
              lost={lostJobId !== null}
            />
          </div>
          {progress && terminal && (
            <div className="order-2 lg:order-1">
              <RunSummary progress={progress} laser={laser} acked={acked} />
            </div>
          )}
        </div>

        <div className="order-2 flex min-w-0 flex-col gap-4 lg:col-start-1 lg:row-span-2 lg:row-start-1">
          <div className="relative h-[60svh] min-h-80 overflow-hidden rounded-2xl border border-border bg-card lg:h-[calc(100svh-16rem)]">
            {source && table && (
              <RunPathCanvas
                table={table}
                steps={source.steps}
                placed={source.placed}
                placedBounds={source.placedBounds}
                progress={own}
                tcp={robotTcp}
                fitKey={`${source.jobId}:${table.size_mm.join('x')}`}
              />
            )}
            {canvasMessage && <p className="p-4 text-sm text-muted-foreground">{canvasMessage}</p>}
          </div>
          <RunLegend />
        </div>

        <div className="order-3 flex min-w-0 flex-col gap-5 lg:col-start-2 lg:row-start-2">
          <RunControls
            gate={gate}
            state={progress?.state ?? null}
            jobActive={jobActive}
            canResume={canResume}
            resumeHint={resumeHint}
            busy={busy}
            failure={failure}
            onSimulate={() => void act(() => runJob(true))}
            onCut={() => void act(() => runJob(false))}
            onPause={() => void act(pauseJob)}
            onResume={() => void act(resumeJob)}
          />
          {source && (
            <RunPlanSummary
              summary={source.summary}
              toolNames={toolNames}
              contoursInPlan={source.contours.length}
              warnings={source.warnings}
              skippedOpen={source.skippedOpen}
            />
          )}
        </div>
      </div>
    </section>
  )
}

function RunLegend() {
  return (
    <ul aria-label="Leyenda del recorrido" className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
      <LegendItem swatch="h-1 w-8 rounded bg-foreground" label="Hecho" />
      <LegendItem swatch="h-1.5 w-8 rounded bg-primary" label="En curso" />
      <LegendItem swatch="h-px w-8 bg-muted-foreground/40" label="Pendiente" />
      <LegendItem swatch="w-8 border-t border-dashed border-muted-foreground" label="Viaje sin corte" />
      <LegendItem swatch="h-px w-8 bg-muted-foreground" label="Colocado" />
      <LegendItem swatch="size-3 rounded-full border-2 border-primary" label="TCP" />
    </ul>
  )
}

function LegendItem({ swatch, label }: { swatch: string; label: string }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden className={swatch} />
      {label}
    </li>
  )
}
