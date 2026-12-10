// Identificador de esta pestaña para el control de la celda (cabecera X-Client-Id y ?client= del WebSocket).
// Vive en sessionStorage (una pestaña, una identidad); si el almacenamiento falla, queda en memoria.
const STORAGE_KEY = 'farino-cut-client-id'

let memoryId: string | null = null

// randomUUID solo existe en contextos seguros (https o localhost); por LAN por http se usa getRandomValues.
function newId(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  const bytes = new Uint8Array(16)
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// Una pestaña duplicada copia sessionStorage y heredaría el mismo id: al cargar se lee y se BORRA, y solo se
// reescribe al salir de la página (recarga o navegación), cuando el id ya no está en uso por una pestaña viva.
// Con bfcache la página vuelve viva (`pageshow` persistido): se borra de nuevo.
let listening = false

function writeStored(id: string): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, id)
  } catch {
    // Sin persistencia: tras recargar habrá un id nuevo.
  }
}

function clearStored(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nada que borrar.
  }
}

function listenToLifecycle(): void {
  if (listening) return
  listening = true
  const target = globalThis as { addEventListener?: (type: string, listener: (event: { persisted?: boolean }) => void) => void }
  if (typeof target.addEventListener !== 'function') return
  target.addEventListener('pagehide', () => {
    if (memoryId) writeStored(memoryId)
  })
  target.addEventListener('pageshow', (event) => {
    if (event.persisted) clearStored()
  })
}

export function clientId(): string {
  if (memoryId) return memoryId
  let id: string | null = null
  try {
    id = sessionStorage.getItem(STORAGE_KEY)
  } catch {
    // Sin sessionStorage: se genera igual, solo en memoria.
  }
  clearStored()
  memoryId = id || newId()
  listenToLifecycle()
  return memoryId
}
