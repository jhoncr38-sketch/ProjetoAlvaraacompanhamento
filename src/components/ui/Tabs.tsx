import { useId, useRef, type KeyboardEvent } from 'react'
import { cn } from '@/lib/cn'

export interface TabItem<T extends string> {
  id: T
  label: string
  /** Contador ao lado do nome (ex.: itens para revisar); 0 ou ausente não aparece. */
  badge?: number
}

/** Abas acessíveis (setas ←/→ navegam). O conteúdo é renderizado por quem usa. */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  className,
  label,
  variant = 'soft',
}: {
  items: readonly TabItem<T>[]
  value: T
  onChange: (id: T) => void
  className?: string
  label: string
  /** `soft`: aba ativa com fundo azul claro. `underline`: só o sublinhado azul. */
  variant?: 'soft' | 'underline'
}) {
  const baseId = useId()
  const refs = useRef<(HTMLButtonElement | null)[]>([])

  function onKeyDown(e: KeyboardEvent, index: number) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const next = (index + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length
    refs.current[next]?.focus()
    onChange(items[next]!.id)
  }

  return (
    <div role="tablist" aria-label={label} className={cn('scrollbar-none flex overflow-x-auto border-b border-line', className)}>
      {items.map((item, i) => {
        const active = item.id === value
        return (
          <button
            key={item.id}
            ref={(el) => {
              refs.current[i] = el
            }}
            id={`${baseId}-${item.id}`}
            role="tab"
            type="button"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              '-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 text-[13px] whitespace-nowrap transition-colors',
              variant === 'underline' ? 'h-[38px] px-3' : 'h-[32px] px-4',
              active
                ? cn('border-primary font-semibold text-primary', variant === 'soft' && 'rounded-t-lg bg-primary-soft')
                : 'border-transparent text-ink-soft hover:text-ink',
            )}
          >
            {item.label}
            {!!item.badge && (
              <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-warn-soft px-1.5 text-[11px] leading-none font-bold text-warn-ink">
                {item.badge}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
