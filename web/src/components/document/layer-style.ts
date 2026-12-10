// Clases literales para que Tailwind las genere; no construir nombres dinámicamente.
export interface LayerStyle {
  stroke: string
  swatch: string
}

const LAYER_STYLES: LayerStyle[] = [
  { stroke: 'stroke-sky-600 dark:stroke-sky-400', swatch: 'bg-sky-600 dark:bg-sky-400' },
  { stroke: 'stroke-emerald-600 dark:stroke-emerald-400', swatch: 'bg-emerald-600 dark:bg-emerald-400' },
  { stroke: 'stroke-violet-600 dark:stroke-violet-400', swatch: 'bg-violet-600 dark:bg-violet-400' },
  { stroke: 'stroke-rose-600 dark:stroke-rose-400', swatch: 'bg-rose-600 dark:bg-rose-400' },
  { stroke: 'stroke-teal-600 dark:stroke-teal-400', swatch: 'bg-teal-600 dark:bg-teal-400' },
  { stroke: 'stroke-fuchsia-600 dark:stroke-fuchsia-400', swatch: 'bg-fuchsia-600 dark:bg-fuchsia-400' },
]

// Los contornos abiertos usan siempre ámbar: son el aviso visible.
export const OPEN_STYLE: LayerStyle = {
  stroke: 'stroke-amber-600 dark:stroke-amber-400',
  swatch: 'bg-amber-600 dark:bg-amber-400',
}

export function layerStyle(index: number): LayerStyle {
  return LAYER_STYLES[index % LAYER_STYLES.length]
}
