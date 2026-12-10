import { useEffect, useState } from 'react'

// Reloj de performance.now() que se relee cada poco: envejece el estado aunque no lleguen eventos.
export function useNowMs(intervalMs = 500): number {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()), intervalMs)
    return () => window.clearInterval(timer)
  }, [intervalMs])
  return now
}
