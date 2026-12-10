import type { RobotState } from '@/types'

// Un estado del robot sin evento nuevo durante más de esto no se toma como actual.
export const ROBOT_FRESH_MS = 2000

// Lectura de la salida: solo la telemetría del robot. Nunca memoria del cliente ni un trabajo local.
// «on» / «off»: según `laser_on` del servidor (una sola salida configurable) cuando el campo existe.
// «unknown»: sin telemetría fresca, sin conexión, o salida no configurada. Nunca se trata como «off».
export type LaserReading = 'on' | 'off' | 'unknown'

// La salida no está configurada: el servidor no sabe qué bit mirar.
export function laserUnconfigured(robot: RobotState | null): boolean {
  return robot !== null && 'laser_output' in robot && robot.laser_output === null
}

// Sin salida configurada no se planea, simula ni corta con láser; solo importa si hay contornos que cortar.
export function laserBlocksCutting(robot: RobotState | null, hasContours: boolean): boolean {
  return hasContours && laserUnconfigured(robot)
}

export const LASER_UNCONFIGURED_TEXT = 'La salida del láser no está configurada'
export const LASER_UNCONFIGURED_HINT = 'La salida del láser no está configurada: configúrela en Mesa.'

export function laserReading(robot: RobotState | null, fresh: boolean): LaserReading {
  if (!robot || !fresh || !robot.connected || robot.stale) return 'unknown'
  if ('laser_on' in robot) {
    if (robot.laser_output === null || robot.laser_on === null || robot.laser_on === undefined) return 'unknown'
    return robot.laser_on ? 'on' : 'off'
  }
  // Servidor anterior sin `laser_on`: se mira la telemetría de salidas conocidas.
  if (robot.tool_on || (robot.ctrl_do ?? 0) !== 0 || (robot.tool_do ?? 0) !== 0) return 'on'
  return 'off'
}

// Salidas digitales del FR10: caja de control 0 a 15, herramienta 0 a 1.
export const CTRL_MAX_PORT = 15
export const TOOL_MAX_PORT = 1

// Error de rango del puerto de la salida del láser; null si es válido.
export function laserPortError(value: number | null, kind: 'ctrl' | 'tool'): string | null {
  const max = kind === 'ctrl' ? CTRL_MAX_PORT : TOOL_MAX_PORT
  if (value !== null && Number.isInteger(value) && value >= 0 && value <= max) return null
  return kind === 'ctrl'
    ? 'En la caja de control el puerto es un número entero de 0 a 15.'
    : 'En la herramienta el puerto es 0 o 1.'
}

// Pines del conector M12 de la muñeca (manual Fairino, fig. 3.5-5): DO0 en el pin 6, DO1 en el pin 7.
export const TOOL_PINS = [6, 7] as const

// Nombre que el operador ve en el equipo: pin del conector de la muñeca, o borne de la regleta del gabinete.
// Gabinete: 0-7 son DO0-DO7 y 8-15 son CO0-CO7 (numeración del SDK).
export function outputLabel(kind: 'ctrl' | 'tool', port: number): string {
  if (kind === 'tool') return `Pin ${TOOL_PINS[port] ?? '?'}`
  return port < 8 ? `DO${port}` : `CO${port - 8}`
}

export function outputPlace(kind: 'ctrl' | 'tool'): string {
  return kind === 'tool' ? 'Muñeca' : 'Gabinete'
}

// Salidas que se prueban una por una al buscar cuál enciende el láser.
export function outputCandidates(kind: 'ctrl' | 'tool'): number[] {
  const max = kind === 'ctrl' ? CTRL_MAX_PORT : TOOL_MAX_PORT
  return Array.from({ length: max + 1 }, (_, i) => i)
}

// Bit de la salida en la telemetría; null sin telemetría fresca.
export function outputLive(robot: RobotState | null, kind: 'ctrl' | 'tool', port: number): boolean | null {
  if (!robot || !robot.connected || robot.stale) return null
  const mask = kind === 'ctrl' ? robot.ctrl_do : robot.tool_do
  if (mask === undefined) return null
  return ((mask >> port) & 1) === 1
}
