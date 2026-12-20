import { AlertTriangle, ClipboardCheck, FileDown, FileText, Landmark, LoaderCircle, Paperclip, Pencil, Plus, Receipt } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useDataSource } from '@/app/data-context'
import { useSession } from '@/app/session'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { SearchInput } from '@/components/ui/Form'
import { Pagination } from '@/components/ui/Pagination'
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/States'
import { Table, TableFrame, TD, TH, THead, TR } from '@/components/ui/Table'
import { useToast } from '@/components/ui/Toast'
import { errorMessage } from '@/data/errors'
import { normalizeCnpj } from '@/domain/cnpj'
import { todayISO } from '@/domain/dates'
import { FEE_SITUATION_LABEL, FEE_SITUATIONS, countFeeSituations, feeSituation, formatMoney, sortFees, sumFees, type FeeSituation } from '@/domain/fees'
import { formatDate } from '@/domain/format'
import type { CompanyOverview } from '@/domain/monitoring'
import { isJobActive, isRobotOnline } from '@/domain/portal-fees'
import { GUIDE_STATUS_LABEL, GUIDE_STATUS_TONE, canRequestGuide, guideHasFile, latestGuideByFee } from '@/domain/portal-guides'
import type { CompanyFee, FeeStatus, PortalGuide } from '@/domain/types'
import { useFeeReviews, useFees, useInvalidate, useMonitor, usePortalGuides, usePortalJobs, usePortalRobots } from '@/hooks/queries'
import { cn } from '@/lib/cn'
import { FeeFormModal } from './FeeFormModal'
import { FeeReviewModal } from './portal/FeeReviewModal'
import { GuideModal, openGuidePdf } from './portal/GuideModal'
import { PortalAccessCard } from './portal/PortalAccessCard'
import { PortalSearchModal } from './portal/PortalSearchModal'

const PAGE_SIZE = 15

const TONE: Record<FeeSituation, 'neutral' | 'blue' | 'danger' | 'ok'> = {
  a_enviar: 'neutral',
  enviada: 'blue',
  vencida: 'danger',
  paga: 'ok',
}

type Filter = 'todas' | FeeSituation

const FILTER_LABEL: Record<FeeSituation, string> = {
  vencida: 'Vencidas',
  a_enviar: 'A enviar',
  enviada: 'Enviadas',
  paga: 'Pagas',
}

function normalize(s: string) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

/** Detalhe da situação: se a guia foi enviada (e quando) ou quando foi paga. */
function SituationDetail({ fee }: { fee: CompanyFee }) {
  const text = fee.status === 'paga' ? `em ${formatDate(fee.paidAt)}` : fee.sentAt ? `enviada em ${formatDate(fee.sentAt)}` : 'não enviada'
  return <span className="block text-[11.5px] text-muted">{text}</span>
}

const NEXT: Partial<Record<FeeStatus, { status: FeeStatus; label: string; done: string }>> = {
  a_enviar: { status: 'enviada', label: 'Marcar enviada', done: 'Taxa marcada como enviada' },
  enviada: { status: 'paga', label: 'Marcar paga', done: 'Taxa marcada como paga' },
}

