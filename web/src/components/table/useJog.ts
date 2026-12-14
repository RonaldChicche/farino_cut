import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError, errorMessage } from '@/api'
import { selectIsBlocked, useAppStore, useIsBlocked } from '@/store'
import type { JogAxis } from '@/types'

// El servidor para el brazo si no llega una renovación en 300 ms: renovamos cada 100 ms.
const RENEW_MS = 100
export const JOG_CUT_NOTICE = 'Jog cortado por una parada.'
export const JOG_EXPIRED_NOTICE = 'Suelte y vuelva a pulsar.'

// Jog de mantener pulsado. Cada parada (soltar, salir, perder la ventana, Stop de la celda) manda jogStop.
// En modo solo vista no arranca nada y corta el que estuviera en marcha; el Stop sigue enviándose siempre.
// `stepFor(axis)`: paso de la pulsación (mm para X/Y/Z, grados para Rx/Ry/Rz).
export function useJog(speed: number, stepFor: (axis: JogAxis) => number) {
  const timer = useRef<number | null>(null)
  const held = useRef(false)
  const inFlight = useRef(false)
  // Cada arranque tiene su generación: la respuesta de un jog anterior no pisa al nuevo.
  const generation = useRef(0)
  // Epoch del arranque actual; las renovaciones lo envían para que el servidor rechace las viejas.
  const epoch = useRef<number | null>(null)
  const speedRef = useRef(speed)
  const stepForRef = useRef(stepFor)
  const [error, setError] = useState<string | null>(null)
  // Aviso breve (no alarma): el servidor cortó el jog por una parada o porque caducó.
  const [notice, setNotice] = useState<string | null>(null)
  const stopSignal = useAppStore((s) => s.jogStopSignal)
  const setJogging = useAppStore((s) => s.setJogging)
  const viewOnly = useIsBlocked()

  useEffect(() => {
    speedRef.current = speed
    stepForRef.current = stepFor
  }, [speed, stepFor])

  const stop = useCallback(() => {
    if (timer.current !== null) {
      window.clearInterval(timer.current)
      timer.current = null
    }
    generation.current += 1
    epoch.current = null
    setJogging(false)
    if (!held.current) return
    held.current = false
    api.robot.jogStop().catch(() => undefined)
  }, [setJogging])

  const start = useCallback(
    (axis: JogAxis, direction: 1 | -1) => {
      stop()
      // Solo vista: el brazo no se mueve desde este dispositivo.
      if (selectIsBlocked(useAppStore.getState())) return
      held.current = true
      setJogging(true)
      setError(null)
      setNotice(null)
      const gen = generation.current
      // Solo la primera petición de la pulsación lleva `start`; las renovaciones van con el epoch.
      let firstRequest = true
      // El paso se fija al pulsar: cambiarlo a media pulsación no reenvía la orden.
      const step = stepForRef.current(axis)
      const renew = () => {
        if (inFlight.current || !held.current) return
        inFlight.current = true
        const startNow = firstRequest
        firstRequest = false
        api.robot
          .jog(axis, direction, speedRef.current, { start: startNow, epoch: epoch.current ?? undefined, step })
          .then((response) => {
            // Soltado mientras la renovación volaba: el brazo pudo arrancar, así que se para de nuevo.
            if (!held.current) {
              api.robot.jogStop().catch(() => undefined)
              return
            }
            if (gen !== generation.current) return
            if (response?.epoch !== undefined) epoch.current = response.epoch
          })
          .catch((e: unknown) => {
            if (gen !== generation.current) return
            // Un jog que el servidor cortó (Stop de otro dispositivo u otro corte) o dejó caducar: no es una alarma.
            // Si lo cortó este dispositivo, `gen` ya cambió y no se llega aquí.
            if (e instanceof ApiError && (e.code === 'jog_cancelled' || e.code === 'jog_expired')) {
              setNotice(e.code === 'jog_expired' ? JOG_EXPIRED_NOTICE : JOG_CUT_NOTICE)
              stop()
              return
            }
            setError(errorMessage(e))
            stop()
          })
          .finally(() => {
            inFlight.current = false
          })
      }
      renew()
      timer.current = window.setInterval(renew, RENEW_MS)
    },
    [stop, setJogging],
  )

  // Stop de la celda corta el jog local al primer toque, aunque la respuesta del servidor tarde.
  useEffect(() => {
    if (stopSignal > 0) stop()
  }, [stopSignal, stop])

  // Otro dispositivo toma el control mientras se pulsa: el jog local se corta.
  useEffect(() => {
    if (viewOnly) stop()
  }, [viewOnly, stop])

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop()
    }
    window.addEventListener('blur', stop)
    window.addEventListener('pagehide', stop)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('blur', stop)
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
    }
  }, [stop])

  return { start, stop, error, notice }
}
