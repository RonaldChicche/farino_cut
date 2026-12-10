import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { FormField } from '@/components/FormField'
import { fieldA11y } from '@/components/form-utils'
import { errorMessage } from '@/api'
import { buildDraw, POLYLINE_MAX_POINTS, type DrawTool, type DrawValues } from '@/lib/draw-rules'
import { useAppStore } from '@/store'

const TOOLS: { id: DrawTool; label: string }[] = [
  { id: 'line', label: 'Línea' },
  { id: 'rect', label: 'Rectángulo' },
  { id: 'circle', label: 'Círculo' },
  { id: 'arc', label: 'Arco' },
  { id: 'polyline', label: 'Polilínea' },
]

type NumericTool = Exclude<DrawTool, 'polyline'>

const FIELDS: Record<NumericTool, { key: string; label: string }[]> = {
  line: [
    { key: 'x1', label: 'Inicio X (mm)' },
    { key: 'y1', label: 'Inicio Y (mm)' },
    { key: 'x2', label: 'Fin X (mm)' },
    { key: 'y2', label: 'Fin Y (mm)' },
  ],
  rect: [
    { key: 'x', label: 'Esquina X (mm)' },
    { key: 'y', label: 'Esquina Y (mm)' },
    { key: 'w', label: 'Ancho (mm)' },
    { key: 'h', label: 'Alto (mm)' },
    { key: 'radius', label: 'Radio de esquina (mm)' },
  ],
  circle: [
    { key: 'cx', label: 'Centro X (mm)' },
    { key: 'cy', label: 'Centro Y (mm)' },
    { key: 'r', label: 'Radio (mm)' },
  ],
  arc: [
    { key: 'cx', label: 'Centro X (mm)' },
    { key: 'cy', label: 'Centro Y (mm)' },
    { key: 'r', label: 'Radio (mm)' },
    { key: 'start', label: 'Ángulo inicial (°)' },
    { key: 'end', label: 'Ángulo final (°)' },
  ],
}

const INITIAL_VALUES: DrawValues = { radius: '0', start: '0', end: '90' }
const INITIAL_POINTS = [
  { x: '0', y: '0' },
  { x: '100', y: '0' },
]
// Una polilínea con menos de dos puntos no es una forma.
const MIN_POLYLINE_POINTS = 2

// Dibujo rápido: crea la forma en el documento; sin documento, crea uno vacío antes.
export function DrawPanel() {
  const document = useAppStore((s) => s.document)
  const addContour = useAppStore((s) => s.addContour)
  const [tool, setTool] = useState<DrawTool>('rect')
  const [values, setValues] = useState<DrawValues>(INITIAL_VALUES)
  const [points, setPoints] = useState(INITIAL_POINTS)
  const [ccw, setCcw] = useState(true)
  const [closed, setClosed] = useState(false)
  const [layer, setLayer] = useState('0')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const setValue = (key: string, text: string) => setValues((current) => ({ ...current, [key]: text }))

  const setPoint = (index: number, axis: 'x' | 'y', text: string) =>
    setPoints((current) => current.map((p, i) => (i === index ? { ...p, [axis]: text } : p)))

  const onAdd = async () => {
    const build = buildDraw(tool, values, points, { ccw, closed }, layer)
    if (!build.ok) {
      setError(build.error)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await addContour(build.draw)
      toast.success('Contorno agregado.')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const fields = tool === 'polyline' ? null : FIELDS[tool]
  const layerHint = document ? undefined : 'Sin documento, «Agregar» crea uno vacío.'

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Herramienta de dibujo">
        {TOOLS.map((item) => (
          <Button
            key={item.id}
            type="button"
            variant={tool === item.id ? 'default' : 'outline'}
            aria-pressed={tool === item.id}
            className="h-11 px-4 text-base"
            onClick={() => {
              setTool(item.id)
              setError(null)
            }}
          >
            {item.label}
          </Button>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {fields?.map((field) => (
          <FormField key={field.key} id={`draw-${field.key}`} label={field.label}>
            <Input
              {...fieldA11y(`draw-${field.key}`)}
              inputMode="decimal"
              className="h-11 text-base"
              value={values[field.key] ?? ''}
              onChange={(event) => setValue(field.key, event.target.value)}
            />
          </FormField>
        ))}
      </div>

      {tool === 'polyline' && (
        <fieldset className="flex flex-col gap-3">
          <legend className="text-sm font-medium">Puntos (mm)</legend>
          {points.map((point, index) => (
            <div key={index} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
              <FormField id={`draw-p${index}-x`} label={`Punto ${index + 1} X`}>
                <Input
                  {...fieldA11y(`draw-p${index}-x`)}
                  inputMode="decimal"
                  className="h-11 text-base"
                  value={point.x}
                  onChange={(event) => setPoint(index, 'x', event.target.value)}
                />
              </FormField>
              <FormField id={`draw-p${index}-y`} label={`Punto ${index + 1} Y`}>
                <Input
                  {...fieldA11y(`draw-p${index}-y`)}
                  inputMode="decimal"
                  className="h-11 text-base"
                  value={point.y}
                  onChange={(event) => setPoint(index, 'y', event.target.value)}
                />
              </FormField>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                className="size-11"
                aria-label={`Quitar punto ${index + 1}`}
                disabled={points.length <= MIN_POLYLINE_POINTS}
                onClick={() => setPoints((current) => current.filter((_, i) => i !== index))}
              >
                <X />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            className="h-11 self-start px-4 text-base"
            disabled={points.length >= POLYLINE_MAX_POINTS}
            onClick={() => setPoints((current) => [...current, { x: '0', y: '0' }])}
          >
            <Plus />
            Añadir punto
          </Button>
        </fieldset>
      )}

      {tool === 'arc' && <CheckRow id="draw-ccw" label="Sentido antihorario" checked={ccw} onChange={setCcw} />}
      {tool === 'polyline' && (
        <CheckRow id="draw-closed" label="Polilínea cerrada" checked={closed} onChange={setClosed} />
      )}

      <FormField id="draw-layer" label="Capa" hint={layerHint}>
        <Input
          {...fieldA11y('draw-layer', undefined, layerHint)}
          list="draw-layers"
          className="h-11 text-base"
          value={layer}
          onChange={(event) => setLayer(event.target.value)}
        />
        <datalist id="draw-layers">
          {(document?.layers ?? []).map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </FormField>

      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <Button className="h-11 text-base" disabled={busy} onClick={() => void onAdd()}>
        {busy ? 'Agregando…' : 'Agregar'}
      </Button>
    </div>
  )
}

interface CheckRowProps {
  id: string
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}

function CheckRow({ id, label, checked, onChange }: CheckRowProps) {
  return (
    <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium">
      <Checkbox id={id} checked={checked} onCheckedChange={onChange} />
      {label}
    </label>
  )
}
