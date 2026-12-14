import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ConfirmButton } from '@/components/ConfirmButton'
import { errorMessage } from '@/api'
import { ROBOT_FRESH_MS } from '@/lib/laser'
import { cn } from '@/lib/utils'
import { useNowMs } from '@/lib/useNowMs'
import { useAppStore, useControlHint } from '@/store'

// Reconexión del robot en la cabecera, junto al Stop: no hace falta ir a Mesa tras un corte de cable.
// Sin robot (desconectado o con el estado congelado) es un toque; con el robot sano pide confirmación,
// porque reconectar abre otra sesión y apaga las salidas.
export function ReconnectButton() {
  const link = useAppStore((s) => s.link)
  const robot = useAppStore((s) => s.robot)
  const robotAt = useAppStore((s) => s.robotAt)
  const activeJobId = useAppStore((s) => s.activeJobId)
  const connectRobot = useAppStore((s) => s.connectRobot)
  const hint = useControlHint()
  const now = useNowMs(1000)
  const [connecting, setConnecting] = useState(false)

  const fresh = robotAt !== null && now - robotAt <= ROBOT_FRESH_MS
  const needed = robot !== null && (!robot.connected || robot.stale || !fresh)
  const reason =
    link !== 'open'
      ? 'Sin conexión con el servidor: no se puede reconectar el robot.'
      : hint !== null
        ? hint
        : activeJobId !== null
          ? 'Hay un trabajo activo: no se reconecta el robot.'
          : undefined
  const disabled = connecting || reason !== undefined

  const onConnect = async () => {
    setConnecting(true)
    try {
      await connectRobot()
      toast.success('Robot reconectado.')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setConnecting(false)
    }
  }

  const label = (
    <>
      <RefreshCw className={cn('size-4', connecting && 'animate-spin')} />
      <span className={cn(!needed && 'max-md:sr-only')}>{connecting ? 'Reconectando…' : 'Reconectar'}</span>
    </>
  )
  const className = cn(
    'h-11 shrink-0 gap-2 px-3 text-base md:px-4',
    needed && 'border-amber-500 bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300',
  )

  if (needed) {
    return (
      <Button variant="outline" className={className} title={reason} disabled={disabled} onClick={() => void onConnect()}>
        {label}
      </Button>
    )
  }
  return (
    <ConfirmButton
      variant="outline"
      className={className}
      title={reason ?? 'Reconectar el robot (abre otra sesión y apaga las salidas)'}
      confirmLabel="Confirmar"
      disabled={disabled}
      onConfirm={() => void onConnect()}
    >
      {label}
    </ConfirmButton>
  )
}
