import { AlertTriangle, LoaderCircle } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useDataSource } from '@/app/data-context'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { SearchInput } from '@/components/ui/Form'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { errorMessage } from '@/data/errors'
import { formatCnpj, normalizeCnpj } from '@/domain/cnpj'
import { todayISO } from '@/domain/dates'
import { PORTAL_ACCESS_LABEL, PORTAL_JOB_STATUS_LABEL, fiscalYearsLabel, importSummary, isJobActive, isRobotOnline, searchBlockReason } from '@/domain/portal-fees'
import type { Company, PortalFeeJob, PortalJobStatus, PortalRobot } from '@/domain/types'
import { useInvalidate, usePortalAccess, usePortalJobs, usePortalRobots } from '@/hooks/queries'
import { cn } from '@/lib/cn'

const JOB_TONE: Record<PortalJobStatus, 'neutral' | 'blue' | 'warn' | 'ok' | 'danger'> = {
  na_fila: 'neutral',
  em_andamento: 'blue',
  intervencao: 'warn',
  concluida: 'ok',
  falhou: 'danger',
  cancelada: 'neutral',
}

function normalize(s: string) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

export function JobStatusBadge({ status }: { status: PortalJobStatus }) {
  return (
    <Badge tone={JOB_TONE[status]} className="whitespace-nowrap">
      {PORTAL_JOB_STATUS_LABEL[status]}
    </Badge>
  )
}

/** Detalhe de uma busca: etapa atual, resultado ou a falha com a etapa. */
export function JobDetail({ job }: { job: PortalFeeJob }) {
  if (job.status === 'em_andamento' || job.status === 'na_fila') {
    return (
      <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-soft">
        {job.status === 'em_andamento' && <LoaderCircle className="size-3.5 animate-spin text-primary" aria-hidden />}
        {job.status === 'na_fila' ? 'Aguardando o robô' : (job.step ?? 'Começando…')}
        {job.cancelRequested && ' · cancelando…'}
      </span>
    )
  }
  if (job.status === 'concluida') return <span className="text-[12px] text-ink-soft">{importSummary(job.result) || job.message}</span>
  return (
    <span className="text-[12px] text-ink-soft">
      {job.failedStep && <strong className="font-semibold text-ink">{job.failedStep}: </strong>}
      {job.message}
    </span>
  )
}

/** Busca parada na fila porque o robô do escritório está desligado (ou nem foi ativado). */
export function RobotOfflineNotice({ robot, what = 'a busca' }: { robot: PortalRobot | undefined; what?: string }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-xl border border-[#f3d98a] bg-warn-soft px-3 py-2 text-[12.5px] text-ink">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn-ink" aria-hidden />
      {robot ? (
        <span>
          <strong className="font-semibold">O robô está desligado</strong>: {what} só começa quando ele ligar. No computador do escritório, abra a
          pasta <strong className="font-semibold">robo-prefeitura</strong> e dê dois cliques em{' '}
          <strong className="font-semibold">acompanhar-robo</strong> (ou iniciar-robo). Deixe a janela aberta.
        </span>
      ) : (
        <span>
          <strong className="font-semibold">Nenhum robô ativado</strong>: ative um em Configurações → Prefeitura (taxas).
        </span>
      )}
    </p>
  )
}

/**
 * "Buscar na Prefeitura": escolher empresas e exercícios e acompanhar o lote.
 * Quem acessa o portal é o robô do escritório; a janela pode ser fechada que a busca continua.
 */
