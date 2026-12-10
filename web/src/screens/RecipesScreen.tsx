import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { MaterialRecipes } from '@/components/recipes/MaterialRecipes'
import { ViewOnlyGate } from '@/components/session/ViewOnlyGate'
import { ToolRecipes } from '@/components/recipes/ToolRecipes'
import { errorMessage } from '@/api'
import { useAppStore } from '@/store'

type RecipeTab = 'materiales' | 'herramientas'

export function RecipesScreen() {
  const loadRecipes = useAppStore((s) => s.loadRecipes)
  const [tab, setTab] = useState<RecipeTab>('materiales')
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    loadRecipes()
      .then(() => {
        if (active) setStatus('ready')
      })
      .catch((e: unknown) => {
        if (!active) return
        setLoadError(errorMessage(e))
        setStatus('error')
      })
    return () => {
      active = false
    }
  }, [loadRecipes, attempt])

  const retry = () => {
    setLoadError(null)
    setStatus('loading')
    setAttempt((n) => n + 1)
  }

  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <p className="text-sm font-semibold tracking-wider text-muted-foreground uppercase">Paso 4 de 5</p>
        <h1 className="text-4xl font-semibold tracking-tight">Recetas</h1>
        <p className="max-w-prose text-muted-foreground">
          Material define espesor, velocidad y alturas. Cada material usa una herramienta, que define la salida de
          control y el offset del TCP.
        </p>
      </header>

      {status === 'error' ? (
        <div className="flex flex-col items-start gap-3 rounded-2xl border border-destructive/40 bg-destructive/5 p-5">
          <p role="alert" className="text-sm text-destructive">
            No se pudieron cargar las recetas: {loadError}
          </p>
          <Button variant="outline" className="h-11 px-4 text-base" onClick={retry}>
            Reintentar
          </Button>
        </div>
      ) : status === 'loading' ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          Cargando recetas…
        </p>
      ) : (
        <Tabs value={tab} onValueChange={(value) => setTab(value as RecipeTab)} className="min-w-0">
          <TabsList className="!h-13 w-full sm:w-auto">
            <TabsTrigger value="materiales" className="min-h-11 px-4">
              Materiales
            </TabsTrigger>
            <TabsTrigger value="herramientas" className="min-h-11 px-4">
              Herramientas
            </TabsTrigger>
          </TabsList>
          <TabsContent value="materiales" className="pt-5">
            <ViewOnlyGate>
              <MaterialRecipes />
            </ViewOnlyGate>
          </TabsContent>
          <TabsContent value="herramientas" className="pt-5">
            <ViewOnlyGate>
              <ToolRecipes />
            </ViewOnlyGate>
          </TabsContent>
        </Tabs>
      )}
    </section>
  )
}
