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

// ---------------------------------------------------------------------------
// Tela de Taxas: nome amigável, colunas Vencimento / Envio / Pagamento e filtros.
// ---------------------------------------------------------------------------

/** Nomes do extrato da Prefeitura que ganham um nome mais legível. */
const TAX_DISPLAY_NAME: Record<string, string> = {
  'TAXA LICENCA OPERACAO': 'Licença de Operação',
  'TX REG FISC SANITARIA': 'Fiscalização Sanitária',
  TLFF: 'TLFF',
}

const LOWER_WORDS = new Set(['DE', 'DA', 'DO', 'DAS', 'DOS', 'E'])

/** "TAXA DE PUBLICIDADE" → "Taxa de Publicidade"; siglas sem vogal (TLFF, ISS) ficam em maiúsculas. */
export function taxDisplayName(taxName: string): string {
  const key = taxName.trim().toUpperCase().replace(/\s+/g, ' ')
  const known = TAX_DISPLAY_NAME[key]
  if (known) return known
  return key
    .split(' ')
    .map((word, i) => {
      if (i > 0 && LOWER_WORDS.has(word)) return word.toLowerCase()
      if (!/[AEIOU]/.test(word)) return word
      return word.charAt(0) + word.slice(1).toLowerCase()
    })
    .join(' ')
}

type FeeRow = Pick<CompanyFee, 'description' | 'origin' | 'taxName' | 'fiscalYear' | 'dueDate' | 'status' | 'sentAt'>

/** Nome curto da taxa na tabela: o tributo (com nome legível) nas da Prefeitura; a descrição nas cadastradas à mão. */
export function feeTitle(fee: Pick<FeeRow, 'description' | 'origin' | 'taxName'>): string {
  return fee.origin === 'prefeitura' && fee.taxName ? taxDisplayName(fee.taxName) : fee.description
}

/** Exercício da taxa: o do extrato, ou o ano do vencimento nas cadastradas à mão. */
export function feeYear(fee: Pick<FeeRow, 'fiscalYear' | 'dueDate'>): number {
  return fee.fiscalYear ?? Number(fee.dueDate.slice(0, 4))
}

export type FeeDue = 'vencida' | 'a_vencer'

/** Vencida ou a vencer; taxa paga não tem esse aviso (`null`). */
export function feeDue(fee: Pick<FeeRow, 'status' | 'dueDate'>, today: ISODate): FeeDue | null {
  if (fee.status === 'paga') return null
  return fee.dueDate < today ? 'vencida' : 'a_vencer'
}

export type FeeSend = 'a_enviar' | 'enviada'

/** Se a guia foi enviada ao cliente. Paga sem data de envio fica `null` (não se sabe). */
export function feeSend(fee: Pick<FeeRow, 'status' | 'sentAt'>): FeeSend | null {
  if (fee.sentAt || fee.status === 'enviada') return 'enviada'
  return fee.status === 'paga' ? null : 'a_enviar'
}

export type FeePayment = 'em_aberto' | 'paga'

export function feePayment(fee: Pick<FeeRow, 'status'>): FeePayment {
  return fee.status === 'paga' ? 'paga' : 'em_aberto'
}

/** Filtros da tela: `null` = todos. */
export interface FeeFilters {
  year: number | null
  due: FeeDue | null
  send: FeeSend | null
  payment: FeePayment | null
}

export const NO_FEE_FILTERS: FeeFilters = { year: null, due: null, send: null, payment: null }

export function hasFeeFilters(filters: FeeFilters): boolean {
  return Object.values(filters).some((v) => v !== null)
}

function matches(fee: FeeRow, filters: FeeFilters, today: ISODate, skip?: keyof FeeFilters): boolean {
  if (skip !== 'year' && filters.year !== null && feeYear(fee) !== filters.year) return false
  if (skip !== 'due' && filters.due !== null && feeDue(fee, today) !== filters.due) return false
  if (skip !== 'send' && filters.send !== null && feeSend(fee) !== filters.send) return false
  if (skip !== 'payment' && filters.payment !== null && feePayment(fee) !== filters.payment) return false
  return true
}

export function filterFees<T extends FeeRow>(fees: readonly T[], filters: FeeFilters, today: ISODate): T[] {
  return fees.filter((f) => matches(f, filters, today))
}

export interface FeeFacets {
  years: { value: number; count: number }[]
  due: Record<FeeDue, number>
  send: Record<FeeSend, number>
  payment: Record<FeePayment, number>
}

/** Quantas taxas cada opção de filtro mostraria, levando em conta os outros filtros já escolhidos. */
export function feeFacets(fees: readonly FeeRow[], filters: FeeFilters, today: ISODate): FeeFacets {
  const years = new Map<number, number>()
  const due: Record<FeeDue, number> = { vencida: 0, a_vencer: 0 }
  const send: Record<FeeSend, number> = { a_enviar: 0, enviada: 0 }
  const payment: Record<FeePayment, number> = { em_aberto: 0, paga: 0 }
  for (const fee of fees) {
    if (matches(fee, filters, today, 'year')) years.set(feeYear(fee), (years.get(feeYear(fee)) ?? 0) + 1)
    const d = feeDue(fee, today)
    if (d && matches(fee, filters, today, 'due')) due[d] += 1
    const s = feeSend(fee)
    if (s && matches(fee, filters, today, 'send')) send[s] += 1
    if (matches(fee, filters, today, 'payment')) payment[feePayment(fee)] += 1
  }
  return {
    years: [...years].map(([value, count]) => ({ value, count })).sort((a, b) => b.value - a.value),
    due,
    send,
    payment,
  }
}

export interface FeeGroup<T> {
  companyId: string
  fees: T[]
  total: number
  overdue: number
}

/** Taxas agrupadas por empresa: as com mais vencidas primeiro, depois pelo nome. Dentro do grupo, a ordem de `sortFees`. */
export function groupFeesByCompany<T extends Pick<CompanyFee, 'companyId' | 'status' | 'dueDate' | 'paidAt' | 'amount'>>(
  fees: readonly T[],
  today: ISODate,
  nameOf: (companyId: string) => string,
): FeeGroup<T>[] {
  const by = new Map<string, T[]>()
  for (const fee of fees) by.set(fee.companyId, [...(by.get(fee.companyId) ?? []), fee])
  return [...by]
    .map(([companyId, list]) => ({
      companyId,
      fees: sortFees(list, today),
      total: sumFees(list),
      overdue: list.filter((f) => feeDue(f, today) === 'vencida').length,
    }))
    .sort((a, b) => b.overdue - a.overdue || nameOf(a.companyId).localeCompare(nameOf(b.companyId), 'pt-BR'))
}
