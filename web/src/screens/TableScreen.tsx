import { useEffect, useState } from 'react'
import { Plug, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/api'
import { TablePreview } from '@/components/table/TablePreview'
import { TableSizeForm } from '@/components/table/TableSizeForm'
import { CalibrationWizard } from '@/components/table/CalibrationWizard'
import { JogPanel, OpenJogButton } from '@/components/table/JogPanel'
import { ToolCalibrationWizard } from '@/components/table/ToolCalibrationWizard'
import { LaserOutputForm } from '@/components/table/LaserOutputForm'
import { useAppStore, useControlHint } from '@/store'
import type { Vec6 } from '@/types'

export function TableScreen() {
  const table = useAppStore((s) => s.table)
  const loadTable = useAppStore((s) => s.loadTable)
  const loadRecipes = useAppStore((s) => s.loadRecipes)
  const robot = useAppStore((s) => s.robot)
  const activeJobId = useAppStore((s) => s.activeJobId)
  const cell = useAppStore((s) => s.cell)
  const tableWarning = useAppStore((s) => s.tableWarning)
  const connectRobot = useAppStore((s) => s.connectRobot)
  const controlHint = useControlHint()
  const blocked = controlHint !== null
  const [loadError, setLoadError] = useState<string | null>(null)
  const [connectError, setConnectError] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [previewSize, setPreviewSize] = useState<[number, number] | null>(null)
  const [captured, setCaptured] = useState<(Vec6 | null)[]>([null, null, null])

  useEffect(() => {
    loadTable().catch((e: unknown) => setLoadError(errorMessage(e)))
    loadRecipes().catch((e: unknown) => setLoadError(errorMessage(e)))
  }, [loadTable, loadRecipes])

  // Un trabajo, una celda bloqueada o un paro impiden mover el brazo; el motivo se muestra.
  const blockedReason = blocked
    ? controlHint
    : !robot
    ? 'Esperando el estado del robot.'
    : activeJobId
      ? 'Hay un trabajo activo: no se mueve el brazo ni se calibra la mesa.'
      : cell.locked
        ? `Celda bloqueada: ${cell.reason ?? 'motivo desconocido'}. Desbloquéela en la barra superior.`
        : robot.estop
          ? 'Paro de emergencia activo.'
          : !robot.connected
            ? 'El robot no está conectado.'
            : null

  const sizeBlockReason = blocked
    ? controlHint
    : activeJobId
      ? 'Hay un trabajo activo: no se cambia la mesa.'
      : null
  const laserBlockReason = blocked
    ? controlHint
    : activeJobId
      ? 'Hay un trabajo activo: no se cambia la salida.'
      : null

  const onConnect = async () => {
    setConnecting(true)
    setConnectError(null)
    try {
      await connectRobot()
      toast.success('Robot reconectado.')
    } catch (e) {
      setConnectError(errorMessage(e))
    } finally {
      setConnecting(false)
    }
  }

  return (
    <section className="flex flex-col gap-6">
      <JogPanel blockedReason={blockedReason} />
      <header className="flex flex-col gap-2">
        <p className="text-sm font-semibold tracking-wider text-muted-foreground uppercase">Paso 2 de 5</p>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-4xl font-semibold tracking-tight">Mesa</h1>
          <OpenJogButton />
        </div>
        <p className="max-w-prose text-muted-foreground">
          Defina el tamaño de la mesa y calíbrela con tres puntos del brazo. Así las coordenadas de los cortes
          coinciden con la mesa real.
        </p>
      </header>

      {loadError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          No se pudo cargar la mesa: {loadError}
        </p>
      )}

      {robot && !robot.connected && (
        <div className="flex flex-col items-start gap-3 rounded-2xl border border-amber-500/50 bg-amber-500/10 p-4 md:flex-row md:items-center md:justify-between">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Plug className="size-4" />
            El robot no está conectado. Reconéctelo para mover el brazo.
          </p>
          <Button
            variant="outline"
            className="h-11 px-4 text-base"
            disabled={connecting || activeJobId !== null || blocked}
            onClick={() => void onConnect()}
          >
            {connecting && !robot.connected ? 'Reconectando…' : 'Reconectar robot'}
          </Button>
          {blocked && <p className="text-sm text-muted-foreground">{controlHint}</p>}
          {connectError && (
            <p role="alert" className="w-full text-sm text-destructive">
              {connectError}
            </p>
          )}
        </div>
      )}

      {table ? (
        <>
          {table.frame.pose === null && (
            <p role="note" className="flex items-start gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-sm">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              La mesa todavía no está calibrada. Sin calibración no se puede cortar.
            </p>
          )}
          {tableWarning && (
            <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
              {tableWarning}
            </p>
          )}

          <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
            <div className="flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5">
              <h2 className="text-lg font-semibold tracking-tight">Tamaño de la mesa</h2>
              <TableSizeForm
                table={table}
                disabledReason={sizeBlockReason}
                onSizeChange={setPreviewSize}
              />
            </div>
            <div className="flex min-w-0 flex-col gap-3">
              <div className="relative h-72 overflow-hidden rounded-2xl border border-border bg-card md:h-80">
                <TablePreview
                  className="size-full"
                  size={previewSize ?? table.size_mm}
                  points={captured}
                />
              </div>
              <p className="text-sm text-muted-foreground">
                Vista a escala desde el origen P1, con los ejes X e Y y los puntos capturados.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5">
            <h2 className="text-lg font-semibold tracking-tight">Salida del láser</h2>
            <LaserOutputForm disabledReason={laserBlockReason} testBlockReason={blockedReason} />
          </div>

          <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5">
            <h2 className="text-lg font-semibold tracking-tight">Calibración de la herramienta (TCP)</h2>
            <ToolCalibrationWizard blockedReason={blockedReason} />
          </div>

          <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5">
            <h2 className="text-lg font-semibold tracking-tight">Calibración en 3 puntos</h2>
            <CalibrationWizard
              table={table}
              blockedReason={blockedReason}
              captured={captured}
              onCapturedChange={setCaptured}
            />
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          Cargando la mesa…
        </p>
      )}
    </section>
  )
}
