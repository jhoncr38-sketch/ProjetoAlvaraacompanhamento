import { CalendarDays, Clock } from 'lucide-react'
import type { ReactNode } from 'react'
import { SolidBuildingIcon } from '@/components/ui/SolidIcons'
import { SolidStatusIcon } from '@/components/ui/StatusIcon'
import type { DashboardKpi, DashboardMetrics } from '@/domain/monitoring'
import { cn } from '@/lib/cn'

export interface Kpi {
  key: DashboardKpi
  label: string
  hint: string
  number: string
  tile: string
  icon: ReactNode
}

export const KPIS: Kpi[] = [
  {
    key: 'monitoredCompanies',
    label: 'Empresas monitoradas',
    hint: 'Empresas ativas ou em implantação',
    number: 'text-[#0c366c]',
    tile: 'bg-[#e4eaf6]',
    icon: <SolidBuildingIcon className="size-[30px] text-[#123d73]" />,
  },
  {
    key: 'expiredLicenses',
    label: 'Licenças vencidas',
    hint: 'Licenças aplicáveis com validade expirada',
    number: 'text-[#f00c18]',
    tile: 'bg-[#fdeceb]',
    icon: <SolidStatusIcon tone="danger" glyph="alert" size={30} />,
  },
  {
    key: 'expiringWithin30',
    label: 'Vencem em até 30 dias',
    hint: 'Licenças válidas que vencem nos próximos 30 dias',
    number: 'text-[#f66c06]',
    tile: 'bg-[#fff1dc]',
    icon: <Clock className="size-[31px] text-[#f5890f]" strokeWidth={2.3} />,
  },
  {
    key: 'expiringWithin60',
    label: 'Vencem em até 60 dias',
    hint: 'Licenças válidas que vencem nos próximos 60 dias (inclui as de 30 dias)',
    number: 'text-[#f6a200]',
    tile: 'bg-[#fef6dc]',
    icon: <CalendarDays className="size-[30px] text-[#f2a40e]" strokeWidth={2.2} />,
  },
  {
    key: 'fullyRegularCompanies',
    label: 'Totalmente regulares',
    hint: 'Empresas com todas as licenças aplicáveis regulares',
    number: 'text-[#06964e]',
    tile: 'bg-[#dcf5ea]',
    icon: <SolidStatusIcon tone="ok" glyph="check" size={30} />,
  },
]

/**
 * Cinco indicadores numa linha só (a partir de 640px). Tamanhos acompanham a largura
 * de cada card (container queries), então o rótulo nunca quebra o layout.
 * Clicar num card abre a lista do que foi contado.
 */
export function KpiCards({ metrics, onSelect }: { metrics: DashboardMetrics | undefined; onSelect: (kpi: DashboardKpi) => void }) {
  return (
    <section aria-label="Indicadores" className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
      {KPIS.map((kpi) => (
        <button
          type="button"
          key={kpi.key}
          disabled={!metrics}
          onClick={() => onSelect(kpi.key)}
          className={cn(
            'flex h-[74px] min-w-0 cursor-pointer items-center rounded-xl border border-card-line bg-white px-3 text-left shadow-card [container-type:inline-size] last:col-span-2 sm:last:col-span-1',
            'transition-[transform,box-shadow,border-color] duration-[180ms] ease-out hover:scale-[1.02] hover:border-primary-line hover:shadow-[0_8px_20px_rgb(15_45_82/0.12)]',
            'disabled:cursor-default disabled:hover:scale-100 disabled:hover:shadow-card motion-reduce:transition-none motion-reduce:hover:scale-100',
          )}
          title={`${kpi.label}: ${kpi.hint}. Clique para ver a lista.`}
        >
          <span
            className={cn(
              'mr-[clamp(8px,6cqi,14px)] grid size-[clamp(38px,22cqi,50px)] shrink-0 place-items-center overflow-hidden rounded-xl',
              kpi.tile,
            )}
            aria-hidden
          >
            {kpi.icon}
          </span>
          <span className="block min-w-0">
            <span className={cn('block tabular text-[clamp(20px,11cqi,26px)] leading-none font-extrabold tracking-[-0.02em]', kpi.number)}>
              {metrics ? metrics[kpi.key] : <span className="inline-block h-6 w-8 animate-pulse rounded bg-[#e6edf6]" />}
            </span>
            <span className="mt-1.5 block truncate text-[clamp(11px,5.6cqi,13.5px)] leading-[1.2] text-ink-soft">{kpi.label}</span>
          </span>
        </button>
      ))}
    </section>
  )
}
