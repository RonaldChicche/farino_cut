import type { ServerEvent, SessionEvent, SocketEvent } from '@/types'
import { clientId } from '@/client-id'

export type LinkStatus = 'connecting' | 'open' | 'closed'

const PATH = '/api/ws'
const RETRY_MIN_MS = 500
const RETRY_MAX_MS = 10_000
// El servidor manda estado del robot cada ~100 ms: sin ningún mensaje en este plazo el socket está muerto.
export const WATCHDOG_MS = 3000

// Una página https necesita wss; el proxy de Vite reenvía el upgrade. `?client=` identifica esta pestaña
// para el control de la celda.
export function eventsUrl(loc: Location = window.location, client: string = clientId()): string {
  const scheme = loc.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${scheme}//${loc.host}${PATH}?client=${encodeURIComponent(client)}`
}

// Los eventos de progreso, robot y omitidos llevan número de secuencia. «session» es un estado (quién manda)
// y no lleva secuencia: se acepta tal cual.
function parseEvent(data: string): SocketEvent | null {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const { type, seq, controller, you_are_controller } = value as {
    type?: unknown
    seq?: unknown
    controller?: unknown
    you_are_controller?: unknown
  }
  if (type === 'session') {
    if (typeof you_are_controller !== 'boolean') return null
    if (controller !== null && typeof controller !== 'object') return null
    return value as SessionEvent
  }
  if (typeof seq !== 'number') return null
  return type === 'progress' || type === 'robot' || type === 'skipped' ? (value as SocketEvent) : null
}

// Eventos que faltan entre el último número visto y el nuevo (0 si no hay hueco ni es el primero).
export function seqGap(last: number, next: number): number {
  return last > 0 && next > last + 1 ? next - last - 1 : 0
}

export class EventsClient {
  private socket: WebSocket | null = null
  private timer: number | undefined
  private watchdog: number | undefined
  private retries = 0
  private running = false
  private status: LinkStatus = 'closed'
  // Secuencias de esta conexión: el servidor reinicia su contador al arrancar.
  private lastSeqByType = new Map<string, number>()
  private lastSeq = 0
  private readonly eventListeners = new Set<(event: ServerEvent) => void>()
  private readonly statusListeners = new Set<(status: LinkStatus) => void>()
  private readonly gapListeners = new Set<(missing: number) => void>()

  start(): void {
    if (this.running) return
    this.running = true
    this.open()
  }

  stop(): void {
    this.running = false
    window.clearTimeout(this.timer)
    window.clearTimeout(this.watchdog)
    const socket = this.socket
    this.socket = null
    if (socket) {
      socket.onopen = null
      socket.onmessage = null
      socket.onclose = null
      socket.close()
    }
    this.setStatus('closed')
  }

  subscribe(listener: (event: ServerEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  onStatus(listener: (status: LinkStatus) => void): () => void {
    this.statusListeners.add(listener)
    listener(this.status)
    return () => this.statusListeners.delete(listener)
  }

  // Un hueco de secuencia: se perdieron eventos de estado y el cliente debe volver a pedirlo todo.
  onGap(listener: (missing: number) => void): () => void {
    this.gapListeners.add(listener)
    return () => this.gapListeners.delete(listener)
  }

  private open(): void {
    window.clearTimeout(this.timer)
    this.setStatus('connecting')
    const socket = new WebSocket(eventsUrl())
    this.socket = socket
    this.armWatchdog()

    // Un socket viejo (StrictMode o reconexión) ignora sus eventos.
    socket.onopen = () => {
      if (this.socket !== socket) return
      this.retries = 0
      this.lastSeqByType.clear()
      this.lastSeq = 0
      this.setStatus('open')
    }
    socket.onmessage = (message: MessageEvent<string>) => {
      if (this.socket !== socket) return
      this.armWatchdog()
      const event = parseEvent(message.data)
      if (!event) return
      // El estado de sesión no pasa por la secuencia: no hay hueco ni repetido que vigilar.
      if (event.type === 'session') {
        this.emit(event)
        return
      }
      // La secuencia es global en el servidor: un salto indica eventos perdidos.
      const missing = seqGap(this.lastSeq, event.seq)
      if (missing > 0) console.warn(`WebSocket: hueco de ${missing} evento(s) antes del ${event.seq}.`)
      this.lastSeq = Math.max(this.lastSeq, event.seq)
      // Un evento repetido o atrasado de su mismo tipo no se aplica.
      if (event.seq <= (this.lastSeqByType.get(event.type) ?? 0)) return
      this.lastSeqByType.set(event.type, event.seq)
      // Los omitidos solo ocupan su número de secuencia: no llegan a los listeners.
      if (event.type !== 'skipped') this.emit(event)
      if (missing > 0) this.gapListeners.forEach((listener) => {
        try {
          listener(missing)
        } catch {
          // Un listener roto no corta a los demás.
        }
      })
    }
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.socket = null
      window.clearTimeout(this.watchdog)
      if (!this.running) return
      this.setStatus('closed')
      this.scheduleRetry()
    }
  }

  private emit(event: ServerEvent): void {
    this.eventListeners.forEach((listener) => {
      try {
        listener(event)
      } catch {
        // Un listener roto no debe cortar a los demás.
      }
    })
  }

  // Cada mensaje rearma el plazo. Si vence, el socket se da por muerto aunque no se haya cerrado.
  private armWatchdog(): void {
    window.clearTimeout(this.watchdog)
    this.watchdog = window.setTimeout(() => this.abandonSilentSocket(), WATCHDOG_MS)
  }

  private abandonSilentSocket(): void {
    const socket = this.socket
    if (!socket || !this.running) return
    this.socket = null
    socket.onopen = null
    socket.onmessage = null
    socket.onclose = null
    socket.close()
    // El indicador pasa a «sin conexión» y el reintento sigue el mismo backoff que un cierre.
    this.setStatus('closed')
    this.scheduleRetry()
  }

  private scheduleRetry(): void {
    const delay = Math.min(RETRY_MIN_MS * 2 ** this.retries, RETRY_MAX_MS)
    this.retries += 1
    this.timer = window.setTimeout(() => this.open(), delay)
  }

  private setStatus(status: LinkStatus): void {
    this.status = status
    this.statusListeners.forEach((listener) => {
      try {
        listener(status)
      } catch {
        // Igual que los eventos: un listener roto no corta el resto.
      }
    })
  }
}

export const events = new EventsClient()
