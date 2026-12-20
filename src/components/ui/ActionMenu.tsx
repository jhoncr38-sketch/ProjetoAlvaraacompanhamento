import { Ellipsis } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/cn'

export interface ActionMenuItem {
  label: string
  icon?: ReactNode
  onSelect: () => void
  disabled?: boolean
}

const MENU_GAP = 4
const ESTIMATED_ITEM_HEIGHT = 34

/**
 * Botão "⋯" com menu de ações da linha. O menu abre por cima da página (fora da tabela),
 * para não ser cortado pela rolagem da tabela; fecha com clique fora, Esc, rolagem ou ao escolher.
 */
export function ActionMenu({ label, items, className }: { label: string; items: readonly ActionMenuItem[]; className?: string }) {
  const [open, setOpen] = useState(false)
  const [style, setStyle] = useState<CSSProperties>({})
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const rect = triggerRef.current.getBoundingClientRect()
    const height = items.length * ESTIMATED_ITEM_HEIGHT + 12
    const right = Math.max(8, window.innerWidth - rect.right)
    const fitsBelow = rect.bottom + MENU_GAP + height <= window.innerHeight
    setStyle(fitsBelow ? { top: rect.bottom + MENU_GAP, right } : { bottom: window.innerHeight - rect.top + MENU_GAP, right })
  }, [open, items.length])

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus()
    const close = () => setOpen(false)
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) close()
    }
    const onScroll = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) close()
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  function onMenuKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
      return
    }
    if (e.key === 'Tab') {
      setOpen(false)
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const buttons = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [])]
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.focus()
  }

  if (items.length === 0) return null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        title="Mais ações"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn('rounded-lg p-1 text-ink-soft hover:bg-[#eef3f9] hover:text-ink', open && 'bg-[#eef3f9] text-ink', className)}
      >
        <Ellipsis className="size-4" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={label}
            onKeyDown={onMenuKey}
            style={style}
            className="fixed z-50 min-w-[210px] rounded-xl border border-line bg-white p-1.5 shadow-pop"
          >
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false)
                  item.onSelect()
                }}
                className="flex h-[32px] w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13px] text-ink hover:bg-hover focus:bg-hover focus:outline-none disabled:text-muted disabled:hover:bg-transparent"
              >
                {item.icon && <span className="text-ink-soft [&>svg]:size-4">{item.icon}</span>}
                {item.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}
