import { AlertTriangle, ChevronDown, Landmark, LoaderCircle, Plus, Receipt } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useDataSource } from '@/app/data-context'
import { useSession } from '@/app/session'
import { Button } from '@/components/ui/Button'
import { SearchInput } from '@/components/ui/Form'
import { Pagination } from '@/components/ui/Pagination'
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/States'
import { Tabs } from '@/components/ui/Tabs'
import { useToast } from '@/components/ui/Toast'
import { errorMessage } from '@/data/errors'
import { normalizeCnpj } from '@/domain/cnpj'
import { todayISO } from '@/domain/dates'
import {
  NO_FEE_FILTERS,
  feeFacets,
  feeTitle,
  filterFees,
  formatMoney,
  groupFeesByCompany,
  hasFeeFilters,
  sortFees,
  sumFees,
  type FeeFilters,
} from '@/domain/fees'
import { formatDate } from '@/domain/format'
import type { CompanyOverview } from '@/domain/monitoring'
import { isJobActive, isRobotOnline } from '@/domain/portal-fees'
import { latestGuideByFee } from '@/domain/portal-guides'
import type { CompanyFee, FeeStatus, PortalGuide } from '@/domain/types'
import { latestStatementByCompany, latestStatementFileByCompany } from '@/domain/portal-statements'
import { useFeeReviews, useFees, useInvalidate, useMonitor, usePortalAccess, usePortalGuides, usePortalJobs, usePortalRobots, usePortalStatements } from '@/hooks/queries'
import { cn } from '@/lib/cn'
import { FeeFormModal } from './FeeFormModal'
import { FeesTable, type FeeRowActions } from './FeesTable'
import { FeeReviewList } from './portal/FeeReviewList'
import { GuideModal, openGuidePdf } from './portal/GuideModal'
import { PortalAccessCard } from './portal/PortalAccessCard'
import { PortalSearchModal } from './portal/PortalSearchModal'
import { StatementButton } from './portal/StatementButton'

/** Lista simples (aba da empresa): taxas por página. */
const PAGE_SIZE = 15
/** Página Taxas: empresas (grupos) por página. */
const GROUPS_PER_PAGE = 10

type Tab = 'lancamentos' | 'revisao'

function normalize(s: string) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

const MARK_DONE: Record<'enviada' | 'paga', string> = {
  enviada: 'Taxa marcada como enviada',
  paga: 'Taxa marcada como paga',
}

/** Filtro em forma de pílula: um seletor nativo invisível por cima do texto "Nome: escolha". */
function FilterPill({
  label,
  value,
  allLabel,
  options,
  onChange,
}: {
  label: string
  value: string
  allLabel: string
  options: { value: string; label: string; count: number }[]
  onChange: (value: string) => void
}) {
  const chosen = options.find((o) => o.value === value)
  return (
    <div
      className={cn(
        'relative inline-flex h-[32px] items-center gap-1.5 rounded-full border pr-2.5 pl-3.5 text-[12.5px] font-medium transition-colors focus-within:ring-2 focus-within:ring-primary/20',
        chosen ? 'border-primary bg-primary-soft text-primary' : 'border-[#d9e1ec] bg-white text-ink hover:bg-hover',
      )}
    >
      <span aria-hidden>{chosen ? `${label}: ${chosen.label}` : label}</span>
      <ChevronDown className="size-3.5" aria-hidden />
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0">
        <option value="">{allLabel}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label} ({o.count})
          </option>
        ))}
      </select>
    </div>
  )
}

/**
 * Taxas das empresas em duas abas: "Lançamentos" (filtros, agrupadas por empresa, ações por linha)
 * e "Revisão da Prefeitura" (itens do extrato que não entraram sozinhos).
 * Com `company`, mostra só as taxas daquela empresa, sem agrupar (aba da empresa).
 */
