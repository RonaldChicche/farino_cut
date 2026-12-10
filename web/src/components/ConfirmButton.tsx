import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

type ButtonProps = ComponentProps<typeof Button>

const MIN_CONFIRM_MS = 500

interface ConfirmButtonProps extends Omit<ButtonProps, 'onClick' | 'children'> {
  children: ReactNode
  confirmLabel?: ReactNode
  onConfirm: () => void
  timeoutMs?: number
}

// Mismo botón y mismo sitio: el primer toque arma, el segundo confirma. Escape o el tiempo lo desarman.
export function ConfirmButton({
  children,
  confirmLabel = 'Confirmar',
  onConfirm,
  timeoutMs = 4000,
  variant,
  className,
  ...props
}: ConfirmButtonProps) {
  const [armedState, setArmed] = useState(false)
  // Un botón deshabilitado no puede quedar armado.
  const armed = armedState && !props.disabled
  // Un segundo toque demasiado pronto (rebote o doble toque) no confirma la orden.
  const armedAt = useRef(0)

  if (armedState && props.disabled) setArmed(false)

  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(false), timeoutMs)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setArmed(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onKey)
    }
  }, [armed, timeoutMs])

  // Armado: fondo sólido y anillo, para que no parezca deshabilitado. Las variantes dark: de cada
  // variante original vencen a las clases base, así que también se pisan aquí.
  const armedClass =
    variant === 'destructive'
      ? 'bg-stop text-stop-foreground ring-3 ring-stop/40 hover:bg-stop/90 dark:bg-stop dark:text-stop-foreground dark:hover:bg-stop/90'
      : 'bg-primary text-primary-foreground ring-3 ring-ring/50 hover:bg-primary/90 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90'

  return (
    <Button
      {...props}
      variant={variant}
      className={cn(className, armed && armedClass)}
      aria-live={armed ? 'polite' : undefined}
      onClick={() => {
        if (!armed) {
          armedAt.current = Date.now()
          setArmed(true)
          return
        }
        if (Date.now() - armedAt.current < MIN_CONFIRM_MS) return
        setArmed(false)
        onConfirm()
      }}
    >
      {armed ? confirmLabel : children}
    </Button>
  )
}
