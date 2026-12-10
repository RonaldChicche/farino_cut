import type { DoKind, MaterialRecipe, ToolRecipe, Vec6 } from '@/types'
import { parseNumber } from '@/lib/draw-rules'

// Mismos límites que server/src/server/recipes/models.py; el servidor vuelve a validar.

interface NumberRule {
  min: number
  integer?: boolean
  positive?: boolean
}

export const MATERIAL_RULES = {
  thickness_mm: { min: 0, positive: true },
  feed_mm_s: { min: 0, positive: true },
  pierce_delay_ms: { min: 0, integer: true },
  safe_z: { min: 0 },
  pierce_z: { min: 0 },
  cut_z: { min: 0 },
  kerf_mm: { min: 0 },
  corner_tolerance_mm: { min: 0 },
  lead_in_mm: { min: 0 },
} satisfies Record<string, NumberRule>

export type MaterialNumberKey = keyof typeof MATERIAL_RULES
export type MaterialKey = 'name' | 'material' | 'tool_recipe_id' | MaterialNumberKey
export type MaterialDraft = Record<MaterialKey, string>

export const TCP_KEYS = ['tcp0', 'tcp1', 'tcp2', 'tcp3', 'tcp4', 'tcp5'] as const
export type ToolKey = 'name' | 'tool_id' | 'do_port' | 'on_delay_ms' | 'off_delay_ms' | (typeof TCP_KEYS)[number]
export type ToolDraft = Record<ToolKey, string> & { do_kind: DoKind }

export type FieldErrors<K extends string> = Partial<Record<K, string>>

// Puerto de salida: 0-1 para la herramienta, 0-15 para la caja de control.
export const doPortLimit = (kind: DoKind): number => (kind === 'tool' ? 1 : 15)

export const cutSecondsPerMetre = (feedMmS: number): number => 1000 / feedMmS

type Parsed = { ok: true; value: number } | { ok: false; error: string }

function readNumber(text: string, rule: NumberRule): Parsed {
  const value = parseNumber(text)
  if (value === null) return { ok: false, error: 'Escribe un número.' }
  if (rule.integer && !Number.isInteger(value)) return { ok: false, error: 'Debe ser un número entero.' }
  if (rule.positive && value <= 0) return { ok: false, error: 'Debe ser mayor que 0.' }
  if (value < rule.min) return { ok: false, error: `Debe ser ${rule.min} o más.` }
  return { ok: true, value }
}

function blankFields<K extends string>(keys: readonly K[]): Record<K, string> {
  return Object.fromEntries(keys.map((key) => [key, ''])) as Record<K, string>
}

const MATERIAL_NUMBER_KEYS = Object.keys(MATERIAL_RULES) as MaterialNumberKey[]

export function emptyMaterialDraft(): MaterialDraft {
  return {
    name: '',
    material: '',
    tool_recipe_id: '',
    ...blankFields(MATERIAL_NUMBER_KEYS),
  }
}

export function materialToDraft(recipe: MaterialRecipe): MaterialDraft {
  const numbers = blankFields(MATERIAL_NUMBER_KEYS)
  for (const key of MATERIAL_NUMBER_KEYS) numbers[key] = String(recipe[key])
  return {
    name: recipe.name,
    material: recipe.material,
    tool_recipe_id: recipe.tool_recipe_id,
    ...numbers,
  }
}

// Devuelve el registro listo para la API, o los errores por campo.
export function validateMaterial(draft: MaterialDraft): {
  errors: FieldErrors<MaterialKey>
  recipe: Omit<MaterialRecipe, 'id'> | null
} {
  const errors: FieldErrors<MaterialKey> = {}
  if (!draft.name.trim()) errors.name = 'Escribe un nombre.'
  if (!draft.material.trim()) errors.material = 'Escribe el material.'
  if (!draft.tool_recipe_id) errors.tool_recipe_id = 'Elige una herramienta.'

  const numbers = {} as Record<MaterialNumberKey, number>
  for (const key of MATERIAL_NUMBER_KEYS) {
    const parsed = readNumber(draft[key], MATERIAL_RULES[key])
    if (parsed.ok) numbers[key] = parsed.value
    else errors[key] = parsed.error
  }

  // Alturas: segura >= perforado >= corte.
  if (!errors.safe_z && !errors.pierce_z && numbers.safe_z < numbers.pierce_z) {
    errors.pierce_z = 'No puede superar la altura segura.'
  }
  if (!errors.pierce_z && !errors.cut_z && numbers.pierce_z < numbers.cut_z) {
    errors.cut_z = 'No puede superar la altura de perforado.'
  }

  if (Object.keys(errors).length > 0) return { errors, recipe: null }
  return {
    errors,
    recipe: {
      name: draft.name.trim(),
      material: draft.material.trim(),
      tool_recipe_id: draft.tool_recipe_id,
      ...numbers,
    },
  }
}

export function emptyToolDraft(): ToolDraft {
  return {
    name: '',
    tool_id: '',
    do_kind: 'ctrl_box',
    do_port: '',
    on_delay_ms: '',
    off_delay_ms: '',
    ...blankFields(TCP_KEYS),
  }
}

export function toolToDraft(recipe: ToolRecipe): ToolDraft {
  const tcp = blankFields(TCP_KEYS)
  TCP_KEYS.forEach((key, i) => {
    tcp[key] = String(recipe.tcp_offset[i])
  })
  return {
    name: recipe.name,
    tool_id: String(recipe.tool_id),
    do_kind: recipe.do_kind,
    do_port: String(recipe.do_port),
    on_delay_ms: String(recipe.on_delay_ms),
    off_delay_ms: String(recipe.off_delay_ms),
    ...tcp,
  }
}

export function validateTool(draft: ToolDraft): {
  errors: FieldErrors<ToolKey>
  recipe: Omit<ToolRecipe, 'id'> | null
} {
  const errors: FieldErrors<ToolKey> = {}
  if (!draft.name.trim()) errors.name = 'Escribe un nombre.'

  const toolId = readNumber(draft.tool_id, { min: 0, integer: true })
  const onDelay = readNumber(draft.on_delay_ms, { min: 0, integer: true })
  const offDelay = readNumber(draft.off_delay_ms, { min: 0, integer: true })
  const port = readNumber(draft.do_port, { min: 0, integer: true })
  if (!toolId.ok) errors.tool_id = toolId.error
  if (!onDelay.ok) errors.on_delay_ms = onDelay.error
  if (!offDelay.ok) errors.off_delay_ms = offDelay.error
  if (!port.ok) errors.do_port = port.error
  else if (port.value > doPortLimit(draft.do_kind)) {
    errors.do_port = `Entre 0 y ${doPortLimit(draft.do_kind)} para este tipo de salida.`
  }

  const tcp: number[] = []
  for (const key of TCP_KEYS) {
    const parsed = readNumber(draft[key], { min: Number.NEGATIVE_INFINITY })
    if (parsed.ok) tcp.push(parsed.value)
    else errors[key] = parsed.error
  }

  if (Object.keys(errors).length > 0 || !toolId.ok || !onDelay.ok || !offDelay.ok || !port.ok) {
    return { errors, recipe: null }
  }
  return {
    errors,
    recipe: {
      name: draft.name.trim(),
      tool_id: toolId.value,
      do_port: port.value,
      do_kind: draft.do_kind,
      on_delay_ms: onDelay.value,
      off_delay_ms: offDelay.value,
      tcp_offset: tcp as Vec6,
    },
  }
}
