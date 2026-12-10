import { cn } from '@/lib/utils'

// Dibujos de la pantalla Salida del láser. Son decorativos: los controles accesibles van aparte.

// Muñeca del brazo con el anillo de luz y el conector redondo resaltado.
export function WristArt({ active, className }: { active: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 120 100" className={className} aria-hidden="true">
      <rect x="34" y="4" width="52" height="50" rx="6" className="fill-muted stroke-muted-foreground/40" strokeWidth="2" />
      <rect x="30" y="54" width="60" height="9" rx="2" className="fill-muted-foreground/40" />
      <rect x="30" y="63" width="60" height="4" className="fill-emerald-500" />
      <rect x="33" y="67" width="54" height="20" rx="2" className="fill-muted-foreground/25" />
      <rect x="38" y="87" width="44" height="10" rx="2" className="fill-muted-foreground/45" />
      <circle cx="60" cy="77" r="9" className={active ? 'fill-primary' : 'fill-muted-foreground/60'} />
      <circle cx="60" cy="77" r="4" className="fill-zinc-900" />
    </svg>
  )
}

// Gabinete de control con la regleta de salidas abajo.
export function CabinetArt({ active, className }: { active: boolean; className?: string }) {
  const cells = Array.from({ length: 16 }, (_, i) => i)
  return (
    <svg viewBox="0 0 120 100" className={className} aria-hidden="true">
      <rect x="18" y="6" width="84" height="88" rx="6" className="fill-muted stroke-muted-foreground/60" strokeWidth="2" />
      <rect x="30" y="16" width="34" height="20" rx="3" className="fill-zinc-900" />
      <circle cx="84" cy="26" r="7" className="fill-red-600" />
      <rect x="26" y="62" width="68" height="22" rx="3" className={active ? 'fill-primary' : 'fill-muted-foreground/40'} />
      {cells.map((i) => (
        <rect key={i} x={30 + (i % 8) * 8} y={i < 8 ? 66 : 75} width="6" height="6" rx="1" className="fill-white" />
      ))}
    </svg>
  )
}

// Posición de cada pin en la cara del M12 de 8 pines, vista de frente con la muesca arriba a la izquierda.
const M12_PINS: Record<number, [number, number]> = {
  1: [54, 100], 2: [100, 58], 3: [156, 58], 4: [186, 112], 5: [174, 168], 6: [112, 186], 7: [52, 152], 8: [120, 120],
}

interface M12FaceProps {
  selected: number | null // salida 0 o 1 (pin 6 o 7)
  live: (boolean | null)[] // telemetría de DO0 y DO1
  onPick: (port: number) => void
  disabled?: boolean
  className?: string
}

// Cara del conector de la muñeca. Solo los pines 6 y 7 (salidas) se pueden tocar.
export function M12Face({ selected, live, onPick, disabled, className }: M12FaceProps) {
  return (
    <svg viewBox="0 0 240 240" className={className} aria-hidden="true">
      <circle cx="120" cy="120" r="100" className="fill-zinc-900 stroke-zinc-500" strokeWidth="2" />
      <circle cx="120" cy="120" r="92" className="fill-zinc-700" />
      <circle cx="62" cy="43" r="15" className="fill-white" />
      {[1, 2, 3, 4, 5, 8].map((pin) => {
        const [x, y] = M12_PINS[pin]
        return (
          <g key={pin}>
            <circle cx={x} cy={y} r="15" className="fill-zinc-600" />
            <text x={x} y={y + 5} textAnchor="middle" className="fill-zinc-400 text-[15px] font-bold">{pin}</text>
          </g>
        )
      })}
      {[0, 1].map((port) => {
        const [x, y] = M12_PINS[port === 0 ? 6 : 7]
        const isSel = selected === port
        const on = live[port] === true
        return (
          <g
            key={port}
            className={cn(!disabled && 'cursor-pointer')}
            onClick={() => !disabled && onPick(port)}
          >
            {on && <circle cx={x} cy={y} r="30" className="fill-emerald-400/40" />}
            {isSel && <circle cx={x} cy={y} r="26" className="fill-none stroke-primary/50" strokeWidth="4" />}
            <circle
              cx={x}
              cy={y}
              r="20"
              className={isSel ? 'fill-primary' : 'fill-white stroke-primary'}
              strokeWidth={isSel ? 0 : 3}
            />
            <text
              x={x}
              y={y + 6}
              textAnchor="middle"
              className={cn('text-[17px] font-bold', isSel ? 'fill-primary-foreground' : 'fill-amber-700')}
            >
              {port === 0 ? 6 : 7}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
