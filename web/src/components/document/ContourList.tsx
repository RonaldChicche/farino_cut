import { Badge } from '@/components/ui/badge'
import { OPEN_STYLE, layerStyle } from '@/components/document/layer-style'
import { contourKind, contourLength, formatMm } from '@/lib/contour-info'
import { useAppStore } from '@/store'
import { cn } from '@/lib/utils'

interface ContourListProps {
  selectedId: string | null
  onSelect: (contourId: string) => void
}

// Alternativa al clic en el lienzo: la lista también se usa con teclado.
export function ContourList({ selectedId, onSelect }: ContourListProps) {
  const document = useAppStore((s) => s.document)
  if (!document || document.contours.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Todavía no hay contornos. Importa un DXF o dibuja una forma.
      </p>
    )
  }

  const openCount = document.contours.filter((contour) => !contour.closed).length
  const colorIndex = new Map(document.layers.map((name, index) => [name, index]))

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {document.contours.length} contornos
        {openCount > 0 && <> · <span className="font-medium text-amber-700 dark:text-amber-400">{openCount} abiertos</span></>}
      </p>
      <ul className="flex flex-col gap-2">
        {document.contours.map((contour, index) => {
          const selected = contour.id === selectedId
          const style = layerStyle(colorIndex.get(contour.layer) ?? 0)
          return (
            <li key={contour.id}>
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(contour.id)}
                className={cn(
                  'flex min-h-14 w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                  selected ? 'border-primary bg-accent' : 'border-border bg-card hover:bg-muted',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn('h-8 w-1.5 shrink-0 rounded-full', contour.closed ? style.swatch : OPEN_STYLE.swatch)}
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">
                    Contorno {index + 1} · {contourKind(contour)}
                  </span>
                  <span className="truncate text-xs text-muted-foreground tabular-nums">
                    {formatMm(contourLength(contour))} · capa {contour.layer}
                  </span>
                </span>
                {!contour.closed && <Badge variant="outline" className="shrink-0 border-amber-500 text-amber-700 dark:text-amber-400">Abierto</Badge>}
                {contour.approx && <Badge variant="secondary" className="shrink-0">Aprox.</Badge>}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
