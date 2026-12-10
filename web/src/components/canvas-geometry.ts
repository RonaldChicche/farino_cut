import type { Bounds, Contour, Point, Segment } from '@/types'

// Vista: `ox`, `oy` son los píxeles donde cae el origen del mundo; `scale` son píxeles por mm.
export interface CanvasView {
  ox: number
  oy: number
  scale: number
}

const MIN_SCALE = 0.02
const MAX_SCALE = 200
// Sagita (mm) bajo la que un arco se dibuja como línea recta.
const ARC_STRAIGHT_MM = 0.005
// Margen amplio: los botones de zoom ocupan la esquina inferior derecha.
const FIT_MARGIN = 0.65

export const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))

// Punto en mm (Y hacia arriba) al marco SVG local (Y hacia abajo).
export function toSvgPoint([x, y]: Point): Point {
  return [x, -y]
}

const fmt = (n: number) => Number(n.toFixed(3)).toString()
const svgPt = (p: Point) => {
  const [x, y] = toSvgPoint(p)
  return `${fmt(x)} ${fmt(y)}`
}
const pointOnCircle = (c: Point, r: number, deg: number): Point => {
  const rad = (deg * Math.PI) / 180
  return [c[0] + r * Math.cos(rad), c[1] + r * Math.sin(rad)]
}

// El marco local invierte Y, así que el sentido de barrido del arco también se invierte.
function arcCommand(segment: Extract<Segment, { type: 'arc' }>): string {
  const to = pointOnCircle(segment.c, segment.r, segment.end)
  const span = segment.ccw
    ? (segment.end - segment.start + 360) % 360
    : (segment.start - segment.end + 360) % 360
  const largeArc = span > 180 ? 1 : 0
  const sweep = segment.ccw ? 0 : 1
  const r = fmt(segment.r)
  return `A ${r} ${r} 0 ${largeArc} ${sweep} ${svgPt(to)}`
}

function circleCommands(c: Point, r: number): string[] {
  const [cx, cy] = c
  const rs = fmt(r)
  return [
    `M ${svgPt([cx + r, cy])}`,
    `A ${rs} ${rs} 0 1 0 ${svgPt([cx - r, cy])}`,
    `A ${rs} ${rs} 0 1 0 ${svgPt([cx + r, cy])}`,
  ]
}

// Los segmentos de un contorno son continuos: cada uno arranca donde termina el anterior.
export function segmentsToSvgPath(segments: Segment[], closed = false): string {
  const parts: string[] = []
  segments.forEach((segment, index) => {
    if (segment.type === 'line') {
      if (index === 0) parts.push(`M ${svgPt(segment.a)}`)
      parts.push(`L ${svgPt(segment.b)}`)
    } else if (segment.type === 'arc') {
      // Un arco de 360° no tiene extremos distintos: se dibuja como círculo.
      const sweep = segment.ccw ? segment.end - segment.start : segment.start - segment.end
      if (sweep >= 360) {
        parts.push(...circleCommands(segment.c, segment.r))
        return
      }
      if (index === 0) parts.push(`M ${svgPt(pointOnCircle(segment.c, segment.r, segment.start))}`)
      parts.push(arcCommand(segment))
    } else {
      parts.push(...circleCommands(segment.c, segment.r))
    }
  })
  if (closed) parts.push('Z')
  return parts.join(' ')
}

export const contourToSvgPath = (contour: Contour): string =>
  segmentsToSvgPath(contour.segments, contour.closed)

export function fitView(bounds: Bounds | null, width: number, height: number): CanvasView {
  if (!bounds) return { ox: width / 2, oy: height / 2, scale: 2 }
  const [xmin, ymin, xmax, ymax] = bounds
  const bw = Math.max(xmax - xmin, 1)
  const bh = Math.max(ymax - ymin, 1)
  const scale = clampScale(Math.min(width / bw, height / bh) * FIT_MARGIN)
  const cx = (xmin + xmax) / 2
  const cy = (ymin + ymax) / 2
  return { ox: width / 2 - cx * scale, oy: height / 2 + cy * scale, scale }
}

export function zoomAt(view: CanvasView, px: number, py: number, factor: number): CanvasView {
  const scale = clampScale(view.scale * factor)
  const ratio = scale / view.scale
  return {
    scale,
    ox: px - (px - view.ox) * ratio,
    oy: py - (py - view.oy) * ratio,
  }
}

// Trazo recto entre dos puntos del plano, en el marco SVG.
export const segmentSvgPath = (from: Point, to: Point): string => `M ${svgPt(from)} L ${svgPt(to)}`

// Arco que pasa por `via` desde `prev` hasta `to`, en el marco SVG. Casi recto: línea.
// Con Y invertida, un arco CCW en mm es sweep=0 en SVG.
export function threePointArcSvgPath(prev: Point, via: Point, to: Point): string {
  const chord = Math.hypot(to[0] - prev[0], to[1] - prev[1])
  if (chord < 1e-9) return segmentSvgPath(prev, to)
  const sagitta = Math.abs((to[0] - prev[0]) * (via[1] - prev[1]) - (to[1] - prev[1]) * (via[0] - prev[0])) / chord
  if (sagitta < ARC_STRAIGHT_MM) return segmentSvgPath(prev, to)

  const [ax, ay] = prev
  const [bx, by] = via
  const [cx, cy] = to
  const a2 = ax * ax + ay * ay
  const b2 = bx * bx + by * by
  const c2 = cx * cx + cy * cy
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d
  const r = Math.hypot(ax - ux, ay - uy)

  const TAU = 2 * Math.PI
  const ccwSweep = (from: number, until: number) => (((until - from) % TAU) + TAU) % TAU
  const start = Math.atan2(ay - uy, ax - ux)
  const mid = Math.atan2(by - uy, bx - ux)
  const end = Math.atan2(cy - uy, cx - ux)
  const ccw = ccwSweep(start, mid) < ccwSweep(start, end)
  const span = ccw ? ccwSweep(start, end) : TAU - ccwSweep(start, end)
  const largeArc = span > Math.PI ? 1 : 0
  const sweep = ccw ? 0 : 1
  return `M ${svgPt(prev)} A ${fmt(r)} ${fmt(r)} 0 ${largeArc} ${sweep} ${svgPt(to)}`
}
