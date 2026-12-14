import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Move, TriangleAlert, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useJog } from '@/components/table/useJog'
import { useTcpPose } from '@/components/table/useTcpPose'
import { ROBOT_FRESH_MS } from '@/lib/laser'
import { cn } from '@/lib/utils'
import { useNowMs } from '@/lib/useNowMs'
import { useAppStore } from '@/store'
import type { JogAxis } from '@/types'

const MIN_SPEED = 1
const MAX_SPEED = 30
const DEFAULT_SPEED = 10
// Mismos topes que el servidor (JOG_MAX_STEP_MM / JOG_MAX_STEP_DEG).
const MAX_STEP_MM = 100
const MAX_STEP_DEG = 45
const DEFAULT_STEP_MM = 20
const DEFAULT_STEP_DEG = 5
const STEP_PRESETS_MM = [0.5, 1, 5, 20, 100]
const STEP_PRESETS_DEG = [0.5, 1, 5, 15, 45]
const STORAGE_KEY = 'farino-cut.jog'
const DESKTOP_QUERY = '(min-width: 1024px)'

const AXES: { axis: JogAxis; label: string }[] = [
  { axis: 'x', label: 'X' },
  { axis: 'y', label: 'Y' },
  { axis: 'z', label: 'Z' },
  { axis: 'rx', label: 'Rx' },
  { axis: 'ry', label: 'Ry' },
  { axis: 'rz', label: 'Rz' },
]
const POSE_KEYS = ['X', 'Y', 'Z', 'Rx', 'Ry', 'Rz'] as const

interface JogSettings {
  speed: number
  stepMm: number
  stepDeg: number
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback
}

// Velocidad y pasos se recuerdan en este navegador: cada operador ajusta los suyos.
function loadSettings(): JogSettings {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    return {
      speed: clamp(value.speed, MIN_SPEED, MAX_SPEED, DEFAULT_SPEED),
      stepMm: clamp(value.stepMm, 0.1, MAX_STEP_MM, DEFAULT_STEP_MM),
      stepDeg: clamp(value.stepDeg, 0.1, MAX_STEP_DEG, DEFAULT_STEP_DEG),
    }
  } catch {
    return { speed: DEFAULT_SPEED, stepMm: DEFAULT_STEP_MM, stepDeg: DEFAULT_STEP_DEG }
  }
}

// Botón que abre el panel de jog; lo usan Mesa y los pasos «Mover el brazo» de las calibraciones.
export function OpenJogButton({ className }: { className?: string }) {
  const open = useAppStore((s) => s.jogPanelOpen)
  const setOpen = useAppStore((s) => s.setJogPanelOpen)
  return (
    <Button
      variant={open ? 'outline' : 'default'}
      className={cn('h-11 gap-2 px-4 text-base', className)}
      aria-expanded={open}
      aria-controls="jog-panel"
      onClick={() => setOpen(!open)}
    >
      <Move className="size-4" />
      {open ? 'Cerrar el jog' : 'Abrir el jog'}
    </Button>
  )
}

interface JogPanelProps {
  // Razón visible por la que no se puede mover el brazo (trabajo, celda bloqueada, solo vista…); null si se puede.
  blockedReason: string | null
}

// Panel lateral de jog (a la derecha en escritorio, abajo en móvil). No tapa la página: el contenido deja sitio,
// así se captura sin cerrarlo. Al cerrarlo o salir de Mesa se desmonta y el jog en curso se para.
export function JogPanel({ blockedReason }: JogPanelProps) {
  const open = useAppStore((s) => s.jogPanelOpen)
  const setOpen = useAppStore((s) => s.setJogPanelOpen)
  const panelRef = useRef<HTMLElement>(null)

  // Publica cuánto ocupa el panel para que el contenido principal deje ese hueco.
  useEffect(() => {
    const root = document.documentElement.style
    const panel = panelRef.current
    if (!open || !panel) return
    const media = window.matchMedia(DESKTOP_QUERY)
    const publish = () => {
      root.setProperty('--jog-panel-w', media.matches ? `${panel.offsetWidth}px` : '0px')
      root.setProperty('--jog-panel-h', media.matches ? '0px' : `${panel.offsetHeight}px`)
    }
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(panel)
    media.addEventListener('change', publish)
    return () => {
      observer.disconnect()
      media.removeEventListener('change', publish)
      root.removeProperty('--jog-panel-w')
      root.removeProperty('--jog-panel-h')
    }
  }, [open])

  // Salir de Mesa cierra el panel: al volver empieza cerrado.
  useEffect(() => () => setOpen(false), [setOpen])

  if (!open) return null
  return (
    <aside
      ref={panelRef}
      id="jog-panel"
      aria-label="Jog"
      className={cn(
        'fixed inset-x-0 bottom-[var(--bottomnav-h,0px)] z-10 flex max-h-[55dvh] flex-col overflow-y-auto rounded-t-2xl border-t border-border bg-background p-4 shadow-[0_-8px_24px_rgb(0_0_0/0.12)]',
        'lg:inset-x-auto lg:top-[var(--header-h,4rem)] lg:right-0 lg:bottom-0 lg:max-h-none lg:w-96 lg:rounded-none lg:border-t-0 lg:border-l lg:p-5 lg:shadow-none',
      )}
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <Move className="size-5" />
          Jog
        </h2>
        <Button variant="ghost" size="icon" className="size-11" aria-label="Cerrar el jog" onClick={() => setOpen(false)}>
          <X className="size-5" />
        </Button>
      </div>
      <JogControls blockedReason={blockedReason} />
    </aside>
  )
}

