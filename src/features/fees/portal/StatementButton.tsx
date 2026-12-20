import { AlertTriangle, FileText, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useDataSource } from '@/app/data-context'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { errorMessage } from '@/data/errors'
import type { DataSource } from '@/data/types'
import { todayISO } from '@/domain/dates'
import { formatDateTime } from '@/domain/format'
import { searchBlockReason } from '@/domain/portal-fees'
import type { PortalAccessStatus, PortalStatement } from '@/domain/types'
import { useInvalidate } from '@/hooks/queries'
import { cn } from '@/lib/cn'

/** Abre o PDF do extrato numa aba nova. */
export async function openStatementPdf(ds: DataSource, statementId: string) {
  const file = await ds.portal.getStatementFile(statementId)
  const bytes = Uint8Array.from(atob(file.contentBase64), (c) => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.rel = 'noopener'
  a.target = '_blank'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

const OUTLINE = 'border-primary-line bg-white text-primary hover:bg-primary-soft'
const ICON_BTN = 'rounded-lg p-1.5 text-ink-soft hover:bg-[#eef3f9] hover:text-ink disabled:opacity-50'

/** Dia (local) em que o extrato saiu: "hoje" ou "19/12". */
function statementDay(s: PortalStatement): { label: string; today: boolean } {
  const day = todayISO(new Date(s.emittedAt ?? s.createdAt))
  if (day === todayISO()) return { label: 'hoje', today: true }
  const [, m, d] = day.split('-')
  return { label: `${d}/${m}`, today: false }
}

/**
 * Botão "Emitir extrato" da empresa: pede ao robô o PDF do "Extrato Débito" do portal da Prefeitura.
 * Enquanto o robô trabalha, mostra "Emitindo extrato…"; depois, "Abrir extrato · data" e "Atualizar extrato".
 * Atualizar também confere as taxas no portal: o que sumiu (o cliente pode ter pago) vai para a revisão.
 * Empresa sem senha da Prefeitura (e sem extrato guardado) não mostra nada.
 */
export function StatementButton({
  companyId,
  companyName,
  latest,
  lastFile,
  accessStatus,
  canWrite,
}: {
  companyId: string
  companyName: string
  /** Pedido mais recente da empresa. */
  latest: PortalStatement | undefined
  /** Extrato mais recente com PDF. */
  lastFile: PortalStatement | undefined
  accessStatus: PortalAccessStatus | undefined
  canWrite: boolean
}) {
  const ds = useDataSource()
  const toast = useToast()
  const invalidate = useInvalidate()
  const [busy, setBusy] = useState(false)
  const previous = useRef<{ id: string; status: PortalStatement['status'] } | null>(null)

  // Avisa quando o extrato pedido termina (a aba nova só abre com um clique: o navegador bloqueia abrir sozinho).
  useEffect(() => {
    const before = previous.current
    previous.current = latest ? { id: latest.id, status: latest.status } : null
    if (!latest || !before || before.id !== latest.id || before.status !== 'emitindo' || latest.status === 'emitindo') return
    if (latest.status === 'emitido' || latest.status === 'conferir') {
      toast.success('Extrato pronto', `${companyName}: clique em "Abrir extrato". As taxas também foram conferidas; o que sumiu do portal vai para a Revisão.`)
    }
    else if (latest.status === 'falhou') toast.error('O extrato não saiu', latest.message ?? undefined)
  }, [latest, companyName, toast])

  const blocked = searchBlockReason(accessStatus)
  if (blocked && !lastFile && accessStatus !== 'senha_recusada') return null
  if (!canWrite && !lastFile) return null

  const working = latest?.status === 'emitindo'
  const day = lastFile ? statementDay(lastFile) : null
  const failedAfter = latest?.status === 'falhou' && (!lastFile || latest.createdAt > lastFile.createdAt) ? latest : null

  async function request() {
    setBusy(true)
    try {
      await ds.portal.requestStatement(companyId)
      await invalidate.portal()
      if (lastFile) toast.info('Atualizando o extrato', 'O robô traz o extrato de hoje e confere as taxas da empresa no portal.')
      else toast.info('Extrato pedido ao robô', 'O robô entra no portal da Prefeitura e traz o PDF do Extrato Débito.')
    } catch (e) {
      toast.error('Não foi possível pedir o extrato', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    if (!latest) return
    setBusy(true)
    try {
      await ds.portal.cancelStatement(latest.id)
      await invalidate.portal()
    } catch (e) {
      toast.error('Não foi possível cancelar', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function open() {
    if (!lastFile) return
    try {
      await openStatementPdf(ds, lastFile.id)
    } catch (e) {
      toast.error('Não foi possível abrir o extrato', errorMessage(e))
    }
  }

  if (working) {
    return (
      <span className="inline-flex items-center gap-1">
        <span
          role="status"
          className="inline-flex h-[30px] items-center gap-1.5 rounded-lg border border-primary-line bg-primary-soft px-3 text-[12.5px] font-medium whitespace-nowrap text-primary"
          title="O robô está buscando o PDF no portal. Se ficar parado na fila, confira se o robô está ligado (acompanhar-robo)."
        >
          <LoaderCircle className="size-4 animate-spin" aria-hidden />
          Emitindo extrato…
        </span>
        {canWrite && (
          <button type="button" onClick={cancel} disabled={busy} className={ICON_BTN} aria-label={`Cancelar extrato: ${companyName}`} title="Cancelar">
            <X className="size-4" />
          </button>
        )}
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-1">
      {failedAfter && (
        <span role="img" className="text-warn-ink" aria-label={`Extrato não saiu: ${failedAfter.message ?? ''}`} title={`O último extrato não saiu: ${failedAfter.message ?? ''}`}>
          <AlertTriangle className="size-4" />
        </span>
      )}
      {lastFile ? (
        <>
          <Button
            size="sm"
            variant="secondary"
            className={cn(OUTLINE, lastFile.status === 'conferir' && 'border-[#f3d98a] text-warn-ink')}
            icon={<FileText className="size-4" />}
            onClick={open}
            title={
              lastFile.status === 'conferir'
                ? 'O robô não achou o CNPJ nem a inscrição no PDF: confira antes de usar.'
                : day!.today
                  ? `Extrato emitido em ${formatDateTime(lastFile.emittedAt ?? lastFile.createdAt)}`
                  : `Extrato de ${formatDateTime(lastFile.emittedAt ?? lastFile.createdAt)}. Pode estar desatualizado: clique em "Atualizar extrato".`
            }
            aria-label={`Abrir extrato de ${day!.label}: ${companyName}`}
          >
            Abrir extrato
            <span className={cn('font-normal', day!.today ? 'text-ink-soft' : 'font-semibold text-warn-ink')}>· {day!.label}</span>
          </Button>
          {canWrite && !blocked && (
            <Button
              size="sm"
              variant="secondary"
              className={OUTLINE}
              icon={<RefreshCw className="size-4" />}
              onClick={request}
              loading={busy}
              title="O robô traz o extrato de hoje e confere as taxas: o que o cliente já pagou some do portal e vai para a Revisão."
              aria-label={`Atualizar extrato: ${companyName}`}
            >
              Atualizar extrato
            </Button>
          )}
        </>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          className={OUTLINE}
          icon={<FileText className="size-4" />}
          onClick={request}
          loading={busy}
          disabled={!!blocked}
          title={blocked ?? 'O robô entra no portal da Prefeitura e traz o PDF do Extrato Débito'}
          aria-label={`Emitir extrato: ${companyName}`}
        >
          Emitir extrato
        </Button>
      )}
    </span>
  )
}
