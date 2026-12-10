import { Button } from '@/components/ui/button'
import { ConfirmButton } from '@/components/ConfirmButton'
import { ViewOnlyGate } from '@/components/session/ViewOnlyGate'
import type { Blocker, RunFailure, RunGate } from '@/components/run/run-rules'
import type { ScreenId } from '@/layout/routes'
import type { JobState } from '@/types'

interface RunControlsProps {
  gate: RunGate
  state: JobState | null
  jobActive: boolean
  canResume: boolean
  resumeHint: string | null
  busy: boolean
  failure: RunFailure | null
  onSimulate: () => void
  onCut: () => void
  onPause: () => void
  onResume: () => void
}

const BIG = 'h-14 w-full text-lg'
const LINK = 'inline-flex min-h-11 items-center font-medium underline'
const LINK_LABEL: Partial<Record<ScreenId, string>> = {
  mesa: 'Ir a Mesa',
  colocar: 'Ir a Colocar',
}

// Motivo de bloqueo con enlace a la pantalla que lo arregla.
function Hint({ text, blocker }: { text: string; blocker: Blocker | null }) {
  const screen = blocker && blocker.text === text ? blocker.screen : null
  const label = screen ? LINK_LABEL[screen] : undefined
  return (
    <p className="text-sm text-muted-foreground">
      {text}
      {screen && label && (
        <>
          {' '}
          <a href={`#${screen}`} className={LINK}>
            {label}
          </a>
        </>
      )}
    </p>
  )
}

// Orden del operador: simular, luego cortar con confirmación; pausa y reanudar durante el trabajo.
export function RunControls({
  gate,
  state,
  jobActive,
  canResume,
  resumeHint,
  busy,
  failure,
  onSimulate,
  onCut,
  onPause,
  onResume,
}: RunControlsProps) {
  const moving = state === 'cutting' || state === 'dry_run' || state === 'resuming'
  const cutHint = gate.cutHint !== gate.simulateHint ? gate.cutHint : null

  return (
    <section aria-label="Acciones" className="flex flex-col gap-5 rounded-2xl border border-border bg-card p-4 md:p-5">
      <h2 className="text-lg font-semibold tracking-tight">Acciones</h2>

      {/* Solo vista: todo lo que mueve el trabajo queda deshabilitado; Stop está fuera de esta sección. */}
      <ViewOnlyGate className="gap-5">

        {failure && (
          <div role="alert" className="flex flex-col gap-1 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <p className="[overflow-wrap:anywhere]">{failure.message}</p>
            {failure.replan && (
              <p>
                Hay que volver a planear.{' '}
                <a href="#colocar" className={LINK}>
                  Ir a Colocar
                </a>
              </p>
            )}
          </div>
        )}

        <div className="flex flex-col gap-2">
          <Button variant="outline" className={BIG} disabled={busy || !gate.canSimulate} onClick={onSimulate}>
            Reproducir sin láser
          </Button>
          {!gate.canSimulate && gate.simulateHint && <Hint text={gate.simulateHint} blocker={gate.blocker} />}
        </div>

        <div className="flex flex-col gap-2">
          {gate.canCut && !busy ? (
            <ConfirmButton className={BIG} confirmLabel="Confirmar corte" onConfirm={onCut}>
              Cortar
            </ConfirmButton>
          ) : (
            <Button className={BIG} disabled>
              Cortar
            </Button>
          )}
          {!gate.canCut && cutHint && <Hint text={cutHint} blocker={gate.blocker} />}
        </div>

        {jobActive && moving && (
          <Button variant="outline" className={BIG} disabled={busy} onClick={onPause}>
            Pausa
          </Button>
        )}

        {state === 'paused' && (
          <div className="flex flex-col gap-2">
            {canResume && !busy ? (
              <ConfirmButton variant="outline" className={BIG} confirmLabel="Confirmar reanudar" onConfirm={onResume}>
                Reanudar
              </ConfirmButton>
            ) : (
              <Button variant="outline" className={BIG} disabled>
                Reanudar
              </Button>
            )}
            {resumeHint && <p className="text-sm text-muted-foreground">{resumeHint}</p>}
          </div>
        )}
      </ViewOnlyGate>
    </section>
  )
}
