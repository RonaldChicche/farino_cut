import { useState } from 'react'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ConfirmButton } from '@/components/ConfirmButton'
import { api, errorMessage } from '@/api'
import { OpenJogButton } from '@/components/table/JogPanel'
import { useTcpPose } from '@/components/table/useTcpPose'
import { ROBOT_FRESH_MS } from '@/lib/laser'
import { useNowMs } from '@/lib/useNowMs'
import { useAppStore } from '@/store'
import type { TcpCalibrationResult, Vec6 } from '@/types'

const MIN_POSES = 4
const MAX_POSES = 12
const LABEL_KEYS = ['X', 'Y', 'Z', 'Rx', 'Ry', 'Rz'] as const

interface ToolCalibrationWizardProps {
  // Razón visible por la que no se puede mover ni capturar; null si todo está listo.
  blockedReason: string | null
}

// Calibración del TCP: la punta toca una referencia fija desde 4-12 orientaciones (posición por mínimos
// cuadrados) y, opcionalmente, una pose con el haz perpendicular a la mesa (orientación). Se leen poses de
// la brida, así que da igual qué herramienta esté activa en el robot.
export function ToolCalibrationWizard({ blockedReason }: ToolCalibrationWizardProps) {
  const [open, setOpen] = useState(false)

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Calcula el offset del TCP (el foco del láser respecto a la brida), también si la herramienta está montada
        en diagonal. Hágalo antes de calibrar la mesa.
      </p>
      {open ? (
        <ToolCalibrationSteps blockedReason={blockedReason} onClose={() => setOpen(false)} />
      ) : (
        <Button variant="outline" className="h-11 self-start px-4 text-base" onClick={() => setOpen(true)}>
          Calibrar la herramienta
        </Button>
      )}
    </div>
  )
}

