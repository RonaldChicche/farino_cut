import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { FormField } from '@/components/FormField'
import { fieldA11y } from '@/components/form-utils'
import { errorMessage } from '@/api'
import { parseNumber } from '@/lib/draw-rules'
import { sizeError } from '@/components/table/table-rules'
import { useAppStore } from '@/store'
import type { TableConfig } from '@/types'

interface TableSizeFormProps {
  table: TableConfig
  // Razón visible por la que no se puede guardar (trabajo activo).
  disabledReason: string | null
  onSizeChange: (size: [number, number] | null) => void
}

// Tamaño de la mesa. Guarda el resto de la mesa tal cual: marco, puntos y orientación.
export function TableSizeForm({ table, disabledReason, onSizeChange }: TableSizeFormProps) {
  const saveTable = useAppStore((s) => s.saveTable)
  const [width, setWidth] = useState(String(table.size_mm[0]))
  const [height, setHeight] = useState(String(table.size_mm[1]))
  const [errors, setErrors] = useState<{ width?: string; height?: string }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const update = (nextWidth: string, nextHeight: string) => {
    const w = parseNumber(nextWidth)
    const h = parseNumber(nextHeight)
    onSizeChange(w !== null && h !== null && !sizeError(w) && !sizeError(h) ? [w, h] : null)
  }

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const w = parseNumber(width)
    const h = parseNumber(height)
    const next = { width: sizeError(w) ?? undefined, height: sizeError(h) ?? undefined }
    setErrors(next)
    if (next.width || next.height || w === null || h === null) return
    setBusy(true)
    setFormError(null)
    try {
      await saveTable({ ...table, size_mm: [w, h] })
      toast.success('Tamaño de la mesa guardado.')
    } catch (e) {
      setFormError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const blocked = disabledReason !== null

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      {formError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {formError}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <FormField id="table-width" label="Ancho (mm)" error={errors.width}>
          <Input
            {...fieldA11y('table-width', errors.width)}
            inputMode="decimal"
            className="h-11 text-base"
            disabled={blocked}
            value={width}
            onChange={(event) => {
              setWidth(event.target.value)
              update(event.target.value, height)
            }}
          />
        </FormField>
        <FormField id="table-height" label="Alto (mm)" error={errors.height}>
          <Input
            {...fieldA11y('table-height', errors.height)}
            inputMode="decimal"
            className="h-11 text-base"
            disabled={blocked}
            value={height}
            onChange={(event) => {
              setHeight(event.target.value)
              update(width, event.target.value)
            }}
          />
        </FormField>
      </div>
      {disabledReason && <p className="text-sm text-muted-foreground">{disabledReason}</p>}
      <Button type="submit" className="h-11 self-start px-5 text-base" disabled={busy || blocked}>
        {busy ? 'Guardando…' : 'Guardar tamaño'}
      </Button>
    </form>
  )
}
