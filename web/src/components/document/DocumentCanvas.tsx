import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas2D, type CanvasLayer, type CanvasPath } from '@/components/Canvas2D'
import { contourToSvgPath, type CanvasView } from '@/components/canvas-geometry'
import { OPEN_STYLE, layerStyle } from '@/components/document/layer-style'
import type { Bounds, CutDocument } from '@/types'

interface DocumentCanvasProps {
  document: CutDocument | null
  selectedId: string | null
  hiddenLayers: ReadonlySet<string>
  onSelect: (contourId: string) => void
  onBackgroundTap: () => void
}

// Un grupo por capa y tipo (cerrado o abierto); el seleccionado va en capas propias encima.
function buildLayers(
  document: CutDocument | null,
  selectedId: string | null,
  hiddenLayers: ReadonlySet<string>,
  onSelect: (contourId: string) => void,
): CanvasLayer[] {
  if (!document) return []
  const colorIndex = new Map(document.layers.map((name, index) => [name, index]))
  const groups = new Map<string, { closed: CanvasPath[]; open: CanvasPath[] }>()
  let selectedPath: CanvasPath | null = null
  let selectedLayer = ''

  for (const contour of document.contours) {
    const path = { id: contour.id, d: contourToSvgPath(contour) }
    if (contour.id === selectedId) {
      selectedPath = path
      selectedLayer = contour.layer
      continue
    }
    const group = groups.get(contour.layer) ?? { closed: [], open: [] }
    if (contour.closed) group.closed.push(path)
    else group.open.push(path)
    groups.set(contour.layer, group)
  }

  const layers: CanvasLayer[] = []
  for (const [name, group] of groups) {
    const visible = !hiddenLayers.has(name)
    const onPathPointerDown = (pathId: string) => onSelect(pathId)
    layers.push({
      id: `${name}:closed`,
      paths: group.closed,
      className: layerStyle(colorIndex.get(name) ?? 0).stroke,
      visible,
      onPathPointerDown,
    })
    layers.push({
      id: `${name}:open`,
      paths: group.open,
      className: OPEN_STYLE.stroke,
      visible,
      onPathPointerDown,
    })
  }
  if (selectedPath) {
    const current: CanvasPath = selectedPath
    const visible = !hiddenLayers.has(selectedLayer)
    // Tocar el seleccionado no lo deselecciona; eso lo hace el fondo o Escape.
    const keepSelected = () => onSelect(current.id)
    // El halo va debajo del trazo seleccionado para separarlo de los demás colores.
    layers.push({
      id: 'selected-halo',
      paths: [current],
      className: 'stroke-background',
      strokeWidth: 7,
      visible,
    })
    layers.push({
      id: 'selected',
      paths: [current],
      className: 'stroke-foreground',
      strokeWidth: 3,
      visible,
      onPathPointerDown: keepSelected,
    })
  }
  return layers
}

// Vista visible en mm, con el mismo cálculo que la malla de Canvas2D.
function visibleBounds(view: CanvasView, width: number, height: number): Bounds {
  return [-view.ox / view.scale, (view.oy - height) / view.scale, (width - view.ox) / view.scale, view.oy / view.scale]
}

export function DocumentCanvas({ document, selectedId, hiddenLayers, onSelect, onBackgroundTap }: DocumentCanvasProps) {
  const layers = useMemo(
    () => buildLayers(document, selectedId, hiddenLayers, onSelect),
    [document, selectedId, hiddenLayers, onSelect],
  )
  const bounds = document?.bounds ?? null
  const wrapRef = useRef<HTMLDivElement>(null)
  const sizeRef = useRef({ w: 0, h: 0 })
  const viewRef = useRef<CanvasView | null>(null)
  // Sube al cambiar el documento o al quedar contenido fuera de la vista: Canvas2D reencuadra por esta clave.
  const [refitCount, setRefitCount] = useState(0)
  const onViewChange = useCallback((view: CanvasView) => {
    viewRef.current = view
  }, [])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      sizeRef.current = { w: entry.contentRect.width, h: entry.contentRect.height }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Las ediciones no reencuadran, salvo que el contorno nuevo o movido quede fuera de lo que se ve.
  useEffect(() => {
    const view = viewRef.current
    const { w, h } = sizeRef.current
    if (!view || !bounds || w === 0 || h === 0) return
    const [xmin, ymin, xmax, ymax] = visibleBounds(view, w, h)
    const outside = bounds[0] < xmin || bounds[1] < ymin || bounds[2] > xmax || bounds[3] > ymax
    if (outside) setRefitCount((count) => count + 1)
  }, [bounds])

  return (
    <div ref={wrapRef} className="size-full">
      <Canvas2D
        layers={layers}
        grid
        fitTo={bounds}
        fitKey={`${document?.id ?? ''}:${refitCount}`}
        onViewChange={onViewChange}
        onBackgroundTap={onBackgroundTap}
        label="Contornos del documento"
        className="size-full"
      />
    </div>
  )
}