/**
 * Taxas das empresas: filtros por situação, busca, total e ações rápidas (enviada → paga).
 * Com `company`, mostra só as taxas daquela empresa (aba da empresa).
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

  const [filter, setFilter] = useState<Filter>('todas')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [editing, setEditing] = useState<CompanyFee | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [search, setSearch] = useState<{ batchId: string | null } | null>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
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
        normalize(`${f.description} ${c?.legalName ?? ''} ${c?.tradeName ?? ''}`).includes(q) ||
        (qCnpj.length >= 2 && !!c?.cnpj.includes(qCnpj))
      )
    })
  }, [fees, query, byCompany])

  const counts = useMemo(() => countFeeSituations(searched, today), [searched, today])
  const filtered = useMemo(
    () => sortFees(filter === 'todas' ? searched : searched.filter((f) => feeSituation(f, today) === filter), today),
    [searched, filter, today],
  )

  if (error) return <ErrorState error={error} onRetry={refetch} />

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const current = Math.min(page, totalPages)
  const rows = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)

  const openNew = () => {
    setEditing(null)
    setFormOpen(true)
  }
  const openEdit = (fee: CompanyFee) => {
    setEditing(fee)
    setFormOpen(true)
  }

  async function advance(fee: CompanyFee) {
    const next = NEXT[fee.status]
    if (!next) return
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
          status: next.status,
          sentAt: next.status === 'enviada' ? today : fee.sentAt,
          paidAt: next.status === 'paga' ? today : fee.paidAt,
          notes: fee.notes,
        },
        null,
      )
      await invalidate.fees()
      toast.success(next.done, `Data: ${formatDate(today)}. Para mudar a data, use o lápis.`)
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

  /** Coluna "Guia": PDF da Prefeitura, andamento da guia no robô, ou o arquivo anexado à mão. */
  function guideCell(fee: CompanyFee, guide: PortalGuide | undefined) {
    if (guide && guideHasFile(guide.status)) {
      return (
        <button
          type="button"
          onClick={() => (guide.status === 'conferir' ? setGuideModal({ companyId: fee.companyId, guideId: guide.id }) : openPortalGuide(guide))}
          className={cn('rounded-lg p-1 hover:bg-primary-soft', guide.status === 'conferir' ? 'text-warn-ink' : 'text-primary')}
          aria-label={guide.status === 'conferir' ? 'Guia da Prefeitura: conferir o PDF' : `Abrir guia da Prefeitura: ${guide.fileName ?? 'PDF'}`}
          title={guide.status === 'conferir' ? 'Guia da Prefeitura: conferir o PDF' : 'Abrir guia da Prefeitura'}
        >
          <FileText className="size-4" />
        </button>
      )
    }
    if (guide && guide.status !== 'cancelada' && guide.status !== 'emitida') {
      return (
        <button type="button" onClick={() => setGuideModal({ companyId: fee.companyId, guideId: guide.id })} title="Ver a guia" aria-label={`Guia: ${GUIDE_STATUS_LABEL[guide.status]}`}>
          <Badge tone={GUIDE_STATUS_TONE[guide.status]} className="cursor-pointer whitespace-nowrap">
            {GUIDE_STATUS_LABEL[guide.status]}
          </Badge>
        </button>
      )
    }
    if (fee.fileName) {
      return (
        <button
          type="button"
          onClick={() => openFile(fee)}
          className="rounded-lg p-1 text-primary hover:bg-primary-soft"
          aria-label={`Abrir guia: ${fee.fileName}`}
          title={`Abrir guia: ${fee.fileName}`}
        >
          <Paperclip className="size-4" />
        </button>
      )
    }
    return <span className="text-muted">—</span>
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

  const chip = (value: Filter, label: string, count: number) => (
    <button
      key={value}
      type="button"
      aria-pressed={filter === value}
      onClick={() => {
        setFilter(value)
        setPage(1)
      }}
      className={cn(
        'h-[30px] rounded-full border px-3 text-[12.5px] font-medium transition-colors',
        filter === value ? 'border-primary bg-primary text-white' : 'border-[#d9e1ec] bg-white text-ink hover:bg-hover',
        value === 'vencida' && filter !== value && count > 0 && 'border-danger-soft text-danger-ink',
      )}
    >
      {label} ({count})
    </button>
  )

  return (
    <div className="flex flex-col gap-3">
      {company && <PortalAccessCard company={company.company} onSearch={() => setSearch({ batchId: null })} />}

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

      {pendingReviews > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#f3d98a] bg-warn-soft px-3 py-2 text-[12.5px] text-ink">
          <ClipboardCheck className="size-4 text-warn-ink" aria-hidden />
          <span className="flex-1">
            {pendingReviews === 1 ? '1 item da Prefeitura precisa da sua revisão.' : `${pendingReviews} itens da Prefeitura precisam da sua revisão.`}
          </span>
          <Button size="xs" variant="secondary" onClick={() => setReviewOpen(true)}>
            Revisar
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {chip('todas', 'Todas', counts.total)}
          {FEE_SITUATIONS.map((s) => chip(s, FILTER_LABEL[s], counts[s]))}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {!company && (
            <SearchInput
              value={query}
              onChange={(v) => {
                setQuery(v)
                setPage(1)
              }}
              placeholder="Pesquisar empresa, CNPJ ou taxa..."
              label="Pesquisar empresa, CNPJ ou taxa"
              className="w-[260px] max-w-full"
            />
          )}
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

      {isLoading ? (
        <LoadingState />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Receipt}
          title={(fees ?? []).length === 0 ? 'Nenhuma taxa cadastrada' : 'Nenhuma taxa neste filtro'}
          description={(fees ?? []).length === 0 && canWrite ? 'Cadastre a primeira taxa pelo botão "Nova taxa".' : undefined}
        />
      ) : (
        <TableFrame>
          <Table className="text-[13px]">
            <THead>
              <tr className="h-[38px] text-[12.5px]">
                {!company && <TH>Empresa</TH>}
                <TH>Taxa</TH>
                <TH className="text-right">Valor</TH>
                <TH>Vencimento</TH>
                <TH>Situação</TH>
                <TH className="text-center">Guia</TH>
                {canWrite && <TH className="text-right">Ação</TH>}
              </tr>
            </THead>
            <tbody>
              {rows.map((fee) => {
                const owner = byCompany.get(fee.companyId)
                const license = owner?.licenses.find((e) => e.license.id === fee.companyLicenseId)
                const situation = feeSituation(fee, today)
                const next = NEXT[fee.status]
                const guide = guideByFee.get(fee.id)
                return (
                  <TR key={fee.id} className="h-[44px] hover:bg-hover">
                    {!company && (
                      <TD>
                        {owner ? (
                          <Link to={`/empresas/${fee.companyId}`} className="text-link hover:underline">
                            {owner.company.legalName}
                          </Link>
                        ) : (
                          '—'
                        )}
                        {owner?.company.tradeName && owner.company.tradeName !== owner.company.legalName && (
                          <span className="block text-[11.5px] text-muted">{owner.company.tradeName}</span>
                        )}
                      </TD>
                    )}
                    <TD>
                      <span className="font-medium text-ink">{fee.description}</span>
                      {fee.origin === 'prefeitura' && (
                        <span className="ml-1.5 inline-flex items-center rounded-md bg-[#eef3f9] px-1.5 py-px align-[1px] text-[10.5px] font-semibold text-ink-soft" title="Veio do extrato da Prefeitura">
                          Prefeitura
                        </span>
                      )}
                      {license && !fee.description.includes(license.type.name) && <span className="block text-[11.5px] text-muted">{license.type.name}</span>}
                    </TD>
                    <TD className="tabular text-right whitespace-nowrap">{formatMoney(fee.amount)}</TD>
                    <TD className="tabular whitespace-nowrap">{formatDate(fee.dueDate)}</TD>
                    <TD>
                      <Badge tone={TONE[situation]} className="w-[76px]">
                        {FEE_SITUATION_LABEL[situation]}
                      </Badge>
                      <SituationDetail fee={fee} />
                    </TD>
                    <TD className="text-center">{guideCell(fee, guide)}</TD>
                    {canWrite && (
                      <TD className="text-right whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          {next && (
                            <Button size="xs" variant="soft" loading={busyId === fee.id} onClick={() => advance(fee)}>
                              {next.label}
                            </Button>
                          )}
                          {canRequestGuide(fee, guide) && (
                            <button
                              type="button"
                              onClick={() => setGuideModal({ companyId: fee.companyId, seedFee: fee })}
                              className="rounded-lg p-1 text-ink-soft hover:bg-[#eef3f9] hover:text-ink"
                              aria-label={`Emitir guia na Prefeitura: ${fee.description}`}
                              title="Emitir guia na Prefeitura"
                            >
                              <FileDown className="size-4" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEdit(fee)}
                            className="rounded-lg p-1 text-ink-soft hover:bg-[#eef3f9] hover:text-ink"
                            aria-label={`Editar taxa: ${fee.description}`}
                            title="Editar"
                          >
                            <Pencil className="size-4" />
                          </button>
                        </span>
                      </TD>
                    )}
                  </TR>
                )
              })}
            </tbody>
          </Table>
        </TableFrame>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12px] text-ink-soft">
          Mostrando {rows.length} de {filtered.length} {filtered.length === 1 ? 'taxa' : 'taxas'}
          {filtered.length > 0 && (
            <>
              {' · '}Total <strong className="tabular font-semibold text-ink">{formatMoney(sumFees(filtered))}</strong>
            </>
          )}
        </p>
        <Pagination page={current} totalPages={totalPages} onChange={setPage} />
      </div>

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
          setReviewOpen(true)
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
      <FeeReviewModal open={reviewOpen} onClose={() => setReviewOpen(false)} companies={searchCompanies} companyId={company?.company.id} />
    </div>
  )
}
