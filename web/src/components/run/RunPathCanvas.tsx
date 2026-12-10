import { useMemo } from 'react'
import { Canvas2D, type CanvasLayer } from '@/components/Canvas2D'
import { contourToSvgPath, toSvgPoint } from '@/components/canvas-geometry'
import { pieceState, runPieces } from '@/components/run/run-geometry'
import { useCanvasScale } from '@/components/useCanvasScale'
import type { Bounds, Contour, ProgressEvent, Step, TableConfig, Vec6 } from '@/types'

const MARK_PX = 10
const LABEL_PX = 14

interface RunPathCanvasProps {
  table: TableConfig
  steps: Step[]
  placed: Contour[]
  // Límites de la colocación, si se conocen; se suman a los de la mesa para encuadrar.
  placedBounds: Bounds | null
  // Progreso del trabajo que se dibuja; null si no es el de este recorrido.
  progress: ProgressEvent | null
  // TCP del robot en el marco de la mesa, solo con telemetría fresca; null = no se dibuja.
  tcp: Vec6 | null
  // Cambia solo al cambiar el trabajo: reencuadra una vez por trabajo.
  fitKey: string
}

// Mesa a escala con el recorrido de corte. Hecho: sólido; en curso: grueso y suave; pendiente: tenue.
export function RunPathCanvas({ table, steps, placed, placedBounds, progress, tcp, fitKey }: RunPathCanvasProps) {
  const { scale, onViewChange } = useCanvasScale()
  const [width, height] = table.size_mm
  const pieces = useMemo(() => runPieces(steps), [steps])

  const layers = useMemo((): CanvasLayer[] => {
    const cut: Record<'done' | 'active' | 'pending', { id: string; d: string }[]> = {
      done: [],
      active: [],
      pending: [],
    }
    for (const piece of pieces) {
      if (!piece.travel) cut[pieceState(piece.i, progress)].push({ id: String(piece.i), d: piece.d })
    }
    return [
      {
        id: 'placed',
        paths: placed.map((contour) => ({ id: contour.id, d: contourToSvgPath(contour) })),
        className: 'stroke-muted-foreground/70',
        strokeWidth: 1.5,
      },
      { id: 'pending', paths: cut.pending, className: 'stroke-muted-foreground/35', strokeWidth: 1.5 },
      { id: 'done', paths: cut.done, className: 'stroke-foreground', strokeWidth: 3 },
      { id: 'active', paths: cut.active, className: 'stroke-primary motion-safe:animate-pulse', strokeWidth: 5 },
    ]
  }, [pieces, placed, progress])

  const travels = useMemo(() => pieces.filter((piece) => piece.travel), [pieces])
  const tcpPoint = tcp ? toSvgPoint([tcp[0], tcp[1]]) : null
  const mark = MARK_PX / scale
  const label = LABEL_PX / scale
  const bounds: Bounds = placedBounds
    ? [
        Math.min(0, placedBounds[0]),
        Math.min(0, placedBounds[1]),
        Math.max(width, placedBounds[2]),
        Math.max(height, placedBounds[3]),
      ]
    : [0, 0, width, height]

  return (
    <Canvas2D
      grid
      layers={layers}
      fitTo={bounds}
      fitKey={fitKey}
      onViewChange={onViewChange}
      label="Recorrido del corte sobre la mesa a escala"
      className="size-full"
    >
      <rect
        x={0}
        y={-height}
        width={width}
        height={height}
        className="fill-muted/40 stroke-foreground"
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
      <text x={label * 0.5} y={label * 1.2} fontSize={label} className="fill-muted-foreground">
        origen P1
      </text>
      <g className="fill-none stroke-muted-foreground/60" strokeWidth={1} strokeDasharray="5 4">
        {travels.map((piece) => (
          <path key={piece.i} d={piece.d} vectorEffect="non-scaling-stroke" pointerEvents="none" />
        ))}
      </g>
      {tcpPoint && <TcpMark x={tcpPoint[0]} y={tcpPoint[1]} mark={mark} />}
    </Canvas2D>
  )
}

// Cruz del TCP en el marco de la mesa, sobre cualquier trazo.
function TcpMark({ x, y, mark }: { x: number; y: number; mark: number }) {
  return (
    <g pointerEvents="none" className="stroke-primary" strokeWidth={3} vectorEffect="non-scaling-stroke">
      <circle cx={x} cy={y} r={mark * 0.7} className="fill-background" strokeWidth={2} />
      <line x1={x - mark} y1={y} x2={x + mark} y2={y} vectorEffect="non-scaling-stroke" />
      <line x1={x} y1={y - mark} x2={x} y2={y + mark} vectorEffect="non-scaling-stroke" />
    </g>
  )
}
