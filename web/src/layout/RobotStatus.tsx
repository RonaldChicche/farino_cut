import { toast } from 'sonner'
import { ConfirmButton } from '@/components/ConfirmButton'
import { errorMessage } from '@/api'
import { cn } from '@/lib/utils'
import { useNowMs } from '@/lib/useNowMs'
import { useAppStore, useControlHint } from '@/store'
import { describe, type Tone } from '@/layout/status-rules'

const DOT: Record<Tone, string> = {
  ok: 'bg-emerald-500',
  warn: 'bg-amber-500',
  danger: 'bg-destructive',
  muted: 'bg-muted-foreground',
}

const TEXT: Record<Tone, string> = {
  ok: 'text-foreground',
  warn: 'text-amber-700 dark:text-amber-400',
  danger: 'text-destructive',
  muted: 'text-muted-foreground',
}

// Desbloqueo de celda con confirmación de dos pasos; lo usan la cabecera y la pantalla Ejecutar.
export function UnlockCellButton({ className }: { className?: string }) {
  const unlockCell = useAppStore((s) => s.unlockCell)
  const hint = useControlHint()
  const onUnlock = () => {
    unlockCell().catch((e: unknown) => toast.error(errorMessage(e)))
  }

  return (
    <>
      <ConfirmButton
        variant="outline"
        className={cn('h-11 shrink-0 px-4 text-base', className)}
        confirmLabel="Confirmar desbloqueo"
        disabled={hint !== null}
        onConfirm={onUnlock}
      >
        Desbloquear celda
      </ConfirmButton>
      {hint !== null && <p className="text-sm text-muted-foreground">{hint}</p>}
    </>
  )
}

export function RobotStatus() {
  const link = useAppStore((s) => s.link)
  const robot = useAppStore((s) => s.robot)
  const robotAt = useAppStore((s) => s.robotAt)
  const cell = useAppStore((s) => s.cell)
  const now = useNowMs(1000)
  const { label, counter, tone, icon: Icon } = describe(link, robot, robotAt, cell, now)

  // Con la celda bloqueada, el botón va bajo el motivo para no comerse el texto a 400 px.
  return (
    <div className={cn('flex min-w-0 gap-2', cell.locked ? 'flex-col' : 'items-center')}>
      <div
        role="status"
        title={counter ? `${label} (${counter})` : label}
        className={cn(
          'flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-full border border-border bg-card px-3.5 text-sm font-medium',
          TEXT[tone],
        )}
      >
        <span className={cn('size-2.5 shrink-0 rounded-full', DOT[tone])} />
        <Icon className="size-4 shrink-0" />
        <span className="truncate">{label}</span>
        {counter && (
          <span aria-hidden="true" className="shrink-0 text-xs tabular-nums">
            {counter}
          </span>
        )}
      </div>
      {cell.locked && <UnlockCellButton className="w-full" />}
    </div>
  )
}
