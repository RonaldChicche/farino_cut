import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { LocateFixed, ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { clampScale, fitView, zoomAt, type CanvasView } from '@/components/canvas-geometry'
import type { Bounds, Point } from '@/types'

export interface CanvasPath {
  id: string
  d: string
}

export interface CanvasLayer {
  id: string
  paths: CanvasPath[]
  visible?: boolean
  // Clases de trazo, por ejemplo "stroke-foreground".
  className?: string
  strokeWidth?: number
  onPathPointerDown?: (pathId: string, event: ReactPointerEvent<SVGPathElement>) => void
}

export interface Canvas2DProps {
  layers?: CanvasLayer[]
  grid?: boolean
  fitTo?: Bounds | null
  // Reencuadra solo cuando cambia esta clave; por defecto, la de `fitTo`.
  fitKey?: string
  // Toque sin arrastre sobre el fondo.
  onBackgroundTap?: () => void
  // Escala y desplazamiento actuales: para arrastres y marcadores de tamaño fijo en pantalla.
  onViewChange?: (view: CanvasView) => void
  // Se dibuja en el marco local del lienzo: usar `toSvgPoint` para los puntos en mm.
  children?: ReactNode
  className?: string
  label?: string
}

// Zona de impacto de los trazos: píxeles de pantalla, no de mm.
const HIT_WIDTH_PX = 18
const TAP_SLOP_PX = 6

const GRID_TARGET_PX = 50
const BAR_TARGET_PX = 80
const GRID_STEPS_MM = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000]
const KEY_PAN_PX = 60
const KEY_PAN_PX_SHIFT = 200
const BUTTON_ZOOM = 1.25

const dist = (a: Point, b: Point) => Math.max(Math.hypot(a[0] - b[0], a[1] - b[1]), 1)
const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]

function pickStep(targetMm: number): number {
  return GRID_STEPS_MM.find((step) => step >= targetMm) ?? GRID_STEPS_MM[GRID_STEPS_MM.length - 1]
}

const fmt = (n: number) => Number(n.toFixed(3)).toString()

function gridPath(xmin: number, xmax: number, ymin: number, ymax: number, step: number): string {
  const parts: string[] = []
  for (let x = Math.ceil(xmin / step) * step; x <= xmax; x += step) {
    parts.push(`M ${fmt(x)} ${fmt(-ymax)} V ${fmt(-ymin)}`)
  }
  for (let y = Math.ceil(ymin / step) * step; y <= ymax; y += step) {
    parts.push(`M ${fmt(xmin)} ${fmt(-y)} H ${fmt(xmax)}`)
  }
  return parts.join(' ')
}

const formatMm = (mm: number) => (mm >= 1000 ? `${mm / 1000} m` : `${mm} mm`)

// Convierte el delta de rueda a píxeles según su unidad (línea, página o píxel).
function wheelPixels(event: WheelEvent): number {
  if (event.deltaMode === 1) return event.deltaY * 16
  if (event.deltaMode === 2) return event.deltaY * 100
  return event.deltaY
}

interface Pinch {
  startDist: number
  startMid: Point
  startView: CanvasView
}

interface Tap {
  id: number
  start: Point
  moved: boolean
}

