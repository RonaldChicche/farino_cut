import { useState, type FormEvent } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConfirmButton } from '@/components/ConfirmButton'
import { FormField } from '@/components/FormField'
import { fieldA11y, selectClass } from '@/components/form-utils'
import { errorMessage } from '@/api'
import { contourKind, contourLength, formatMm } from '@/lib/contour-info'
import { ANGLE_LIMIT_DEG, COORD_LIMIT_MM, parseNumber } from '@/lib/draw-rules'
import { useAppStore } from '@/store'
import type { Contour, ContourPatch } from '@/types'

interface SelectionPanelProps {
  contour: Contour
  label: string
}

// Se monta con `key` por contorno: los campos de edición empiezan con valores de ese contorno.
export function SelectionPanel({ contour, label }: SelectionPanelProps) {
  const patchContour = useAppStore((s) => s.patchContour)
  const layers = useAppStore((s) => s.document?.layers ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [moveX, setMoveX] = useState('0')
  const [moveY, setMoveY] = useState('0')
  const [degrees, setDegrees] = useState('90')
  const [layer, setLayer] = useState(contour.layer)

  // Un texto en lugar de parche es un error de validación local.
  const run = async (patch: ContourPatch | string) => {
    if (typeof patch === 'string') {
      setError(patch)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await patchContour(contour.id, patch)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const onMove = (event: FormEvent) => {
    event.preventDefault()
    const dx = parseNumber(moveX)
    const dy = parseNumber(moveY)
    if (dx === null || dy === null) {
      void run('Escribe números en dX y dY.')
      return
    }
    if (Math.abs(dx) > COORD_LIMIT_MM || Math.abs(dy) > COORD_LIMIT_MM) {
      void run(`El desplazamiento debe estar entre -${COORD_LIMIT_MM} y ${COORD_LIMIT_MM} mm.`)
      return
    }
    void run({ move: [dx, dy] })
  }

  const onRotate = () => {
    const rotate = parseNumber(degrees)
    if (rotate === null) {
      void run('Escribe un número de grados.')
      return
    }
    if (Math.abs(rotate) > ANGLE_LIMIT_DEG) {
      void run(`El giro debe estar entre -${ANGLE_LIMIT_DEG} y ${ANGLE_LIMIT_DEG}°.`)
      return
    }
    void run({ rotate_deg: rotate })
  }

  return (
    <section
      aria-label={`Contorno seleccionado: ${label}`}
      className="flex flex-col gap-5 rounded-2xl border border-border bg-card p-4 md:p-5"
    >
      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold tracking-tight">{label}</h2>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">Tipo</dt>
          <dd>{contourKind(contour)}</dd>
          <dt className="text-muted-foreground">Longitud</dt>
          <dd className="tabular-nums">{formatMm(contourLength(contour))}</dd>
          <dt className="text-muted-foreground">Capa</dt>
          <dd>{contour.layer}</dd>
          <dt className="text-muted-foreground">Estado</dt>
          <dd>{contour.closed ? 'Cerrado' : 'Abierto'}</dd>
          {contour.approx && (
            <>
              <dt className="text-muted-foreground">Precisión</dt>
              <dd>Aproximado (spline o elipse aplanada)</dd>
            </>
          )}
        </dl>
        {!contour.closed && (
          <p role="note" className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
            Contorno abierto. No se corta sin confirmación explícita al planificar el trabajo.
          </p>
        )}
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <form onSubmit={onMove} className="flex flex-col gap-3">
        <span className="text-sm font-medium">Mover (mm)</span>
        <div className="grid grid-cols-2 gap-3">
          <FormField id="move-dx" label="dX">
            <Input
              {...fieldA11y('move-dx')}
              inputMode="decimal"
              className="h-11 text-base"
              value={moveX}
              onChange={(event) => setMoveX(event.target.value)}
            />
          </FormField>
          <FormField id="move-dy" label="dY">
            <Input
              {...fieldA11y('move-dy')}
              inputMode="decimal"
              className="h-11 text-base"
              value={moveY}
              onChange={(event) => setMoveY(event.target.value)}
            />
          </FormField>
        </div>
        <Button type="submit" variant="outline" className="h-11 text-base" disabled={busy}>
          Mover
        </Button>
      </form>

      <div className="flex flex-col gap-3">
        <FormField id="rotate-deg" label="Rotar (grados)">
          <Input
            {...fieldA11y('rotate-deg')}
            inputMode="decimal"
            className="h-11 text-base"
            value={degrees}
            onChange={(event) => setDegrees(event.target.value)}
          />
        </FormField>
        <Button variant="outline" className="h-11 text-base" disabled={busy} onClick={onRotate}>
          Rotar
        </Button>
      </div>

      <div className="flex flex-col gap-3">
        <FormField id="contour-layer" label="Capa">
          <select
            id="contour-layer"
            className={selectClass}
            value={layer}
            onChange={(event) => setLayer(event.target.value)}
          >
            {layers.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </FormField>
        <Button
          variant="outline"
          className="h-11 text-base"
          disabled={busy || layer === contour.layer}
          onClick={() => void run({ layer })}
        >
          Cambiar capa
        </Button>
      </div>

      <div className="border-t border-border pt-4">
        <ConfirmButton
          variant="destructive"
          className="h-11 w-full text-base"
          confirmLabel="Confirmar borrado"
          disabled={busy}
          onConfirm={() => void run({ delete: true })}
        >
          Borrar contorno
        </ConfirmButton>
      </div>
    </section>
  )
}
