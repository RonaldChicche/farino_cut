import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { useControlHint } from '@/store'

// Un panel que cambia algo: en modo solo vista, sus controles nativos quedan deshabilitados y se explica por qué.
// Lo que muestra el panel sigue visible en vivo.
export function ViewOnlyGate({ children, className }: { children: ReactNode; className?: string }) {
  const hint = useControlHint()
  return (
    <fieldset disabled={hint !== null} className={cn('m-0 flex min-w-0 flex-col gap-5 border-0 p-0', className)}>
      {hint !== null && (
        <p role="note" className="rounded-lg border border-border bg-muted px-3 py-2 text-sm">
          {hint}
        </p>
      )}
      {children}
    </fieldset>
  )
}
