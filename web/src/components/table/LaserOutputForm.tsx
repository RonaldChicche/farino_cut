import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Check, CircleStop, Flame, Glasses, RotateCcw, Search, X, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { api, errorMessage } from '@/api'
import { outputCandidates, outputLabel, outputLive, outputPlace } from '@/lib/laser'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import type { LaserOutput } from '@/types'
import { CabinetArt, M12Face, WristArt } from './laser-art'

type Kind = LaserOutput['kind']

interface LaserOutputFormProps {
  // Motivo por el que no se puede guardar (sin control, trabajo activo); null si se puede.
  disabledReason: string | null
  // Motivo por el que no se puede encender una salida de prueba (robot, celda, paro); null si se puede.
  testBlockReason: string | null
}

// Prueba en curso: una salida encendida medio segundo y la respuesta del operador.
interface Trial {
  kind: Kind
  port: number
  search: boolean // buscando: se prueban todas, una por una
  busy: boolean
  seenOn: boolean | null // la telemetría vio la salida encendida
  answer: 'no' | 'exhausted' | null
}

const SAFETY = [
  { icon: Flame, text: 'El láser apunta a algo que se puede quemar' },
  { icon: Glasses, text: 'Gafas de protección puestas' },
  { icon: CircleStop, text: 'Paro de emergencia a la mano' },
]

const key = (kind: Kind, port: number) => `${kind}:${port}`

