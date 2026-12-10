import { Checkbox } from '@/components/ui/checkbox'
import { layerStyle } from '@/components/document/layer-style'
import { useAppStore } from '@/store'

interface LayersPanelProps {
  hiddenLayers: ReadonlySet<string>
  onToggle: (layer: string, visible: boolean) => void
}

export function LayersPanel({ hiddenLayers, onToggle }: LayersPanelProps) {
  const document = useAppStore((s) => s.document)
  if (!document || document.layers.length === 0) {
    return <p className="text-sm text-muted-foreground">Sin capas todavía. Aparecerán al importar un DXF o al dibujar.</p>
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-1">
        {document.layers.map((name, index) => {
          const count = document.contours.filter((contour) => contour.layer === name).length
          return (
            <li key={name}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-muted">
                <Checkbox
                  checked={!hiddenLayers.has(name)}
                  onCheckedChange={(checked) => onToggle(name, checked)}
                />
                <span aria-hidden="true" className={`size-3 shrink-0 rounded-full ${layerStyle(index).swatch}`} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
              </label>
            </li>
          )
        })}
      </ul>
      <p className="text-xs text-muted-foreground">
        Los contornos abiertos siempre se ven en ámbar, sea cual sea su capa.
      </p>
    </div>
  )
}
