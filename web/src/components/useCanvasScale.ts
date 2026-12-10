import { useCallback, useState } from 'react'
import type { CanvasView } from '@/components/canvas-geometry'

// Escala actual del lienzo (px por mm), para dibujar marcadores de tamaño fijo y arrastrar en mm.
export function useCanvasScale(initial = 2) {
  const [scale, setScale] = useState(initial)
  const onViewChange = useCallback((view: CanvasView) => setScale(view.scale), [])
  return { scale, onViewChange }
}
