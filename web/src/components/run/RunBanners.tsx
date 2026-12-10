import { useState } from 'react'
import { OctagonAlert, TriangleAlert, WifiOff } from 'lucide-react'
import { errorMessage } from '@/api'
import { Button } from '@/components/ui/button'
import { LaserUnconfiguredNotice } from '@/components/LaserUnconfiguredNotice'
import { UnlockCellButton } from '@/layout/RobotStatus'
import { useAppStore, useIsBlocked } from '@/store'
import { cellUnlockAdvice } from '@/components/run/run-rules'
import { cn } from '@/lib/utils'

export interface RunBannerFacts {
  table: 'loading' | 'uncalibrated' | 'ready'
  // null: no hay plan que comprobar.
  fits: boolean | null
  estop: boolean
  outputAlarm: boolean
  cellLocked: boolean
  cellReason: string | null
  recoveryError: string | null
  // El plan en memoria se descartó porque el servidor ya no lo tiene.
  planNotice: string | null
  linkDown: boolean
  lostJob: boolean
  // La salida del láser no está configurada y hay (o puede haber) contornos que cortar.
  laserMissing: boolean
  // Robot conectado: cambia el texto de la celda bloqueada.
  robotConnected: boolean
}

const NOTE = 'flex items-start gap-2 rounded-lg border px-3 py-2 text-sm'
const WARN = 'border-amber-600/60 bg-amber-500/10'
const DANGER = 'border-destructive bg-destructive/10 text-destructive'
const LINK = 'inline-flex min-h-11 items-center font-medium underline'

// Avisos que impiden cortar, en orden de importancia: la alarma de salida y el paro van primero.
export function RunBanners({
  table,
  fits,
  estop,
  outputAlarm,
  cellLocked,
  cellReason,
  recoveryError,
  planNotice,
  linkDown,
  lostJob,
  laserMissing,
  robotConnected,
}: RunBannerFacts) {
  return (
    <div className="flex flex-col gap-3">
      {outputAlarm && (
        <div role="alert" className="flex flex-col gap-2 rounded-xl bg-alarm px-4 py-3 text-alarm-foreground">
          <p className="flex items-center gap-2 text-lg font-extrabold">
            <OctagonAlert className="size-6 shrink-0" />
            SALIDA NO CONFIRMADA APAGADA
          </p>
          <p className="text-sm">
            El ejecutor no pudo confirmar que el láser quedó apagado. Compruébelo a mano antes de desbloquear la celda.
          </p>
        </div>
      )}

      {estop && (
        <p role="alert" className={cn(NOTE, DANGER, 'font-semibold')}>
          <OctagonAlert className="mt-0.5 size-4 shrink-0" />
          Paro de emergencia activo: el robot no se mueve. No se puede lanzar ni reanudar nada.
        </p>
      )}

      {linkDown && (
        <p role="alert" className={cn(NOTE, WARN)}>
          <WifiOff className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>Sin conexión con el servidor. El reloj del trabajo está detenido hasta reconectar.</span>
        </p>
      )}

      {lostJob && (
        <p role="alert" className={cn(NOTE, DANGER, 'font-semibold')}>
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            El servidor ya no conoce el trabajo (¿se reinició?). Compruebe el láser a mano; el estado actual de la salida se muestra abajo.
          </span>
        </p>
      )}

      {planNotice && (
        <p role="alert" className={cn(NOTE, WARN, 'font-medium')}>
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>
            {planNotice}{' '}
            <a href="#colocar" className={LINK}>
              Ir a Colocar
            </a>
          </span>
        </p>
      )}

      {laserMissing && <LaserUnconfiguredNotice />}

      {cellLocked && <CellLockNotice reason={cellReason} robotConnected={robotConnected} />}

      {table === 'uncalibrated' && (
        <p role="note" className={cn(NOTE, WARN)}>
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>
            La mesa no está calibrada: no se puede simular ni cortar.{' '}
            <a href="#mesa" className={LINK}>
              Calibrar en Mesa
            </a>
          </span>
        </p>
      )}

      {fits === false && (
        <p role="alert" className={cn(NOTE, DANGER)}>
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            La pieza no cabe en la mesa: no se puede simular ni cortar.{' '}
            <a href="#colocar" className={LINK}>
              Ajustar en Colocar
            </a>
          </span>
        </p>
      )}

      {recoveryError && (
        <p role="note" className={cn(NOTE, WARN)}>
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>{recoveryError} Se muestra el estado del trabajo sin el recorrido.</span>
        </p>
      )}
    </div>
  )
}

// Con la celda bloqueada, desbloquear exige el robot conectado: primero se reconecta.
function CellLockNotice({ reason, robotConnected }: { reason: string | null; robotConnected: boolean }) {
  const connectRobot = useAppStore((s) => s.connectRobot)
  const blocked = useIsBlocked()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reconnect = async () => {
    setBusy(true)
    setError(null)
    try {
      await connectRobot()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div role="alert" className={cn('flex flex-col gap-3 rounded-lg border px-3 py-3 text-sm', DANGER)}>
      <p className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-semibold">Celda bloqueada.</span> {reason ?? 'Motivo desconocido.'}
      </p>
      <p>{cellUnlockAdvice(robotConnected)}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" className="h-11 px-4 text-base" disabled={busy || blocked} onClick={() => void reconnect()}>
          Reconectar robot
        </Button>
        <UnlockCellButton />
      </div>
      {error && <p className="font-medium [overflow-wrap:anywhere]">{error}</p>}
    </div>
  )
}
