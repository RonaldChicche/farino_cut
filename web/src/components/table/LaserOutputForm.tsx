import { useEffect, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { FormField } from '@/components/FormField'
import { fieldA11y, selectClass } from '@/components/form-utils'
import { errorMessage } from '@/api'
import { parseNumber } from '@/lib/draw-rules'
import { laserPortError } from '@/lib/laser'
import { useAppStore } from '@/store'
import type { LaserOutput } from '@/types'

interface LaserOutputFormProps {
  // Motivo por el que no se puede guardar (trabajo activo); null si se puede.
  disabledReason: string | null
}

// La única salida que enciende el láser: puerto digital y tipo (caja de control o herramienta).
export function LaserOutputForm({ disabledReason }: LaserOutputFormProps) {
  const laserOutput = useAppStore((s) => s.laserOutput)
  const loadLaserOutput = useAppStore((s) => s.loadLaserOutput)
  const saveLaserOutput = useAppStore((s) => s.saveLaserOutput)
  // Borrador del operador; sin borrador se muestra lo guardado en el servidor.
  const [draft, setDraft] = useState<{ port: string; kind: LaserOutput['kind'] } | null>(null)
  const port = draft?.port ?? (laserOutput ? String(laserOutput.port) : '')
  const kind = draft?.kind ?? laserOutput?.kind ?? 'ctrl'
  const setPort = (value: string) => setDraft({ port: value, kind })
  const setKind = (value: LaserOutput['kind']) => setDraft({ port, kind: value })
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    loadLaserOutput().catch((e: unknown) => setLoadError(errorMessage(e)))
  }, [loadLaserOutput])

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const value = parseNumber(port)
    const problem = laserPortError(value, kind)
    if (problem || value === null) {
      setError(problem ?? 'Puerto no válido.')
      return
    }
    setError(null)
    setBusy(true)
    try {
      await saveLaserOutput({ port: value, kind })
      setDraft(null)
      toast.success('Salida del láser guardada.')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const blocked = disabledReason !== null

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <p className="text-sm text-muted-foreground">
        Indique la única salida digital que enciende el láser. «Cortar» y la lectura «LÁSER ENCENDIDO» dependen de ella.
      </p>
      {loadError && (
        <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
          No se pudo leer la salida del láser: {loadError}
        </p>
      )}
      {!laserOutput && !loadError && (
        <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
          Salida del láser sin configurar: no se sabe si el láser está encendido.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id="laser-port" label="Puerto digital" error={error ?? undefined}>
          <Input
            {...fieldA11y('laser-port', error ?? undefined)}
            inputMode="numeric"
            className="h-11 text-base"
            value={port}
            disabled={blocked}
            onChange={(event) => setPort(event.target.value)}
          />
        </FormField>
        <FormField id="laser-kind" label="Tipo">
          <select
            id="laser-kind"
            className={selectClass}
            value={kind}
            disabled={blocked}
            onChange={(event) => setKind(event.target.value as LaserOutput['kind'])}
          >
            <option value="ctrl">Caja de control</option>
            <option value="tool">Herramienta</option>
          </select>
        </FormField>
      </div>
      {disabledReason && <p className="text-sm text-muted-foreground">{disabledReason}</p>}
      <Button type="submit" className="h-11 self-start px-5 text-base" disabled={busy || blocked || loadError !== null}>
        {busy ? 'Guardando…' : 'Guardar salida del láser'}
      </Button>
    </form>
  )
}
