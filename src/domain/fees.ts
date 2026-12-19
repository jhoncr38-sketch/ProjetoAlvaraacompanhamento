import type { CompanyFee, FeeStatus, ISODate } from './types'

/** Situação exibida: a gravada, exceto quando a taxa não paga passou do vencimento. */
export type FeeSituation = 'a_enviar' | 'enviada' | 'vencida' | 'paga'

export const FEE_STATUS_LABEL: Record<FeeStatus, string> = {
  a_enviar: 'A enviar',
  enviada: 'Enviada',
  paga: 'Paga',
}

export const FEE_SITUATION_LABEL: Record<FeeSituation, string> = {
  a_enviar: 'A enviar',
  enviada: 'Enviada',
  vencida: 'Vencida',
  paga: 'Paga',
}

/** Ordem de prioridade: o que pede ação primeiro. */
export const FEE_SITUATIONS: readonly FeeSituation[] = ['vencida', 'a_enviar', 'enviada', 'paga']

type FeeState = Pick<CompanyFee, 'status' | 'dueDate'>

export function feeSituation(fee: FeeState, today: ISODate): FeeSituation {
  if (fee.status === 'paga') return 'paga'
  if (fee.dueDate < today) return 'vencida'
  return fee.status
}

export function countFeeSituations(fees: readonly FeeState[], today: ISODate): Record<FeeSituation, number> & { total: number } {
  const counts = { a_enviar: 0, enviada: 0, vencida: 0, paga: 0, total: fees.length }
  for (const fee of fees) counts[feeSituation(fee, today)] += 1
  return counts
}

/** Vencidas, a enviar e enviadas pelo vencimento mais próximo; pagas por último, as mais recentes primeiro. */
export function sortFees<T extends Pick<CompanyFee, 'status' | 'dueDate' | 'paidAt'>>(fees: readonly T[], today: ISODate): T[] {
  const rank = (f: T) => FEE_SITUATIONS.indexOf(feeSituation(f, today))
  return [...fees].sort((a, b) => {
    const byRank = rank(a) - rank(b)
    if (byRank !== 0) return byRank
    if (a.status === 'paga' && b.status === 'paga') return (b.paidAt ?? b.dueDate).localeCompare(a.paidAt ?? a.dueDate)
    return a.dueDate.localeCompare(b.dueDate)
  })
}

/** Soma dos valores informados (taxas sem valor não entram). */
export function sumFees(fees: readonly Pick<CompanyFee, 'amount'>[]): number {
  return fees.reduce((sum, f) => sum + (f.amount ?? 0), 0)
}

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

export function formatMoney(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : BRL.format(value)
}

/**
 * Lê um valor digitado em reais: "1.234,56", "1234,56", "1.500", "1234.56" ou "R$ 80".
 * Devolve `null` para campo vazio e `NaN` para texto que não é número.
 */
export function parseMoney(text: string): number | null {
  const clean = text.replace(/R\$|\s/g, '')
  if (!clean) return null
  const thousandsOnly = /^\d{1,3}(\.\d{3})+$/.test(clean)
  const normalized = clean.includes(',') || thousandsOnly ? clean.replace(/\./g, '').replace(',', '.') : clean
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return Number.NaN
  return Math.round(Number(normalized) * 100) / 100
}

/** Datas coerentes com a situação gravada. */
export function feeDatesError(input: Pick<CompanyFee, 'status' | 'sentAt' | 'paidAt'>): string | null {
  if (input.status === 'enviada' && !input.sentAt) return 'Informe a data de envio.'
  if (input.status === 'paga' && !input.paidAt) return 'Informe a data de pagamento.'
  if (input.sentAt && input.paidAt && input.paidAt < input.sentAt) return 'O pagamento não pode ser antes do envio.'
  return null
}