function JogControls({ blockedReason }: JogPanelProps) {
  const link = useAppStore((s) => s.link)
  const robotAt = useAppStore((s) => s.robotAt)
  const connected = useAppStore((s) => s.robot?.connected ?? false)
  const now = useNowMs(1000)
  const telemetryFresh = robotAt !== null && now - robotAt <= ROBOT_FRESH_MS
  // El jog necesita enlace y telemetría nueva: sin ellas no se ve qué hace el brazo.
  const reason =
    blockedReason ??
    (link !== 'open'
      ? 'Sin conexión con el servidor: no se mueve el brazo.'
      : !telemetryFresh
        ? 'Estado del robot antiguo: no se mueve el brazo hasta tener una lectura nueva.'
        : null)
  const disabled = reason !== null

  const [settings, setSettings] = useState(loadSettings)
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  }, [settings])
  const stepFor = useCallback(
    (axis: JogAxis) => (axis.startsWith('r') ? settings.stepDeg : settings.stepMm),
    [settings.stepDeg, settings.stepMm],
  )
  const { start, stop, error, notice } = useJog(settings.speed, stepFor)
  const { pose } = useTcpPose(connected, 'base')
  const speedId = useId()

  useEffect(() => {
    if (disabled) stop()
  }, [disabled, stop])

  return (
    <div className="flex flex-col gap-5">
      <p role="note" className="flex items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
        <TriangleAlert className="size-4 shrink-0 text-amber-700 dark:text-amber-400" />
        Mantenga pulsado: al soltar, el brazo para.
      </p>

      <div className="grid gap-2">
        {AXES.map(({ axis, label }) => (
          <div key={axis} className="flex items-center gap-2">
            <span className="w-9 shrink-0 text-base font-semibold">{label}</span>
            <JogButton axis={axis} label={label} direction={-1} disabled={disabled} onStart={start} onStop={stop} />
            <JogButton axis={axis} label={label} direction={1} disabled={disabled} onStart={start} onStop={stop} />
          </div>
        ))}
      </div>

      {reason && <p className="text-sm text-muted-foreground">{reason}</p>}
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

      <div className="flex flex-col gap-2">
        <label htmlFor={speedId} className="flex items-center justify-between text-sm font-medium">
          Velocidad
          <span className="tabular-nums">{settings.speed} %</span>
        </label>
        <input
          id={speedId}
          type="range"
          min={MIN_SPEED}
          max={MAX_SPEED}
          step={1}
          value={settings.speed}
          disabled={disabled}
          onChange={(event) => setSettings((s) => ({ ...s, speed: Number(event.target.value) }))}
          className="h-11 w-full accent-primary disabled:opacity-50"
        />
      </div>

      <StepField
        label="Paso X, Y, Z"
        unit="mm"
        value={settings.stepMm}
        max={MAX_STEP_MM}
        presets={STEP_PRESETS_MM}
        disabled={disabled}
        onChange={(stepMm) => setSettings((s) => ({ ...s, stepMm }))}
      />
      <StepField
        label="Paso Rx, Ry, Rz"
        unit="°"
        value={settings.stepDeg}
        max={MAX_STEP_DEG}
        presets={STEP_PRESETS_DEG}
        disabled={disabled}
        onChange={(stepDeg) => setSettings((s) => ({ ...s, stepDeg }))}
      />
      <p className="-mt-2 text-xs text-muted-foreground">
        Cada pulsación recorre como mucho el paso y se detiene. Para acercarse con precisión, use un paso pequeño.
      </p>

      {pose && <BeamTilt rx={pose[3]} ry={pose[4]} />}

      <div className="rounded-xl border border-border bg-muted/40 p-3">
        <p className="mb-1 text-xs font-semibold text-muted-foreground">TCP en la base</p>
        <dl className="grid grid-cols-3 gap-x-3 gap-y-1 text-sm tabular-nums">
          {POSE_KEYS.map((key, index) => (
            <div key={key} className="flex flex-col">
              <dt className="text-xs text-muted-foreground">{key}</dt>
              <dd className="font-medium">{pose ? pose[index].toFixed(1) : '—'}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}

// Inclinación del haz (eje Z de la herramienta) respecto a la vertical de la base: 0° = perpendicular a una
// mesa horizontal, apuntando hacia abajo. Con R = Rz·Ry·Rx, la componente vertical del eje Z es cos(rx)·cos(ry).
function BeamTilt({ rx, ry }: { rx: number; ry: number }) {
  const rad = Math.PI / 180
  const down = -Math.cos(rx * rad) * Math.cos(ry * rad)
  const tilt = Math.acos(Math.max(-1, Math.min(1, down))) / rad
  const ok = tilt <= 1
  return (
    <p
      role="status"
      className={cn(
        'rounded-lg border px-3 py-2 text-sm font-medium tabular-nums',
        ok ? 'border-emerald-500/50 bg-emerald-500/10' : 'border-amber-500/50 bg-amber-500/10',
      )}
    >
      {ok
        ? `Haz perpendicular (${tilt.toFixed(1)}° de la vertical).`
        : `Haz inclinado ${tilt.toFixed(1)}° de la vertical: lleve Rx a ±180 y Ry a 0.`}
    </p>
  )
}

interface StepFieldProps {
  label: string
  unit: string
  value: number
  max: number
  presets: number[]
  disabled: boolean
  onChange: (value: number) => void
}

// Paso: botones con los valores habituales y un campo para cualquier otro entre 0,1 y el máximo.
function StepField({ label, unit, value, max, presets, disabled, onChange }: StepFieldProps) {
  const id = useId()
  return (
    <div className="flex flex-col gap-2">
      {/* El campo se rehace cuando cambia el valor (p. ej. con un botón): su texto vuelve a ser el valor. */}
      <StepInput key={value} id={id} label={label} unit={unit} value={value} max={max} disabled={disabled} onChange={onChange} />
      <div className="grid grid-cols-5 gap-1.5">
        {presets.map((preset) => (
          <Button
            key={preset}
            type="button"
            variant={preset === value ? 'default' : 'outline'}
            className="h-10 px-0 text-sm tabular-nums"
            aria-pressed={preset === value}
            aria-label={`${label}: ${String(preset).replace('.', ',')} ${unit}`}
            disabled={disabled}
            onClick={() => onChange(preset)}
          >
            {String(preset).replace('.', ',')}
          </Button>
        ))}
      </div>
    </div>
  )
}

type StepInputProps = Omit<StepFieldProps, 'presets'> & { id: string }

function StepInput({ id, label, unit, value, max, disabled, onChange }: StepInputProps) {
  const [text, setText] = useState(String(value).replace('.', ','))
  const [invalid, setInvalid] = useState(false)

  const commit = (raw: string) => {
    const parsed = Number(raw.replace(',', '.'))
    if (Number.isFinite(parsed) && parsed >= 0.1 && parsed <= max) {
      setInvalid(false)
      const rounded = Math.round(parsed * 10) / 10
      if (rounded !== value) onChange(rounded)
      else setText(String(value).replace('.', ','))
    } else {
      setInvalid(true)
    }
  }

  return (
    <>
      <label htmlFor={id} className="flex items-center justify-between text-sm font-medium">
        {label}
        <span className="flex items-center gap-1">
          <input
            id={id}
            inputMode="decimal"
            value={text}
            disabled={disabled}
            aria-invalid={invalid}
            aria-describedby={invalid ? `${id}-error` : undefined}
            onChange={(event) => setText(event.target.value)}
            onBlur={(event) => commit(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commit(event.currentTarget.value)
            }}
            className="h-9 w-20 rounded-md border border-input bg-transparent px-2 text-right text-base tabular-nums aria-invalid:border-destructive disabled:opacity-50 dark:bg-input/30"
          />
          <span className="w-6 text-muted-foreground">{unit}</span>
        </span>
      </label>
      {invalid && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          Entre 0,1 y {max} {unit}.
        </p>
      )}
    </>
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
      className="h-12 flex-1 touch-none text-2xl font-semibold select-none"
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
