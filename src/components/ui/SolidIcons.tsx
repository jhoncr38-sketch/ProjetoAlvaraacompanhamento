import { cn } from '@/lib/cn'

/**
 * Ícones sólidos com recortes (janelas), como na referência. O Lucide só oferece versões
 * de contorno destes desenhos; aqui o recorte usa `fill-rule="evenodd"` e herda `currentColor`.
 */
interface IconProps {
  className?: string
  strokeWidth?: number
}

export function SolidBuildingIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={cn('size-6', className)} aria-hidden>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M6 2h12a2 2 0 0 1 2 2v18H4V4a2 2 0 0 1 2-2Zm1.5 3.5v2h2v-2h-2Zm3.5 0v2h2v-2h-2Zm3.5 0v2h2v-2h-2Zm-7 4v2h2v-2h-2Zm3.5 0v2h2v-2h-2Zm3.5 0v2h2v-2h-2Zm-7 4v2h2v-2h-2Zm3.5 0v2h2v-2h-2Zm3.5 0v2h2v-2h-2ZM10 18.5V22h4v-3.5h-4Z"
      />
    </svg>
  )
}

export function SolidFactoryIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={cn('size-6', className)} aria-hidden>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M3 21V4.5A1.5 1.5 0 0 1 4.5 3h3A1.5 1.5 0 0 1 9 4.5v6l5.5-3.5v3.5L20 7v14H3Zm4-6v2.5h2.5V15H7Zm4 0v2.5h2.5V15H11Zm4 0v2.5h2.5V15H15Z"
      />
    </svg>
  )
}

/** Pata clássica (4 dedos + almofada) do setor Pet Shop. */
export function SolidPawIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={cn('size-6', className)} aria-hidden>
      <ellipse cx="5.5" cy="10" rx="2.1" ry="2.6" />
      <ellipse cx="9.6" cy="5.6" rx="2.1" ry="2.7" />
      <ellipse cx="14.4" cy="5.6" rx="2.1" ry="2.7" />
      <ellipse cx="18.5" cy="10" rx="2.1" ry="2.6" />
      <ellipse cx="12" cy="16.4" rx="5.4" ry="4.6" />
    </svg>
  )
}

/** "!" dos ícones de Atenção/Vencida, com o mesmo traço do check do Regular. */
export function ExclamationGlyph({ size, className }: { size: number; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={3.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d="M12 5v9" />
      <path d="M12 19h.01" />
    </svg>
  )
}
