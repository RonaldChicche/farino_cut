import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConfirmButton } from '@/components/ConfirmButton'
import { FormField } from '@/components/FormField'
import { fieldA11y, selectClass } from '@/components/form-utils'
import { errorMessage } from '@/api'
import { parseNumber } from '@/lib/draw-rules'
import { formatDuration } from '@/lib/duration'
import {
  cutSecondsPerMetre,
  emptyMaterialDraft,
  materialToDraft,
  validateMaterial,
  type FieldErrors,
  type MaterialDraft,
  type MaterialKey,
  type MaterialNumberKey,
} from '@/lib/recipe-rules'
import { useAppStore } from '@/store'
import type { MaterialRecipe } from '@/types'

// Campos numéricos del material; las notas marcan lo que v1 guarda sin usar.
const NUMBER_FIELDS: { key: MaterialNumberKey; label: string; hint?: string }[] = [
  { key: 'thickness_mm', label: 'Espesor (mm)' },
  { key: 'feed_mm_s', label: 'Velocidad de corte (mm/s)' },
  { key: 'pierce_delay_ms', label: 'Espera de perforado (ms)' },
  { key: 'safe_z', label: 'Altura segura (mm)' },
  { key: 'pierce_z', label: 'Altura de perforado (mm)' },
  { key: 'cut_z', label: 'Altura de corte (mm)' },
  { key: 'kerf_mm', label: 'Ancho de corte (mm)', hint: 'Se guarda; v1 no compensa el ancho de corte.' },
  { key: 'corner_tolerance_mm', label: 'Tolerancia en esquinas (mm)' },
  { key: 'lead_in_mm', label: 'Entrada (mm)', hint: 'Se guarda; v1 perfora sobre el contorno.' },
]