export function Canvas2D({
  layers = [],
  grid = false,
  fitTo = null,
  fitKey,
  onBackgroundTap,
  onViewChange,
  children,
  className,
  label = 'Lienzo',
}: Canvas2DProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [view, setView] = useState<CanvasView>({ ox: 0, oy: 0, scale: 2 })
  const currentFitKey = fitKey ?? (fitTo ? fitTo.join(',') : '')
  const [fittedKey, setFittedKey] = useState<string | null>(null)
  const viewRef = useRef(view)
  const pointers = useRef(new Map<number, Point>())
  const pan = useRef<Point | null>(null)
  const pinch = useRef<Pinch | null>(null)
  const tap = useRef<Tap | null>(null)
  const ready = size.w > 0 && size.h > 0

  useEffect(() => {
    viewRef.current = view
  })

  useEffect(() => {
    onViewChange?.(view)
  }, [view, onViewChange])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      setSize({ w: entry.contentRect.width, h: entry.contentRect.height })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Reencuadra solo al cambiar la clave; las ediciones y redimensionar el lienzo no reencuadran.
  if (ready && fittedKey !== currentFitKey) {
    setFittedKey(currentFitKey)
    setView(fitView(fitTo, size.w, size.h))
  }

  // Rueda con preventDefault: React registra wheel como pasivo.
  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const factor = Math.exp(-wheelPixels(event) * 0.0015)
      setView((v) => zoomAt(v, event.clientX - rect.left, event.clientY - rect.top, factor))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const localPos = (event: ReactPointerEvent<SVGSVGElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect()
    return [event.clientX - rect.left, event.clientY - rect.top]
  }

  // Este manejador solo recibe toques sobre el fondo: los trazos detienen la propagación.
  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    const p = localPos(event)
    pointers.current.set(event.pointerId, p)
    if (pointers.current.size === 1) {
      pan.current = p
      tap.current = { id: event.pointerId, start: p, moved: false }
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      pinch.current = { startDist: dist(a, b), startMid: mid(a, b), startView: viewRef.current }
      pan.current = null
      tap.current = null
    }
  }

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!pointers.current.has(event.pointerId)) return
    const p = localPos(event)
    pointers.current.set(event.pointerId, p)

    const pending = tap.current
    if (pending && pending.id === event.pointerId && dist(pending.start, p) > TAP_SLOP_PX) {
      pending.moved = true
    }

    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()]
      const g = pinch.current
      const scale = clampScale(g.startView.scale * (dist(a, b) / g.startDist))
      const m = mid(a, b)
      // El punto del mundo bajo el centro inicial queda bajo el centro actual.
      const wx = (g.startMid[0] - g.startView.ox) / g.startView.scale
      const wy = (g.startMid[1] - g.startView.oy) / g.startView.scale
      setView({ scale, ox: m[0] - wx * scale, oy: m[1] - wy * scale })
      return
    }

    if (pointers.current.size === 1 && pan.current) {
      const dx = p[0] - pan.current[0]
      const dy = p[1] - pan.current[1]
      pan.current = p
      setView((v) => ({ ...v, ox: v.ox + dx, oy: v.oy + dy }))
    }
  }

  const onPointerEnd = (event: ReactPointerEvent<SVGSVGElement>) => {
    const pending = tap.current
    if (pending && pending.id === event.pointerId) {
      tap.current = null
      if (event.type === 'pointerup' && !pending.moved && !pinch.current) onBackgroundTap?.()
    }
    pointers.current.delete(event.pointerId)
    pinch.current = null
    const [remaining] = [...pointers.current.values()]
    pan.current = remaining ?? null
  }

  const zoomCenter = (factor: number) =>
    setView((v) => zoomAt(v, size.w / 2, size.h / 2, factor))
  const recenter = () => setView(fitView(fitTo, size.w, size.h))

  // Teclado: flechas desplazan (Mayús. acelera), +/- acercan y alejan, 0 centra.
  const onKeyDown = (event: ReactKeyboardEvent<SVGSVGElement>) => {
    const step = event.shiftKey ? KEY_PAN_PX_SHIFT : KEY_PAN_PX
    const pans: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    }
    const pannedBy = pans[event.key]
    if (pannedBy) {
      setView((v) => ({ ...v, ox: v.ox + pannedBy[0], oy: v.oy + pannedBy[1] }))
    } else if (event.key === '+' || event.key === '=') {
      zoomCenter(BUTTON_ZOOM)
    } else if (event.key === '-') {
      zoomCenter(1 / BUTTON_ZOOM)
    } else if (event.key === '0') {
      recenter()
    } else {
      return
    }
    event.preventDefault()
  }

  const visible = layers.filter((layer) => layer.visible !== false)

  // Rango visible del mundo en mm, para malla y ejes.
  const xmin = -view.ox / view.scale
  const xmax = (size.w - view.ox) / view.scale
  const ymin = (view.oy - size.h) / view.scale
  const ymax = view.oy / view.scale
  const gridStep = pickStep(GRID_TARGET_PX / view.scale)
  const barStep = pickStep(BAR_TARGET_PX / view.scale)

  const xAxisY = Math.min(Math.max(view.oy - 8, 16), size.h - 16)
  const yAxisX = Math.min(Math.max(view.ox + 8, 16), size.w - 16)

  return (
    <div
      ref={containerRef}
      className={cn('relative size-full touch-none select-none overflow-hidden bg-background', className)}
    >
      <svg
        ref={svgRef}
        role="application"
        aria-label={label}
        tabIndex={0}
        className="absolute inset-0 size-full cursor-grab touch-none outline-none active:cursor-grabbing focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onKeyDown}
      >
        <g transform={`translate(${view.ox} ${view.oy}) scale(${view.scale})`} className="fill-none">
          {grid && ready && (
            <path
              d={gridPath(xmin, xmax, ymin, ymax, gridStep)}
              className="stroke-border"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          )}
          {ready && (
            <g className="stroke-muted-foreground/60" strokeWidth={1.25}>
              <line x1={xmin} y1={0} x2={xmax} y2={0} vectorEffect="non-scaling-stroke" />
              <line x1={0} y1={-ymax} x2={0} y2={-ymin} vectorEffect="non-scaling-stroke" />
            </g>
          )}
          {visible.map((layer) => (
            <g
              key={layer.id}
              data-layer={layer.id}
              className={cn(
                'fill-none',
                layer.className ?? 'stroke-foreground',
                !layer.onPathPointerDown && 'pointer-events-none',
              )}
            >
              {layer.paths.map((path) => {
                const onPointerDownPath = layer.onPathPointerDown
                  ? (event: ReactPointerEvent<SVGPathElement>) => {
                      event.stopPropagation()
                      layer.onPathPointerDown?.(path.id, event)
                    }
                  : undefined
                return (
                  <g key={path.id}>
                    <path
                      d={path.d}
                      strokeWidth={layer.strokeWidth ?? 1.75}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                      pointerEvents={layer.onPathPointerDown ? 'visibleStroke' : undefined}
                      onPointerDown={onPointerDownPath}
                    />
                    {onPointerDownPath && (
                      // Trazo invisible y ancho: el contorno fino es difícil de tocar.
                      <path
                        d={path.d}
                        stroke="transparent"
                        strokeWidth={HIT_WIDTH_PX}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        vectorEffect="non-scaling-stroke"
                        pointerEvents="visibleStroke"
                        onPointerDown={onPointerDownPath}
                      />
                    )}
                  </g>
                )
              })}
            </g>
          ))}
          {children}
        </g>
      </svg>

      {ready && (
        <>
          <span
            className="pointer-events-none absolute text-xs font-semibold text-muted-foreground"
            style={{ left: size.w - 22, top: xAxisY - 18 }}
          >
            X
          </span>
          <span
            className="pointer-events-none absolute text-xs font-semibold text-muted-foreground"
            style={{ left: yAxisX + 4, top: 4 }}
          >
            Y
          </span>
        </>
      )}

      <div className="pointer-events-none absolute bottom-3 left-3 flex items-end gap-2 text-xs font-medium text-muted-foreground tabular-nums">
        <span className="block h-1.5 border-x-2 border-b-2 border-current" style={{ width: barStep * view.scale }} />
        <span>{formatMm(barStep)}</span>
      </div>

      <div className="absolute right-3 bottom-3 flex flex-col gap-2">
        <Button
          variant="outline"
          size="icon-lg"
          className="size-11 bg-background/90 backdrop-blur"
          aria-label="Acercar"
          onClick={() => zoomCenter(BUTTON_ZOOM)}
        >
          <ZoomIn />
        </Button>
        <Button
          variant="outline"
          size="icon-lg"
          className="size-11 bg-background/90 backdrop-blur"
          aria-label="Alejar"
          onClick={() => zoomCenter(1 / BUTTON_ZOOM)}
        >
          <ZoomOut />
        </Button>
        <Button
          variant="outline"
          size="icon-lg"
          className="size-11 bg-background/90 backdrop-blur"
          aria-label="Centrar vista"
          onClick={recenter}
        >
          <LocateFixed />
        </Button>
      </div>
    </div>
  )
}
