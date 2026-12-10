// Número con su palabra en singular o plural: «1 contorno», «2 contornos».
export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

// Los avisos del servidor citan contornos por id («contorno c5»); se muestran con su número.
export function humanWarning(text: string): string {
  return text.replace(/\bcontorno( abierto)? c(\d+)\b/g, (_, open: string | undefined, n: string) => `Contorno${open ?? ''} ${n}`)
}