function ToolCalibrationSteps({ blockedReason, onClose }: ToolCalibrationWizardProps & { onClose: () => void }) {
  const toolRecipes = useAppStore((s) => s.toolRecipes)
  const saveToolRecipe = useAppStore((s) => s.saveToolRecipe)
  const connected = useAppStore((s) => s.robot?.connected ?? false)
  const robotMoving = useAppStore((s) => s.robot?.motion_done === false)
  const robotAt = useAppStore((s) => s.robotAt)
  const jogging = useAppStore((s) => s.jogging)
  const link = useAppStore((s) => s.link)
  const now = useNowMs(1000)
  const { pose, error: poseError } = useTcpPose(connected, 'flange')
  const telemetryFresh = robotAt !== null && now - robotAt <= ROBOT_FRESH_MS
  const jogReason =
    link !== 'open'
      ? 'Sin conexión con el servidor: no se mueve el brazo.'
      : !telemetryFresh
        ? 'Estado del robot antiguo: no se mueve el brazo hasta tener una lectura nueva.'
        : null

  const [poses, setPoses] = useState<Vec6[]>([])
  const [perpendicular, setPerpendicular] = useState<Vec6 | null>(null)
  const [captureError, setCaptureError] = useState<string | null>(null)
  const [result, setResult] = useState<TcpCalibrationResult | null>(null)
  const [computeError, setComputeError] = useState<string | null>(null)
  const [computing, setComputing] = useState(false)
  const [targetTool, setTargetTool] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedName, setSavedName] = useState<string | null>(null)

  const captureReason =
    blockedReason ??
    jogReason ??
    (jogging ? 'Suelte el jog antes de capturar.' : robotMoving ? 'El brazo se está moviendo: espere a que pare.' : null)

  // Cualquier cambio en las poses deja viejo el resultado calculado.
  const changed = () => {
    setResult(null)
    setComputeError(null)
    setSavedName(null)
  }

  // La pose se lee en el momento de capturar y solo vale si nada cambió mientras se leía.
  const readFlange = async (): Promise<Vec6 | null> => {
    setCaptureError(null)
    const fresh = robotAt !== null && performance.now() - robotAt <= ROBOT_FRESH_MS
    if (!fresh) {
      setCaptureError('El estado del robot es antiguo: no se captura. Espere a una lectura nueva.')
      return null
    }
    let current: Vec6
    try {
      current = await api.robot.pose('flange')
    } catch (e) {
      setCaptureError(`No se pudo leer la pose: ${errorMessage(e)}`)
      return null
    }
    const after = useAppStore.getState()
    const stillFresh = after.robotAt !== null && performance.now() - after.robotAt <= ROBOT_FRESH_MS
    if (after.jogging || after.robot?.motion_done === false || !stillFresh) {
      setCaptureError('El robot cambió mientras se leía la pose: no se captura. Vuelva a intentarlo.')
      return null
    }
    return current
  }

  const capturePose = async () => {
    const current = await readFlange()
    if (!current) return
    setPoses((list) => (list.length >= MAX_POSES ? list : [...list, current]))
    changed()
  }

  const capturePerpendicular = async () => {
    const current = await readFlange()
    if (!current) return
    setPerpendicular(current)
    changed()
  }

  const compute = async () => {
    setComputing(true)
    setComputeError(null)
    setSavedName(null)
    try {
      setResult(await api.recipes.tools.calibrateTcp(poses, perpendicular))
    } catch (e) {
      setResult(null)
      setComputeError(errorMessage(e))
    } finally {
      setComputing(false)
    }
  }

  const save = async () => {
    const recipe = toolRecipes.find((tool) => tool.id === targetTool)
    if (!recipe || !result) return
    setSaving(true)
    setSaveError(null)
    try {
      const { id, ...rest } = recipe
      await saveToolRecipe(id, { ...rest, tcp_offset: result.tcp_offset })
      setSavedName(recipe.name)
      toast.success('Offset guardado en la herramienta.')
    } catch (e) {
      setSaveError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const residuals = result?.residuals_mm ?? []

  return (
    <div className="flex flex-col gap-8">
      <div role="note" className="flex flex-col gap-1 rounded-lg border border-border bg-muted px-3 py-2 text-sm">
        <p className="font-medium">Qué necesita</p>
        <p>
          Una referencia con punta, fija a la mesa (un tornillo o un punzón), y una punta guía en la herramienta que
          llegue justo al foco del láser. El láser sigue apagado durante todo el proceso.
        </p>
      </div>

      {toolRecipes.length === 0 && (
        <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
          Aún no hay herramientas donde guardar el resultado. Cree una en{' '}
          <a className="underline" href="#recetas">Recetas</a> (con offset 0) antes de empezar.
        </p>
      )}

      {blockedReason && (
        <p role="note" className="rounded-lg border border-border bg-muted px-3 py-2 text-sm">
          {blockedReason}
        </p>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="tcp-step-1">
        <h3 id="tcp-step-1" className="text-base font-semibold">1. Mover el brazo</h3>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <OpenJogButton className="self-start" />
          <p className="text-sm text-muted-foreground">El jog se abre en un panel lateral y se queda a mano mientras captura.</p>
        </div>
        <FlangeReadout pose={pose} error={poseError} connected={connected} />
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="tcp-step-2">
        <h3 id="tcp-step-2" className="text-base font-semibold">2. Tocar la referencia desde varias orientaciones</h3>
        <p className="text-sm text-muted-foreground">
          Lleve la punta a la referencia y capture. Repita inclinando la herramienta hacia delante, atrás y a los lados,
          con al menos 30° entre poses. Mínimo {MIN_POSES}; con 5 o 6 el resultado es más fiable.
        </p>
        {poses.length > 0 && (
          <ol className="flex flex-col gap-2">
            {poses.map((p, index) => (
              <li
                // Las poses no tienen id: el índice basta porque solo se añaden al final o se quitan.
                key={index}
                className="flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 text-sm tabular-nums"
              >
                <span className="w-16 shrink-0 font-semibold">Pose {index + 1}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  X {p[0].toFixed(1)} · Y {p[1].toFixed(1)} · Z {p[2].toFixed(1)} · Rx {p[3].toFixed(0)}° · Ry{' '}
                  {p[4].toFixed(0)}° · Rz {p[5].toFixed(0)}°
                </span>
                {residuals[index] !== undefined && (
                  <span className={residuals[index] > 1 ? 'shrink-0 text-destructive' : 'shrink-0 text-muted-foreground'}>
                    {residuals[index].toFixed(2)} mm
                  </span>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-11 shrink-0"
                  aria-label={`Quitar la pose ${index + 1}`}
                  onClick={() => {
                    setPoses((list) => list.filter((_, i) => i !== index))
                    changed()
                  }}
                >
                  <X className="size-4" />
                </Button>
              </li>
            ))}
          </ol>
        )}
        <Button
          className="h-12 self-start px-5 text-base"
          disabled={captureReason !== null || !pose || poses.length >= MAX_POSES}
          onClick={() => void capturePose()}
        >
          Capturar pose {poses.length + 1}
        </Button>
        {captureReason && <p className="text-sm text-muted-foreground">{captureReason}</p>}
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="tcp-step-3">
        <h3 id="tcp-step-3" className="text-base font-semibold">3. Orientación del haz (opcional)</h3>
        <p className="text-sm text-muted-foreground">
          Con una escuadra, ponga el haz perpendicular a la mesa, apuntando hacia abajo, y capture. Así la herramienta
          corta recta aunque esté montada en diagonal. Sin esta pose, la herramienta se toma alineada con la brida.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant={perpendicular ? 'outline' : 'default'}
            className="h-12 px-5 text-base"
            disabled={captureReason !== null || !pose}
            onClick={() => void capturePerpendicular()}
          >
            {perpendicular ? 'Capturar de nuevo' : 'Capturar haz perpendicular'}
          </Button>
          {perpendicular && (
            <>
              <span className="text-sm text-muted-foreground tabular-nums">
                Rx {perpendicular[3].toFixed(1)}° · Ry {perpendicular[4].toFixed(1)}° · Rz {perpendicular[5].toFixed(1)}°
              </span>
              <Button
                variant="ghost"
                className="h-11 px-3 text-base"
                onClick={() => {
                  setPerpendicular(null)
                  changed()
                }}
              >
                Quitar
              </Button>
            </>
          )}
        </div>
        {captureError && (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {captureError}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="tcp-step-4">
        <h3 id="tcp-step-4" className="text-base font-semibold">4. Calcular el offset</h3>
        <Button
          className="h-12 self-start px-5 text-base"
          disabled={computing || poses.length < MIN_POSES}
          onClick={() => void compute()}
        >
          {computing ? 'Calculando…' : 'Calcular'}
        </Button>
        {poses.length < MIN_POSES && (
          <p className="text-sm text-muted-foreground">
            Faltan {MIN_POSES - poses.length} {MIN_POSES - poses.length === 1 ? 'pose' : 'poses'}.
          </p>
        )}
        {computeError && (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {computeError}
          </p>
        )}
        {result && <ResultSummary result={result} hasOrientation={perpendicular !== null} />}
      </section>

      {result && (
        <section className="flex flex-col gap-3" aria-labelledby="tcp-step-5">
          <h3 id="tcp-step-5" className="text-base font-semibold">5. Guardar en una herramienta</h3>
          {toolRecipes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No hay herramientas. Cree una en <a className="underline" href="#recetas">Recetas</a> (con offset 0) y
              vuelva a calibrar: al salir de Mesa las poses capturadas se pierden.
            </p>
          ) : (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <select
                aria-label="Herramienta donde guardar el offset"
                className="h-11 w-full rounded-lg border border-input bg-transparent px-2.5 text-base sm:max-w-xs dark:bg-input/30"
                value={targetTool}
                onChange={(event) => {
                  setTargetTool(event.target.value)
                  setSavedName(null)
                }}
              >
                {targetTool === '' && <option value="" disabled>Elija una herramienta</option>}
                {toolRecipes.map((tool) => (
                  <option key={tool.id} value={tool.id}>
                    {tool.name}
                  </option>
                ))}
              </select>
              <ConfirmButton
                className="h-11 px-4 text-base"
                confirmLabel="Confirmar: reemplazar offset"
                disabled={saving || targetTool === ''}
                onConfirm={() => void save()}
              >
                {saving ? 'Guardando…' : 'Guardar offset'}
              </ConfirmButton>
            </div>
          )}
          {saveError && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {saveError}
            </p>
          )}
          {savedName && (
            <p role="status" className="rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-3 py-2 text-sm">
              Guardado en «{savedName}». Aplique esa herramienta en el paso 1 de la calibración de la mesa antes de
              capturar P1, P2 y P3.
            </p>
          )}
        </section>
      )}

      <Button variant="ghost" className="h-11 self-start px-3 text-base" onClick={onClose}>
        Cerrar el asistente
      </Button>
    </div>
  )
}

function ResultSummary({ result, hasOrientation }: { result: TcpCalibrationResult; hasOrientation: boolean }) {
  const [x, y, z, rx, ry, rz] = result.tcp_offset
  const good = result.residual_max_mm <= 1
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-4 text-sm tabular-nums">
      <p className="font-semibold">
        Offset: X {x.toFixed(2)}, Y {y.toFixed(2)}, Z {z.toFixed(2)} mm · Rx {rx.toFixed(2)}, Ry {ry.toFixed(2)}, Rz{' '}
        {rz.toFixed(2)}°
      </p>
      <p className={good ? 'text-muted-foreground' : 'text-destructive'}>
        Error: {result.residual_rms_mm.toFixed(2)} mm de media, {result.residual_max_mm.toFixed(2)} mm el peor punto
        {good ? '.' : ' (más de 1 mm: repita la pose marcada o capture más).'}
      </p>
      <p className="text-muted-foreground">Mayor diferencia de orientación entre poses: {result.spread_deg.toFixed(0)}°.</p>
      {!hasOrientation && (
        <p className="text-muted-foreground">Sin pose perpendicular: la rotación de la herramienta queda en 0.</p>
      )}
      {result.warnings.map((warning) => (
        <p key={warning} className="text-amber-700 dark:text-amber-400">
          {warning}
        </p>
      ))}
    </div>
  )
}

function FlangeReadout({ pose, error, connected }: { pose: Vec6 | null; error: string | null; connected: boolean }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-4">
      <p className="text-sm font-semibold">Pose de la brida en la base</p>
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
