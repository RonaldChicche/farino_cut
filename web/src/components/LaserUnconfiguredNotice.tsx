import { TriangleAlert } from 'lucide-react'
import { LASER_UNCONFIGURED_TEXT } from '@/lib/laser'

// Aviso con enlace a Mesa. Nunca oculta Stop: es un bloque más del contenido.
export function LaserUnconfiguredNotice() {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-lg border border-amber-600/60 bg-amber-500/10 px-3 py-2 text-sm font-medium">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
      <span>
        {LASER_UNCONFIGURED_TEXT}: sin ella no se puede planear, simular ni cortar.{' '}
        <a href="#mesa" className="inline-flex min-h-11 items-center font-medium underline">
          Configurar en Mesa
        </a>
      </span>
    </p>
  )
}
