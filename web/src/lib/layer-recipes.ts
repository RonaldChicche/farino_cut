import type { MaterialRecipe } from '@/types'

// Recetas por capa de cada documento. El servidor no las guarda: se recuerdan en este navegador.
const KEY = 'farino-cut-layer-recipes'
const MAX_DOCUMENTS = 50

type Stored = Record<string, Record<string, string>>

function readAll(): Stored {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Stored) : {}
  } catch {
    // Sin persistencia o con datos dañados: se empieza sin recetas guardadas.
    return {}
  }
}

export function loadLayerRecipes(documentId: string): Record<string, string> {
  const entry = readAll()[documentId]
  if (typeof entry !== 'object' || entry === null) return {}
  return Object.fromEntries(Object.entries(entry).filter(([, recipeId]) => typeof recipeId === 'string' && recipeId !== ''))
}

export function saveLayerRecipes(documentId: string, recipes: Record<string, string>): void {
  try {
    const all = readAll()
    delete all[documentId]
    if (Object.keys(recipes).length > 0) all[documentId] = recipes
    // El orden de inserción marca lo más reciente: se conservan los últimos documentos.
    const kept = Object.keys(all).slice(-MAX_DOCUMENTS)
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept.map((id) => [id, all[id]]))))
  } catch {
    // Sin persistencia: al recargar no se restauran las recetas por capa.
  }
}

// Quita las capas que apuntan a una receta que ya no existe.
export function pruneLayerRecipes(recipes: Record<string, string>, materials: MaterialRecipe[]): Record<string, string> {
  const ids = new Set(materials.map((material) => material.id))
  return Object.fromEntries(Object.entries(recipes).filter(([, recipeId]) => ids.has(recipeId)))
}
