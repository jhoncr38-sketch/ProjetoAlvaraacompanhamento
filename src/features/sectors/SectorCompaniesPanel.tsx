import { ArrowDown, Plus, SearchX } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useNavigate } from 'react-router'
import { useSession } from '@/app/session'
import { HealthBadge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card, IconTile } from '@/components/ui/Card'
import { SearchInput } from '@/components/ui/Form'
import { Pagination } from '@/components/ui/Pagination'
import { EmptyState } from '@/components/ui/States'
import { LicenseCellIcon, SolidStatusIcon } from '@/components/ui/StatusIcon'
import { Table, TableFrame, TD, TH, THead, TR } from '@/components/ui/Table'
import { SECTOR_ICONS, sectorTheme } from '@/config/sector-theme'
import type { CatalogSnapshot } from '@/data/types'
import { formatCnpj, normalizeCnpj } from '@/domain/cnpj'
import { formatExpirationSpan } from '@/domain/dates'
import { formatDate } from '@/domain/format'
import { EXPIRATION_LEVEL_LABEL, LICENSE_STATUS_LABEL } from '@/domain/labels'
import {
  countHealth,
  rankCompanies,
  type CompanyOverview,
  type CompanySort,
  type EvaluatedLicense,
  type NextExpiration,
} from '@/domain/monitoring'
import type { CompanyHealth, LicenseType, Sector } from '@/domain/types'
import { cn } from '@/lib/cn'

const PAGE_SIZE = 10
/** Abaixo desta largura a coluna CNPJ some e o CNPJ vai para baixo do nome. */
const NARROW_TABLE_PX = 820
/** Rótulos longos quebram em duas linhas (hífen opcional) para caber na coluna. */
const HEADER_BREAKS: Record<string, string> = { Acessibilidade: 'Acessi­bilidade' }
type Filter = 'todos' | CompanyHealth

function normalize(s: string) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

export function sectorTableColumns(catalog: CatalogSnapshot, sectorId: string): LicenseType[] {
  const types = new Map(catalog.licenseTypes.map((t) => [t.id, t]))
  return catalog.sectorLicenseRules
    .filter((r) => r.sectorId === sectorId && r.showInTable)
    .map((r) => types.get(r.licenseTypeId))
    .filter((t): t is LicenseType => !!t && t.active)
    .sort((a, b) => a.sortOrder - b.sortOrder)
}

function cellLabel(type: LicenseType, e: EvaluatedLicense | undefined) {
  if (!e) return `${type.name}: não monitorada`
  const { status, level, daysRemaining } = e.evaluation
  const expiresAt = e.license.expiresAt
  let detail = LICENSE_STATUS_LABEL[status]
  if (status === 'atencao' && daysRemaining !== null && expiresAt) detail = `${EXPIRATION_LEVEL_LABEL[level]} — vence em ${formatExpirationSpan(expiresAt, daysRemaining)}`
  if (status === 'vencida' && daysRemaining !== null && daysRemaining < 0 && expiresAt) detail = `Vencida há ${formatExpirationSpan(expiresAt, daysRemaining)}`
  return `${type.name}: ${detail}`
}

function dueTitle(next: NextExpiration) {
  const d = next.daysRemaining
  const span = formatExpirationSpan(next.date, d)
  const when = d < 0 ? `Vencida há ${span}` : d === 0 ? 'Vence hoje' : `Vence em ${span}`
  return `${when} — ${next.licenseName}`
}

/** Selo ao lado da data quando já venceu ou faltam poucos dias: "há 3 meses e 5 dias". */
function DuePill({ next }: { next: NextExpiration }) {
  const days = next.daysRemaining
  const overdue = days < 0
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center rounded-[9px] px-1.5 py-px text-[11px] leading-4 font-semibold whitespace-normal',
        overdue ? 'bg-danger-soft text-danger-ink' : 'bg-warn-soft text-[#b86500]',
      )}
    >
      {days === 0 ? 'hoje' : `${overdue ? 'há' : 'em'} ${formatExpirationSpan(next.date, days)}`}
    </span>
  )
}

