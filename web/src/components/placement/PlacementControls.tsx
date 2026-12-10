import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { FormField } from '@/components/FormField'
import { fieldA11y } from '@/components/form-utils'
import { parseNumber } from '@/lib/draw-rules'
import { useAppStore } from '@/store'

const MOVE_LIMIT_MM = 10_000
const TURN_LIMIT_DEG = 360

// Mantiene el giro dentro de ±360°, el límite que acepta el servidor.
const turn = (current: number, delta: number) => (current + delta) % 360

export function PlacementControls() {
  const placement = useAppStore((s) => s.placement)
  const setPlacement = useAppStore((s) => s.setPlacement)

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 md:p-5" aria-label="Posición de la pieza">
      <h2 className="text-lg font-semibold tracking-tight">Posición</h2>
      <div className="grid grid-cols-2 gap-3">
        <PlacementNumber
          id="place-dx"
          label="dX (mm)"
          value={placement.dx}
          limit={MOVE_LIMIT_MM}
          onCommit={(dx) => setPlacement({ dx })}
        />
        <PlacementNumber
          id="place-dy"
          label="dY (mm)"
          value={placement.dy}
          limit={MOVE_LIMIT_MM}
          onCommit={(dy) => setPlacement({ dy })}
        />
      </div>
      <PlacementNumber
        id="place-rot"
        label="Giro (grados)"
        value={placement.rot_deg}
        limit={TURN_LIMIT_DEG}
        onCommit={(rot_deg) => setPlacement({ rot_deg })}
      />
      <div className="grid grid-cols-2 gap-3">
        <Button
          variant="outline"
          className="h-11 text-base"
          onClick={() => setPlacement({ rot_deg: turn(placement.rot_deg, -90) })}
        >
          −90°
        </Button>
        <Button
          variant="outline"
          className="h-11 text-base"
          onClick={() => setPlacement({ rot_deg: turn(placement.rot_deg, 90) })}
        >
          +90°
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        El giro es alrededor del origen del documento (la cruz de la vista), no del centro de la pieza.
      </p>
      <Button
        variant="ghost"
        className="h-11 self-start px-3 text-base"
        onClick={() => setPlacement({ dx: 0, dy: 0, rot_deg: 0 })}
      >
        Restablecer
      </Button>
    </section>
  )
}

interface PlacementNumberProps {
  id: string
  label: string
  value: number
  limit: number
  onCommit: (value: number) => void
}

// Campo numérico que sigue a la colocación (también al arrastrar) sin borrar lo que se escribe.
function PlacementNumber({ id, label, value, limit, onCommit }: PlacementNumberProps) {
  const [text, setText] = useState(String(value))
  const [shown, setShown] = useState(value)
  const [error, setError] = useState<string | null>(null)

  if (shown !== value) {
    setShown(value)
    if (parseNumber(text) !== value) setText(String(value))
  }

  const onChange = (raw: string) => {
    setText(raw)
    const parsed = parseNumber(raw)
    if (parsed === null) {
      setError('Escribe un número.')
      return
    }
    if (Math.abs(parsed) > limit) {
      setError(`Debe estar entre -${limit} y ${limit}.`)
      return
    }
    setError(null)
    if (parsed !== value) onCommit(parsed)
  }

  return (
    <FormField id={id} label={label} error={error ?? undefined}>
      <Input
        {...fieldA11y(id, error ?? undefined)}
        inputMode="decimal"
        className="h-11 text-base"
        value={text}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  )
}
