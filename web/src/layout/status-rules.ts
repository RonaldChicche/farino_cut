import { OctagonAlert, Plug, PlugZap, WifiOff, LockKeyhole, Flame, TriangleAlert, type LucideIcon } from 'lucide-react'
import { laserReading, ROBOT_FRESH_MS } from '@/lib/laser'
import type { LinkStatus } from '@/ws'
import type { RobotState } from '@/types'

export type Tone = 'ok' | 'warn' | 'danger' | 'muted'

export interface Status {
  label: string
  // Contador que cambia cada segundo: se muestra, pero no se anuncia (la etiqueta es estable).
  counter?: string
  tone: Tone
  icon: LucideIcon
}

export interface CellLike {
  locked: boolean
  reason: string | null
}

// Lo que el servidor dijo (paro, salida sin confirmar, celda bloqueada) manda sobre el estado del enlace:
// con el enlace caído o recién cargada la página se muestra lo último conocido, nunca «Esperando al robot».
export function describe(
  link: LinkStatus,
  robot: RobotState | null,
  robotAt: number | null,
  cell: CellLike,
  nowMs: number,
): Status {
  const linkUp = link === 'open'
  // Dato del servidor que puede ser el último conocido: se avisa si el enlace está caído.
  const lastKnown = linkUp ? undefined : link === 'closed' ? 'sin conexión, último estado conocido' : 'conectando, último estado conocido'
  const fresh = robotAt !== null && nowMs - robotAt <= ROBOT_FRESH_MS
  if (robot?.estop) return { label: 'Paro de emergencia activo', counter: lastKnown, tone: 'danger', icon: OctagonAlert }
  if (linkUp && laserReading(robot, fresh) === 'on') return { label: 'SALIDA ENCENDIDA', tone: 'danger', icon: Flame }
  if (robot?.output_unconfirmed) {
    return { label: 'Salida no confirmada apagada: compruebe el láser', counter: lastKnown, tone: 'danger', icon: TriangleAlert }
  }
  if (cell.locked) {
    return {
      label: `Celda bloqueada: ${cell.reason ?? 'motivo desconocido'}`,
      counter: lastKnown,
      tone: 'danger',
      icon: LockKeyhole,
    }
  }
  if (link === 'closed') return { label: 'Servidor sin conexión', tone: 'danger', icon: WifiOff }
  if (link === 'connecting') return { label: 'Conectando…', tone: 'muted', icon: PlugZap }
  if (!robot) return { label: 'Esperando al robot', tone: 'muted', icon: PlugZap }
  // Recién cargada la página con la telemetría ya congelada: el servidor lo dice con `stale`, aunque no haya llegado ninguna lectura nueva.
  if (robotAt === null) {
    if (robot.stale) {
      if (!robot.connected) return { label: 'Robot desconectado', tone: 'warn', icon: Plug }
      return { label: 'Estado del robot antiguo: sin estado nuevo', counter: staleCounter(robot, null, nowMs), tone: 'warn', icon: PlugZap }
    }
    return { label: 'Esperando al robot', tone: 'muted', icon: PlugZap }
  }
  // El servidor marca «stale» al instante; sin marca, la antigüedad la mide el cliente.
  if (robot.stale || !fresh) {
    return {
      label: 'Estado del robot antiguo: sin estado nuevo',
      counter: staleCounter(robot, robotAt, nowMs),
      tone: 'warn',
      icon: PlugZap,
    }
  }
  if (!robot.connected) return { label: 'Robot desconectado', tone: 'warn', icon: Plug }
  if (robot.main_code || robot.sub_code) {
    return { label: `Fallo del controlador (${robot.main_code ?? 0}/${robot.sub_code ?? 0})`, tone: 'danger', icon: TriangleAlert }
  }
  if (robot.enabled === false) return { label: 'Robot no habilitado', tone: 'warn', icon: Plug }
  if (robot.collision) return { label: 'Colisión detectada', tone: 'danger', icon: OctagonAlert }
  return { label: 'Robot listo', tone: 'ok', icon: Plug }
}

function staleCounter(robot: RobotState, robotAt: number | null, nowMs: number): string | undefined {
  const seconds = robot.stale_for_s ?? (robotAt === null ? null : (nowMs - robotAt) / 1000)
  return seconds === null ? undefined : `hace ${Math.max(0, Math.round(seconds))} s`
}
