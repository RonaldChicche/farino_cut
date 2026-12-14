import { useEffect, useState } from 'react'
import { api, errorMessage } from '@/api'
import type { PoseFrame, Vec6 } from '@/types'

const POSE_MS = 250

// Pose del TCP en la base (o de la brida), leída mientras `enabled` (pantalla abierta y robot conectado).
export function useTcpPose(enabled: boolean, frame: PoseFrame = 'base') {
  const [state, setState] = useState<{ pose: Vec6 | null; error: string | null }>({ pose: null, error: null })

  useEffect(() => {
    if (!enabled) return
    let active = true
    let inFlight = false
    const read = () => {
      if (inFlight) return
      inFlight = true
      api.robot
        .pose(frame)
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
  }, [enabled, frame])

  return state
}
