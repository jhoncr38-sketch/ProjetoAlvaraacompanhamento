import { describe, expect, it } from 'vitest'
import {
  NO_FEE_FILTERS,
  countFeeSituations,
  feeDatesError,
  feeDue,
  feeFacets,
  feePayment,
  feeSend,
  feeSituation,
  feeTitle,
  feeYear,
  filterFees,
  formatMoney,
  groupFeesByCompany,
  hasFeeFilters,
  parseMoney,
  sortFees,
  sumFees,
  taxDisplayName,
} from './fees'
import type { CompanyFee, FeeStatus } from './types'

const TODAY = '2026-12-19'
const fee = (status: FeeStatus, dueDate: string, extra: { paidAt?: string | null; amount?: number | null } = {}) => ({
  status,
  dueDate,
  paidAt: extra.paidAt ?? null,
  amount: extra.amount ?? null,
})

describe('situação da taxa', () => {
  it('taxa não paga que passou do vencimento fica "vencida", tenha sido enviada ou não', () => {
    expect(feeSituation(fee('a_enviar', '2026-12-18'), TODAY)).toBe('vencida')
    expect(feeSituation(fee('enviada', '2026-12-01'), TODAY)).toBe('vencida')
  })

  it('vence hoje ainda não é vencida; paga nunca vence', () => {
    expect(feeSituation(fee('a_enviar', TODAY), TODAY)).toBe('a_enviar')
    expect(feeSituation(fee('enviada', '2027-01-10'), TODAY)).toBe('enviada')
    expect(feeSituation(fee('paga', '2026-01-01', { paidAt: '2025-12-30' }), TODAY)).toBe('paga')
  })

  it('conta cada taxa numa única situação', () => {
    const counts = countFeeSituations([fee('a_enviar', '2026-12-01'), fee('a_enviar', '2027-01-01'), fee('enviada', '2027-01-01'), fee('paga', '2026-11-01')], TODAY)
    expect(counts).toEqual({ vencida: 1, a_enviar: 1, enviada: 1, paga: 1, total: 4 })
  })

  it('ordena vencidas, a enviar e enviadas pelo vencimento; pagas por último, a mais recente primeiro', () => {
    const list = [
      { id: 'paga-antiga', ...fee('paga', '2026-10-01', { paidAt: '2026-09-28' }) },
      { id: 'enviada', ...fee('enviada', '2027-01-05') },
      { id: 'a-enviar-depois', ...fee('a_enviar', '2027-02-01') },
      { id: 'paga-recente', ...fee('paga', '2026-12-10', { paidAt: '2026-12-09' }) },
      { id: 'vencida', ...fee('enviada', '2026-12-10') },
      { id: 'a-enviar-antes', ...fee('a_enviar', '2027-01-02') },
    ]
    expect(sortFees(list, TODAY).map((f) => f.id)).toEqual(['vencida', 'a-enviar-antes', 'a-enviar-depois', 'enviada', 'paga-recente', 'paga-antiga'])
  })
})

describe('valores', () => {
  it('lê valores no jeito brasileiro e no jeito com ponto', () => {
    expect(parseMoney('1.234,56')).toBe(1234.56)
    expect(parseMoney('1234,5')).toBe(1234.5)
    expect(parseMoney('R$ 80')).toBe(80)
    expect(parseMoney('1.500')).toBe(1500)
    expect(parseMoney('1234.56')).toBe(1234.56)
    expect(parseMoney('  ')).toBeNull()
    expect(parseMoney('abc')).toBeNaN()
    expect(parseMoney('-10')).toBeNaN()
    expect(parseMoney('10,123')).toBeNaN()
  })

  it('formata em reais e soma só as taxas com valor', () => {
    expect(formatMoney(1234.5).replace(/\s/g, ' ')).toBe('R$ 1.234,50')
    expect(formatMoney(null)).toBe('—')
    expect(sumFees([{ amount: 80 }, { amount: null }, { amount: 19.9 }])).toBeCloseTo(99.9)
  })
})

describe('datas de envio e pagamento', () => {
  it('exige a data de envio para "Enviada" e a de pagamento para "Paga"', () => {
    expect(feeDatesError({ status: 'a_enviar', sentAt: null, paidAt: null })).toBeNull()
    expect(feeDatesError({ status: 'enviada', sentAt: null, paidAt: null })).toMatch(/envio/)
    expect(feeDatesError({ status: 'paga', sentAt: '2026-12-01', paidAt: null })).toMatch(/pagamento/)
    expect(feeDatesError({ status: 'paga', sentAt: null, paidAt: '2026-12-01' })).toBeNull()
  })

  it('pagamento não pode ser antes do envio', () => {
    expect(feeDatesError({ status: 'paga', sentAt: '2026-12-10', paidAt: '2026-12-09' })).toMatch(/antes do envio/)
    expect(feeDatesError({ status: 'paga', sentAt: '2026-12-10', paidAt: '2026-12-10' })).toBeNull()
  })
})

