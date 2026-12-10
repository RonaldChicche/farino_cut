import type { CellState } from '@/store'
import type { ProgressEvent, RobotState } from '@/types'

// «Detenido» solo con evidencia de ESTA parada: el estado terminal del trabajo que se paró dice la salida apagada,
// la celda no quedó bloqueada y la telemetría no la contradice. Sin trabajo conocido, nunca hay evidencia.
export function stopVerdict(
  jobId: string | null,
  progress: ProgressEvent | null,
  cell: CellState,
  robot: RobotState | null,
): 'stopped' | 'unconfirmed' {
  if (jobId === null) return 'unconfirmed'
  const proven =
    progress !== null &&
    progress.job_id === jobId &&
    progress.output_off === true &&
    !cell.locked &&
    robot?.output_unconfirmed !== true &&
    robot?.laser_on !== true
  return proven ? 'stopped' : 'unconfirmed'
}
