import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ConfirmButton } from '@/components/ConfirmButton'
import { api, errorMessage } from '@/api'
import { JogPad } from '@/components/table/JogPad'
import { calibrationErrors, capturedForSelection } from '@/components/table/table-rules'
import { useTcpPose } from '@/components/table/useTcpPose'
import { useAppStore } from '@/store'
import { ROBOT_FRESH_MS } from '@/lib/laser'
import { useNowMs } from '@/lib/useNowMs'
import type { TableConfig, Vec6 } from '@/types'

const POINT_LABELS = ['P1 · origen', 'P2 · sobre el eje X', 'P3 · en el plano XY'] as const
const LABEL_KEYS = ['X', 'Y', 'Z', 'Rx', 'Ry', 'Rz'] as const

interface CalibrationWizardProps {
  table: TableConfig
  // Razón visible por la que no se puede mover ni calibrar; null si todo está listo.
  blockedReason: string | null
  // Puntos capturados (P1, P2, P3) en la base; el estado vive en la pantalla para dibujarlos.
  captured: (Vec6 | null)[]
  onCapturedChange: (next: (Vec6 | null)[]) => void
}

// Calibración en 3 puntos: herramienta, jog, captura de P1-P3 en la base y cálculo del marco.
export function CalibrationWizard({ table, blockedReason, captured: capturedProp, onCapturedChange }: CalibrationWizardProps) {
  const toolRecipes = useAppStore((s) => s.toolRecipes)
  const activeToolRecipeId = useAppStore((s) => s.activeToolRecipeId)
  const connected = useAppStore((s) => s.robot?.connected ?? false)
  const robotMoving = useAppStore((s) => s.robot?.motion_done === false)
  const robotAt = useAppStore((s) => s.robotAt)
  const jogging = useAppStore((s) => s.jogging)
  const applyTool = useAppStore((s) => s.applyTool)
  const calibrateTable = useAppStore((s) => s.calibrateTable)
  const link = useAppStore((s) => s.link)
  const now = useNowMs(1000)
  const { pose, error: poseError } = useTcpPose(connected)
  const telemetryFresh = robotAt !== null && now - robotAt <= ROBOT_FRESH_MS
  // El jog necesita enlace y telemetría nueva: sin ellas no se ve qué hace el brazo.
  const jogReason =
    link !== 'open' ? 'Sin conexión con el servidor: no se mueve el brazo.' : !telemetryFresh ? 'Estado del robot antiguo: no se mueve el brazo hasta tener una lectura nueva.' : null

  // Los puntos capturados son de una herramienta: si cambia la activa, se descartan.
  const lastActiveTool = useRef(activeToolRecipeId)
  useEffect(() => {
    if (lastActiveTool.current === activeToolRecipeId) return
    lastActiveTool.current = activeToolRecipeId
    onCapturedChange([null, null, null])
    // onCapturedChange cambia en cada render de la pantalla; solo importa el cambio de herramienta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeToolRecipeId])

  const [chosenTool, setChosenTool] = useState<string | null>(null)
  const [toolBusy, setToolBusy] = useState(false)
  const [toolError, setToolError] = useState<string | null>(null)
  const [captureError, setCaptureError] = useState<string | null>(null)
  const [calBusy, setCalBusy] = useState(false)
  const [calError, setCalError] = useState<string | null>(null)
  const [calWarnings, setCalWarnings] = useState<string[]>([])

  // Sin herramienta activa no se preselecciona ninguna: el operador elige y aplica una.
  const selectedTool = chosenTool ?? activeToolRecipeId ?? ''
  // Selección distinta de la herramienta activa: los puntos capturados con la otra se ocultan y se limpian ya.
  const captured = capturedForSelection(capturedProp, selectedTool, activeToolRecipeId)
  const staleCapture = captured !== capturedProp && capturedProp.some((point) => point !== null)
  useEffect(() => {
    if (staleCapture) onCapturedChange([null, null, null])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staleCapture])
  const toolName = toolRecipes.find((tool) => tool.id === selectedTool)?.name ?? ''
  const toolIsActive = selectedTool !== '' && activeToolRecipeId === selectedTool
  const errors = calibrationErrors(captured)
  const [p1, p2, p3] = captured
  const allCaptured = p1 !== null && p2 !== null && p3 !== null
  const ready = allCaptured && errors.every((e) => e === null)
  const calibrated = table.points !== null && table.frame.pose !== null
  const calibrateReason =
    blockedReason ??
    (!selectedTool
      ? 'Elija una herramienta de calibración.'
      : !toolIsActive
        ? 'Aplique la herramienta de calibración antes de calibrar.'
        : !ready
          ? 'Capture P1, P2 y P3 válidos.'
          : null)
  // Captura: pose fresca del robot, brazo parado, sin jog y con la herramienta de calibración activa.
  const captureReason =
    blockedReason ??
    (!toolIsActive
      ? 'Aplique la herramienta de calibración antes de capturar.'
      : jogging
        ? 'Suelte el jog antes de capturar.'
        : robotMoving
          ? 'El brazo se está moviendo: espere a que pare.'
          : null)

  const onApplyTool = async () => {
    setToolBusy(true)
    setToolError(null)
    try {
      await applyTool(selectedTool)
      toast.success('Herramienta aplicada.')
    } catch (e) {
      setToolError(errorMessage(e))
    } finally {
      setToolBusy(false)
    }
  }

  // Un punto solo se guarda si el conjunto sigue siendo válido; la pose se lee en el momento de capturar.
  const capture = async (index: number) => {
    setCaptureError(null)
    const fresh = robotAt !== null && performance.now() - robotAt <= ROBOT_FRESH_MS
    if (!fresh) {
      setCaptureError('El estado del robot es antiguo: no se captura. Espere a una lectura nueva.')
      return
    }
    const before = useAppStore.getState()
    let current: Vec6
    try {
      current = await api.robot.pose('base')
    } catch (e) {
      setCaptureError(`No se pudo leer la pose: ${errorMessage(e)}`)
      return
    }
    // La lectura tardó: si mientras tanto cambió la herramienta, empezó un jog o la telemetría envejeció, no vale.
    const after = useAppStore.getState()
    const stillFresh = after.robotAt !== null && performance.now() - after.robotAt <= ROBOT_FRESH_MS
    if (
      after.activeToolRecipeId !== before.activeToolRecipeId ||
      after.jogging ||
      after.robot?.motion_done === false ||
      !stillFresh
    ) {
      setCaptureError('El robot cambió mientras se leía la pose: no se captura. Vuelva a intentarlo.')
      return
    }
    const next = captured.map((point, i) => (i === index ? current : point))
    const problem = calibrationErrors(next).find((e) => e !== null)
    if (problem) {
      setCaptureError(problem)
      return
    }
    onCapturedChange(next)
  }

  const onCalibrate = async () => {
    if (!p1 || !p2 || !p3 || calibrateReason) return
    setCalBusy(true)
    setCalError(null)
    setCalWarnings([])
    try {
      setCalWarnings(
        await calibrateTable({ points: [p1, p2, p3], frame: 'base', tool_recipe_id: selectedTool }),
      )
      toast.success('Mesa calibrada.')
    } catch (e) {
      setCalError(errorMessage(e))
    } finally {
      setCalBusy(false)
    }
  }

  const calibrate = (
    <Button
      className="h-12 px-5 text-base"
      disabled={calBusy || calibrateReason !== null}
      onClick={() => void onCalibrate()}
    >
      {calBusy ? 'Calibrando…' : 'Calibrar la mesa'}
    </Button>
  )

  return (
    <div className="flex flex-col gap-8">
      {blockedReason && (
        <p role="note" className="rounded-lg border border-border bg-muted px-3 py-2 text-sm">
          {blockedReason}
        </p>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="cal-step-1">
        <h3 id="cal-step-1" className="text-base font-semibold">1. Herramienta de calibración</h3>
        <p className="text-sm text-muted-foreground">
          La punta de esta herramienta será el TCP durante la calibración.
        </p>
        {toolRecipes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No hay herramientas. Cree una en <a className="underline" href="#recetas">Recetas</a>.
          </p>
        ) : (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <select
              aria-label="Herramienta de calibración"
              className="h-11 w-full rounded-lg border border-input bg-transparent px-2.5 text-base sm:max-w-xs dark:bg-input/30"
              value={selectedTool}
              disabled={blockedReason !== null}
              onChange={(event) => setChosenTool(event.target.value)}
            >
              {selectedTool === '' && <option value="" disabled>Elija una herramienta</option>}
              {toolRecipes.map((tool) => (
                <option key={tool.id} value={tool.id}>
                  {tool.name}
                </option>
              ))}
            </select>
            <Button
              variant="outline"
              className="h-11 px-4 text-base"
              disabled={toolBusy || !selectedTool || blockedReason !== null}
              onClick={() => void onApplyTool()}
            >
              {toolBusy ? 'Aplicando…' : 'Aplicar herramienta'}
            </Button>
          </div>
        )}
        {toolIsActive && (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            Herramienta activa en el robot: {toolName}.
          </p>
        )}
        {toolError && (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {toolError}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="cal-step-2">
        <h3 id="cal-step-2" className="text-base font-semibold">2. Mover el brazo</h3>
        <JogPad disabled={blockedReason !== null || jogReason !== null} disabledReason={blockedReason === null ? jogReason : null} />
      </section>

      <section className="flex flex-col gap-4" aria-labelledby="cal-step-3">
        <h3 id="cal-step-3" className="text-base font-semibold">3. Capturar P1, P2 y P3</h3>
        <PoseReadout pose={pose} error={poseError} connected={connected} />
        <div className="grid gap-3 md:grid-cols-3">
          {POINT_LABELS.map((label, index) => {
            const point = captured[index]
            // P2 necesita P1 y P3 necesita P1 y P2: el orden evita puntos sin referencia.
            const needs = index === 0 ? true : captured[index - 1] !== null
            const disabled = captureReason !== null || !pose || !needs || poseError !== null
            return (
              <div key={label} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4">
                <p className="text-sm font-semibold">{label}</p>
                <p className="min-h-10 text-sm text-muted-foreground tabular-nums">
                  {point ? formatPoint(point) : 'Sin capturar'}
                </p>
                <p className="text-xs text-muted-foreground">
                  {errors[index] && <span className="text-destructive">{errors[index]}</span>}
                </p>
                <Button
                  variant={point ? 'outline' : 'default'}
                  className="h-12 text-base"
                  disabled={disabled}
                  onClick={() => void capture(index)}
                >
                  Capturar P{index + 1}
                </Button>
              </div>
            )
          })}
        </div>
        {captureError && (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {captureError}
          </p>
        )}
        {allCaptured && (
          <Button
            variant="ghost"
            className="h-11 self-start px-3 text-base"
            disabled={blockedReason !== null}
            onClick={() => onCapturedChange([null, null, null])}
          >
            Empezar de nuevo
          </Button>
        )}
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="cal-step-4">
        <h3 id="cal-step-4" className="text-base font-semibold">4. Calcular el marco</h3>
        {calibrated && <FrameSummary table={table} />}
        {calibrated ? (
          <ConfirmButton
            className="h-12 self-start px-5 text-base"
            confirmLabel="Recalibrar la mesa"
            disabled={calBusy || calibrateReason !== null}
            onConfirm={() => void onCalibrate()}
          >
            Calibrar la mesa
          </ConfirmButton>
        ) : (
          calibrate
        )}
        {calibrateReason && <p className="text-sm text-muted-foreground">{calibrateReason}</p>}
        {calWarnings.length > 0 && (
          <div role="note" className="flex flex-col gap-1 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
            {calWarnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        )}
        {calError && (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {calError}
          </p>
        )}
      </section>
    </div>
  )
}

function formatPoint(point: Vec6): string {
  return `X ${point[0].toFixed(1)} · Y ${point[1].toFixed(1)} · Z ${point[2].toFixed(1)} mm`
}

function PoseReadout({ pose, error, connected }: { pose: Vec6 | null; error: string | null; connected: boolean }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-4">
      <p className="text-sm font-semibold">Pose del TCP en la base</p>
      {!connected ? (
        <p className="text-sm text-muted-foreground">Sin lectura: el robot no está conectado.</p>
      ) : (
        <dl className="grid grid-cols-3 gap-x-4 gap-y-1 text-sm tabular-nums sm:grid-cols-6">
          {LABEL_KEYS.map((key, index) => (
            <div key={key} className="flex flex-col">
              <dt className="text-xs text-muted-foreground">{key}</dt>
              <dd className="font-medium">{pose ? pose[index].toFixed(1) : '—'}</dd>
            </div>
          ))}
        </dl>
      )}
      {error && connected && <p className="text-xs text-destructive">Sin lectura del robot: {error}</p>}
    </div>
  )
}

function FrameSummary({ table }: { table: TableConfig }) {
  const pose = table.frame.pose
  if (!pose) return null
  return (
    <p className="text-sm text-muted-foreground tabular-nums">
      Marco actual: origen X {pose[0].toFixed(1)}, Y {pose[1].toFixed(1)}, Z {pose[2].toFixed(1)} mm · rotación Rx{' '}
      {pose[3].toFixed(1)}, Ry {pose[4].toFixed(1)}, Rz {pose[5].toFixed(1)}°
    </p>
  )
}
