import { useEffect, useRef, type FC, type MouseEvent } from 'react'
import { Monitor, Moon, Sun, type LucideIcon } from 'lucide-react'
import { Toaster } from '@/components/ui/sonner'
import { cn } from '@/lib/utils'
import { THEME_OPTIONS, useTheme, type ThemePreference } from '@/lib/theme'
import { SCREENS, reTapScreen, useScreen, type ScreenId, type ScreenInfo } from '@/layout/routes'
import { RobotStatus } from '@/layout/RobotStatus'
import { StopButton } from '@/layout/StopButton'
import { ReconnectButton } from '@/layout/ReconnectButton'
import { ControlBanner } from '@/components/session/ControlBanner'
import { DocumentScreen } from '@/screens/DocumentScreen'
import { TableScreen } from '@/screens/TableScreen'
import { PlacementScreen } from '@/screens/PlacementScreen'
import { RecipesScreen } from '@/screens/RecipesScreen'
import { RunScreen } from '@/screens/RunScreen'

const SCREEN_COMPONENTS: Record<ScreenId, FC> = {
  documento: DocumentScreen,
  mesa: TableScreen,
  colocar: PlacementScreen,
  recetas: RecipesScreen,
  ejecutar: RunScreen,
}

function Brand() {
  return (
    <div className="flex items-center gap-3">
      <span className="grid size-10 place-items-center rounded-xl bg-primary text-base font-bold tracking-tight text-primary-foreground">
        FC
      </span>
      <div className="leading-tight">
        <p className="text-base font-semibold tracking-tight">Farino Cut</p>
        <p className="text-xs text-muted-foreground">Corte láser FR10</p>
      </div>
    </div>
  )
}

function SideNavItem({ item, active }: { item: ScreenInfo; active: boolean }) {
  const Icon = item.icon
  return (
    <a
      href={`#${item.id}`}
      aria-current={active ? 'page' : undefined}
      onClick={(event) => reTapScreen(event, active)}
      className={cn(
        'flex h-12 items-center gap-3 rounded-xl px-3.5 text-base font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        active
          ? 'bg-primary text-primary-foreground'
          : 'text-foreground/80 hover:bg-muted hover:text-foreground',
      )}
    >
      <Icon className="size-5" />
      {item.label}
    </a>
  )
}

function BottomNavItem({ item, active }: { item: ScreenInfo; active: boolean }) {
  const Icon = item.icon
  return (
    <a
      href={`#${item.id}`}
      aria-current={active ? 'page' : undefined}
      onClick={(event) => reTapScreen(event, active)}
      className="flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span
        className={cn(
          'grid h-8 w-14 place-items-center rounded-full transition-colors',
          active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
        )}
      >
        <Icon className="size-5" />
      </span>
      <span className={active ? 'text-foreground' : 'text-muted-foreground'}>{item.label}</span>
    </a>
  )
}

const THEME_ICONS: Record<ThemePreference, LucideIcon> = { system: Monitor, light: Sun, dark: Moon }

// Tres opciones con icono y texto. Fuera de la cabecera fija: en la barra lateral (escritorio) y bajo la cabecera (móvil).
function ThemeSelector({ preference, onChange }: { preference: ThemePreference; onChange: (next: ThemePreference) => void }) {
  return (
    <div role="group" aria-label="Tema de color" className="flex w-full flex-wrap items-center gap-1 rounded-2xl border border-border bg-card p-1">
      {THEME_OPTIONS.map(({ value, label }) => {
        const Icon = THEME_ICONS[value]
        const active = preference === value
        return (
          <button
            key={value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(value)}
            className={cn(
              'flex h-11 flex-auto shrink-0 items-center justify-center gap-1.5 rounded-full px-1.5 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
              active ? 'bg-primary text-primary-foreground' : 'text-foreground/80 hover:bg-muted hover:text-foreground',
            )}
          >
            <Icon className="size-4 shrink-0" />
            <span className="whitespace-nowrap">{label}</span>
          </button>
        )
      })}
    </div>
  )
}

