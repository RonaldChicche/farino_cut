import { useEffect, useMemo, useState } from 'react'
import { LocateFixed, TriangleAlert } from 'lucide-react'
import { errorMessage } from '@/api'
import { buttonVariants } from '@/components/ui/button'
import { PlacementCanvas } from '@/components/placement/PlacementCanvas'
import { PlacementControls } from '@/components/placement/PlacementControls'
import { LayerRecipes } from '@/components/placement/LayerRecipes'
import { PlanPanel } from '@/components/placement/PlanPanel'
import { isCurrentPlacedView } from '@/lib/placed-view'
import { cn } from '@/lib/utils'
import { useAppStore, useIsBlocked } from '@/store'
import { ViewOnlyGate } from '@/components/session/ViewOnlyGate'
import { StoredPieceNote } from '@/components/session/StoredPieceNote'

// Pausa tras el último cambio de posición antes de pedir la vista al servidor.
const PREVIEW_DEBOUNCE_MS = 150

export function PlacementScreen() {
  const document = useAppStore((s) => s.document)
  const table = useAppStore((s) => s.table)
  const placement = useAppStore((s) => s.placement)
  const layerRecipes = useAppStore((s) => s.layerRecipes)
  const confirmOpen = useAppStore((s) => s.confirmOpen)
  const placedView = useAppStore((s) => s.placedView)
  const loadTable = useAppStore((s) => s.loadTable)
  const loadRecipes = useAppStore((s) => s.loadRecipes)
  const setPlacement = useAppStore((s) => s.setPlacement)
  const previewPlacement = useAppStore((s) => s.previewPlacement)
  const blocked = useIsBlocked()
  const [loadError, setLoadError] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)

  useEffect(() => {
    loadTable().catch((e: unknown) => setLoadError(errorMessage(e)))
    loadRecipes().catch((e: unknown) => setLoadError(errorMessage(e)))
  }, [loadTable, loadRecipes])

  const documentId = document?.id ?? null
  const tableKey = table ? table.size_mm.join('x') : ''
  const { dx, dy, rot_deg } = placement

  // El servidor calcula la colocación; aquí solo se pide la vista tras una pausa.
  // La vista queda en el store: Ejecutar la dibuja.
  useEffect(() => {
    if (!documentId) return
    let current = true
    const timer = window.setTimeout(() => {
      previewPlacement()
        .then(() => {
          if (current) setPreviewError(null)
        })
        .catch((e: unknown) => {
          if (current) setPreviewError(errorMessage(e))
        })
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [documentId, dx, dy, rot_deg, tableKey, layerRecipes, previewPlacement])

  // Contornos que el plan corta: capa con receta y, si está abierto, confirmado.
  const cutIds = useMemo(
    () =>
      new Set(
        (document?.contours ?? [])
          .filter((contour) => layerRecipes[contour.layer] && (contour.closed || confirmOpen.includes(contour.id)))
          .map((contour) => contour.id),
      ),
    [document, layerRecipes, confirmOpen],
  )

  // Solo la vista de esta colocación y estas recetas: una vieja no pinta «Cabe» ni la pieza en otro sitio.
  const view = isCurrentPlacedView(placedView, documentId, placement, layerRecipes, tableKey) ? placedView : null
  const fits = view ? view.fits_cut : null
  // Fuera de la mesa solo hay piezas sin receta: no se cortan, pero el aviso ayuda a entenderlo.
  const outsideUncut = view !== null && !view.fits_table && view.fits_cut

  if (!document) {
    return (
      <section className="flex flex-col gap-6">
        <Header />
        <div className="flex flex-col items-start gap-6 rounded-2xl border border-dashed border-border bg-card px-6 py-12 md:px-10 md:py-16">
          <span className="grid size-16 place-items-center rounded-2xl bg-accent text-accent-foreground">
            <LocateFixed className="size-8" strokeWidth={1.75} />
          </span>
          <p className="max-w-prose text-lg leading-relaxed text-foreground/85">
            Primero necesita una pieza. Importe un DXF o dibuje una forma en Documento y vuelva aquí para colocarla
            sobre la mesa.
          </p>
          <a href="#documento" className={cn(buttonVariants(), 'h-11 px-4 text-base')}>
            Ir a Documento
          </a>
        </div>
      </section>
    )
  }

  return (
    <section className="flex flex-col gap-6">
      <Header />
      <StoredPieceNote />

      {loadError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          No se pudo cargar la mesa o las recetas: {loadError}
        </p>
      )}

      {table && table.frame.pose === null && (
        <p role="note" className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>
            La mesa no está calibrada: se puede planear, pero no cortar.{' '}
            <a href="#mesa" className="font-medium underline">
              Calibrar en Mesa
            </a>
          </span>
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="relative h-[60svh] min-h-80 overflow-hidden rounded-2xl border border-border bg-card lg:h-[calc(100svh-15rem)]">
            {table ? (
              <PlacementCanvas
                table={table}
                document={document}
                view={view}
                cutIds={cutIds}
                placement={placement}
                onMove={(nextDx, nextDy) => setPlacement({ dx: nextDx, dy: nextDy })}
                readOnly={blocked}
              />
            ) : (
              <p className="p-4 text-sm text-muted-foreground">Cargando la mesa…</p>
            )}
            {fits !== null && (
              <span
                role="status"
                aria-live="polite"
                className={cn(
                  'absolute top-3 left-3 rounded-full px-3.5 py-1.5 text-sm font-semibold shadow-sm',
                  fits
                    ? 'bg-emerald-700 text-white dark:bg-emerald-500 dark:text-emerald-950'
                    : 'bg-stop text-stop-foreground',
                )}
              >
                {fits ? 'Cabe' : 'No cabe en la mesa'}
              </span>
            )}
          </div>
          {previewError && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              No se pudo calcular la colocación: {previewError}
            </p>
          )}
          {outsideUncut && (
            <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
              Hay contornos sin receta fuera de la mesa; no se cortan.
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            Arrastre la pieza sobre la mesa o use los valores de la derecha. La cruz marca el origen del documento.
          </p>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <ViewOnlyGate>
            <PlacementControls />
            <LayerRecipes />
            <PlanPanel />
          </ViewOnlyGate>
        </div>
      </div>
    </section>
  )
}

function Header() {
  return (
    <header className="flex flex-col gap-2">
      <p className="text-sm font-semibold tracking-wider text-muted-foreground uppercase">Paso 3 de 5</p>
      <h1 className="text-4xl font-semibold tracking-tight">Colocar</h1>
      <p className="max-w-prose text-muted-foreground">
        Ponga la pieza sobre la mesa a escala real, asigne las recetas por capa y planee el corte.
      </p>
    </header>
  )
}
