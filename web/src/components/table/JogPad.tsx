import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useJog } from '@/components/table/useJog'
import type { JogAxis } from '@/types'

const MIN_SPEED = 1
const MAX_SPEED = 30
const DEFAULT_SPEED = 10

const AXES: { axis: JogAxis; label: string }[] = [
  { axis: 'x', label: 'X' },
  { axis: 'y', label: 'Y' },
  { axis: 'z', label: 'Z' },
  { axis: 'rx', label: 'Rx' },
  { axis: 'ry', label: 'Ry' },
  { axis: 'rz', label: 'Rz' },
]

interface JogPadProps {
  disabled: boolean
  disabledReason: string | null
}

// Mantener pulsado mueve; soltar, salir del botón o perder el foco para el brazo.
export function JogPad({ disabled, disabledReason }: JogPadProps) {
  const [speed, setSpeed] = useState(DEFAULT_SPEED)
  const { start, stop, error, notice } = useJog(speed)
  const speedId = useId()

  useEffect(() => {
    if (disabled) stop()
  }, [disabled, stop])

  return (
    <div className="flex flex-col gap-5">
      <p role="note" className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
        El jog mueve el brazo.
      </p>

      <div className="flex flex-col gap-2">
        <label htmlFor={speedId} className="flex items-center justify-between text-sm font-medium">
          Velocidad
          <span className="tabular-nums">{speed} %</span>
        </label>
        <input
          id={speedId}
          type="range"
          min={MIN_SPEED}
          max={MAX_SPEED}
          step={1}
          value={speed}
          disabled={disabled}
          onChange={(event) => setSpeed(Number(event.target.value))}
          className="h-11 w-full accent-primary disabled:opacity-50"
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {AXES.map(({ axis, label }) => (
          <div key={axis} className="flex items-center gap-2">
            <span className="w-10 shrink-0 text-base font-semibold">{label}</span>
            <JogButton axis={axis} label={label} direction={-1} disabled={disabled} onStart={start} onStop={stop} />
            <JogButton axis={axis} label={label} direction={1} disabled={disabled} onStart={start} onStop={stop} />
          </div>
        ))}
      </div>

      {disabledReason && <p className="text-sm text-muted-foreground">{disabledReason}</p>}
      {notice && !error && (
        <p role="status" className="rounded-lg border border-border bg-muted px-3 py-2 text-sm">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

interface JogButtonProps {
  axis: JogAxis
  label: string
  direction: 1 | -1
  disabled: boolean
  onStart: (axis: JogAxis, direction: 1 | -1) => void
  onStop: () => void
}

function JogButton({ axis, label, direction, disabled, onStart, onStop }: JogButtonProps) {
  const sign = direction > 0 ? '+' : '−'
  const sense = direction > 0 ? 'positivo' : 'negativo'
  const keyHeld = (event: KeyboardEvent) => event.key === 'Enter' || event.key === ' '
  const pressed = useRef(false)
  const release = () => {
    pressed.current = false
    onStop()
  }
  return (
    <Button
      type="button"
      variant="outline"
      disabled={disabled}
      aria-label={`${label} ${sense}`}
      className="h-14 flex-1 touch-none text-2xl font-semibold select-none md:h-16"
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return
        pressed.current = true
        onStart(axis, direction)
      }}
      // Con toque el navegador captura el dedo: el botón no recibe pointerleave hasta soltar, así que se mira la posición.
      onPointerMove={(event) => {
        if (!pressed.current) return
        const rect = event.currentTarget.getBoundingClientRect()
        const inside =
          event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom
        if (!inside) release()
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onPointerLeave={release}
      onLostPointerCapture={release}
      onBlur={release}
      onTouchCancel={release}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (keyHeld(event) && !event.repeat) onStart(axis, direction)
      }}
      onKeyUp={(event) => {
        if (keyHeld(event)) release()
      }}
    >
      {sign}
    </Button>
  )
}
