import { useEffect, useState } from 'react'
import { api, errorMessage } from '@/api'
import type { Vec6 } from '@/types'

const POSE_MS = 250

// Pose del TCP en la base, leída mientras `enabled` (la pantalla está abierta y el robot conectado).
export function useTcpPose(enabled: boolean) {
  const [state, setState] = useState<{ pose: Vec6 | null; error: string | null }>({ pose: null, error: null })

  useEffect(() => {
    if (!enabled) return
    let active = true
    let inFlight = false
    const read = () => {
      if (inFlight) return
      inFlight = true
      api.robot
        .pose('base')
        .then((pose) => {
          if (active) setState({ pose, error: null })
        })
        .catch((e: unknown) => {
          // Una lectura fallida no conserva la pose anterior: ya no es válida.
          if (active) setState({ pose: null, error: errorMessage(e) })
        })
        .finally(() => {
          inFlight = false
        })
    }
    read()
    const id = window.setInterval(read, POSE_MS)
    return () => {
      active = false
      window.clearInterval(id)
    }
  }, [enabled])

  return state
}
