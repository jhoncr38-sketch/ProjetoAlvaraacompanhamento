import { AlertTriangle, CheckCircle2, LoaderCircle } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useDataSource } from '@/app/data-context'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { errorMessage } from '@/data/errors'
import type { DataSource } from '@/data/types'
import { formatMoney } from '@/domain/fees'
import { formatDate, formatDateTime } from '@/domain/format'
import { anyRobotOnline, isJobActive, lastSeenRobot, portalFeeLabel } from '@/domain/portal-fees'
import {
  GUIDE_STATUS_LABEL,
  GUIDE_STATUS_TONE,
  dateInTeresina,
  guideCandidates,
  isGuideWorking,
  latestGuideByFee,
  previewTotals,
  weekendInTeresina,
} from '@/domain/portal-guides'
import type { CompanyFee, PortalGuide } from '@/domain/types'
import { useInvalidate, usePortalGuides, usePortalJobs, usePortalRobots } from '@/hooks/queries'
import { cn } from '@/lib/cn'
import { RobotOfflineNotice } from './PortalSearchModal'

/** Abre (aba nova) ou baixa o PDF da guia guardado no sistema. */
export async function openGuidePdf(ds: DataSource, guideId: string, mode: 'abrir' | 'baixar') {
  const file = await ds.portal.getGuideFile(guideId)
  const bytes = Uint8Array.from(atob(file.contentBase64), (c) => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.rel = 'noopener'
  if (mode === 'baixar') a.download = file.fileName
  else a.target = '_blank'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function feeLabel(f: Pick<CompanyFee, 'taxName' | 'fiscalYear' | 'installment' | 'description'>) {
  return f.taxName && f.fiscalYear ? portalFeeLabel(f.taxName, f.fiscalYear, f.installment ?? '—') : f.description
}

function Box({ tone, children }: { tone: 'ok' | 'warn' | 'danger' | 'info'; children: ReactNode }) {
  const Icon = tone === 'ok' ? CheckCircle2 : AlertTriangle
  return (
    <div
      role={tone === 'danger' || tone === 'warn' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded-xl border px-3 py-2 text-[12.5px] text-ink',
        tone === 'ok' && 'border-ok-soft bg-ok-soft',
        tone === 'warn' && 'border-[#f3d98a] bg-warn-soft',
        tone === 'danger' && 'border-danger-soft bg-danger-soft',
        tone === 'info' && 'border-primary-line bg-primary-soft',
      )}
    >
      {tone !== 'info' && <Icon className={cn('mt-0.5 size-4 shrink-0', tone === 'ok' ? 'text-ok-ink' : tone === 'warn' ? 'text-warn-ink' : 'text-danger-ink')} aria-hidden />}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/**
 * Guia da Prefeitura (Etapa 3): escolher as taxas → o robô confere no portal (prévia) → a pessoa confirma →
 * o robô clica uma única vez em "Emitir Guia" e guarda o PDF. Nada é pago nem enviado ao cliente.
 */
export function GuideModal({
  open,
  onClose,
  fees,
  companyName,
  seedFee,
  guideId: initialGuideId,
}: {
  open: boolean
  onClose: () => void
  /** Taxas da empresa (para escolher as da mesma guia). */
  fees: CompanyFee[]
  companyName: string
  /** Começar escolhendo as taxas a partir desta. */
  seedFee?: CompanyFee | null
  /** Abrir uma guia que já existe. */
  guideId?: string | null
}) {
  const ds = useDataSource()
  const toast = useToast()
  const invalidate = useInvalidate()
  const companyId = seedFee?.companyId ?? fees[0]?.companyId
  const [guideId, setGuideId] = useState<string | null>(initialGuideId ?? null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)

  const { data: guides } = usePortalGuides({ companyId }, open && !!companyId)
  const { data: jobs } = usePortalJobs({ companyId }, open && !!companyId)
  const guide = guides?.find((g) => g.id === guideId)
  const job = jobs?.find((j) => j.guideId === guideId && (isJobActive(j.status) || j.status === 'falhou'))
  const queued = job?.status === 'na_fila'
  const { data: robots } = usePortalRobots(open && queued)
  const robot = lastSeenRobot(robots)

  useEffect(() => {
    if (!open) return
    setGuideId(initialGuideId ?? null)
    setSelected(new Set(seedFee ? [seedFee.id] : []))
    setBusy(null)
    // reinicia só ao abrir
  }, [open, initialGuideId, seedFee?.id])

  const byFee = useMemo(() => latestGuideByFee(guides ?? []), [guides])
  const candidates = useMemo(() => (seedFee ? guideCandidates(fees, seedFee, byFee) : []), [fees, seedFee, byFee])
  const feeBy = useMemo(() => new Map(fees.map((f) => [f.id, f])), [fees])

  async function act(name: string, run: () => Promise<unknown>, done?: string) {
    setBusy(name)
    try {
      await run()
      await invalidate.portal()
      if (done) toast.success(done)
    } catch (e) {
      toast.error('Não foi possível concluir', errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const request = () =>
    act('pedir', async () => {
      const id = await ds.portal.requestGuide([...selected])
      setGuideId(id)
    })
  const confirm = () => act('confirmar', () => ds.portal.confirmGuide(guide!.id))
  const recheck = () => act('conferir', () => ds.portal.recheckGuide(guide!.id))
  const cancel = () => act('cancelar', () => ds.portal.cancelGuide(guide!.id), guide?.status === 'incerta' ? 'Guia encerrada' : 'Guia cancelada')
  const accept = () => act('aceitar', () => ds.portal.acceptGuide(guide!.id), 'Guia conferida')
  const pdf = (mode: 'abrir' | 'baixar') => act(mode, () => openGuidePdf(ds, guide!.id, mode))

  const registration = guide?.municipalRegistration ?? seedFee?.municipalRegistration
  const description = [companyName, registration ? `Inscrição ${registration}` : null].filter(Boolean).join(' · ')

  // ---------------------------------------------------------------- 1. escolher as taxas
  if (!guideId) {
    const sum = candidates.filter((f) => selected.has(f.id)).reduce((s, f) => s + (f.amount ?? 0), 0)
    return (
      <Modal
        open={open}
        onClose={onClose}
        title="Emitir guia na Prefeitura"
        description={description}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={onClose}>
              Fechar
            </Button>
            <Button onClick={request} loading={busy === 'pedir'} disabled={!selected.size}>
              Conferir no portal ({selected.size})
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-[13px] text-ink-soft">
            Escolha as taxas que vão na guia. O robô entra no portal, marca essas taxas e mostra os valores do dia.{' '}
            <strong className="font-semibold text-ink">Nada é emitido nesta etapa.</strong>
          </p>
          {candidates.length === 0 ? (
            <p className="text-[13px] text-muted">Nenhuma taxa desta inscrição pode entrar numa guia agora.</p>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
              {candidates.map((f) => (
                <li key={f.id}>
                  <label className="flex cursor-pointer items-start gap-2.5 px-3 py-2 hover:bg-hover">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 accent-primary"
                      checked={selected.has(f.id)}
                      onChange={() =>
                        setSelected((prev) => {
                          const next = new Set(prev)
                          if (next.has(f.id)) next.delete(f.id)
                          else next.add(f.id)
                          return next
                        })
                      }
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-ink">{feeLabel(f)}</span>
                      <span className="block text-[11.5px] text-muted">
                        vence {formatDate(f.dueDate)} · {formatMoney(f.amount)} no sistema
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {selected.size > 0 && (
            <p className="text-[12px] text-ink-soft">
              {selected.size} taxa(s) · {formatMoney(sum)} no sistema (o portal pode somar juros e o emolumento).
            </p>
          )}
        </div>
      </Modal>
    )
  }

  // ---------------------------------------------------------------- 2. a guia
  const status = guide?.status
  const weekend = weekendInTeresina()
  const totals = guide ? previewTotals(guide) : null
  const oldPreview = !!guide?.preview?.readAt && dateInTeresina(guide.preview.readAt) !== dateInTeresina(new Date())

  const footer = (() => {
    const close = (
      <Button variant="secondary" onClick={onClose}>
        Fechar
      </Button>
    )
    if (!guide) return close
    const cancelBtn = (
      <Button variant="ghost" onClick={cancel} loading={busy === 'cancelar'}>
        Cancelar guia
      </Button>
    )
    switch (guide.status) {
      case 'conferindo':
      case 'emitindo':
        return (
          <>
            {cancelBtn}
            {close}
          </>
        )
      case 'aguardando_confirmacao':
        return (
          <>
            {cancelBtn}
            <Button variant="secondary" onClick={recheck} loading={busy === 'conferir'}>
              Conferir de novo
            </Button>
            <Button onClick={confirm} loading={busy === 'confirmar'} disabled={!!weekend}>
              Emitir guia
            </Button>
          </>
        )
      case 'emitida':
        return (
          <>
            {close}
            <Button variant="secondary" onClick={() => pdf('baixar')} loading={busy === 'baixar'}>
              Baixar PDF
            </Button>
            <Button onClick={() => pdf('abrir')} loading={busy === 'abrir'}>
              Abrir PDF
            </Button>
          </>
        )
      case 'conferir':
        return (
          <>
            {close}
            <Button variant="secondary" onClick={() => pdf('abrir')} loading={busy === 'abrir'}>
              Abrir PDF
            </Button>
            <Button onClick={accept} loading={busy === 'aceitar'}>
              Está certo
            </Button>
          </>
        )
      case 'pendente':
      case 'falhou':
        return (
          <>
            {cancelBtn}
            <Button onClick={recheck} loading={busy === 'conferir'}>
              Conferir de novo
            </Button>
          </>
        )
      case 'incerta':
        return (
          <>
            {close}
            <Button onClick={cancel} loading={busy === 'cancelar'}>
              Já conferi no portal
            </Button>
          </>
        )
      default:
        return close
    }
  })()

  return (
    <Modal open={open} onClose={onClose} title="Guia da Prefeitura" description={description} size="lg" footer={footer}>
      {!guide || !status ? (
        <p className="flex items-center gap-2 text-[13px] text-ink-soft">
          <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden /> Carregando…
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={GUIDE_STATUS_TONE[status]}>{GUIDE_STATUS_LABEL[status]}</Badge>
            <span className="text-[12px] text-muted">
              {guide.items.length} taxa(s) · pedida em {formatDateTime(guide.createdAt)}
            </span>
          </div>

          {isGuideWorking(status) && (
            <>
              <p className="flex items-start gap-2 text-[13px] text-ink">
                <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-primary" aria-hidden />
                <span>
                  {status === 'conferindo'
                    ? 'O robô está conferindo no portal: marca só estas taxas e lê os valores do dia, sem emitir.'
                    : 'O robô está emitindo: confere se os valores continuam os da prévia e clica uma única vez em "Emitir Guia".'}
                  <span className="block text-[12px] text-ink-soft">
                    {queued ? 'Aguardando o robô.' : (job?.step ?? 'Começando…')} Pode fechar esta janela: o resultado aparece na tabela.
                  </span>
                </span>
              </p>
              {queued && !anyRobotOnline(robots) && <RobotOfflineNotice robot={robot} what="a guia" />}
            </>
          )}

          {status === 'aguardando_confirmacao' && guide.message && <Box tone="warn">{guide.message}</Box>}
          {status === 'pendente' && (
            <Box tone="warn">
              <strong className="font-semibold">Nada foi emitido.</strong> {guide.message}
            </Box>
          )}
          {status === 'falhou' && (
            <Box tone="danger">
              {job?.failedStep && <strong className="font-semibold">{job.failedStep}: </strong>}
              {guide.message ?? 'O robô não terminou.'} Nada foi emitido.
            </Box>
          )}
          {status === 'incerta' && (
            <Box tone="danger">
              <strong className="font-semibold">Não deu para saber se a guia saiu.</strong> {guide.message} Abra o portal da Prefeitura
              (Extrato/Guia) e veja: se saiu, use a guia do portal; se não saiu, encerre aqui e peça uma guia nova.
            </Box>
          )}
          {status === 'emitida' && (
            <Box tone="ok">
              <strong className="font-semibold">Guia emitida{guide.emittedAt ? ` em ${formatDateTime(guide.emittedAt)}` : ''}.</strong>{' '}
              {guide.fileName}. A situação das taxas não muda sozinha: marque como enviada quando mandar ao cliente.
            </Box>
          )}
          {status === 'conferir' && (
            <Box tone="warn">
              <strong className="font-semibold">O PDF foi guardado, mas o robô não conseguiu conferir o conteúdo.</strong> Abra a guia e veja se a
              empresa e os valores estão certos antes de usar.
            </Box>
          )}
          {status === 'cancelada' && <p className="text-[13px] text-ink-soft">{guide.message ?? 'Guia cancelada.'}</p>}

          <GuideTable guide={guide} feeBy={feeBy} />

          {guide.preview && totals && (
            <p className="text-[12.5px] text-ink">
              Débitos {formatMoney(totals.debts)} · Emolumento {formatMoney(totals.emolument)} ·{' '}
              <strong className="font-semibold">Total com emolumento {formatMoney(totals.withEmolument)}</strong>
              {guide.preview.readAt && <span className="block text-[11.5px] text-muted">Valores lidos no portal em {formatDateTime(guide.preview.readAt)}.</span>}
            </p>
          )}

          {status === 'aguardando_confirmacao' && (
            <>
              {weekend && <Box tone="warn">Hoje é {weekend}: o portal só emite guia em dia útil. Volte num dia útil para emitir.</Box>}
              {oldPreview && !weekend && <Box tone="info">A prévia é de outro dia: o robô confere de novo antes de emitir e, se algo mudou, mostra uma prévia nova.</Box>}
              <p className="text-[12px] text-ink-soft">Ao confirmar, o robô clica uma única vez em &quot;Emitir Guia&quot;. Nada é pago nem enviado ao cliente.</p>
            </>
          )}
        </div>
      )}
    </Modal>
  )
}

/** Taxas da guia: valor no sistema e, com a prévia, o valor que o portal calculou. */
function GuideTable({ guide, feeBy }: { guide: PortalGuide; feeBy: Map<string, CompanyFee> }) {
  const portal = new Map((guide.preview?.items ?? []).map((i) => [i.feeId, i]))
  return (
    <div className="overflow-hidden rounded-xl border border-line">
      <table className="w-full text-[12.5px]">
        <thead className="bg-[#f6f8fb] text-left text-ink-soft">
          <tr>
            <th className="px-3 py-1.5 font-medium">Taxa</th>
            <th className="px-3 py-1.5 text-right font-medium">No sistema</th>
            {guide.preview && <th className="px-3 py-1.5 text-right font-medium">No portal</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {guide.items.map((item) => {
            const fee = feeBy.get(item.feeId)
            const p = portal.get(item.feeId)
            const changed = !!p && p.total !== null && item.total !== null && p.total !== item.total
            return (
              <tr key={item.feeId}>
                <td className="px-3 py-1.5 text-ink">
                  {item.taxName && item.fiscalYear ? portalFeeLabel(item.taxName, item.fiscalYear, item.installment ?? '—') : (fee?.description ?? 'Taxa')}
                  <span className="block text-[11px] text-muted">vence {formatDate(item.dueDate)}</span>
                </td>
                <td className="tabular px-3 py-1.5 text-right">{formatMoney(item.total)}</td>
                {guide.preview && <td className={cn('tabular px-3 py-1.5 text-right', changed && 'font-semibold text-ink')}>{formatMoney(p?.total)}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
