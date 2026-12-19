import { CheckCircle2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useDataSource } from '@/app/data-context'
import { useSession } from '@/app/session'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { EmptyState, LoadingState } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { errorMessage } from '@/data/errors'
import { FEE_STATUS_LABEL, formatMoney } from '@/domain/fees'
import { formatDate } from '@/domain/format'
import { FEE_REVIEW_ACTIONS, FEE_REVIEW_HELP, FEE_REVIEW_KIND_LABEL, portalFeeLabel } from '@/domain/portal-fees'
import type { Company, FeeReview, FeeReviewAction, PortalFeeItem } from '@/domain/types'
import { useFeeReviews, useFees, useInvalidate } from '@/hooks/queries'

function itemTitle(item: PortalFeeItem | null): string {
  if (!item) return 'Lançamento'
  if (item.description) return item.description
  if (item.taxName && item.fiscalYear !== undefined && item.installment) return portalFeeLabel(item.taxName, item.fiscalYear, item.installment)
  return [item.taxName, item.fiscalYear].filter(Boolean).join(' ') || 'Lançamento sem identificação'
}

function ItemFacts({ item }: { item: PortalFeeItem | null }) {
  if (!item) return null
  const facts = [
    item.dueDate && `vence ${formatDate(item.dueDate)}`,
    item.total !== undefined && `total ${formatMoney(item.total)}`,
    item.entryCode && `cód. ${item.entryCode}`,
    item.municipalRegistration && `inscrição ${item.municipalRegistration}`,
  ].filter(Boolean)
  return <span className="block text-[12px] text-ink-soft">{facts.join(' · ')}</span>
}

/** Itens da Prefeitura que não entraram sozinhos: a equipe decide um por um. */
export function FeeReviewModal({ open, onClose, companies, companyId }: { open: boolean; onClose: () => void; companies: Company[]; companyId?: string }) {
  const ds = useDataSource()
  const toast = useToast()
  const invalidate = useInvalidate()
  const { can } = useSession()
  const canWrite = can('fee:write')
  const { data: reviews, isLoading } = useFeeReviews(companyId ? { companyId } : {})
  const { data: fees } = useFees(companyId ? { companyId } : {})
  const [busy, setBusy] = useState<string | null>(null)

  const companyBy = useMemo(() => new Map(companies.map((c) => [c.id, c])), [companies])
  const feeBy = useMemo(() => new Map((fees ?? []).map((f) => [f.id, f])), [fees])

  async function resolve(review: FeeReview, action: FeeReviewAction) {
    setBusy(`${review.id}:${action}`)
    try {
      await ds.portal.resolveReview(review.id, action)
      await invalidate.portal()
      toast.success('Item revisado')
    } catch (e) {
      toast.error('Não foi possível revisar', errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Revisar itens da Prefeitura"
      description="Itens do extrato que não entraram sozinhos. Nada aqui foi pago, emitido ou enviado ao cliente."
      footer={<Button onClick={onClose}>Fechar</Button>}
    >
      {isLoading ? (
        <LoadingState />
      ) : !reviews?.length ? (
        <EmptyState icon={CheckCircle2} title="Nada para revisar" description="Todos os itens da Prefeitura já foram revisados." />
      ) : (
        <ul className="flex flex-col gap-2.5">
          {reviews.map((review) => {
            const related = review.feeId ? feeBy.get(review.feeId) : undefined
            return (
              <li key={review.id} className="rounded-xl border border-[#e3e9f2] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="warn">{FEE_REVIEW_KIND_LABEL[review.kind]}</Badge>
                  {!companyId && <span className="text-[12.5px] font-medium text-ink">{companyBy.get(review.companyId)?.legalName ?? 'Empresa'}</span>}
                </div>
                <p className="mt-1.5 text-[13px] font-semibold text-ink">{itemTitle(review.item)}</p>
                <ItemFacts item={review.item} />
                {review.kind === 'valor_alterado_apos_envio' && review.item?.previousTotal !== undefined && (
                  <span className="block text-[12px] text-ink-soft">
                    Antes {formatMoney(review.item.previousTotal)} → agora {formatMoney(review.item.total)}
                  </span>
                )}
                {review.kind === 'possivel_duplicidade' && related && (
                  <span className="mt-1 block rounded-lg bg-[#f5f8fc] px-2 py-1 text-[12px] text-ink-soft">
                    Taxa cadastrada à mão: <strong className="font-semibold text-ink">{related.description}</strong> · vence {formatDate(related.dueDate)} · {formatMoney(related.amount)} · {FEE_STATUS_LABEL[related.status]}
                  </span>
                )}
                <p className="mt-1.5 text-[11.5px] text-muted">{FEE_REVIEW_HELP[review.kind]}</p>
                {canWrite && (
                  <div className="mt-2 flex flex-wrap justify-end gap-2">
                    {FEE_REVIEW_ACTIONS[review.kind].map(({ action, label, primary }) => (
                      <Button
                        key={action}
                        size="sm"
                        variant={primary ? 'primary' : 'secondary'}
                        loading={busy === `${review.id}:${action}`}
                        disabled={!!busy && busy !== `${review.id}:${action}`}
                        onClick={() => resolve(review, action)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}
