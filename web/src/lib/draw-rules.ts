import type { DrawSpec, Point } from '@/types'

export type DrawTool = 'line' | 'rect' | 'circle' | 'arc' | 'polyline'

// Campos numéricos por herramienta, en texto como los escribe el usuario.
export type DrawValues = Record<string, string>

export type DrawBuild = { ok: true; draw: DrawSpec } | { ok: false; error: string }

// Límites de server/src/server/api/documents.py (Num, Ang, Layer, PolylineDraw).
export const COORD_LIMIT_MM = 1e6
export const ANGLE_LIMIT_DEG = 3600
export const LAYER_MAX_LENGTH = 100
export const POLYLINE_MAX_POINTS = 10_000

export function parseNumber(text: string | undefined): number | null {
  const normalized = (text ?? '').trim().replace(',', '.')
  if (normalized === '') return null
  const value = Number(normalized)
  return Number.isFinite(value) ? value : null
}

const fail = (error: string): DrawBuild => ({ ok: false, error })
const inRange = (value: number, limit: number) => Math.abs(value) <= limit

// Convierte los campos de una herramienta en un DrawSpec o explica qué falta.
export function buildDraw(
  tool: DrawTool,
  v: DrawValues,
  points: { x: string; y: string }[],
  flags: { ccw: boolean; closed: boolean },
  layer: string,
): DrawBuild {
  const cleanLayer = layer.trim() || '0'
  if (cleanLayer.length > LAYER_MAX_LENGTH) return fail(`El nombre de la capa no puede pasar de ${LAYER_MAX_LENGTH} caracteres.`)

  if (tool === 'polyline') {
    if (points.length > POLYLINE_MAX_POINTS) return fail(`La polilínea no puede tener más de ${POLYLINE_MAX_POINTS} puntos.`)
    const parsed: Point[] = []
    for (const p of points) {
      const x = parseNumber(p.x)
      const y = parseNumber(p.y)
      if (x === null || y === null) return fail('Completa las coordenadas de cada punto.')
      if (!inRange(x, COORD_LIMIT_MM) || !inRange(y, COORD_LIMIT_MM)) {
        return fail(`Las coordenadas deben estar entre -${COORD_LIMIT_MM} y ${COORD_LIMIT_MM} mm.`)
      }
      parsed.push([x, y])
    }
    if (parsed.length < 2) return fail('La polilínea necesita al menos 2 puntos.')
    if (parsed.every((p) => p[0] === parsed[0][0] && p[1] === parsed[0][1])) {
      return fail('La polilínea no puede ser un solo punto repetido.')
    }
    return { ok: true, draw: { kind: 'polyline', points: parsed, closed: flags.closed, layer: cleanLayer } }
  }

  const used: Record<Exclude<DrawTool, 'polyline'>, string[]> = {
    line: ['x1', 'y1', 'x2', 'y2'],
    rect: ['x', 'y', 'w', 'h', 'radius'],
    circle: ['cx', 'cy', 'r'],
    arc: ['cx', 'cy', 'r', 'start', 'end'],
  }
  const nums: Record<string, number> = {}
  for (const key of used[tool]) {
    const value = parseNumber(v[key])
    if (value === null) return fail('Escribe un número en todos los campos.')
    nums[key] = value
  }

  for (const [key, value] of Object.entries(nums)) {
    if (key === 'start' || key === 'end') {
      if (!inRange(value, ANGLE_LIMIT_DEG)) return fail(`Los ángulos deben estar entre -${ANGLE_LIMIT_DEG} y ${ANGLE_LIMIT_DEG}°.`)
    } else if (!inRange(value, COORD_LIMIT_MM)) {
      return fail(`Las medidas deben estar entre -${COORD_LIMIT_MM} y ${COORD_LIMIT_MM} mm.`)
    }
  }

  if (tool === 'line') {
    const a: Point = [nums.x1, nums.y1]
    const b: Point = [nums.x2, nums.y2]
    if (a[0] === b[0] && a[1] === b[1]) return fail('El inicio y el fin no pueden coincidir.')
    return { ok: true, draw: { kind: 'line', a, b, layer: cleanLayer } }
  }

  if (tool === 'rect') {
    const { w, h, radius } = nums
    if (w <= 0 || h <= 0) return fail('Ancho y alto deben ser mayores que 0.')
    if (radius < 0) return fail('El radio de esquina no puede ser negativo.')
    if (radius > Math.min(w, h) / 2) {
      return fail('El radio de esquina no puede pasar de la mitad del lado menor.')
    }
    return { ok: true, draw: { kind: 'rect', x: nums.x, y: nums.y, w, h, radius, layer: cleanLayer } }
  }

  const c: Point = [nums.cx, nums.cy]
  const r = nums.r
  if (r <= 0 || !inRange(r, COORD_LIMIT_MM)) return fail(`El radio debe ser mayor que 0 y menor que ${COORD_LIMIT_MM} mm.`)

  if (tool === 'circle') return { ok: true, draw: { kind: 'circle', c, r, layer: cleanLayer } }

  if (Math.abs(nums.end - nums.start) < 1e-9) return fail('El arco no puede tener ángulo cero.')
  return {
    ok: true,
    draw: {
      kind: 'arc',
      c,
      r,
      start: nums.start,
      end: nums.end,
      ccw: flags.ccw,
      layer: cleanLayer,
    },
  }
}
