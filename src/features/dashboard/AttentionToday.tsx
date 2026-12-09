import { PartyPopper } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/States'
import type { AttentionItem, AttentionTone } from '@/domain/monitoring'
import { cn } from '@/lib/cn'

const DOT: Record<AttentionTone, string> = {
  danger: 'bg-danger',
  orange: 'bg-[#f5710f]',
  yellow: 'bg-[#f6c000]',
}

/** Uma linha com os itens mais críticos; "Ver todas" expande a lista. */
const INITIAL = 4

const LINK = 'shrink-0 text-[12.5px] font-medium whitespace-nowrap text-link hover:underline'

export function AttentionToday({ items }: { items: AttentionItem[] }) {
  const [expanded, setExpanded] = useState(false)
  const visible = expanded ? items : items.slice(0, INITIAL)

  return (
    <Card className="px-[14px] py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="section-title">Atenção hoje</h2>
        <p className="hidden min-w-0 flex-1 truncate text-[12.5px] text-muted sm:block">
          Situações prioritárias, das mais críticas para as menos críticas.
        </p>
        <span className="ml-auto flex gap-3 sm:ml-0">
          {items.length > INITIAL && (
            <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded} className={LINK}>
              {expanded ? 'Mostrar menos' : `Ver todas (${items.length})`}
            </button>
          )}
          <Link to="/alertas" className={LINK}>
            Central de Alertas
          </Link>
        </span>
      </div>
      {items.length === 0 ? (
        <EmptyState icon={PartyPopper} title="Nenhuma pendência hoje" description="Todas as licenças monitoradas estão regulares." />
      ) : (
        <ul className="mt-2.5 grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 md:grid-cols-4">
          {visible.map((item) => (
            <li key={item.key} className="min-w-0">
              <Link
                to={`/empresas/${item.companyId}?licenca=${item.companyLicenseId}`}
                className="flex h-full items-start gap-2 rounded-lg border border-line px-2.5 py-[7px] transition-colors hover:border-primary-line hover:bg-hover"
              >
                <span className={cn('mt-1 size-[9px] shrink-0 rounded-full', DOT[item.tone])} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-ink">{item.companyName}</span>
                  <span className="line-clamp-2 text-[12px] leading-[1.3] text-ink-soft">{item.message}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
