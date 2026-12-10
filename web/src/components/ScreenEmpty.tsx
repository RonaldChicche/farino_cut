import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'

interface ScreenEmptyProps {
  step: number
  title: string
  icon: LucideIcon
  hints: string[]
  children: ReactNode
}

// Cabecera de pantalla y estado vacío: explica qué aparecerá aquí.
export function ScreenEmpty({ step, title, icon: Icon, hints, children }: ScreenEmptyProps) {
  return (
    <section className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <p className="text-sm font-semibold tracking-wider text-muted-foreground uppercase">
          Paso {step} de 5
        </p>
        <h1 className="text-4xl font-semibold tracking-tight">{title}</h1>
      </header>

      <div className="flex flex-col items-start gap-6 rounded-2xl border border-dashed border-border bg-card px-6 py-12 md:px-10 md:py-16">
        <span className="grid size-16 place-items-center rounded-2xl bg-accent text-accent-foreground">
          <Icon className="size-8" strokeWidth={1.75} />
        </span>
        <p className="max-w-prose text-lg leading-relaxed text-foreground/85">{children}</p>
        <ul className="flex flex-wrap gap-2">
          {hints.map((hint) => (
            <li key={hint}>
              <Badge variant="secondary" className="h-7 px-3 text-sm">
                {hint}
              </Badge>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
