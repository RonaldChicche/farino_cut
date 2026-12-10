import { useEffect, useRef, useState } from 'react'
import { Square } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { errorMessage, STOP_UNCONFIRMED_MESSAGE } from '@/api'
import { stopVerdict } from '@/lib/stop-rules'
import { useAppStore } from '@/store'

// «waiting»: la parada se envió y el trabajo aún no llegó a un estado terminal.
// «stopped» solo con la salida confirmada apagada; «unconfirmed» si no se puede confirmar.
type Phase = 'idle' | 'busy' | 'waiting' | 'stopped' | 'unconfirmed'

const RESULT_VISIBLE_MS = 4000
// Plazo máximo de «Parando…», contado desde el toque: pasado, la parada queda sin confirmar.
const WAIT_LIMIT_MS = 8000

// Stop nunca se deshabilita: cada toque manda una parada al servidor, actúa al primer toque.
export function StopButton() {
  const stopRobot = useAppStore((s) => s.stopRobot)
  const stopPending = useAppStore((s) => s.stopPending)
  const progress = useAppStore((s) => s.progress)
  const cell = useAppStore((s) => s.cell)
  const robot = useAppStore((s) => s.robot)
  const [phase, setPhase] = useState<Phase>('idle')
  // Trabajo que se paró en el último toque (null: ninguno en curso, o la parada venció sin saberlo).
  const [stoppedJobId, setStoppedJobId] = useState<string | null>(null)
  const deadline = useRef<number | undefined>(undefined)
  // Cada toque tiene su número: la respuesta de un toque anterior no pisa al nuevo.
  const tap = useRef(0)

  const clearDeadline = () => {
    window.clearTimeout(deadline.current)
    deadline.current = undefined
  }
  useEffect(() => clearDeadline, [])

  // Con el trabajo ya terminal, el veredicto se fija una vez y no cambia después.
  if (phase === 'waiting' && !stopPending) setPhase(stopVerdict(stoppedJobId, progress, cell, robot))
  // Con un resultado a la vista, el plazo ya no corre.
  useEffect(() => {
    if (phase !== 'busy' && phase !== 'waiting') clearDeadline()
  }, [phase])

  const result: 'stopped' | 'unconfirmed' | null = phase === 'stopped' || phase === 'unconfirmed' ? phase : null

  useEffect(() => {
    if (result === null) return
    const timer = window.setTimeout(() => setPhase('idle'), RESULT_VISIBLE_MS)
    return () => window.clearTimeout(timer)
  }, [result])

  const onStop = async () => {
    const mine = ++tap.current
    clearDeadline()
    setPhase('busy')
    deadline.current = window.setTimeout(() => {
      if (tap.current === mine) setPhase((current) => (current === 'busy' || current === 'waiting' ? 'unconfirmed' : current))
    }, WAIT_LIMIT_MS)
    try {
      const { jobId, confirmed, outputOff } = await stopRobot()
      if (tap.current !== mine) return
      setStoppedJobId(jobId)
      if (!confirmed) {
        setPhase((current) => (current === 'busy' ? 'waiting' : current))
        toast.warning(STOP_UNCONFIRMED_MESSAGE)
        return
      }
      clearDeadline()
      if (outputOff) {
        setPhase('stopped')
        toast.success('Parada confirmada: salida apagada.')
      } else {
        setPhase('unconfirmed')
        toast.warning('Parada sin confirmar: compruebe el láser a mano.')
      }
    } catch (e) {
      if (tap.current !== mine) return
      clearDeadline()
      setPhase('idle')
      toast.error(`No se pudo detener: ${errorMessage(e)}`)
    }
  }

  const busy = phase === 'busy' || phase === 'waiting'
  const label =
    result === 'stopped' ? 'Detenido' : result === 'unconfirmed' ? 'Parada sin confirmar' : busy ? 'Parando…' : null

  return (
    <Button
      aria-live="polite"
      onClick={() => void onStop()}
      className={
        label
          ? 'h-11 min-w-28 bg-stop px-3 text-sm font-semibold text-stop-foreground hover:bg-stop/90'
          : 'h-11 w-28 bg-stop px-0 text-base font-semibold text-stop-foreground hover:bg-stop/90'
      }
    >
      {label ?? (
        <>
          <Square className="fill-current" />
          Stop
        </>
      )}
    </Button>
  )
}
