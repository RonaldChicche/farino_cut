import { Canvas2D } from '@/components/Canvas2D'
import { useCanvasScale } from '@/components/useCanvasScale'
import { planarPoints } from '@/components/table/table-rules'
import type { Vec6 } from '@/types'

const POINT_NAMES = ['P1', 'P2', 'P3'] as const
// Marcadores de tamaño fijo en pantalla: se convierten a mm según la escala actual.
const MARK_PX = 9
const LABEL_PX = 14

interface TablePreviewProps {
  size: [number, number]
  // Puntos capturados en la base (P1, P2, P3); se dibujan en el plano de la mesa.
  points: (Vec6 | null)[]
  className?: string
}

export function TablePreview({ size: [width, height], points, className }: TablePreviewProps) {
  const { scale, onViewChange } = useCanvasScale()
  const planar = planarPoints(points)
  const axisLength = Math.min(width, height) * 0.2
  const mark = MARK_PX / scale
  const label = LABEL_PX / scale

  return (
    <Canvas2D
      grid
      fitTo={[0, 0, width, height]}
      fitKey={`table:${width}x${height}`}
      onViewChange={onViewChange}
      label="Mesa a escala con origen P1"
      className={className}
    >
      <rect
        x={0}
        y={-height}
        width={width}
        height={height}
        className="fill-muted/60 stroke-foreground"
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
      <g className="stroke-foreground" strokeWidth={2} vectorEffect="non-scaling-stroke">
        <line x1={0} y1={0} x2={axisLength} y2={0} vectorEffect="non-scaling-stroke" />
        <line x1={0} y1={0} x2={0} y2={-axisLength} vectorEffect="non-scaling-stroke" />
      </g>
      <text x={axisLength + label * 0.5} y={label * 0.4} fontSize={label} className="fill-foreground font-semibold">
        X
      </text>
      <text x={label * 0.5} y={-axisLength - label * 0.4} fontSize={label} className="fill-foreground font-semibold">
        Y
      </text>
      <text x={label * 0.5} y={label * 1.2} fontSize={label} className="fill-muted-foreground">
        origen P1
      </text>
      {planar.map((point, index) =>
        point ? (
          <g key={POINT_NAMES[index]}>
            <circle cx={point[0]} cy={-point[1]} r={mark} className="fill-primary stroke-background" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <text x={point[0] + mark * 1.6} y={-point[1] - mark * 0.8} fontSize={label} className="fill-foreground font-semibold">
              {POINT_NAMES[index]}
            </text>
          </g>
        ) : null,
      )}
    </Canvas2D>
  )
}
