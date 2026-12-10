import type { ArcSegment, Contour, Point, Segment } from '@/types'

const TAU = 2 * Math.PI
const toRad = (deg: number) => (deg * Math.PI) / 180
const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
const pointAt = (c: Point, r: number, deg: number): Point => [
  c[0] + r * Math.cos(toRad(deg)),
  c[1] + r * Math.sin(toRad(deg)),
]

// Barrido del arco en grados, en su sentido; 360 si es un círculo completo.
function sweepDeg(arc: ArcSegment): number {
  const raw = arc.ccw ? arc.end - arc.start : arc.start - arc.end
  if (raw >= 360) return 360
  return ((raw % 360) + 360) % 360
}

function segmentLength(segment: Segment): number {
  if (segment.type === 'line') return dist(segment.a, segment.b)
  if (segment.type === 'circle') return TAU * segment.r
  const sweep = sweepDeg(segment)
  return segment.r * toRad(sweep)
}

// Punto inicial y final de un segmento; un círculo completo no los tiene.
function endpoints(segment: Segment): [Point, Point] | null {
  if (segment.type === 'line') return [segment.a, segment.b]
  if (segment.type === 'arc') {
    return [pointAt(segment.c, segment.r, segment.start), pointAt(segment.c, segment.r, segment.end)]
  }
  return null
}

// Longitud en mm. Un contorno cerrado suma el tramo que lo cierra.
export function contourLength(contour: Contour): number {
  const { segments } = contour
  let total = segments.reduce((sum, segment) => sum + segmentLength(segment), 0)
  const first = segments[0] && endpoints(segments[0])
  const last = segments[segments.length - 1] && endpoints(segments[segments.length - 1])
  if (contour.closed && first && last) total += dist(last[1], first[0])
  return total
}

export function contourKind(contour: Contour): string {
  const { segments } = contour
  if (segments.length === 1) {
    const [only] = segments
    if (only.type === 'circle') return 'Círculo'
    if (only.type === 'arc') return sweepDeg(only) >= 360 ? 'Círculo' : 'Arco'
    return 'Línea'
  }
  if (segments.every((segment) => segment.type === 'line')) return 'Polilínea'
  return 'Mixto'
}

export function formatMm(mm: number): string {
  return `${mm.toLocaleString('es-ES', { maximumFractionDigits: 1 })} mm`
}
