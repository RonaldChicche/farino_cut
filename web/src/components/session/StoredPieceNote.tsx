import { STORED_PIECE_NOTE } from '@/lib/session-rules'
import { useIsViewOnly } from '@/store'

// En solo vista, Documento y Colocar muestran la pieza guardada en este dispositivo, no la del puesto de control.
export function StoredPieceNote() {
  if (!useIsViewOnly()) return null
  return (
    <p role="note" className="rounded-lg border border-border bg-muted px-3 py-2 text-sm">
      {STORED_PIECE_NOTE}
    </p>
  )
}