export function AppShell() {
  const screen = useScreen()
  const { preference, dark, setPreference } = useTheme()
  const Current = SCREEN_COMPONENTS[screen]
  const mainRef = useRef<HTMLElement>(null)
  const headerRef = useRef<HTMLElement>(null)
  const navRef = useRef<HTMLElement>(null)

  // La cabecera fija cambia de altura (estado de la celda, móvil en dos filas): su altura real
  // alimenta --header-h, con la que el desplazamiento al enfocar deja libre lo que tapa.
  useEffect(() => {
    const header = headerRef.current
    if (!header) return
    const publish = () => window.document.documentElement.style.setProperty('--header-h', `${header.offsetHeight}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(header)
    return () => observer.disconnect()
  }, [])

  // La barra inferior móvil (oculta en escritorio mide 0) alimenta --bottomnav-h para scroll-padding-bottom.
  useEffect(() => {
    const nav = navRef.current
    if (!nav) return
    const publish = () => window.document.documentElement.style.setProperty('--bottomnav-h', `${nav.offsetHeight}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(nav)
    return () => observer.disconnect()
  }, [])

  // El enlace no usa el hash: el hash elige la pantalla. Solo lleva el foco al contenido.
  const skipToContent = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault()
    mainRef.current?.focus()
  }

  // El orden del DOM es el del Tab: enlace, estado, Stop, contenido, tema y menú. Visualmente el menú va a la izquierda.
  // La cabecera fija solo lleva estado y Stop (en móvil, como mucho dos filas con la celda bloqueada).
  return (
    <div className="flex min-h-dvh bg-background text-foreground">
      <a
        href="#contenido"
        onClick={skipToContent}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-4 focus:py-3 focus:text-primary-foreground"
      >
        Saltar al contenido
      </a>

      <div className="flex min-w-0 flex-1 flex-col">
        <header
          ref={headerRef}
          className="sticky top-0 z-20 flex min-h-16 flex-wrap items-center gap-2 border-b border-border bg-background/90 px-4 py-2 backdrop-blur md:gap-3 md:px-8"
        >
          <div className="order-first min-w-0 flex-1">
            <RobotStatus />
          </div>
          <div className="order-last flex shrink-0 items-center gap-2">
            <ReconnectButton />
            <StopButton />
          </div>
        </header>

        <ControlBanner />

        <main ref={mainRef} id="contenido" tabIndex={-1} className="flex-1 px-4 pt-6 pb-[calc(7rem+var(--jog-panel-h,0px))] outline-none md:px-8 md:pt-8 md:pb-[calc(2.5rem+var(--jog-panel-h,0px))] lg:pr-[calc(2rem+var(--jog-panel-w,0px))]">
          <div className="mx-auto w-full max-w-5xl">
            <div className="mb-6 md:hidden">
              <ThemeSelector preference={preference} onChange={setPreference} />
            </div>
            <Current />
          </div>
        </main>
      </div>

      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar px-4 py-6 md:order-first md:flex">
        <Brand />
        <nav aria-label="Pantallas" className="mt-10 flex flex-col gap-1">
          {SCREENS.map((item) => (
            <SideNavItem key={item.id} item={item} active={item.id === screen} />
          ))}
        </nav>
        <div className="mt-auto">
          <ThemeSelector preference={preference} onChange={setPreference} />
        </div>
      </aside>

      <nav
        ref={navRef}
        aria-label="Pantallas"
        className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        {SCREENS.map((item) => (
          <BottomNavItem key={item.id} item={item} active={item.id === screen} />
        ))}
      </nav>

      {/* Abajo y por encima del menú móvil: no tapan el botón Stop, que está arriba. */}
      <Toaster
        theme={dark ? 'dark' : 'light'}
        position="bottom-center"
        mobileOffset={{ bottom: 'calc(4rem + env(safe-area-inset-bottom) + 0.75rem)' }}
      />
    </div>
  )
}
