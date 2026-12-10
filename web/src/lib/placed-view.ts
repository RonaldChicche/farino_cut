import type { PlacedView, Placement } from '@/types'

export const samePlacement = (a: Placement, b: Placement) =>
  a.dx === b.dx && a.dy === b.dy && a.rot_deg === b.rot_deg

export function sameRecipes(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => b[key] === a[key])
}

// Una vista colocada solo vale para el documento, la colocación y las recetas por capa actuales.
// Una vista de otra posición no se dibuja: si no, la pieza saltaría a la posición vieja.
export function isCurrentPlacedView(
  view: PlacedView | null,
  documentId: string | null,
  placement: Placement,
  layerRecipes: Record<string, string>,
  tableKey: string,
): view is PlacedView {
  return (
    view !== null &&
    documentId !== null &&
    view.documentId === documentId &&
    view.tableKey === tableKey &&
    samePlacement(view.placement, placement) &&
    sameRecipes(view.layerRecipes, layerRecipes)
  )
}
