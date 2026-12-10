import { useEffect } from 'react'
import { AppShell } from '@/layout/AppShell'
import { useAppStore } from '@/store'

export default function App() {
  const startRealtime = useAppStore((s) => s.startRealtime)
  const restoreDocument = useAppStore((s) => s.restoreDocument)

  useEffect(() => startRealtime(), [startRealtime])
  useEffect(() => {
    restoreDocument().catch(() => undefined)
  }, [restoreDocument])

  return <AppShell />
}
