import { useEffect, useRef, useState } from 'react'
import { Eye, ShieldCheck } from 'lucide-react'
import { ApiError, errorMessage } from '@/api'
import { Button } from '@/components/ui/button'
import { ConfirmButton } from '@/components/ConfirmButton'
import { holderText, sinceText, titleHolder } from '@/lib/session-rules'
import { cn } from '@/lib/utils'
import { selectJobRunning, useAppStore, useIsViewOnly } from '@/store'

const JOB_BUSY_MESSAGE = 'Hay un trabajo en curso: no se puede tomar el control ahora.'
const JOB_BLOCKS_RELEASE = 'No se puede soltar el control con un trabajo en curso.'
const NOBODY_MESSAGE = 'Nadie controla y hay un trabajo en curso: solo Stop.'
const FORCE_FAILED_MESSAGE = 'No se pudo tomar el control. Otro dispositivo lo sigue teniendo.'

// Aviso bajo la cabecera: «solo vista» si otro dispositivo controla, o «Este dispositivo controla el corte» con soltar.
export function ControlBanner() {
  const known = useAppStore((s) => s.session.known)
  const viewOnly = useIsViewOnly()
  const youControl = useAppStore((s) => s.session.you_are_controller)
  const holderId = useAppStore((s) => s.session.controller?.client_id ?? null)
  const jobRunning = useAppStore(selectJobRunning)
  if (!known) return null
  // Con otro titular, el estado de claim/force se reinicia: es otro dispositivo.
  if (viewOnly) return <ViewOnlyNotice key={holderId ?? ''} />
  if (youControl) return <OwnerLine />
  if (jobRunning) return <NobodyNotice />
  return null
}

// Altura de la línea fija del banner, para que el desplazamiento al enfocar no quede debajo de ella.
function useBannerHeight(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current
    const root = window.document.documentElement
    if (!element) return
    const publish = () => root.style.setProperty('--banner-h', `${element.offsetHeight}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(element)
    return () => {
      observer.disconnect()
      root.style.setProperty('--banner-h', '0px')
    }
  }, [ref])
}

function NobodyNotice() {
  return (
    <p role="status" className="banner-warn border-b border-amber-600/60 px-4 py-2 text-sm font-medium md:px-8">
      {NOBODY_MESSAGE}
    </p>
  )
}

function ViewOnlyNotice() {
  const holder = useAppStore((s) => s.session.controller)
  const jobRunning = useAppStore(selectJobRunning)
  const claimControl = useAppStore((s) => s.claimControl)
  const [busy, setBusy] = useState(false)
  const [heldByOther, setHeldByOther] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lineRef = useRef<HTMLParagraphElement>(null)
  useBannerHeight(lineRef)

  const claim = async (force: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await claimControl(force)
      // Con force y sin error, el control debe haber cambiado de manos; si no, se dice.
      const session = useAppStore.getState().session
      if (force && session.controller !== null && !session.you_are_controller) setError(FORCE_FAILED_MESSAGE)
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'controller_busy_job' || e.code === 'controller_busy_jog')) {
        setError(e.message || JOB_BUSY_MESSAGE)
      } else if (e instanceof ApiError && e.code === 'controller_busy') {
        // Sin force: se ofrece la fuerza. Con force y un 409 igual, el titular sigue ahí: se dice.
        if (force) setError(e.message)
        else setHeldByOther(true)
      } else {
        setError(errorMessage(e))
      }
    } finally {
      setBusy(false)
    }
  }

  const since = sinceText(holder?.since)
  const who = holderText(holder?.label, since)

  // Una línea fija y compacta; botones, notas y errores van debajo y se desplazan con la página.
  return (
    <>
      <p
        ref={lineRef}
        role="status"
        className="banner-warn sticky z-10 flex items-center gap-2 truncate border-b border-amber-600/60 px-4 py-2 text-sm md:px-8"
        style={{ top: 'var(--header-h, 0px)' }}
        title={`${titleHolder(holder?.label, since)} Este dispositivo está en modo solo vista.`}
      >
        <Eye className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">
          Solo vista: controla {who}.
        </span>
      </p>
      <div className="banner-warn flex flex-col gap-2 border-b border-amber-600/60 px-4 py-2 text-sm md:flex-row md:flex-wrap md:items-center md:gap-x-4 md:gap-y-1 md:py-1.5 md:px-8">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            className="h-11 px-4 text-base"
            disabled={busy || jobRunning}
            onClick={() => void claim(false)}
          >
            {busy ? 'Tomando el control…' : 'Tomar el control'}
          </Button>
          {heldByOther && !jobRunning && (
            <ConfirmButton
              variant="outline"
              className="h-11 px-4 text-base"
              confirmLabel="Confirmar: tomar el control"
              disabled={busy}
              onConfirm={() => void claim(true)}
            >
              Tomar el control a la fuerza
            </ConfirmButton>
          )}
        </div>
        {jobRunning && <p role="note">{JOB_BUSY_MESSAGE}</p>}
        {heldByOther && (
          <p role="note">
            Sigue controlado por {who}. Tómelo a la fuerza solo si ese dispositivo ya no se usa.
          </p>
        )}
        {error && (
          <p role="alert" className="font-medium">
            {error}
          </p>
        )}
      </div>
    </>
  )
}

function OwnerLine() {
  const jobRunning = useAppStore(selectJobRunning)
  const releaseControl = useAppStore((s) => s.releaseControl)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const release = async () => {
    setBusy(true)
    setError(null)
    try {
      await releaseControl()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-1 border-b border-border bg-card/60 px-4 py-2 text-sm md:px-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-muted-foreground">
          <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
          <span className="font-medium text-foreground">Este dispositivo controla el corte</span>
        </p>
        <ConfirmButton
          variant="outline"
          className={cn('h-11 px-4 text-base', jobRunning && 'opacity-60')}
          confirmLabel="Confirmar: soltar"
          disabled={busy || jobRunning}
          onConfirm={() => void release()}
        >
          Soltar el control
        </ConfirmButton>
      </div>
      {jobRunning && <p className="text-muted-foreground">{JOB_BLOCKS_RELEASE}</p>}
      {error && (
        <p role="alert" className="font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