/** Data do próximo vencimento; o selo fica ao lado ou, se não couber, logo abaixo. */
function NextDue({ next, pillWithin }: { next: NextExpiration | null; pillWithin: number }) {
  if (!next) return <span className="text-muted">—</span>
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5" title={dueTitle(next)}>
      {formatDate(next.date)}
      {next.daysRemaining <= pillWithin && <DuePill next={next} />}
    </span>
  )
}

/** Mede a largura do elemento e avisa quando fica abaixo de `breakpoint`. */
function useIsNarrow(ref: RefObject<HTMLElement | null>, breakpoint: number) {
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setNarrow(el.getBoundingClientRect().width < breakpoint)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width < breakpoint)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, breakpoint])
  return narrow
}

function FilterChip({ active, onClick, children, icon, title }: { active: boolean; onClick: () => void; children: ReactNode; icon?: ReactNode; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={title}
      className={cn(
        'inline-flex h-[30px] shrink-0 items-center gap-2 rounded-full border px-3.5 text-[12.5px] whitespace-nowrap transition-colors',
        active
          ? 'border-primary bg-primary font-semibold text-white shadow-[0_2px_6px_rgb(31_95_209/0.3)]'
          : 'border-[#dde4ee] bg-white text-ink shadow-[0_1px_2px_rgb(15_45_82/0.06)] hover:bg-hover',
      )}
    >
      {icon}
      {children}
    </button>
  )
}

function SortHeader({ active, onClick, title, children }: { active: boolean; onClick: () => void; title: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} title={title} className="inline-flex items-center gap-1 font-bold whitespace-nowrap text-ink">
      {children}
      <ArrowDown className={cn('size-3', active ? 'text-primary' : 'text-neutral')} strokeWidth={2.6} aria-hidden />
    </button>
  )
}