export function MaterialRecipes() {
  const materials = useAppStore((s) => s.materialRecipes)
  const toolRecipes = useAppStore((s) => s.toolRecipes)
  const deleteMaterialRecipe = useAppStore((s) => s.deleteMaterialRecipe)
  // 'new' para alta; un id para edición; null con el formulario cerrado.
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [listError, setListError] = useState<string | null>(null)

  const toolName = (id: string) => toolRecipes.find((tool) => tool.id === id)?.name ?? 'Herramienta no encontrada'
  const editingRecipe = editing && editing !== 'new' ? materials.find((m) => m.id === editing) ?? null : null
  const formOpen = editing === 'new' || editingRecipe !== null

  // Abrir o cerrar el formulario deja atrás el error de la lista, que ya no aplica.
  const openForm = (value: string | 'new' | null) => {
    setListError(null)
    setEditing(value)
  }

  const remove = async (recipe: MaterialRecipe) => {
    setListError(null)
    try {
      await deleteMaterialRecipe(recipe.id)
      if (editing === recipe.id) setEditing(null)
      toast.success('Receta de material borrada.')
    } catch (e) {
      setListError(errorMessage(e))
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{materials.length} recetas de material</p>
        <Button className="h-11 px-4 text-base" onClick={() => openForm('new')}>
          Nueva receta
        </Button>
      </div>

      {listError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {listError}
        </p>
      )}

      {formOpen && (
        <MaterialForm
          key={editing}
          recipe={editingRecipe}
          onDone={() => openForm(null)}
        />
      )}

      {materials.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border px-5 py-8 text-sm text-muted-foreground">
          Aún no hay recetas de material. Cada una apunta a una herramienta, así que crea primero una en la pestaña Herramientas.
        </p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {materials.map((recipe) => (
            <li key={recipe.id}>
              <article className="flex h-full flex-col gap-4 rounded-2xl border border-border bg-card p-4">
                <header className="flex flex-col gap-1">
                  <h3 className="text-lg font-semibold tracking-tight">{recipe.name}</h3>
                  <p className="text-sm text-muted-foreground">
                    {recipe.material} · {recipe.thickness_mm} mm
                  </p>
                </header>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  <dt className="text-muted-foreground">Herramienta</dt>
                  <dd className="truncate">{toolName(recipe.tool_recipe_id)}</dd>
                  <dt className="text-muted-foreground">Velocidad</dt>
                  <dd className="tabular-nums">{recipe.feed_mm_s} mm/s</dd>
                  <dt className="text-muted-foreground">Tiempo por metro</dt>
                  <dd className="tabular-nums" title="1000 / velocidad">
                    {formatDuration(cutSecondsPerMetre(recipe.feed_mm_s))}
                  </dd>
                  <dt className="text-muted-foreground">Alturas S / P / C</dt>
                  <dd className="tabular-nums">
                    {recipe.safe_z} / {recipe.pierce_z} / {recipe.cut_z} mm
                  </dd>
                </dl>
                <div className="mt-auto flex gap-2">
                  <Button variant="outline" className="h-11 flex-1 text-base" onClick={() => openForm(recipe.id)}>
                    Editar
                  </Button>
                  <ConfirmButton
                    variant="destructive"
                    className="h-11 flex-1 text-base"
                    confirmLabel="Confirmar"
                    onConfirm={() => void remove(recipe)}
                  >
                    Borrar
                  </ConfirmButton>
                </div>
              </article>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

interface MaterialFormProps {
  recipe: MaterialRecipe | null
  onDone: () => void
}

function MaterialForm({ recipe, onDone }: MaterialFormProps) {
  const toolRecipes = useAppStore((s) => s.toolRecipes)
  const saveMaterialRecipe = useAppStore((s) => s.saveMaterialRecipe)
  const [draft, setDraft] = useState<MaterialDraft>(() => (recipe ? materialToDraft(recipe) : emptyMaterialDraft()))
  const [errors, setErrors] = useState<FieldErrors<MaterialKey>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = (key: MaterialKey, value: string) => setDraft((current) => ({ ...current, [key]: value }))
  const feed = parseNumber(draft.feed_mm_s)
  const feedHint =
    feed !== null && feed > 0
      ? `Tiempo de corte por metro: ${formatDuration(cutSecondsPerMetre(feed))} (1000 / velocidad).`
      : 'Tiempo de corte por metro: 1000 / velocidad.'
  const toolHint = toolRecipes.length === 0 ? 'No hay herramientas. Crea una en la pestaña Herramientas.' : undefined

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const result = validateMaterial(draft)
    setErrors(result.errors)
    if (!result.recipe) return
    setBusy(true)
    setFormError(null)
    try {
      await saveMaterialRecipe(recipe?.id ?? null, result.recipe)
      toast.success('Receta de material guardada.')
      onDone()
    } catch (e) {
      setFormError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const textField = (key: 'name' | 'material', label: string) => (
    <FormField id={`mat-${key}`} label={label} error={errors[key]}>
      <Input
        {...fieldA11y(`mat-${key}`, errors[key])}
        autoFocus={key === 'name'}
        className="h-11 text-base"
        value={draft[key]}
        onChange={(event) => set(key, event.target.value)}
      />
    </FormField>
  )

  return (
    <section aria-label={recipe ? `Editar ${recipe.name}` : 'Nueva receta de material'} className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5">
      <h2 className="text-lg font-semibold tracking-tight">{recipe ? `Editar «${recipe.name}»` : 'Nueva receta de material'}</h2>

      {formError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {formError}
        </p>
      )}

      <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
        {textField('name', 'Nombre')}
        {textField('material', 'Material')}

        <FormField
          id="mat-tool_recipe_id"
          label="Herramienta"
          error={errors.tool_recipe_id}
          hint={toolHint}
        >
          <select
            className={selectClass}
            value={draft.tool_recipe_id}
            disabled={toolRecipes.length === 0}
            {...fieldA11y('mat-tool_recipe_id', errors.tool_recipe_id, toolHint)}
            onChange={(event) => set('tool_recipe_id', event.target.value)}
          >
            <option value="">Elige una herramienta</option>
            {toolRecipes.map((tool) => (
              <option key={tool.id} value={tool.id}>
                {tool.name}
              </option>
            ))}
          </select>
        </FormField>

        {NUMBER_FIELDS.map(({ key, label, hint }) => {
          const error = errors[key]
          const shownHint = key === 'feed_mm_s' ? feedHint : hint
          return (
            <FormField key={key} id={`mat-${key}`} label={label} error={error} hint={shownHint}>
              <Input
                {...fieldA11y(`mat-${key}`, error, shownHint)}
                inputMode="decimal"
                className="h-11 text-base"
                value={draft[key]}
                onChange={(event) => set(key, event.target.value)}
              />
            </FormField>
          )
        })}

        <div className="flex flex-col gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="h-11 px-4 text-base" onClick={onDone}>
            Cancelar
          </Button>
          <Button type="submit" className="h-11 px-4 text-base" disabled={busy}>
            {busy ? 'Guardando…' : 'Guardar'}
          </Button>
        </div>
      </form>
    </section>
  )
}
