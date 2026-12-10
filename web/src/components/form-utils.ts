// Clases y atributos de los campos de formulario, compartidos por las pantallas.

// Select nativo: en móvil abre el selector del sistema, sin depender de un popup.
export const selectClass =
  'h-11 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-base outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive disabled:opacity-50 dark:bg-input/30 md:text-sm'

// Atributos de accesibilidad de un campo; el mensaje se enlaza por id.
export function fieldA11y(id: string, error?: string, hint?: string) {
  return {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error || hint ? `${id}-msg` : undefined,
  }
}