// Salida que enciende el láser, elegida sobre un dibujo del equipo y comprobada encendiéndola.
export function LaserOutputForm({ disabledReason, testBlockReason }: LaserOutputFormProps) {
  const laserOutput = useAppStore((s) => s.laserOutput)
  const loadLaserOutput = useAppStore((s) => s.loadLaserOutput)
  const saveLaserOutput = useAppStore((s) => s.saveLaserOutput)
  const robot = useAppStore((s) => s.robot)
  // Borrador del operador; sin borrador se muestra lo guardado. Sin nada guardado se empieza por la muñeca.
  const [draft, setDraft] = useState<{ kind: Kind; port: number | null } | null>(null)
  const kind: Kind = draft?.kind ?? laserOutput?.kind ?? 'tool'
  const port = draft ? draft.port : (laserOutput?.port ?? null)
  const [confirmed, setConfirmed] = useState<string | null>(null) // salida que el operador vio encender el láser
  const [safety, setSafety] = useState([false, false, false])
  const [trial, setTrial] = useState<Trial | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    loadLaserOutput().catch((e: unknown) => setLoadError(errorMessage(e)))
  }, [loadLaserOutput])

  const blocked = disabledReason !== null
  const testBlocked = disabledReason ?? testBlockReason
  const safe = safety.every(Boolean)
  const dirty = port !== null && (laserOutput === null || laserOutput.kind !== kind || laserOutput.port !== port)
  const testing = trial !== null
  const live = (k: Kind, p: number) => outputLive(robot, k, p)

  const chooseKind = (next: Kind) => {
    if (next === kind || testing) return
    setDraft({ kind: next, port: null })
    setError(null)
  }
  const pick = (p: number) => {
    if (blocked || testing) return
    setDraft({ kind, port: p })
    setError(null)
  }

  const pulse = async (k: Kind, p: number, search: boolean) => {
    setError(null)
    setTrial({ kind: k, port: p, search, busy: true, seenOn: null, answer: null })
    try {
      const result = await api.robot.outputTest({ kind: k, port: p })
      setTrial({ kind: k, port: p, search, busy: false, seenOn: result.seen_on, answer: null })
    } catch (e) {
      setTrial(null)
      setError(errorMessage(e))
    }
  }

  const answerYes = () => {
    if (!trial) return
    setDraft({ kind: trial.kind, port: trial.port })
    setConfirmed(key(trial.kind, trial.port))
    setTrial(null)
    toast.success(`Encontrada: ${outputPlace(trial.kind)} · ${outputLabel(trial.kind, trial.port)}. Ahora guárdela.`)
  }

  const answerNo = () => {
    if (!trial) return
    if (!trial.search) {
      setTrial({ ...trial, answer: 'no' })
      return
    }
    const next = outputCandidates(trial.kind).find((p) => p > trial.port)
    if (next === undefined) setTrial({ ...trial, answer: 'exhausted' })
    else void pulse(trial.kind, next, true)
  }

  const onSave = async () => {
    if (port === null) return
    setBusy(true)
    setError(null)
    try {
      await saveLaserOutput({ kind, port })
      setDraft(null)
      toast.success('Salida del láser guardada.')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const savedKey = laserOutput ? key(laserOutput.kind, laserOutput.port) : null

  return (
    <div className="flex flex-col gap-6">
      <p className="text-base text-muted-foreground">
        El robot enciende el láser con una salida eléctrica. Marque en el dibujo dónde está el cable y pruébelo.
      </p>

      {loadError ? (
        <Notice tone="warn">No se pudo leer la salida del láser: {loadError}</Notice>
      ) : laserOutput ? (
        <Notice tone="ok">
          <Check className="size-4 shrink-0" />
          Guardado: {outputPlace(laserOutput.kind)} · {outputLabel(laserOutput.kind, laserOutput.port)}
          {confirmed === savedKey && ' · probado'}
        </Notice>
      ) : (
        <Notice tone="warn">Todavía no está configurada: sin ella no se puede cortar.</Notice>
      )}

      {/* Paso 1: dónde llega el cable */}
      <Step n={1} title="¿Dónde llega el cable del láser?">
        <div role="radiogroup" aria-label="Dónde llega el cable del láser" className="grid gap-3 sm:grid-cols-2">
          <PlaceCard
            selected={kind === 'tool'}
            disabled={blocked || testing}
            onSelect={() => chooseKind('tool')}
            art={<WristArt active={kind === 'tool'} className="h-20 w-24 shrink-0" />}
            title="Muñeca del brazo"
            detail="El enchufe redondo bajo el anillo de luz"
          />
          <PlaceCard
            selected={kind === 'ctrl'}
            disabled={blocked || testing}
            onSelect={() => chooseKind('ctrl')}
            art={<CabinetArt active={kind === 'ctrl'} className="h-20 w-24 shrink-0" />}
            title="Gabinete"
            detail="La caja grande del robot, regleta de abajo"
          />
        </div>
      </Step>

      {/* Paso 2: qué pin o borne */}
      <Step n={2} title={kind === 'tool' ? 'Toque el pin donde está el cable' : 'Toque el borne donde está el cable'}>
        {kind === 'tool' ? (
          <div className="flex flex-wrap items-center gap-6">
            <div className="flex flex-col items-center gap-1">
              <M12Face
                selected={port}
                live={[live('tool', 0), live('tool', 1)]}
                onPick={pick}
                disabled={blocked || testing}
                className="size-52"
              />
              <span className="text-xs text-muted-foreground">Visto de frente, con la muesca arriba a la izquierda</span>
            </div>
            <div role="radiogroup" aria-label="Pin del conector de la muñeca" className="flex min-w-56 flex-1 flex-col gap-3">
              {[0, 1].map((p) => (
                <OptionCard
                  key={p}
                  selected={port === p}
                  disabled={blocked || testing}
                  onSelect={() => pick(p)}
                  badge={String(p === 0 ? 6 : 7)}
                  title={`Pin ${p === 0 ? 6 : 7}`}
                  detail={`Salida DO${p} · cable ${p === 0 ? 'rosa' : 'azul'}*`}
                  live={live('tool', p)}
                />
              ))}
              <span className="text-xs text-muted-foreground">
                * Colores habituales de un cable M12 de 8 pines; confírmelos en la hoja de su cable.
              </span>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div role="radiogroup" aria-label="Borne de la regleta del gabinete" className="flex flex-col gap-3 rounded-xl border border-zinc-600 bg-zinc-900 p-4">
              {[
                { row: 'DO', ports: [0, 1, 2, 3, 4, 5, 6, 7] },
                { row: 'CO', ports: [8, 9, 10, 11, 12, 13, 14, 15] },
              ].map(({ row, ports }) => (
                <div key={row} className="flex items-center gap-3">
                  <span className="w-7 text-xs font-semibold text-zinc-400">{row}</span>
                  <div className="grid flex-1 grid-cols-8 gap-2">
                    {ports.map((p) => {
                      const on = live('ctrl', p) === true
                      return (
                        <button
                          key={p}
                          type="button"
                          role="radio"
                          aria-checked={port === p}
                          aria-label={`Borne ${outputLabel('ctrl', p)}${on ? ', encendida ahora' : ''}`}
                          disabled={blocked || testing}
                          onClick={() => pick(p)}
                          className={cn(
                            'relative flex h-12 items-center justify-center rounded-lg text-base font-bold transition-colors disabled:cursor-not-allowed',
                            port === p
                              ? 'bg-primary text-primary-foreground ring-3 ring-primary/40'
                              : 'bg-zinc-700 text-zinc-300 hover:bg-zinc-600',
                          )}
                        >
                          {p % 8}
                          <span
                            className={cn(
                              'absolute top-1 right-1 size-2 rounded-full',
                              on ? 'bg-emerald-400 shadow-[0_0_6px] shadow-emerald-400' : 'bg-zinc-500',
                            )}
                          />
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
            <span className="text-xs text-muted-foreground">
              Las filas siguen los rótulos de la regleta. Si no coinciden con su gabinete, use «Probar».
            </span>
          </div>
        )}
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          <span className="size-2.5 rounded-full bg-emerald-500" /> Luz verde: el robot tiene esa salida encendida ahora
        </span>
      </Step>

      {/* Paso 3: probar */}
      <Step n={3} title="Pruébelo: el láser se enciende medio segundo">
        <div className="grid gap-2 sm:grid-cols-3">
          {SAFETY.map(({ icon: Icon, text }, i) => (
            <button
              key={text}
              type="button"
              aria-pressed={safety[i]}
              onClick={() => setSafety((prev) => prev.map((v, j) => (j === i ? !v : v)))}
              className={cn(
                'flex min-h-16 items-center gap-3 rounded-xl border-2 px-3 py-2 text-left text-sm font-medium transition-colors',
                safety[i]
                  ? 'border-emerald-600/60 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                  : 'border-dashed border-border hover:bg-muted',
              )}
            >
              <Icon className="size-6 shrink-0" />
              <span className="flex-1">{text}</span>
              <span
                className={cn(
                  'flex size-6 shrink-0 items-center justify-center rounded-full border-2',
                  safety[i] ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-muted-foreground/40',
                )}
              >
                {safety[i] && <Check className="size-4" />}
              </span>
            </button>
          ))}
        </div>

        {!trial && (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              className="h-12 px-5 text-base"
              disabled={port === null || !safe || testBlocked !== null}
              onClick={() => port !== null && void pulse(kind, port, false)}
            >
              <Zap className="size-5" />
              {port === null ? 'Probar' : `Probar ${outputLabel(kind, port)}`}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-12 px-5 text-base"
              disabled={!safe || testBlocked !== null}
              onClick={() => void pulse(kind, outputCandidates(kind)[0], true)}
            >
              <Search className="size-5" />
              No sé cuál es: buscarlo
            </Button>
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {testBlocked ?? (!safe ? 'Marque las tres casillas para poder probar.' : port === null ? 'Elija un pin o busque.' : '')}
            </span>
          </div>
        )}

        {trial && (
          <TrialPanel
            trial={trial}
            onYes={answerYes}
            onNo={answerNo}
            onRepeat={() => void pulse(trial.kind, trial.port, trial.search)}
            onSearch={() => void pulse(trial.kind, outputCandidates(trial.kind)[0], true)}
            onClose={() => setTrial(null)}
          />
        )}
      </Step>

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button
          type="button"
          className="h-12 px-6 text-base"
          disabled={busy || blocked || port === null || !dirty || loadError !== null || testing}
          onClick={() => void onSave()}
        >
          {busy
            ? 'Guardando…'
            : port === null
              ? kind === 'tool' ? 'Elija un pin para guardar' : 'Elija un borne para guardar'
              : dirty
                ? `Guardar: ${outputPlace(kind)} · ${outputLabel(kind, port)}`
                : 'Guardado'}
        </Button>
        {dirty && <span className="text-sm font-medium text-amber-700 dark:text-amber-400">Sin guardar</span>}
        {disabledReason && <span className="text-sm text-muted-foreground">{disabledReason}</span>}
        {error && (
          <p role="alert" className="w-full text-sm font-medium text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <h3 className="flex items-center gap-3 text-base font-semibold">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background">{n}</span>
        {title}
      </h3>
      {children}
    </section>
  )
}

function Notice({ tone, children }: { tone: 'ok' | 'warn'; children: ReactNode }) {
  return (
    <p
      role="note"
      className={cn(
        'flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium',
        tone === 'ok'
          ? 'border-emerald-600/50 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
          : 'border-amber-500/50 bg-amber-500/10',
      )}
    >
      {children}
    </p>
  )
}

interface PlaceCardProps {
  selected: boolean
  disabled: boolean
  onSelect: () => void
  art: ReactNode
  title: string
  detail: string
}

function PlaceCard({ selected, disabled, onSelect, art, title, detail }: PlaceCardProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'flex items-center gap-4 rounded-xl border-2 p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
        selected ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted',
      )}
    >
      {art}
      <span className="flex flex-1 flex-col gap-1">
        <span className="text-base font-bold">{title}</span>
        <span className="text-sm text-muted-foreground">{detail}</span>
      </span>
      <span
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-full border-2',
          selected ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40',
        )}
      >
        {selected && <Check className="size-4" />}
      </span>
    </button>
  )
}

interface OptionCardProps {
  selected: boolean
  disabled: boolean
  onSelect: () => void
  badge: string
  title: string
  detail: string
  live: boolean | null
}

function OptionCard({ selected, disabled, onSelect, badge, title, detail, live }: OptionCardProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={`${title}, ${detail.replace('*', '')}${live ? ', encendida ahora' : ''}`}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'flex items-center gap-3 rounded-xl border-2 px-3 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
        selected ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted',
      )}
    >
      <span
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-full border-2 border-primary text-base font-bold',
          selected ? 'bg-primary text-primary-foreground' : 'text-amber-700 dark:text-primary',
        )}
      >
        {badge}
      </span>
      <span className="flex flex-1 flex-col">
        <span className="text-base font-bold">{title}</span>
        <span className="text-sm text-muted-foreground">{detail}</span>
      </span>
      <span
        className={cn(
          'size-3 shrink-0 rounded-full',
          live ? 'bg-emerald-500 shadow-[0_0_8px] shadow-emerald-500' : 'bg-muted-foreground/30',
        )}
      />
    </button>
  )
}