describe('tela de Taxas: nome, colunas e filtros', () => {
  const row = (extra: Partial<CompanyFee>): CompanyFee =>
    ({
      id: extra.id ?? 'f',
      companyId: 'c1',
      description: 'Taxa',
      origin: 'manual',
      taxName: null,
      fiscalYear: null,
      dueDate: '2026-12-30',
      status: 'a_enviar',
      sentAt: null,
      paidAt: null,
      amount: 10,
      ...extra,
    }) as CompanyFee

  it('dá nome legível aos tributos da Prefeitura e mantém a descrição das taxas à mão', () => {
    expect(taxDisplayName('TAXA LICENCA OPERACAO')).toBe('Licença de Operação')
    expect(taxDisplayName('TLFF')).toBe('TLFF')
    expect(taxDisplayName('TAXA DE PUBLICIDADE')).toBe('Taxa de Publicidade')
    expect(feeTitle(row({ origin: 'prefeitura', taxName: 'TLFF', description: 'TLFF 2024 · parcela 1' }))).toBe('TLFF')
    expect(feeTitle(row({ description: 'Taxa do Alvará' }))).toBe('Taxa do Alvará')
    expect(feeYear(row({ fiscalYear: 2023, dueDate: '2024-01-10' }))).toBe(2023)
    expect(feeYear(row({ dueDate: '2027-01-10' }))).toBe(2027)
  })

  it('vencimento, envio e pagamento de cada taxa', () => {
    expect(feeDue(row({ dueDate: '2026-12-18' }), TODAY)).toBe('vencida')
    expect(feeDue(row({ dueDate: '2026-12-19' }), TODAY)).toBe('a_vencer')
    expect(feeDue(row({ status: 'paga', dueDate: '2026-01-01' }), TODAY)).toBeNull()
    expect(feeSend(row({}))).toBe('a_enviar')
    expect(feeSend(row({ status: 'enviada', sentAt: '2026-12-01' }))).toBe('enviada')
    expect(feeSend(row({ status: 'paga', sentAt: '2026-12-01' }))).toBe('enviada')
    expect(feeSend(row({ status: 'paga' }))).toBeNull()
    expect(feePayment(row({ status: 'paga' }))).toBe('paga')
    expect(feePayment(row({ status: 'enviada' }))).toBe('em_aberto')
  })

  it('filtra e conta cada opção levando em conta os outros filtros', () => {
    const fees = [
      row({ id: 'a', fiscalYear: 2023, dueDate: '2023-12-30' }),
      row({ id: 'b', fiscalYear: 2024, dueDate: '2024-12-30', status: 'enviada', sentAt: '2024-12-01' }),
      row({ id: 'c', fiscalYear: 2026, dueDate: '2026-12-30' }),
      row({ id: 'd', fiscalYear: 2024, dueDate: '2024-06-30', status: 'paga', sentAt: '2024-06-01', paidAt: '2024-06-10' }),
    ]
    expect(filterFees(fees, { ...NO_FEE_FILTERS, due: 'vencida' }, TODAY).map((f) => f.id)).toEqual(['a', 'b'])
    expect(filterFees(fees, { ...NO_FEE_FILTERS, year: 2024, payment: 'em_aberto' }, TODAY).map((f) => f.id)).toEqual(['b'])
    const facets = feeFacets(fees, { ...NO_FEE_FILTERS, year: 2024 }, TODAY)
    expect(facets.years).toEqual([
      { value: 2026, count: 1 },
      { value: 2024, count: 2 },
      { value: 2023, count: 1 },
    ])
    expect(facets.payment).toEqual({ em_aberto: 1, paga: 1 })
    expect(facets.send).toEqual({ a_enviar: 0, enviada: 2 })
    expect(hasFeeFilters(NO_FEE_FILTERS)).toBe(false)
  })

  it('agrupa por empresa: mais vencidas primeiro, depois pelo nome', () => {
    const fees = [
      row({ id: 'a', companyId: 'z', dueDate: '2026-12-30', amount: 5 }),
      row({ id: 'b', companyId: 'y', dueDate: '2026-01-01', amount: 7 }),
      row({ id: 'c', companyId: 'x', dueDate: '2026-12-30', amount: null }),
    ]
    const names: Record<string, string> = { x: 'Alfa', y: 'Zeta', z: 'Beta' }
    const groups = groupFeesByCompany(fees, TODAY, (id) => names[id]!)
    expect(groups.map((g) => g.companyId)).toEqual(['y', 'x', 'z'])
    expect(groups[0]).toMatchObject({ total: 7, overdue: 1 })
  })
})
