import { Building2, Check, ChevronDown, ExternalLink, FileDown, FileText, Landmark, Paperclip, Pencil, Send } from 'lucide-react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { ActionMenu, type ActionMenuItem } from '@/components/ui/ActionMenu'
import { Badge } from '@/components/ui/Badge'
import { Table, TableFrame, TD, TH, THead, TR } from '@/components/ui/Table'
import { feeDue, feePayment, feeSend, feeTitle, feeYear, formatMoney, type FeeGroup } from '@/domain/fees'
import { formatDate } from '@/domain/format'
import type { CompanyOverview } from '@/domain/monitoring'
import { GUIDE_STATUS_LABEL, GUIDE_STATUS_TONE, canRequestGuide, guideHasFile } from '@/domain/portal-guides'
import type { CompanyFee, FeeStatus, ISODate, PortalGuide } from '@/domain/types'
import { cn } from '@/lib/cn'

export interface FeeRowActions {
  /** Marca enviada ou paga com a data de hoje. */
  mark: (fee: CompanyFee, status: Extract<FeeStatus, 'enviada' | 'paga'>) => void
  edit: (fee: CompanyFee) => void
  openFile: (fee: CompanyFee) => void
  openGuidePdf: (guide: PortalGuide) => void
  openGuide: (fee: CompanyFee, guide: PortalGuide) => void
  requestGuide: (fee: CompanyFee) => void
}

interface Props {
  /** Agrupada por empresa (página Taxas) ou lista simples (aba da empresa). */
  groups: FeeGroup<CompanyFee>[] | null
  rows: CompanyFee[]
  byCompany: ReadonlyMap<string, CompanyOverview>
  guideByFee: ReadonlyMap<string, PortalGuide>
  today: ISODate
  canWrite: boolean
  busyId: string | null
  /** Empresas abertas; as demais ficam recolhidas (o padrão). */
  expanded: ReadonlySet<string>
  onToggle: (companyId: string) => void
  actions: FeeRowActions
  /** Botões no cabeçalho de cada empresa (ex.: "Emitir extrato"). */
  groupActions?: (companyId: string) => ReactNode
}

const COLUMNS = 7

/** Taxas em tabela: Taxa, Parcela, Valor, Vencimento, Envio, Pagamento e Ações. */
export function FeesTable({ groups, rows, byCompany, guideByFee, today, canWrite, busyId, expanded, onToggle, actions, groupActions }: Props) {
  const row = (fee: CompanyFee) => (
    <FeeRow
      key={fee.id}
      fee={fee}
      owner={byCompany.get(fee.companyId)}
      guide={guideByFee.get(fee.id)}
      today={today}
      canWrite={canWrite}
      busy={busyId === fee.id}
      showCompany={!!groups}
      actions={actions}
    />
  )

  return (
    <TableFrame>
      <Table className="text-[13px]">
        <THead>
          <tr className="h-[38px] text-[12.5px]">
            <TH className="pl-4">Taxa</TH>
            <TH className="text-center">Parcela</TH>
            <TH className="text-right">Valor</TH>
            <TH>Vencimento</TH>
            <TH>Envio</TH>
            <TH>Pagamento</TH>
            <TH className="pr-4 text-right">Ações</TH>
          </tr>
        </THead>
        {groups ? (
          groups.map((group) => {
            const company = byCompany.get(group.companyId)?.company
            const title = company?.tradeName || company?.legalName || 'Empresa'
            const subtitle = company?.tradeName && company.tradeName !== company.legalName ? company.legalName : null
            const open = expanded.has(group.companyId)
            return (
              <tbody key={group.companyId}>
                <tr className="border-t border-line bg-[#f7f9fc]">
                  <td colSpan={COLUMNS} className="p-0">
                    <div className="flex items-center gap-2 pr-3">
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => onToggle(group.companyId)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-3 text-left"
                      >
                        <ChevronDown className={cn('size-4 shrink-0 text-ink-soft transition-transform', !open && '-rotate-90')} aria-hidden />
                        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">
                          <Building2 className="size-4" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13.5px] font-bold text-ink">{title}</span>
                          {subtitle && <span className="block truncate text-[11px] tracking-wide text-muted uppercase">{subtitle}</span>}
                        </span>
                        <span className="text-[12.5px] whitespace-nowrap text-ink-soft">
                          {group.fees.length} {group.fees.length === 1 ? 'taxa' : 'taxas'} ·{' '}
                          <strong className="tabular font-semibold text-ink">{formatMoney(group.total)}</strong>
                        </span>
                      </button>
                      {groupActions?.(group.companyId)}
                    </div>
                  </td>
                </tr>
                {open && group.fees.map(row)}
              </tbody>
            )
          })
        ) : (
          <tbody>{rows.map(row)}</tbody>
        )}
      </Table>
    </TableFrame>
  )
}

