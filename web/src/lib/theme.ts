import { useCallback, useEffect, useState } from 'react'

// «system» sigue al sistema; mientras no se elija a mano, sus cambios se aplican solos.
export type ThemePreference = 'system' | 'light' | 'dark'

export const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'Sistema' },
  { value: 'light', label: 'Claro' },
  { value: 'dark', label: 'Oscuro' },
]

const THEME_KEY = 'farino-cut-theme'
const DARK_QUERY = '(prefers-color-scheme: dark)'

// Sin persistencia (almacenamiento bloqueado), la elección dura solo esta sesión.
function readPreference(): ThemePreference {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Se usa el tema del sistema.
  }
  return 'system'
}

function writePreference(preference: ThemePreference): void {
  try {
    if (preference === 'system') localStorage.removeItem(THEME_KEY)
    else localStorage.setItem(THEME_KEY, preference)
  } catch {
    // La elección se pierde al recargar.
  }
}

// Tema aplicado: clase «dark» en <html>. Escucha el sistema hasta que haya una elección fija.
export function useTheme() {
  const [preference, setPreferenceState] = useState<ThemePreference>(readPreference)
  const [systemDark, setSystemDark] = useState(() => window.matchMedia(DARK_QUERY).matches)
  const dark = preference === 'dark' || (preference === 'system' && systemDark)

  useEffect(() => {
    const query = window.matchMedia(DARK_QUERY)
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])

  const setPreference = useCallback((next: ThemePreference) => {
    writePreference(next)
    setPreferenceState(next)
  }, [])

  return { preference, dark, setPreference }
}
