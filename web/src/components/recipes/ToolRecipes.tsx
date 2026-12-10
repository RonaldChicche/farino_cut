import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConfirmButton } from '@/components/ConfirmButton'
import { FormField } from '@/components/FormField'
import { fieldA11y, selectClass } from '@/components/form-utils'
import { errorMessage } from '@/api'
import {
  TCP_KEYS,
  doPortLimit,
  emptyToolDraft,
  toolToDraft,
  validateTool,
  type FieldErrors,
  type ToolDraft,
  type ToolKey,
} from '@/lib/recipe-rules'
import { useAppStore } from '@/store'
import type { DoKind, ToolRecipe } from '@/types'

const KIND_LABEL: Record<DoKind, string> = {
  ctrl_box: 'Caja de control',
  tool: 'Herramienta',
}

// Orden y etiquetas del offset del TCP: X, Y, Z en mm y ángulos en grados.
const TCP_FIELDS: { key: (typeof TCP_KEYS)[number]; label: string }[] = [
  { key: 'tcp0', label: 'X (mm)' },
  { key: 'tcp1', label: 'Y (mm)' },
  { key: 'tcp2', label: 'Z (mm)' },
  { key: 'tcp3', label: 'Rx (°)' },
  { key: 'tcp4', label: 'Ry (°)' },
  { key: 'tcp5', label: 'Rz (°)' },
]