export function FeesPanel({ company }: { company?: CompanyOverview }) {
  const ds = useDataSource()
  const toast = useToast()
  const invalidate = useInvalidate()
  const { can } = useSession()
  const canWrite = can('fee:write')
  const { overviews } = useMonitor()
  const { data: fees, isLoading, error, refetch } = useFees(company ? { companyId: company.company.id } : {})
  const today = todayISO()

  const [tab, setTab] = useState<Tab>('lancamentos')
  const [filters, setFilters] = useState<FeeFilters>(NO_FEE_FILTERS)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  // Empresas abertas na lista. Começa tudo recolhido (pedido do usuário): só abre a que ele clicar.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [editing, setEditing] = useState<CompanyFee | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [search, setSearch] = useState<{ batchId: string | null } | null>(null)
  const scope = company ? { companyId: company.company.id } : {}
  const { data: portalJobs } = usePortalJobs(scope)
  const { data: reviews } = useFeeReviews(scope)
  // A faixa de "Buscando" é só das buscas; as guias mostram o andamento na própria linha.
  const activeJob = portalJobs?.find((j) => j.kind === 'consulta' && isJobActive(j.status))
  const activeCount = portalJobs?.filter((j) => j.kind === 'consulta' && isJobActive(j.status)).length ?? 0
  const { data: guides } = usePortalGuides(scope)
  const guideByFee = useMemo(() => latestGuideByFee(guides ?? []), [guides])
  const [guideModal, setGuideModal] = useState<{ companyId: string; seedFee?: CompanyFee; guideId?: string } | null>(null)
  const queued = !!portalJobs?.some((j) => j.status === 'na_fila')
  const { data: robots } = usePortalRobots(queued)
  const robotOff = queued && !!robots && !isRobotOnline(robots.find((r) => r.active))
  const pendingReviews = reviews?.length ?? 0
  const { data: statements } = usePortalStatements(scope)
  const { data: access } = usePortalAccess()
  const latestStatement = useMemo(() => latestStatementByCompany(statements ?? []), [statements])
  const statementFile = useMemo(() => latestStatementFileByCompany(statements ?? []), [statements])
  const accessBy = useMemo(() => new Map((access ?? []).map((a) => [a.companyId, a.status])), [access])

  const byCompany = useMemo(() => new Map((overviews ?? []).map((o) => [o.company.id, o])), [overviews])
  const companyOptions = useMemo(() => (company ? [company] : (overviews ?? []).filter((o) => o.company.status !== 'inativa')), [company, overviews])
  const searchCompanies = useMemo(() => companyOptions.map((o) => o.company), [companyOptions])

  const searched = useMemo(() => {
    const q = normalize(query.trim())
    const qCnpj = normalizeCnpj(query)
    return (fees ?? []).filter((f) => {
      if (!q) return true
      const c = byCompany.get(f.companyId)?.company
      return (
        normalize(`${f.description} ${feeTitle(f)} ${c?.legalName ?? ''} ${c?.tradeName ?? ''}`).includes(q) ||
        (qCnpj.length >= 2 && !!c?.cnpj.includes(qCnpj))
      )
    })
  }, [fees, query, byCompany])

  const facets = useMemo(() => feeFacets(searched, filters, today), [searched, filters, today])
  const filtered = useMemo(() => filterFees(searched, filters, today), [searched, filters, today])
  const groups = useMemo(() => {
    if (company) return null
    const nameOf = (id: string) => {
      const c = byCompany.get(id)?.company
      return c?.tradeName || c?.legalName || ''
    }
    return groupFeesByCompany(filtered, today, nameOf)
  }, [company, filtered, today, byCompany])
  const sorted = useMemo(() => (company ? sortFees(filtered, today) : []), [company, filtered, today])

  if (error) return <ErrorState error={error} onRetry={refetch} />

  const totalPages = Math.max(1, Math.ceil((groups ? groups.length / GROUPS_PER_PAGE : sorted.length / PAGE_SIZE)))
  const current = Math.min(page, totalPages)
  const pageGroups = groups?.slice((current - 1) * GROUPS_PER_PAGE, current * GROUPS_PER_PAGE) ?? null
  const pageRows = sorted.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)
  const filtersOn = hasFeeFilters(filters) || !!query.trim()

  const setFilter = <K extends keyof FeeFilters>(key: K, value: FeeFilters[K]) => {
    setFilters((f) => ({ ...f, [key]: value }))
    setPage(1)
  }
  const clearFilters = () => {
    setFilters(NO_FEE_FILTERS)
    setQuery('')
    setPage(1)
  }
  const toggleGroup = (companyId: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(companyId)) next.delete(companyId)
      else next.add(companyId)
      return next
    })

  const openNew = () => {
    setEditing(null)
    setFormOpen(true)
  }

  async function mark(fee: CompanyFee, status: Extract<FeeStatus, 'enviada' | 'paga'>) {
    setBusyId(fee.id)
    try {
      await ds.fees.update(
        fee.id,
        {
          companyId: fee.companyId,
          companyLicenseId: fee.companyLicenseId,
          description: fee.description,
          amount: fee.amount,
          dueDate: fee.dueDate,
          status,
          sentAt: status === 'enviada' ? today : fee.sentAt,
          paidAt: status === 'paga' ? today : fee.paidAt,
          notes: fee.notes,
        },
        null,
      )
      await invalidate.fees()
      toast.success(MARK_DONE[status], `Data: ${formatDate(today)}. Para mudar a data, use "Editar taxa".`)
    } catch (e) {
      toast.error('Não foi possível atualizar a taxa', errorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  async function openPortalGuide(guide: PortalGuide) {
    try {
      await openGuidePdf(ds, guide.id, 'abrir')
    } catch (e) {
      toast.error('Não foi possível abrir a guia', errorMessage(e))
    }
  }

  async function openFile(fee: CompanyFee) {
    try {
      const url = await ds.fees.getFileUrl(fee)
      if (!url) {
        toast.info('Guia indisponível', 'O arquivo não foi encontrado.')
        return
      }
      const a = document.createElement('a')
      a.href = url
      a.target = '_blank'
      a.rel = 'noopener'
      if (url.startsWith('data:')) a.download = fee.fileName ?? 'guia'
      a.click()
    } catch (e) {
      toast.error('Não foi possível abrir a guia', errorMessage(e))
    }
  }

  const actions: FeeRowActions = {
    mark,
    edit: (fee) => {
      setEditing(fee)
      setFormOpen(true)
    },
    openFile,
    openGuidePdf: openPortalGuide,
    openGuide: (fee, guide) => setGuideModal({ companyId: fee.companyId, guideId: guide.id }),
    requestGuide: (fee) => setGuideModal({ companyId: fee.companyId, seedFee: fee }),
  }

  const companyCount = groups?.length ?? 0

  const statementButton = (companyId: string) => {
    const c = byCompany.get(companyId)?.company
    return (
      <StatementButton
        companyId={companyId}
        companyName={c?.tradeName || c?.legalName || 'Empresa'}
        latest={latestStatement.get(companyId)}
        lastFile={statementFile.get(companyId)}
        accessStatus={accessBy.get(companyId)}
        canWrite={canWrite}
      />
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {company && <PortalAccessCard company={company.company} onSearch={() => setSearch({ batchId: null })} extra={statementButton(company.company.id)} />}

      <div className="flex flex-wrap items-end gap-2 border-b border-line">
        <Tabs
          label="Taxas"
          variant="underline"
          className="border-b-0"
          value={tab}
          onChange={(next) => {
            setTab(next)
            setExpanded(new Set())
          }}
          items={[
            { id: 'lancamentos', label: 'Lançamentos' },
            { id: 'revisao', label: 'Revisão da Prefeitura', badge: pendingReviews },
          ]}
        />
        <div className="ml-auto flex flex-wrap items-center gap-2 pb-2">
          {canWrite && !company && (
            <Button variant="secondary" icon={<Landmark className="size-4" />} onClick={() => setSearch({ batchId: null })} disabled={!overviews}>
              Buscar na Prefeitura
            </Button>
          )}
          {canWrite && (
            <Button icon={<Plus className="size-4" strokeWidth={2.6} />} onClick={openNew} disabled={!overviews}>
              Nova taxa
            </Button>
          )}
        </div>
      </div>

      {activeJob && (
        <div
          role="status"
          className={cn(
            'flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-[12.5px] text-ink',
            robotOff ? 'border-[#f3d98a] bg-warn-soft' : 'border-primary-line bg-primary-soft',
          )}
        >
          {robotOff ? <AlertTriangle className="size-4 text-warn-ink" aria-hidden /> : <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden />}
          <span className="flex-1">
            {company ? 'Buscando as taxas desta empresa na Prefeitura…' : `Buscando na Prefeitura: ${activeCount} empresa(s) na fila ou em andamento.`}
            {robotOff && <strong className="font-semibold"> O robô está desligado: abra acompanhar-robo no computador do escritório.</strong>}
          </span>
          <Button size="xs" variant="soft" onClick={() => setSearch({ batchId: activeJob.batchId })}>
            Acompanhar
          </Button>
        </div>
      )}

      {tab === 'revisao' ? (
        <div role="tabpanel" aria-label="Revisão da Prefeitura">
          <FeeReviewList companies={searchCompanies} companyId={company?.company.id} />
        </div>
      ) : (
        <div role="tabpanel" aria-label="Lançamentos" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {!company && (
              <SearchInput
                value={query}
                onChange={(v) => {
                  setQuery(v)
                  setPage(1)
                }}
                placeholder="Buscar empresa, CNPJ ou taxa"
                label="Buscar empresa, CNPJ ou taxa"
                className="w-[280px] max-w-full"
              />
            )}
            <FilterPill
              label="Exercício"
              allLabel="Todos os exercícios"
              value={filters.year === null ? '' : String(filters.year)}
              options={facets.years.map((y) => ({ value: String(y.value), label: String(y.value), count: y.count }))}
              onChange={(v) => setFilter('year', v ? Number(v) : null)}
            />
            <FilterPill
              label="Vencimento"
              allLabel="Todos"
              value={filters.due ?? ''}
              options={[
                { value: 'vencida', label: 'Vencidas', count: facets.due.vencida },
                { value: 'a_vencer', label: 'A vencer', count: facets.due.a_vencer },
              ]}
              onChange={(v) => setFilter('due', (v || null) as FeeFilters['due'])}
            />
            <FilterPill
              label="Envio"
              allLabel="Todos"
              value={filters.send ?? ''}
              options={[
                { value: 'a_enviar', label: 'A enviar', count: facets.send.a_enviar },
                { value: 'enviada', label: 'Enviadas', count: facets.send.enviada },
              ]}
              onChange={(v) => setFilter('send', (v || null) as FeeFilters['send'])}
            />
            <FilterPill
              label="Pagamento"
              allLabel="Todos"
              value={filters.payment ?? ''}
              options={[
                { value: 'em_aberto', label: 'Em aberto', count: facets.payment.em_aberto },
                { value: 'paga', label: 'Pagas', count: facets.payment.paga },
              ]}
              onChange={(v) => setFilter('payment', (v || null) as FeeFilters['payment'])}
            />
            {filtersOn && (
              <button type="button" onClick={clearFilters} className="px-1 text-[12.5px] font-medium text-link hover:underline">
                Limpar filtros
              </button>
            )}
          </div>

          {isLoading ? (
            <LoadingState />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={Receipt}
              title={(fees ?? []).length === 0 ? 'Nenhuma taxa cadastrada' : 'Nenhuma taxa neste filtro'}
              description={(fees ?? []).length === 0 && canWrite ? 'Cadastre a primeira taxa pelo botão "Nova taxa".' : undefined}
            />
          ) : (
            <FeesTable
              groups={pageGroups}
              rows={pageRows}
              byCompany={byCompany}
              guideByFee={guideByFee}
              today={today}
              canWrite={canWrite}
              busyId={busyId}
              expanded={expanded}
              onToggle={toggleGroup}
              actions={actions}
              groupActions={statementButton}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[12px] text-ink-soft">
              {filtered.length} {filtered.length === 1 ? 'taxa' : 'taxas'}
              {groups && filtered.length > 0 && ` em ${companyCount} ${companyCount === 1 ? 'empresa' : 'empresas'}`}
              {filtered.length > 0 && (
                <>
                  {' · '}Total <strong className="tabular font-semibold text-ink">{formatMoney(sumFees(filtered))}</strong>
                </>
              )}
            </p>
            <Pagination page={current} totalPages={totalPages} onChange={setPage} />
          </div>
        </div>
      )}

      <FeeFormModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        fee={editing}
        companies={companyOptions}
        fixedCompanyId={company?.company.id}
      />

      <PortalSearchModal
        open={!!search}
        onClose={() => setSearch(null)}
        companies={searchCompanies}
        initialCompanyIds={company ? [company.company.id] : []}
        batchId={search?.batchId ?? null}
        onReview={() => {
          setSearch(null)
          setTab('revisao')
        }}
      />
      <GuideModal
        open={!!guideModal}
        onClose={() => setGuideModal(null)}
        fees={(fees ?? []).filter((f) => f.companyId === guideModal?.companyId)}
        companyName={byCompany.get(guideModal?.companyId ?? '')?.company.legalName ?? ''}
        seedFee={guideModal?.seedFee ?? null}
        guideId={guideModal?.guideId ?? null}
      />
    </div>
  )
}
