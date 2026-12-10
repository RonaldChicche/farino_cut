import { useEffect, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Canvas2D } from '@/components/Canvas2D'
import { contourToSvgPath } from '@/components/canvas-geometry'
import { OPEN_STYLE, layerStyle } from '@/components/document/layer-style'
import { useCanvasScale } from '@/components/useCanvasScale'
import { cn } from '@/lib/utils'
import type { Bounds, CutDocument, PlacedView, Placement, Point, TableConfig } from '@/types'

const MOVE_LIMIT_MM = 10_000
const MARK_PX = 8
const LABEL_PX = 14
const AXIS_RATIO = 0.18

const round1 = (value: number) => Math.round(value * 10) / 10
const clampMove = (value: number) => Math.max(-MOVE_LIMIT_MM, Math.min(MOVE_LIMIT_MM, value))

function unionBounds(a: Bounds | null, b: Bounds | null): Bounds | null {
  if (!a) return b
  if (!b) return a
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]
}

interface DragStart {
  id: number
  x: number
  y: number
  scale: number
  dx: number
  dy: number
}

interface PlacementCanvasProps {
  table: TableConfig
  document: CutDocument
  // Vista de este documento; null mientras se calcula.
  view: PlacedView | null
  // Contornos que el plan corta; los demás se dibujan más tenues.
  cutIds: ReadonlySet<string>
  placement: Placement
  onMove: (dx: number, dy: number) => void
  // Solo vista: la pieza no se arrastra.
  readOnly?: boolean
}

// Mesa a escala con la pieza. Arrastrar traslada visualmente; al soltar se confirma el desplazamiento.
export function PlacementCanvas({ table, document, view, cutIds, placement, onMove, readOnly = false }: PlacementCanvasProps) {
  const { scale, onViewChange } = useCanvasScale()
  const [drag, setDrag] = useState<DragStart | null>(null)
  const [offset, setOffset] = useState<Point>([0, 0])
  const [width, height] = table.size_mm
  const tableBounds: Bounds = [0, 0, width, height]
  const fitBounds = unionBounds(tableBounds, view?.bounds ?? null)
  const axis = Math.min(width, height) * AXIS_RATIO
  const mark = MARK_PX / scale
  const label = LABEL_PX / scale
  const colorIndex = new Map(document.layers.map((name, index) => [name, index]))

  useEffect(() => {
    if (!drag) return
    const offsetAt = (event: PointerEvent): Point => [
      (event.clientX - drag.x) / drag.scale,
      -(event.clientY - drag.y) / drag.scale,
    ]
    const move = (event: PointerEvent) => {
      if (event.pointerId === drag.id) setOffset(offsetAt(event))
    }
    const end = (event: PointerEvent) => {
      if (event.pointerId !== drag.id) return
      if (event.type === 'pointerup') {
        const [ox, oy] = offsetAt(event)
        if (ox !== 0 || oy !== 0) onMove(clampMove(round1(drag.dx + ox)), clampMove(round1(drag.dy + oy)))
      }
      setOffset([0, 0])
      setDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
  }, [drag, onMove])

  const onPiecePointerDown = (event: ReactPointerEvent<SVGRectElement>) => {
    if (readOnly) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.stopPropagation()
    setOffset([0, 0])
    setDrag({ id: event.pointerId, x: event.clientX, y: event.clientY, scale, dx: placement.dx, dy: placement.dy })
  }

  // Sin vista vigente (calculándose o fallida) la mesa va neutra: no se afirma «cabe» ni «no cabe».
  const tableClass = !view
    ? 'fill-muted/40 stroke-muted-foreground'
    : view.fits_cut
      ? 'fill-emerald-500/10 stroke-emerald-600 dark:stroke-emerald-400'
      : 'fill-destructive/10 stroke-destructive'

  return (
    <Canvas2D
      grid
      fitTo={fitBounds}
      fitKey={`${document.id}:${width}x${height}:${view ? 'v' : '-'}`}
      onViewChange={onViewChange}
      label="Pieza colocada sobre la mesa a escala"
      className="size-full"
    >
      <rect
        x={0}
        y={-height}
        width={width}
        height={height}
        className={tableClass}
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
      <g className="stroke-foreground" strokeWidth={2} vectorEffect="non-scaling-stroke">
        <line x1={0} y1={0} x2={axis} y2={0} vectorEffect="non-scaling-stroke" />
        <line x1={0} y1={0} x2={0} y2={-axis} vectorEffect="non-scaling-stroke" />
      </g>
      <text x={axis + label * 0.4} y={label * 0.4} fontSize={label} className="fill-foreground font-semibold">
        X
      </text>
      <text x={label * 0.4} y={-axis - label * 0.4} fontSize={label} className="fill-foreground font-semibold">
        Y
      </text>
      <text x={label * 0.4} y={label * 1.2} fontSize={label} className="fill-muted-foreground">
        origen P1
      </text>

      <g transform={`translate(${offset[0]} ${-offset[1]})`}>
        {view?.contours.map((contour) => {
          const index = colorIndex.get(contour.layer) ?? 0
          return (
            <path
              key={contour.id}
              d={contourToSvgPath(contour)}
              className={cn(
                contour.closed ? layerStyle(index).stroke : OPEN_STYLE.stroke,
                !cutIds.has(contour.id) && 'opacity-40',
              )}
              fill="none"
              strokeWidth={2.5}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          )
        })}
        {view?.bounds && (
          <rect
            x={view.bounds[0]}
            y={-view.bounds[3]}
            width={Math.max(view.bounds[2] - view.bounds[0], 1)}
            height={Math.max(view.bounds[3] - view.bounds[1], 1)}
            fill="transparent"
            className="cursor-move"
            onPointerDown={onPiecePointerDown}
          />
        )}
        {/* Origen del documento: la rotación gira alrededor de este punto. */}
        <g className="stroke-primary" strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none">
          <line x1={placement.dx - mark} y1={-placement.dy} x2={placement.dx + mark} y2={-placement.dy} vectorEffect="non-scaling-stroke" />
          <line x1={placement.dx} y1={-placement.dy - mark} x2={placement.dx} y2={-placement.dy + mark} vectorEffect="non-scaling-stroke" />
        </g>
        {/* Pequeña y con halo: no tapa los contornos de la pieza. */}
        <text
          x={placement.dx + mark * 1.2}
          y={-placement.dy - mark * 1.2}
          fontSize={label * 0.7}
          className="fill-primary stroke-background font-semibold"
          strokeWidth={label * 0.2}
          paintOrder="stroke"
          pointerEvents="none"
        >
          origen doc.
        </text>
      </g>
    </Canvas2D>
  )
}
