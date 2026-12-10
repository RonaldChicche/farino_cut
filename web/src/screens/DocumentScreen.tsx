import { useEffect, useRef, useState } from 'react'
import { Download, FilePlus, FileText, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, api, errorMessage } from '@/api'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { ConfirmButton } from '@/components/ConfirmButton'
import { DocumentCanvas } from '@/components/document/DocumentCanvas'
import { UploadPanel } from '@/components/document/UploadPanel'
import { ContourList } from '@/components/document/ContourList'
import { SelectionPanel } from '@/components/document/SelectionPanel'
import { LayersPanel } from '@/components/document/LayersPanel'
import { DrawPanel } from '@/components/document/DrawPanel'
import { useAppStore, useIsBlocked } from '@/store'
import { ViewOnlyGate } from '@/components/session/ViewOnlyGate'
import { StoredPieceNote } from '@/components/session/StoredPieceNote'

type PanelTab = 'importar' | 'contornos' | 'capas' | 'dibujo'

export function DocumentScreen() {
  const document = useAppStore((s) => s.document)
  const newDocument = useAppStore((s) => s.newDocument)
  const clearDocument = useAppStore((s) => s.clearDocument)
  const blocked = useIsBlocked()
  const [tab, setTab] = useState<PanelTab>(document ? 'contornos' : 'importar')
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hiddenLayers, setHiddenLayers] = useState<ReadonlySet<string>>(() => new Set())
  const panelRef = useRef<HTMLDivElement>(null)

  // Los ids de contorno y de capa se repiten entre documentos: al cambiar de documento se olvida todo.
  const docId = document?.id ?? null
  const [seenDocId, setSeenDocId] = useState(docId)
  if (seenDocId !== docId) {
    setSeenDocId(docId)
    setSelectedId(null)
    setHiddenLayers(new Set())
  }

  // Escape deselecciona, salvo mientras se escribe en un campo.
  useEffect(() => {
    if (!selectedId) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const tag = (event.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
      setSelectedId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedId])

  // Un contorno elegido en el lienzo puede quedar fuera de la pantalla: se lleva el panel a la vista.
  useEffect(() => {
    if (selectedId) panelRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedId])

  // Nuevo o eliminado: el cambio de id reinicia la selección y las capas ocultas (ver arriba).
  const onNewDocument = async () => {
    setCreating(true)
    try {
      await newDocument()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setCreating(false)
    }
  }

  const onDeleteDocument = async () => {
    if (!document) return
    setDeleting(true)
    try {
      await api.documents.remove(document.id)
    } catch (e) {
      // Un 404 ya significa que el documento no está en el servidor: se quita igual de la pantalla.
      if (!(e instanceof ApiError && e.status === 404)) {
        setDeleting(false)
        toast.error(errorMessage(e))
        return
      }
    }
    clearDocument()
    setDeleting(false)
    toast.success('Documento eliminado.')
  }

  const onExport = async () => {
    if (!document) return
    try {
      await api.documents.exportDxf(document.id, document.name)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  // Derivado: si el contorno desaparece (borrado o documento nuevo), la selección se limpia sola.
  const selectedIndex = document ? document.contours.findIndex((c) => c.id === selectedId) : -1
  const selected = selectedIndex >= 0 && document ? document.contours[selectedIndex] : null
  const openCount = document ? document.contours.filter((c) => !c.closed).length : 0

  const toggleLayer = (layer: string, visible: boolean) =>
    setHiddenLayers((current) => {
      const next = new Set(current)
      if (visible) next.delete(layer)
      else next.add(layer)
      return next
    })

  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold tracking-wider text-muted-foreground uppercase">Paso 1 de 5</p>
          <h1 className="text-4xl font-semibold tracking-tight">Documento</h1>
        </div>
        {document && (
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <span className="min-w-0 max-w-full truncate text-sm text-muted-foreground">
              {document.name || 'Sin nombre'}
            </span>
            <Button
              variant="outline"
              className="h-11 px-4 text-base"
              disabled={creating || deleting || blocked}
              onClick={() => void onNewDocument()}
            >
              <FilePlus />
              Documento nuevo
            </Button>
            <Button variant="outline" className="h-11 px-4 text-base" onClick={() => void onExport()}>
              <Download />
              Exportar DXF
            </Button>
            <ConfirmButton
              variant="destructive"
              className="h-11 px-4 text-base"
              confirmLabel="Confirmar borrado"
              disabled={deleting || blocked}
              onConfirm={() => void onDeleteDocument()}
            >
              <Trash2 />
              Eliminar documento
            </ConfirmButton>
          </div>
        )}
      </header>
      <StoredPieceNote />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="relative h-[60svh] min-h-80 overflow-hidden rounded-2xl border border-border bg-card lg:h-[calc(100svh-15rem)]">
            <DocumentCanvas
              document={document}
              selectedId={selectedId}
              hiddenLayers={hiddenLayers}
              onSelect={setSelectedId}
              onBackgroundTap={() => setSelectedId(null)}
            />
            {!document && <EmptyViewer onNew={() => void onNewDocument()} busy={creating} disabled={blocked} />}
            {document && document.contours.length === 0 && (
              <EmptyViewer message="El documento no tiene contornos todavía." />
            )}
          </div>

          {openCount > 0 && (
            <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
              {openCount === 1 ? '1 contorno abierto' : `${openCount} contornos abiertos`}, en ámbar. No se cortan
              sin confirmación explícita al planificar el trabajo.
            </p>
          )}

          {selected ? (
            <div ref={panelRef} className="scroll-mt-4">
              <ViewOnlyGate>
                <SelectionPanel
                  key={selected.id}
                  contour={selected}
                  label={`Contorno ${selectedIndex + 1}`}
                />
              </ViewOnlyGate>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Toca un contorno en el lienzo o en la lista para verlo y editarlo.
            </p>
          )}
        </div>

        <Tabs value={tab} onValueChange={(value) => setTab(value as PanelTab)} className="min-w-0">
          <TabsList className="!h-13 w-full">
            <TabsTrigger value="importar" className="min-h-11">Importar</TabsTrigger>
            <TabsTrigger value="contornos" className="min-h-11">Contornos</TabsTrigger>
            <TabsTrigger value="capas" className="min-h-11">Capas</TabsTrigger>
            <TabsTrigger value="dibujo" className="min-h-11">Dibujo</TabsTrigger>
          </TabsList>
          <TabsContent value="importar" className="pt-4">
            <ViewOnlyGate>
              <UploadPanel />
            </ViewOnlyGate>
          </TabsContent>
          <TabsContent value="contornos" className="pt-4">
            <ContourList selectedId={selectedId} onSelect={setSelectedId} />
          </TabsContent>
          <TabsContent value="capas" className="pt-4">
            <LayersPanel hiddenLayers={hiddenLayers} onToggle={toggleLayer} />
          </TabsContent>
          <TabsContent value="dibujo" className="pt-4">
            <ViewOnlyGate>
              <DrawPanel />
            </ViewOnlyGate>
          </TabsContent>
        </Tabs>
      </div>
    </section>
  )
}

// Estado vacío sobre el lienzo; no bloquea el lienzo salvo su tarjeta (pointer-events-none en el resto).
function EmptyViewer({
  message,
  onNew,
  busy = false,
  disabled = false,
}: {
  message?: string
  onNew?: () => void
  busy?: boolean
  disabled?: boolean
}) {
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center p-6">
      <div className="pointer-events-auto flex max-w-sm flex-col items-center gap-3 rounded-2xl bg-background/90 p-6 text-center backdrop-blur">
        <span className="grid size-14 place-items-center rounded-2xl bg-accent text-accent-foreground">
          <FileText className="size-7" />
        </span>
        {message ? (
          <p className="text-sm text-muted-foreground">{message}</p>
        ) : (
          <>
            <p className="text-lg font-semibold">Sin documento</p>
            <p className="text-sm text-muted-foreground">
              Importa un DXF en la pestaña Importar o dibuja una forma para empezar. Todo se ve a escala en mm.
            </p>
            {onNew && (
              <Button className="h-11 px-4 text-base" disabled={busy || disabled} onClick={onNew}>
                {busy ? 'Creando…' : 'Documento nuevo'}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
