import type { SessionController, SessionInfo } from '@/types'

// Pista de los controles que se deshabilitan en modo solo vista.
export const VIEW_ONLY_HINT = 'Solo vista: controla otro dispositivo.'
export const CHECKING_HINT = 'Comprobando quién controla…'

// Estado de sesión del store: `known` es falso hasta una respuesta del servidor (o si no tiene la ruta).
// `supported`: null = comprobando (aún sin respuesta), false = el servidor no tiene la ruta de sesión.
export interface SessionState extends SessionInfo {
  known: boolean
  supported: boolean | null
}

export const INITIAL_SESSION: SessionState = { controller: null, you_are_controller: false, known: false, supported: null }

// Comprobando quién controla: lo que cambia algo espera; Stop nunca.
export function isCheckingSession(session: SessionState): boolean {
  return session.supported === null
}

// Motivo para deshabilitar lo que cambia algo por la sesión; null si se puede actuar.
export function controlHint(session: SessionState): string | null {
  if (isCheckingSession(session)) return CHECKING_HINT
  return isViewOnly(session) ? VIEW_ONLY_HINT : null
}

export const STORED_PIECE_NOTE =
  'Esta es la pieza guardada en este dispositivo, no necesariamente la que prepara el puesto de control. El trabajo en curso se ve en Ejecutar.'

// Quién eres: si el servidor manda `controller.is_you`, manda sobre `you_are_controller`.
export function youAreController(info: SessionInfo): boolean {
  const isYou = info.controller?.is_you
  return typeof isYou === 'boolean' ? isYou : info.you_are_controller
}

// Solo vista: el servidor conoce la sesión, hay titular y no es este dispositivo. Sin datos, se actúa como hasta ahora.
export function isViewOnly(session: SessionState): boolean {
  return session.known && session.controller !== null && !session.you_are_controller
}

// Etiqueta del dispositivo para el aviso: Móvil, Tablet o PC, según el agente y el ancho.
export function deviceLabel(userAgent: string, maxTouchPoints: number, width: number): 'Móvil' | 'Tablet' | 'PC' {
  const ua = userAgent
  // iPadOS 13+ se identifica como Mac: un Mac con pantalla táctil es un iPad.
  const ipadAsMac = /Macintosh/.test(ua) && maxTouchPoints > 1
  if (/iPad|Tablet/i.test(ua) || ipadAsMac) return 'Tablet'
  // Android sin «Mobile» es una tableta.
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return 'Tablet'
  if (/Mobi|iPhone|iPod|Android|Windows Phone/i.test(ua)) return 'Móvil'
  if (ua.trim() !== '') return 'PC'
  // Sin agente (entornos raros): el ancho decide.
  if (width < 768) return 'Móvil'
  if (width < 1100) return 'Tablet'
  return 'PC'
}

// Hora del titular en HH:MM. El servidor puede mandar texto de fecha o un número (segundos o milisegundos).
export function sinceText(since: SessionController['since'] | undefined): string | null {
  if (since === undefined || since === '') return null
  let date: Date
  if (typeof since === 'number') {
    date = new Date(since < 1e12 ? since * 1000 : since)
  } else {
    date = new Date(since)
  }
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
}

// Comillas solo con un nombre real; sin etiqueta, «otro dispositivo» a secas.
export function holderText(label: string | null | undefined, since: string | null | undefined): string {
  const name = label?.trim() ? `«${label.trim()}»` : 'otro dispositivo'
  return since ? `${name}, desde ${since}` : name
}

// «Otro dispositivo controla el corte» con detalle entre paréntesis solo si lo hay.
export function titleHolder(label: string | null | undefined, since: string | null | undefined): string {
  const name = label?.trim() ? `«${label.trim()}»` : null
  const detail = [name, since ? `desde ${since}` : null].filter(Boolean).join(', ')
  return `Otro dispositivo controla el corte${detail ? ` (${detail})` : ''}.`
}
