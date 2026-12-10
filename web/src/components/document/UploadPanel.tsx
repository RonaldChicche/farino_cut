import { useRef, useState, type DragEvent } from 'react'
import { FileUp } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { FormField } from '@/components/FormField'
import { selectClass } from '@/components/form-utils'
import { errorMessage } from '@/api'
import { useAppStore, useIsBlocked } from '@/store'
import type { DxfUnit, DxfUnits } from '@/types'

const UNIT_OPTIONS: { value: DxfUnits; label: string }[] = [
  { value: 'auto', label: 'Detectar' },
  { value: 'mm', label: 'Milímetros (mm)' },
  { value: 'in', label: 'Pulgadas (in)' },
  { value: 'ft', label: 'Pies (ft)' },
  { value: 'cm', label: 'Centímetros (cm)' },
  { value: 'm', label: 'Metros (m)' },
]

// Mismo límite que el servidor (MAX_DXF_BYTES): se rechaza antes de subir.
const MAX_DXF_BYTES = 20 * 1024 * 1024

const UNIT_NAME: Record<DxfUnit, string> = {
  mm: 'milímetros',
  in: 'pulgadas',
  ft: 'pies',
  cm: 'centímetros',
  m: 'metros',
}

export function UploadPanel() {
  const uploadDocument = useAppStore((s) => s.uploadDocument)
  const document = useAppStore((s) => s.document)
  const lastImportUnits = useAppStore((s) => s.lastImportUnits)
  const blocked = useIsBlocked()
  const [units, setUnits] = useState<DxfUnits>('auto')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const send = async (file: File | undefined) => {
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.dxf')) {
      setError('El archivo debe tener extensión .dxf.')
      return
    }
    if (file.size > MAX_DXF_BYTES) {
      setError('El DXF supera el límite de 20 MB.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await uploadDocument(file, units)
      toast.success('DXF importado.')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    if (!busy && !blocked) void send(event.dataTransfer.files[0])
  }

  return (
    <div className="flex flex-col gap-5">
      <FormField id="dxf-units" label="Unidades del DXF">
        <select
          id="dxf-units"
          className={selectClass}
          value={units}
          disabled={busy}
          onChange={(event) => setUnits(event.target.value as DxfUnits)}
        >
          {UNIT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </FormField>

      <div
        role="group"
        aria-label="Zona para soltar un archivo DXF"
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex flex-col items-start gap-4 rounded-2xl border border-dashed px-5 py-8 transition-colors ${
          dragging ? 'border-primary bg-accent' : 'border-border bg-muted/40'
        }`}
      >
        <span className="grid size-12 place-items-center rounded-xl bg-background text-foreground ring-1 ring-border">
          <FileUp className="size-6" />
        </span>
        <p className="text-sm text-muted-foreground">
          Suelta aquí un archivo .dxf o elígelo desde tu equipo. Importar reemplaza el documento que ves.
        </p>
        <Button
          type="button"
          className="h-11 px-4 text-base"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? 'Importando…' : 'Elegir archivo DXF'}
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept=".dxf"
          className="hidden"
          aria-label="Archivo DXF"
          onChange={(event) => void send(event.target.files?.[0])}
        />
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {document && lastImportUnits !== null && (
        <div className="flex flex-col gap-1 rounded-lg bg-muted px-3 py-2 text-sm" aria-live="polite">
          <p>
            {lastImportUnits === 'auto' ? 'Unidades detectadas' : 'Unidades elegidas'}:{' '}
            {UNIT_NAME[document.units]}
          </p>
          <p>
            Entidades omitidas: <span className="tabular-nums">{document.skipped}</span>
          </p>
        </div>
      )}
    </div>
  )
}