export function PortalSearchModal({
  open,
  onClose,
  companies,
  initialCompanyIds = [],
  batchId: initialBatchId = null,
  onReview,
}: {
  open: boolean
  onClose: () => void
  companies: Company[]
  initialCompanyIds?: string[]
  /** Reabre o acompanhamento de um lote em andamento. */
  batchId?: string | null
  onReview: () => void
}) {
  const ds = useDataSource()
  const toast = useToast()
  const invalidate = useInvalidate()
  const currentYear = Number(todayISO().slice(0, 4))
  const yearOptions = useMemo(() => Array.from({ length: 6 }, (_, i) => currentYear - 4 + i), [currentYear])

  const [batchId, setBatchId] = useState<string | null>(initialBatchId)
  const [selected, setSelected] = useState<Set<string>>(new Set(initialCompanyIds))
  const [years, setYears] = useState<Set<number>>(new Set([currentYear]))
  const [allYears, setAllYears] = useState(false)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)

  const { data: access } = usePortalAccess()
  const { data: allJobs } = usePortalJobs({}, open)
  const { data: jobs } = usePortalJobs({ batchId: batchId ?? undefined }, open && !!batchId)
  const queued = !!jobs?.some((j) => j.status === 'na_fila')
  // Com busca na fila, confere a cada 3 s se o robô ligou (o aviso some sozinho).
  const { data: robots } = usePortalRobots(open && queued)

  useEffect(() => {
    if (!open) return
    setBatchId(initialBatchId)
    setSelected(new Set(initialCompanyIds))
    setYears(new Set([currentYear]))
    setAllYears(false)
    setQuery('')
    // reinicia só ao abrir
  }, [open, initialBatchId])

  const accessBy = useMemo(() => new Map((access ?? []).map((a) => [a.companyId, a])), [access])
  const busyCompanies = useMemo(() => new Set((allJobs ?? []).filter((j) => isJobActive(j.status)).map((j) => j.companyId)), [allJobs])
  const companyBy = useMemo(() => new Map(companies.map((c) => [c.id, c])), [companies])
  const robot = robots?.find((r) => r.active)

  const blockOf = (c: Company) => (busyCompanies.has(c.id) ? 'Já tem uma busca em andamento' : searchBlockReason(accessBy.get(c.id)?.status))

  const list = useMemo(() => {
    const q = normalize(query.trim())
    const qCnpj = normalizeCnpj(query)
    return [...companies]
      .filter((c) => !q || normalize(`${c.legalName} ${c.tradeName}`).includes(q) || (qCnpj.length >= 2 && c.cnpj.includes(qCnpj)))
      .sort((a, b) => a.legalName.localeCompare(b.legalName, 'pt-BR'))
  }, [companies, query])
  const available = list.filter((c) => !blockOf(c))
  // Liberadas primeiro (em ordem alfabética), depois as bloqueadas, com o motivo.
  const ordered = [...available, ...list.filter((c) => blockOf(c))]

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleYear(y: number) {
    setAllYears(false)
    setYears((s) => {
      const next = new Set(s)
      if (next.has(y)) next.delete(y)
      else next.add(y)
      return next
    })
  }

  const chosen = [...selected].filter((id) => {
    const c = companyBy.get(id)
    return c && !blockOf(c)
  })
  const yearsReady = allYears || years.size > 0

  async function start() {
    setBusy(true)
    try {
      const id = await ds.portal.requestJobs(chosen, allYears ? null : [...years].sort((a, b) => a - b))
      setBatchId(id)
      await invalidate.portal()
      toast.success('Busca iniciada', 'O robô vai buscar uma empresa por vez. Pode fechar esta janela: a busca continua.')
    } catch (e) {
      toast.error('Não foi possível iniciar a busca', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function cancelRest() {
    if (!batchId) return
    setBusy(true)
    try {
      await ds.portal.cancelBatch(batchId)
      await invalidate.portal()
      toast.info('Cancelamento pedido', 'O que estava na fila foi cancelado; a empresa em andamento para na próxima etapa.')
    } catch (e) {
      toast.error('Não foi possível cancelar', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // ----- acompanhamento -----
  if (batchId) {
    const loaded = jobs !== undefined && jobs.length > 0
    const rows = [...(jobs ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const active = !loaded || rows.some((j) => isJobActive(j.status))
    const done = rows.filter((j) => !isJobActive(j.status)).length
    const totals = rows.reduce(
      (t, j) => ({
        included: t.included + (j.result?.included ?? 0),
        updated: t.updated + (j.result?.updated ?? 0),
        kept: t.kept + (j.result?.kept ?? 0),
        review: t.review + (j.result?.review ?? 0),
        failed: t.failed + (j.status === 'falhou' ? 1 : 0),
      }),
      { included: 0, updated: 0, kept: 0, review: 0, failed: 0 },
    )
    return (
      <Modal
        open={open}
        onClose={onClose}
        size="lg"
        title="Buscar na Prefeitura"
        description={!loaded ? 'Carregando…' : active ? `Buscando… ${done} de ${rows.length} empresa(s) concluída(s)` : `Busca encerrada · ${rows.length} empresa(s)`}
        footer={
          <>
            {active && loaded && (
              <Button variant="secondary" className="mr-auto" onClick={cancelRest} loading={busy}>
                Cancelar o restante
              </Button>
            )}
            {!active && totals.review > 0 && (
              <Button variant="soft" className="mr-auto" onClick={onReview}>
                Revisar itens ({totals.review})
              </Button>
            )}
            <Button onClick={onClose}>{active ? 'Fechar (continua buscando)' : 'Fechar'}</Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {queued && robots && !isRobotOnline(robot) && <RobotOfflineNotice robot={robot} />}
          {!active && rows.length > 0 && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Resumo da busca">
              {[
                ['Incluídas', totals.included],
                ['Atualizadas', totals.updated],
                ['Mantidas', totals.kept],
                ['Para revisão', totals.review],
              ].map(([label, value]) => (
                <div key={label} className="rounded-xl border border-[#e3e9f2] bg-[#f8fafd] px-3 py-2">
                  <div className="text-[11.5px] text-ink-soft">{label}</div>
                  <div className="tabular text-[20px] font-bold text-ink">{value}</div>
                </div>
              ))}
            </div>
          )}
          {totals.failed > 0 && !active && (
            <p className="flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2 text-[12.5px] text-danger-ink">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              {totals.failed} empresa(s) não foram concluídas. As outras seguiram normalmente; veja o motivo na lista.
            </p>
          )}
          <ul className="divide-y divide-[#eef2f7] rounded-xl border border-[#e3e9f2]">
            {rows.map((job) => (
              <li key={job.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-ink">{companyBy.get(job.companyId)?.legalName ?? 'Empresa'}</div>
                  <JobDetail job={job} />
                </div>
                <JobStatusBadge status={job.status} />
              </li>
            ))}
            {rows.length === 0 && <li className="px-3 py-4 text-center text-[13px] text-ink-soft">Carregando…</li>}
          </ul>
          <p className="text-[11.5px] text-muted">Exercícios: {fiscalYearsLabel(rows[0]?.fiscalYears ?? null)}. O robô nunca paga, nunca emite guia e nunca envia nada ao cliente.</p>
        </div>
      </Modal>
    )
  }

  // ----- escolha -----
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Buscar na Prefeitura"
      description="O robô entra no portal da Prefeitura de Teresina com a senha de cada empresa, lê o extrato e importa as taxas."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button onClick={start} loading={busy} disabled={!robot || chosen.length === 0 || !yearsReady}>
            {chosen.length ? `Buscar ${chosen.length} empresa(s)` : 'Buscar'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {robots && !robot && (
          <p className="flex items-start gap-2 rounded-xl bg-warn-soft px-3 py-2 text-[12.5px] text-warn-ink">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            Nenhum robô instalado. A busca só funciona com o robô instalado num computador do escritório.
          </p>
        )}

        <fieldset>
          <legend className="mb-1.5 text-[12px] font-semibold text-ink-soft">Exercícios</legend>
          <div className="flex flex-wrap gap-2">
            {yearOptions.map((y) => {
              const on = !allYears && years.has(y)
              return (
                <button
                  key={y}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleYear(y)}
                  className={cn(
                    'h-[30px] rounded-full border px-3 text-[12.5px] font-medium tabular',
                    on ? 'border-primary bg-primary text-white' : 'border-[#d9e1ec] bg-white text-ink hover:bg-hover',
                  )}
                >
                  {y}
                </button>
              )
            })}
            <button
              type="button"
              aria-pressed={allYears}
              onClick={() => setAllYears((v) => !v)}
              className={cn(
                'h-[30px] rounded-full border px-3 text-[12.5px] font-medium',
                allYears ? 'border-primary bg-primary text-white' : 'border-[#d9e1ec] bg-white text-ink hover:bg-hover',
              )}
            >
              Todos
            </button>
          </div>
          <p className="mt-1 text-[11.5px] text-muted">Sugerimos o exercício atual. Só entram as taxas dos exercícios escolhidos.</p>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-[12px] font-semibold text-ink-soft">Empresas</legend>
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput value={query} onChange={setQuery} placeholder="Pesquisar por nome ou CNPJ..." label="Pesquisar empresa por nome ou CNPJ" className="min-w-[220px] flex-1" />
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set(available.map((c) => c.id)))} disabled={!available.length}>
              Marcar as liberadas ({available.length})
            </Button>
          </div>
          <ul className="max-h-[280px] divide-y divide-[#eef2f7] overflow-auto rounded-xl border border-[#e3e9f2]" aria-label="Empresas">
            {ordered.map((c) => {
              const reason = blockOf(c)
              const status = accessBy.get(c.id)?.status
              return (
                <li key={c.id}>
                  <label className={cn('flex items-start gap-2.5 px-3 py-2', reason ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-hover')}>
                    <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={!reason && selected.has(c.id)} disabled={!!reason} onChange={() => toggle(c.id)} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink">{c.legalName}</span>
                      <span className="block text-[11.5px] text-muted">
                        CNPJ {formatCnpj(c.cnpj)}
                        {c.municipalRegistration ? ` · Inscrição ${c.municipalRegistration}` : ' · sem inscrição municipal'}
                      </span>
                    </span>
                    <span className={cn('shrink-0 text-right text-[11.5px]', reason ? 'text-danger-ink' : 'text-ok-ink')}>
                      {reason ?? (status ? PORTAL_ACCESS_LABEL[status] : '')}
                    </span>
                  </label>
                </li>
              )
            })}
            {list.length === 0 && <li className="px-3 py-4 text-center text-[13px] text-ink-soft">Nenhuma empresa encontrada.</li>}
          </ul>
        </fieldset>
        <p className="text-[11.5px] text-muted">O robô nunca paga, nunca parcela, nunca emite guia e nunca envia nada ao cliente nesta busca.</p>
      </div>
    </Modal>
  )
}
