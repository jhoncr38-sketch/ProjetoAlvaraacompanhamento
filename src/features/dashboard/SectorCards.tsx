import { ArrowRight } from 'lucide-react'
import type { CSSProperties, KeyboardEvent } from 'react'
import { Card } from '@/components/ui/Card'
import { SolidStatusIcon } from '@/components/ui/StatusIcon'
import { SECTOR_ICONS, sectorTheme } from '@/config/sector-theme'
import type { SectorSummary } from '@/domain/monitoring'
import type { Sector } from '@/domain/types'
import { cn } from '@/lib/cn'

export function SectorBanner({ sector }: { sector: Sector }) {
  const theme = sectorTheme(sector.color)
  const Icon = SECTOR_ICONS[sector.icon]
  return (
    <div className={cn('relative h-[74px] shrink-0 overflow-hidden', theme.banner)}>
      {sector.coverImageUrl && (
        <img
          src={sector.coverImageUrl}
          alt=""
          aria-hidden
          loading="lazy"
          className="absolute inset-y-0 right-0 h-full w-[70%] object-cover [mask-image:linear-gradient(to_right,transparent,black_45%)]"
        />
      )}
      <span
        className={cn('absolute top-[13px] left-[14px] grid size-12 place-items-center rounded-[14px] shadow-[0_2px_6px_rgb(0_0_0/0.18)]', theme.circle)}
        aria-hidden
      >
        <Icon className="size-[26px] text-white" strokeWidth={2.2} />
      </span>
    </div>
  )
}

function Stat({ tone, glyph, value, one, many, className, title }: {
  tone: 'danger' | 'warn' | 'ok'
  glyph: 'alert' | 'check'
  value: number
  one: string
  many: string
  className: string
  title?: string
}) {
  return (
    <li className={cn('flex items-center gap-2.5 text-[14.5px] leading-6 whitespace-nowrap', className)} title={title}>
      <SolidStatusIcon tone={tone} glyph={glyph} size={17} />
      <span>
        {value} {value === 1 ? one : many}
      </span>
    </li>
  )
}

/**
 * Grade dos setores: todos numa linha a partir de 1280px (até 6), 3 por linha no meio,
 * 2 no celular. Evita o card sozinho numa segunda linha que o `auto-fit` deixava em 1366px.
 */
export const SECTOR_GRID =
  'grid grid-cols-1 gap-[14px] min-[480px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-[repeat(var(--sector-cols),minmax(0,1fr))]'

/** Até 6 setores numa linha; acima disso, duas linhas equilibradas (9 setores → 5 + 4). */
export function sectorGridStyle(count: number): CSSProperties {
  const n = Math.max(count, 1)
  return { '--sector-cols': n <= 6 ? n : Math.ceil(n / 2) } as CSSProperties
}

/** O card inteiro seleciona o setor (clique, Enter ou Espaço). */
export function SectorCards({
  summaries,
  selectedSlug,
  onSelect,
}: {
  summaries: SectorSummary[]
  selectedSlug: string | null
  onSelect: (sector: Sector) => void
}) {
  const onKeyDown = (e: KeyboardEvent, sector: Sector) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    onSelect(sector)
  }

  return (
    <section aria-label="Setores" className={SECTOR_GRID} style={sectorGridStyle(summaries.length)}>
      {summaries.map(({ sector, total, pendencia, atencao, regular }) => {
        const theme = sectorTheme(sector.color)
        const selected = sector.slug === selectedSlug
        return (
          <Card
            key={sector.id}
            role="button"
            tabIndex={0}
            aria-pressed={selected}
            onClick={() => onSelect(sector)}
            onKeyDown={(e) => onKeyDown(e, sector)}
            className={cn(
              'relative z-0 flex min-h-[256px] min-w-0 flex-col overflow-hidden transition-[transform,box-shadow] duration-[180ms] ease-out',
              'hover:z-[1] hover:scale-[1.02] hover:shadow-[0_8px_20px_rgb(15_45_82/0.12)] motion-reduce:transition-none motion-reduce:hover:scale-100',
              selected && cn('shadow-[0_6px_16px_rgb(15_45_82/0.08)] ring-2', theme.ring),
            )}
          >
            <SectorBanner sector={sector} />
            <div className="flex flex-1 flex-col px-4 pt-[7px] pb-2.5">
              <h2 className="truncate text-[17px] leading-6 font-bold tracking-[-0.01em] text-ink" title={sector.name}>
                {sector.name}
              </h2>
              <p className="text-[14px] leading-6 text-ink-muted">
                {total} {total === 1 ? 'empresa' : 'empresas'}
              </p>
              <ul className="mt-[5px] mb-[9px] flex flex-col">
                <Stat tone="danger" glyph="alert" value={pendencia} one="vencida" many="vencidas" className="text-danger-ink" title="Empresas com licença vencida ou pendente" />
                <Stat tone="warn" glyph="alert" value={atencao} one="em atenção" many="em atenção" className="text-warn-ink" />
                <Stat tone="ok" glyph="check" value={regular} one="regular" many="regulares" className="text-ok-ink" />
              </ul>
              {/* Só visual: o card inteiro já é o botão. */}
              <span
                className={cn(
                  'mt-auto -mx-1.5 flex h-8 items-center justify-center gap-3 rounded-lg text-[13px] font-semibold whitespace-nowrap text-white shadow-[0_2px_6px_rgb(0_0_0/0.12)] transition-colors',
                  theme.button,
                )}
              >
                Ver empresas <ArrowRight className="size-4" aria-hidden />
              </span>
            </div>
          </Card>
        )
      })}
    </section>
  )
}