interface TrialPanelProps {
  trial: Trial
  onYes: () => void
  onNo: () => void
  onRepeat: () => void
  onSearch: () => void
  onClose: () => void
}

function TrialPanel({ trial, onYes, onNo, onRepeat, onSearch, onClose }: TrialPanelProps) {
  const label = outputLabel(trial.kind, trial.port)
  const candidates = outputCandidates(trial.kind)

  return (
    <div className="flex flex-col gap-4 rounded-xl border-2 border-primary/50 bg-primary/5 p-4" aria-live="polite">
      {trial.search && (
        <div className="flex flex-wrap gap-1.5" aria-label="Avance de la búsqueda">
          {candidates.map((p) => (
            <span
              key={p}
              className={cn(
                'flex h-8 min-w-10 items-center justify-center rounded-md px-1.5 text-xs font-semibold',
                p === trial.port
                  ? 'bg-primary text-primary-foreground'
                  : p < trial.port
                    ? 'bg-muted text-muted-foreground line-through'
                    : 'border border-dashed border-border text-muted-foreground',
              )}
            >
              {outputLabel(trial.kind, p)}
            </span>
          ))}
        </div>
      )}

      {trial.busy ? (
        <div className="flex flex-col items-center gap-1 py-2">
          <Zap className="size-8 animate-pulse text-primary" />
          <span className="text-sm text-muted-foreground">Encendiendo medio segundo…</span>
          <span className="text-3xl font-bold text-amber-700 dark:text-primary">{label}</span>
        </div>
      ) : trial.answer === 'exhausted' ? (
        <div className="flex flex-col gap-2">
          <span className="text-lg font-semibold">Ninguna salida encendió el láser</span>
          <span className="text-sm text-muted-foreground">
            Revise que el láser tenga corriente, que el cable esté bien apretado y que el relé esté conectado.
          </span>
        </div>
      ) : trial.answer === 'no' ? (
        <div className="flex flex-col gap-2">
          <span className="text-lg font-semibold">El láser no se encendió con {label}</span>
          <span className="text-sm text-muted-foreground">
            {trial.seenOn
              ? 'El robot sí encendió la salida, así que el cable no está en este pin, o falta el relé o la corriente del láser.'
              : 'El robot no confirmó la salida encendida: revise la conexión con el robot.'}
          </span>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-1 py-1 text-center">
          <span className="text-sm text-muted-foreground">Se encendió {label}</span>
          <span className="text-2xl font-bold">¿Se prendió el láser?</span>
          <span className="text-xs text-muted-foreground">
            {trial.seenOn ? 'El robot confirmó que la salida se encendió.' : 'El robot no confirmó la salida encendida.'}
          </span>
        </div>
      )}

      {!trial.busy && (
        <div className="flex flex-wrap gap-2">
          {trial.answer === null && (
            <>
              <Button type="button" className="h-12 flex-1 bg-emerald-600 px-5 text-base text-white hover:bg-emerald-700" onClick={onYes}>
                <Check className="size-5" /> Sí, ese es
              </Button>
              <Button type="button" variant="outline" className="h-12 flex-1 px-5 text-base" onClick={onNo}>
                {trial.search ? 'No · siguiente' : 'No'}
              </Button>
            </>
          )}
          {trial.answer === 'no' && (
            <Button type="button" className="h-12 px-5 text-base" onClick={onSearch}>
              <Search className="size-5" /> Buscarlo probando una por una
            </Button>
          )}
          <Button type="button" variant="outline" className="h-12 px-4 text-base" onClick={onRepeat}>
            <RotateCcw className="size-5" /> Repetir
          </Button>
          <Button type="button" variant="ghost" className="h-12 px-4 text-base" onClick={onClose}>
            <X className="size-5" /> {trial.search ? 'Terminar búsqueda' : 'Cerrar'}
          </Button>
        </div>
      )}
    </div>
  )
}