function FeeRow({
  fee,
  owner,
  guide,
  today,
  canWrite,
  busy,
  showCompany,
  actions,
}: {
  fee: CompanyFee
  owner: CompanyOverview | undefined
  guide: PortalGuide | undefined
  today: ISODate
  canWrite: boolean
  busy: boolean
  showCompany: boolean
  actions: FeeRowActions
}) {
  const navigate = useNavigate()
  const title = feeTitle(fee)
  const license = owner?.licenses.find((e) => e.license.id === fee.companyLicenseId)
  const detail = fee.origin === 'prefeitura' ? `Exercício ${feeYear(fee)}` : license && !fee.description.includes(license.type.name) ? license.type.name : null
  const due = feeDue(fee, today)
  const send = feeSend(fee)
  const paid = feePayment(fee) === 'paga'
  const requestable = canWrite && canRequestGuide(fee, guide)

  const menu: ActionMenuItem[] = []
  if (canWrite && fee.status === 'a_enviar') menu.push({ label: 'Marcar enviada', icon: <Send />, onSelect: () => actions.mark(fee, 'enviada'), disabled: busy })
  if (canWrite && fee.status !== 'paga') menu.push({ label: 'Marcar paga', icon: <Check />, onSelect: () => actions.mark(fee, 'paga'), disabled: busy })
  if (requestable) menu.push({ label: 'Emitir guia na Prefeitura', icon: <FileDown />, onSelect: () => actions.requestGuide(fee) })
  if (guide && guide.status !== 'cancelada') menu.push({ label: 'Ver guia da Prefeitura', icon: <Landmark />, onSelect: () => actions.openGuide(fee, guide) })
  if (fee.fileName) menu.push({ label: 'Abrir guia anexada', icon: <Paperclip />, onSelect: () => actions.openFile(fee) })
  if (canWrite) menu.push({ label: 'Editar taxa', icon: <Pencil />, onSelect: () => actions.edit(fee) })
  if (showCompany && owner) menu.push({ label: 'Abrir empresa', icon: <ExternalLink />, onSelect: () => navigate(`/empresas/${fee.companyId}`) })

  return (
    <TR className="h-[48px] hover:bg-hover">
      <TD className="pl-4">
        <span className="font-medium text-ink" title={fee.description}>
          {title}
        </span>
        {detail && <span className="block text-[11.5px] text-muted">{detail}</span>}
      </TD>
      <TD className="tabular text-center">{fee.installment ?? <span className="text-muted">—</span>}</TD>
      <TD className="tabular text-right whitespace-nowrap">{formatMoney(fee.amount)}</TD>
      <TD className="tabular whitespace-nowrap">
        {formatDate(fee.dueDate)}
        {due === 'vencida' && <span className="block text-[11.5px] font-semibold text-danger-ink">Vencida</span>}
        {due === 'a_vencer' && <span className="block text-[11.5px] font-semibold text-primary">A vencer</span>}
      </TD>
      <TD>
        {send === 'enviada' ? (
          <Badge tone="blue" className="w-[72px]">
            <span title={fee.sentAt ? `Enviada em ${formatDate(fee.sentAt)}` : undefined}>Enviada</span>
          </Badge>
        ) : send === 'a_enviar' ? (
          <Badge tone="warn" className="w-[72px]">
            A enviar
          </Badge>
        ) : (
          <span className="text-muted">—</span>
        )}
      </TD>
      <TD>
        {paid ? (
          <Badge tone="ok" className="w-[72px]">
            <span title={fee.paidAt ? `Paga em ${formatDate(fee.paidAt)}` : undefined}>Paga</span>
          </Badge>
        ) : (
          <span className="text-ink-soft">Em aberto</span>
        )}
      </TD>
      <TD className="pr-4 text-right whitespace-nowrap">
        <span className="inline-flex items-center justify-end gap-1 align-middle">
          <GuideSlot fee={fee} guide={guide} requestable={requestable} actions={actions} />
          <ActionMenu label={`Mais ações: ${title}${detail && fee.origin === 'prefeitura' ? ` ${feeYear(fee)}` : ''}`} items={menu} />
        </span>
      </TD>
    </TR>
  )
}

const ICON_BTN = 'rounded-lg p-1 hover:bg-[#eef3f9]'

/** Atalho da guia: PDF da Prefeitura, andamento no robô, arquivo anexado ou "Emitir guia". */
function GuideSlot({ fee, guide, requestable, actions }: { fee: CompanyFee; guide: PortalGuide | undefined; requestable: boolean; actions: FeeRowActions }) {
  if (guide && guide.status === 'emitida' && guideHasFile(guide.status)) {
    return (
      <button
        type="button"
        onClick={() => actions.openGuidePdf(guide)}
        className={cn(ICON_BTN, 'text-primary')}
        aria-label={`Abrir guia da Prefeitura: ${guide.fileName ?? 'PDF'}`}
        title="Abrir guia da Prefeitura"
      >
        <FileText className="size-4" />
      </button>
    )
  }
  if (guide && guide.status !== 'cancelada' && guide.status !== 'emitida') {
    const label = guide.status === 'conferir' ? 'Guia da Prefeitura: conferir o PDF' : `Guia: ${GUIDE_STATUS_LABEL[guide.status]}`
    return (
      <button type="button" onClick={() => actions.openGuide(fee, guide)} title="Ver a guia" aria-label={label}>
        <Badge tone={GUIDE_STATUS_TONE[guide.status]} className="cursor-pointer">
          {GUIDE_STATUS_LABEL[guide.status]}
        </Badge>
      </button>
    )
  }
  if (fee.fileName) {
    return (
      <button type="button" onClick={() => actions.openFile(fee)} className={cn(ICON_BTN, 'text-primary')} aria-label={`Abrir guia: ${fee.fileName}`} title={`Abrir guia: ${fee.fileName}`}>
        <Paperclip className="size-4" />
      </button>
    )
  }
  if (requestable) {
    return (
      <button
        type="button"
        onClick={() => actions.requestGuide(fee)}
        className={cn(ICON_BTN, 'text-ink-soft hover:text-ink')}
        aria-label={`Emitir guia na Prefeitura: ${fee.description}`}
        title="Emitir guia na Prefeitura"
      >
        <FileDown className="size-4" />
      </button>
    )
  }
  return <span className="inline-block size-6" aria-hidden />
}
