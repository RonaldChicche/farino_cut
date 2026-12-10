import { Badge } from '@/components/ui/badge'
import { selectClass } from '@/components/form-utils'
import { plural } from '@/lib/spanish'
import { useAppStore } from '@/store'

// Una fila por capa: la receta de material que la corta. Las capas sin receta no se cortan.
export function LayerRecipes() {
  const document = useAppStore((s) => s.document)
  const materialRecipes = useAppStore((s) => s.materialRecipes)
  const layerRecipes = useAppStore((s) => s.layerRecipes)
  const setLayerRecipe = useAppStore((s) => s.setLayerRecipe)

  if (!document) return null

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5" aria-label="Recetas por capa">
      <h2 className="text-lg font-semibold tracking-tight">Recetas por capa</h2>
      {document.layers.length === 0 ? (
        <p className="text-sm text-muted-foreground">El documento no tiene capas.</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {document.layers.map((layer) => {
            const count = document.contours.filter((contour) => contour.layer === layer).length
            const recipeId = layerRecipes[layer] ?? ''
            return (
              <li key={layer} className="flex flex-col gap-2">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{layer}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{plural(count, 'contorno', 'contornos')}</span>
                </div>
                <select
                  aria-label={`Receta de material para la capa ${layer}`}
                  className={selectClass}
                  value={recipeId}
                  onChange={(event) => setLayerRecipe(layer, event.target.value)}
                >
                  <option value="">Sin receta</option>
                  {materialRecipes.map((recipe) => (
                    <option key={recipe.id} value={recipe.id}>
                      {recipe.name}
                    </option>
                  ))}
                </select>
                {recipeId === '' && (
                  <Badge variant="outline" className="w-fit border-amber-500 text-amber-700 dark:text-amber-400">
                    Sin receta: no se corta
                  </Badge>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {materialRecipes.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No hay recetas de material. Créelas en <a className="underline" href="#recetas">Recetas</a>.
        </p>
      )}
    </section>
  )
}
