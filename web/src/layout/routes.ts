import { useEffect, useState, type MouseEvent } from 'react'
import { FileText, FlaskConical, LocateFixed, Play, Ruler, type LucideIcon } from 'lucide-react'

export interface ScreenInfo {
  id: ScreenId
  label: string
  icon: LucideIcon
}

export const SCREENS = [
  { id: 'documento', label: 'Documento', icon: FileText },
  { id: 'mesa', label: 'Mesa', icon: Ruler },
  { id: 'colocar', label: 'Colocar', icon: LocateFixed },
  { id: 'recetas', label: 'Recetas', icon: FlaskConical },
  { id: 'ejecutar', label: 'Ejecutar', icon: Play },
] as const satisfies readonly ScreenInfo[]

export type ScreenId = 'documento' | 'mesa' | 'colocar' | 'recetas' | 'ejecutar'

const DEFAULT_SCREEN: ScreenId = 'documento'

function isScreenId(value: string): value is ScreenId {
  return SCREENS.some((screen) => screen.id === value)
}

function readHash(): ScreenId {
  const hash = window.location.hash.slice(1)
  return isScreenId(hash) ? hash : DEFAULT_SCREEN
}

// Tocar la pestaña de la pantalla que ya se ve no cambia el hash (no hay hashchange): sube al inicio.
export function reTapScreen(event: MouseEvent<HTMLAnchorElement>, active: boolean): void {
  if (!active) return
  event.preventDefault()
  window.scrollTo({ top: 0, behavior: 'auto' })
}

export function useScreen(): ScreenId {
  const [screen, setScreen] = useState<ScreenId>(readHash)

  useEffect(() => {
    // Una pantalla nueva empieza arriba: no se hereda la posición de desplazamiento de la anterior.
    const onHashChange = () => {
      setScreen(readHash())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  return screen
}
