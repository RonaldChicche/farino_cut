import { segmentSvgPath, threePointArcSvgPath } from '@/components/canvas-geometry'
import type { JobState, Point, ProgressEvent, Step } from '@/types'

// Solo con el brazo en movimiento un tramo sin confirmar está «en curso»; en pausa queda pendiente.
const MOVING_JOB_STATES: ReadonlySet<JobState> = new Set<JobState>(['dry_run', 'cutting', 'resuming'])

export interface RunPiece {
  i: number
  travel: boolean
  d: string
}

export type PieceState = 'done' | 'active' | 'pending'

// Un tramo por paso de movimiento en el plano. El punto previo es el último xy alcanzado.
// Plunge, lift, wait y las salidas no mueven en el plano; el traductor no emite círculos.
export function runPieces(steps: Step[]): RunPiece[] {
  const pieces: RunPiece[] = []
  let prev: Point | null = null
  for (const step of steps) {
    if (step.op === 'travel') {
      if (prev) pieces.push({ i: step.i, travel: true, d: segmentSvgPath(prev, step.to) })
      prev = step.to
    } else if (step.op === 'line') {
      if (prev) pieces.push({ i: step.i, travel: false, d: segmentSvgPath(prev, step.to) })
      prev = step.to
    } else if (step.op === 'arc') {
      if (prev) pieces.push({ i: step.i, travel: false, d: threePointArcSvgPath(prev, step.via, step.to) })
      prev = step.to
    }
  }
  return pieces
}

// Hecho: solo lo que el robot confirmó (`done_index`); con el trabajo terminado, todo.
// Enviado sin confirmar: en curso mientras el trabajo se mueve; si está parado, pendiente (nunca hecho).
export function pieceState(i: number, progress: ProgressEvent | null): PieceState {
  if (!progress) return 'pending'
  if (progress.state === 'done') return 'done'
  // Sin `done_index` del servidor, el límite conservador son dos pasos antes del actual.
  const confirmed = progress.done_index ?? Math.max(0, progress.step_index - 2)
  if (i < confirmed) return 'done'
  if (i <= progress.step_index && MOVING_JOB_STATES.has(progress.state)) return 'active'
  return 'pending'
}