export function ToolRecipes() {
  const tools = useAppStore((s) => s.toolRecipes)
  const materials = useAppStore((s) => s.materialRecipes)
  const deleteToolRecipe = useAppStore((s) => s.deleteToolRecipe)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [listError, setListError] = useState<string | null>(null)

  const editingRecipe = editing && editing !== 'new' ? tools.find((t) => t.id === editing) ?? null : null
  const formOpen = editing === 'new' || editingRecipe !== null

  // Abrir o cerrar el formulario deja atrás el error de la lista, que ya no aplica.
  const openForm = (value: string | 'new' | null) => {
    setListError(null)
    setEditing(value)
  }

  // El servidor rechaza borrar una herramienta en uso; su mensaje llega en español.
  const remove = async (recipe: ToolRecipe) => {
    setListError(null)
    try {
      await deleteToolRecipe(recipe.id)
      if (editing === recipe.id) setEditing(null)
      toast.success('Herramienta borrada.')
    } catch (e) {
      setListError(errorMessage(e))
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{tools.length} recetas de herramienta</p>
        <Button className="h-11 px-4 text-base" onClick={() => openForm('new')}>
          Nueva herramienta
        </Button>
      </div>

      {listError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {listError}
        </p>
      )}

      {formOpen && <ToolForm key={editing} recipe={editingRecipe} onDone={() => openForm(null)} />}

      {tools.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border px-5 py-8 text-sm text-muted-foreground">
          Aún no hay herramientas. Una herramienta define la salida de control que enciende el láser o la herramienta.
        </p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {tools.map((tool) => {
            const usedBy = materials.filter((m) => m.tool_recipe_id === tool.id).length
            const [x, y, z, rx, ry, rz] = tool.tcp_offset
            return (
              <li key={tool.id}>
                <article className="flex h-full flex-col gap-4 rounded-2xl border border-border bg-card p-4">
                  <header className="flex flex-col gap-1">
                    <h3 className="text-lg font-semibold tracking-tight">{tool.name}</h3>
                    <p className="text-sm text-muted-foreground">
                      ID {tool.tool_id} · {KIND_LABEL[tool.do_kind]} · salida {tool.do_port}
                    </p>
                  </header>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                    <dt className="text-muted-foreground">Retardo al encender</dt>
                    <dd className="tabular-nums">{tool.on_delay_ms} ms</dd>
                    <dt className="text-muted-foreground">Retardo al apagar</dt>
                    <dd className="tabular-nums">{tool.off_delay_ms} ms</dd>
                    <dt className="text-muted-foreground">Offset TCP</dt>
                    <dd className="tabular-nums">
                      X {x}, Y {y}, Z {z} mm · Rx {rx}, Ry {ry}, Rz {rz}°
                    </dd>
                    <dt className="text-muted-foreground">Materiales</dt>
                    <dd className="tabular-nums">{usedBy}</dd>
                  </dl>
                  <div className="mt-auto flex gap-2">
                    <Button variant="outline" className="h-11 flex-1 text-base" onClick={() => openForm(tool.id)}>
                      Editar
                    </Button>
                    <ConfirmButton
                      variant="destructive"
                      className="h-11 flex-1 text-base"
                      confirmLabel="Confirmar"
                      onConfirm={() => void remove(tool)}
                    >
                      Borrar
                    </ConfirmButton>
                  </div>
                </article>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

interface ToolFormProps {
  recipe: ToolRecipe | null
  onDone: () => void
}

function ToolForm({ recipe, onDone }: ToolFormProps) {
  const saveToolRecipe = useAppStore((s) => s.saveToolRecipe)
  const [draft, setDraft] = useState<ToolDraft>(() => (recipe ? toolToDraft(recipe) : emptyToolDraft()))
  const [errors, setErrors] = useState<FieldErrors<ToolKey>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = (key: ToolKey, value: string) => setDraft((current) => ({ ...current, [key]: value }))
  const limit = doPortLimit(draft.do_kind)
  const portHint = `Entre 0 y ${limit}.`

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const result = validateTool(draft)
    setErrors(result.errors)
    if (!result.recipe) return
    setBusy(true)
    setFormError(null)
    try {
      await saveToolRecipe(recipe?.id ?? null, result.recipe)
      toast.success('Herramienta guardada.')
      onDone()
    } catch (e) {
      setFormError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const numberField = (key: ToolKey, label: string, hint?: string, inputMode: 'numeric' | 'decimal' = 'numeric') => {
    const error = errors[key]
    return (
      <FormField key={key} id={`tool-${key}`} label={label} error={error} hint={hint}>
        <Input
          {...fieldA11y(`tool-${key}`, error, hint)}
          inputMode={inputMode}
          className="h-11 text-base"
          value={draft[key]}
          onChange={(event) => set(key, event.target.value)}
        />
      </FormField>
    )
  }

  return (
    <section aria-label={recipe ? `Editar ${recipe.name}` : 'Nueva herramienta'} className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5">
      <h2 className="text-lg font-semibold tracking-tight">{recipe ? `Editar «${recipe.name}»` : 'Nueva herramienta'}</h2>

      {formError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {formError}
        </p>
      )}

      <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
        <FormField id="tool-name" label="Nombre" error={errors.name}>
          <Input
            {...fieldA11y('tool-name', errors.name)}
            autoFocus
            className="h-11 text-base"
            value={draft.name}
            onChange={(event) => set('name', event.target.value)}
          />
        </FormField>

        {numberField('tool_id', 'ID de herramienta (tool_id)')}

        <FormField id="tool-do_kind" label="Tipo de salida">
          <select
            id="tool-do_kind"
            className={selectClass}
            value={draft.do_kind}
            onChange={(event) => setDraft((current) => ({ ...current, do_kind: event.target.value as DoKind }))}
          >
            <option value="ctrl_box">Caja de control</option>
            <option value="tool">Herramienta</option>
          </select>
        </FormField>

        {numberField('do_port', 'Salida digital (DO)', portHint)}
        {numberField('on_delay_ms', 'Retardo al encender (ms)')}
        {numberField('off_delay_ms', 'Retardo al apagar (ms)')}

        <fieldset className="grid grid-cols-2 gap-3 sm:col-span-2 md:grid-cols-3">
          <legend className="mb-1 text-sm font-medium">Offset del TCP</legend>
          {TCP_FIELDS.map(({ key, label }) => numberField(key, label, undefined, 'decimal'))}
        </fieldset>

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
