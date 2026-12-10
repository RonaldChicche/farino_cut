import type { Point, Vec6 } from '@/types'

// Mismos límites que server/src/server/cell/table.py y api/table.py.
export const MIN_SPAN_MM = 50
export const TABLE_MAX_MM = 10_000

type Xyz = [number, number, number]

const xyz = (p: Vec6): Xyz => [p[0], p[1], p[2]]
const sub = (a: Xyz, b: Xyz): Xyz => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Xyz, b: Xyz) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Xyz, b: Xyz): Xyz => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: Xyz) => Math.sqrt(dot(a, a))
const scaled = (a: Xyz, k: number): Xyz => [a[0] * k, a[1] * k, a[2] * k]

export type PointErrors = [string | null, string | null, string | null]

// Avisa antes de enviar: las mismas reglas que frame_from_points, que el servidor vuelve a comprobar.
export function calibrationErrors(points: (Vec6 | null)[]): PointErrors {
  const [p1, p2, p3] = points
  const errors: PointErrors = [null, null, null]
  if (!p1 || !p2) return errors
  const origin = xyz(p1)
  const length = norm(sub(xyz(p2), origin))
  if (length < MIN_SPAN_MM) {
    errors[1] = `P1 y P2 deben estar separados al menos ${MIN_SPAN_MM} mm.`
    return errors
  }
  if (!p3) return errors
  const xAxis = scaled(sub(xyz(p2), origin), 1 / length)
  const normal = cross(xAxis, sub(xyz(p3), origin))
  if (norm(normal) < MIN_SPAN_MM) {
    errors[2] = `P3 debe estar a al menos ${MIN_SPAN_MM} mm de la recta P1–P2.`
  } else if (normal[2] <= 0) {
    errors[2] = 'P3 está a la derecha de P1→P2 y la mesa quedaría espejada. Capture P3 al otro lado.'
  }
  return errors
}

// Puntos capturados en el plano de la mesa: P1 en el origen, X hacia P2. Solo para dibujar.
export function planarPoints(points: (Vec6 | null)[]): (Point | null)[] {
  const [p1, p2, p3] = points
  if (!p1 || !p2) return [p1 ? [0, 0] : null, null, null]
  const origin = xyz(p1)
  const delta = sub(xyz(p2), origin)
  const length = norm(delta)
  if (length === 0) return [[0, 0], null, null]
  const xAxis = scaled(delta, 1 / length)
  let yAxis: Xyz = [0, 1, 0]
  if (p3) {
    const normal = cross(xAxis, sub(xyz(p3), origin))
    const len = norm(normal)
    if (len > 0) yAxis = cross(scaled(normal, 1 / len), xAxis)
  }
  const p3Planar: Point | null = p3
    ? [dot(sub(xyz(p3), origin), xAxis), dot(sub(xyz(p3), origin), yAxis)]
    : null
  return [[0, 0], [length, 0], p3Planar]
}

// Texto de error para un tamaño de la mesa escrito por el operador; null si es válido.
export function sizeError(value: number | null): string | null {
  if (value === null) return 'Escribe un número.'
  if (value <= 0) return 'Debe ser mayor que 0.'
  if (value > TABLE_MAX_MM) return `Debe ser como máximo ${TABLE_MAX_MM} mm.`
  return null
}

const NO_POINTS: (Vec6 | null)[] = [null, null, null]

// Los puntos son de la herramienta activa al capturarlos: si la selección ya no es esa, no valen ni se muestran.
export function capturedForSelection(
  captured: (Vec6 | null)[],
  selectedTool: string,
  activeToolRecipeId: string | null,
): (Vec6 | null)[] {
  return selectedTool === (activeToolRecipeId ?? '') ? captured : NO_POINTS
}