export function SectorCompaniesPanel({
  sector,
  overviews,
  catalog,
  selectedCompanyId,
  onSelectCompany,
  className,
}: {
  sector: Sector
  overviews: CompanyOverview[]
  catalog: CatalogSnapshot
  selectedCompanyId: string | null
  onSelectCompany: (companyId: string) => void
  className?: string
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('todos')
  const [sort, setSort] = useState<CompanySort>('gravidade')
  const [page, setPage] = useState(1)
  const bodyRef = useRef<HTMLDivElement>(null)
  const narrow = useIsNarrow(bodyRef, NARROW_TABLE_PX)
  const navigate = useNavigate()
  const { can } = useSession()
  const theme = sectorTheme(sector.color)
  const Icon = SECTOR_ICONS[sector.icon]
  const columns = useMemo(() => sectorTableColumns(catalog, sector.id), [catalog, sector.id])
  const pillWithin = catalog.settings.expirationThresholds.attentionDays

  const rows = useMemo(() => overviews.filter((o) => o.monitored && o.company.sectorId === sector.id), [overviews, sector.id])
  const counts = countHealth(rows)
  const ranked = useMemo(() => rankCompanies(rows, sort), [rows, sort])

  const filtered = useMemo(() => {
    const q = normalize(query.trim())
    const qCnpj = normalizeCnpj(query)
    return ranked.filter(({ overview: o }) => {
      if (filter !== 'todos' && o.health !== filter) return false
      if (!q) return true
      return (
        normalize(`${o.company.legalName} ${o.company.tradeName}`).includes(q) ||
        (qCnpj.length >= 2 && o.company.cnpj.includes(qCnpj))
      )
    })
  }, [ranked, filter, query])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const pageRows = useMemo(
    () =>
      filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map((r) => ({
        ...r,
        byType: new Map(r.overview.licenses.map((e) => [e.type.id, e])),
      })),
    [filtered, currentPage],
  )
  // Licença que nenhuma empresa da página tem (ex.: Ambiental) não ocupa coluna.
  const visibleColumns = columns.filter((t) =>
    pageRows.some((r) => {
      const e = r.byType.get(t.id)
      return !!e && e.license.applicability !== 'nao_aplicavel'
    }),
  )

  const changeFilter = (f: Filter) => {
    setFilter(f)
    setPage(1)
  }
  const changeSort = (s: CompanySort) => {
    setSort(s)
    setPage(1)
  }

  return (
    <Card className={cn('flex flex-col p-[14px]', className)}>
      <div className="flex flex-wrap items-start gap-3">
        <IconTile className={cn('size-[46px]', theme.soft)}>
          <Icon className={cn('size-[26px]', theme.text, sector.icon !== 'scale' && 'fill-current')} strokeWidth={sector.icon === 'scale' ? 2.2 : 1.6} />
        </IconTile>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[18px] leading-[1.25] font-bold tracking-[-0.01em] text-ink">{sector.name}</h2>
          <p className="text-[14px] text-ink-soft">
            {rows.length} {rows.length === 1 ? 'empresa cadastrada' : 'empresas cadastradas'}
          </p>
        </div>
        <div className="flex w-full items-center gap-2.5 sm:w-auto">
          <SearchInput
            value={query}
            onChange={(v) => {
              setQuery(v)
              setPage(1)
            }}
            placeholder="Pesquisar empresa ou CNPJ..."
            label={`Pesquisar empresa ou CNPJ em ${sector.name}`}
            className="min-w-0 flex-1 sm:w-[222px] sm:flex-none"
          />
          {can('company:write') && (
            <Button icon={<Plus className="size-4" strokeWidth={2.6} />} onClick={() => navigate(`/empresas/nova?setor=${sector.slug}`)}>
              Nova Empresa
            </Button>
          )}
        </div>
      </div>

      <div className="scrollbar-none mt-3 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Filtrar por situação">
        <FilterChip active={filter === 'todos'} onClick={() => changeFilter('todos')}>
          Todos ({counts.total})
        </FilterChip>
        <FilterChip active={filter === 'regular'} onClick={() => changeFilter('regular')} icon={<SolidStatusIcon tone="ok" glyph="check" size={14} />}>
          Regulares ({counts.regular})
        </FilterChip>
        <FilterChip active={filter === 'atencao'} onClick={() => changeFilter('atencao')} icon={<SolidStatusIcon tone="warn" glyph="alert" size={14} />}>
          Atenção ({counts.atencao})
        </FilterChip>
        <FilterChip
          active={filter === 'pendencia'}
          onClick={() => changeFilter('pendencia')}
          icon={<SolidStatusIcon tone="danger" glyph="alert" size={14} />}
          title="Empresas com licença vencida ou pendente"
        >
          Vencidas ({counts.pendencia})
        </FilterChip>
      </div>

      <div ref={bodyRef} className="mt-1.5 flex min-w-0 flex-1 flex-col">
        {filtered.length === 0 ? (
          <EmptyState
            icon={SearchX}
            className="flex-1"
            title={rows.length === 0 ? 'Nenhuma empresa neste setor' : 'Nenhuma empresa encontrada'}
            description={rows.length === 0 ? 'Cadastre a primeira empresa para começar o monitoramento.' : 'Ajuste a pesquisa ou o filtro.'}
          />
        ) : (
          <>
            {/* Tabela (tablet/desktop): largura fixa, sem rolagem horizontal. */}
            <TableFrame className="hidden overflow-hidden md:block">
              <Table className="table-fixed text-[13px]">
                <THead>
                  <tr className="h-[38px] text-[12.5px]">
                    <TH className="pr-2.5 pl-[13px]" style={{ width: narrow ? undefined : '26%' }}>
                      Empresa
                    </TH>
                    {!narrow && <TH className="w-[128px] px-2">CNPJ</TH>}
                    {visibleColumns.map((t) => (
                      <TH
                        key={t.id}
                        title={t.name}
                        className="px-1 text-center leading-tight whitespace-normal"
                        style={{ width: narrow ? 76 : undefined }}
                      >
                        {HEADER_BREAKS[t.shortName] ?? t.shortName}
                      </TH>
                    ))}
                    <TH className="w-[96px] px-2" aria-sort={sort === 'gravidade' ? 'other' : undefined}>
                      <SortHeader active={sort === 'gravidade'} onClick={() => changeSort('gravidade')} title="Ordenar por gravidade">
                        Status
                      </SortHeader>
                    </TH>
                    <TH className="w-[156px] px-2.5" aria-sort={sort === 'vencimento' ? 'ascending' : undefined}>
                      <SortHeader active={sort === 'vencimento'} onClick={() => changeSort('vencimento')} title="Ordenar por vencimento">
                        Próx. venc.
                      </SortHeader>
                    </TH>
                  </tr>
                </THead>
                <tbody>
                  {pageRows.map(({ overview: o, next, byType }) => {
                    const selected = o.company.id === selectedCompanyId
                    return (
                      <TR key={o.company.id} className={cn('h-8 transition-colors hover:bg-hover', selected && 'bg-primary-soft hover:bg-primary-soft')}>
                        <TD
                          className={cn(
                            'py-1.5 pr-2.5 pl-[13px] align-middle leading-[1.32]',
                            selected && 'shadow-[inset_3px_0_0_var(--color-primary)]',
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectCompany(o.company.id)}
                            className={cn('text-left text-link hover:underline', selected && 'font-semibold')}
                            aria-current={selected || undefined}
                          >
                            {o.company.legalName}
                          </button>
                          {narrow && <span className="tabular block text-[11.5px] whitespace-nowrap text-muted">{formatCnpj(o.company.cnpj)}</span>}
                        </TD>
                        {!narrow && (
                          <TD className="tabular px-2 text-[12.5px] whitespace-nowrap text-ink-soft">{formatCnpj(o.company.cnpj)}</TD>
                        )}
                        {visibleColumns.map((t) => {
                          const e = byType.get(t.id)
                          return (
                            <TD key={t.id} className="px-1 text-center">
                              <span className="inline-flex align-middle">
                                <LicenseCellIcon status={e?.evaluation.status ?? 'nao_aplicavel'} label={cellLabel(t, e)} />
                              </span>
                            </TD>
                          )
                        })}
                        <TD className="px-2">
                          <HealthBadge overview={o} />
                        </TD>
                        <TD className="tabular px-2.5 text-[12.5px] text-ink-soft">
                          <NextDue next={next} pillWithin={pillWithin} />
                        </TD>
                      </TR>
                    )
                  })}
                </tbody>
              </Table>
            </TableFrame>

            {/* Lista (celular) */}
            <ul className="flex flex-col gap-2 md:hidden">
              {pageRows.map(({ overview: o, next, byType }) => (
                <li key={o.company.id}>
                  <button
                    type="button"
                    onClick={() => onSelectCompany(o.company.id)}
                    className={cn(
                      'w-full rounded-lg border border-line p-3 text-left transition-colors hover:bg-hover',
                      o.company.id === selectedCompanyId && 'border-primary-line bg-primary-soft hover:bg-primary-soft',
                    )}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block text-[13.5px] font-semibold text-link">{o.company.legalName}</span>
                        <span className="tabular block text-[12px] text-ink-soft">{formatCnpj(o.company.cnpj)}</span>
                      </span>
                      <HealthBadge overview={o} className="shrink-0" />
                    </span>
                    <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                      {columns.map((t) => {
                        const e = byType.get(t.id)
                        return (
                          <span key={t.id} className="inline-flex items-center gap-1.5 text-[12px] text-ink-soft">
                            <LicenseCellIcon status={e?.evaluation.status ?? 'nao_aplicavel'} label={cellLabel(t, e)} />
                            {t.shortName}
                          </span>
                        )
                      })}
                    </span>
                    {next && (
                      <span className="tabular mt-1.5 flex items-center gap-1.5 text-[12px] text-ink-soft">
                        Próx. venc.: <NextDue next={next} pillWithin={pillWithin} />
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-[14px]">
        <p className="text-[12px] text-ink-soft" aria-live="polite">
          Mostrando {pageRows.length} de {filtered.length} {filtered.length === 1 ? 'empresa' : 'empresas'}
        </p>
        <Pagination page={currentPage} totalPages={totalPages} onChange={setPage} />
      </div>
    </Card>
  )
}
