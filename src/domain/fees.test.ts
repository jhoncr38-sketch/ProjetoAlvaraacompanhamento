import { describe, expect, it } from 'vitest'
import { countFeeSituations, feeDatesError, feeSituation, formatMoney, parseMoney, sortFees, sumFees } from './fees'
import type { FeeStatus } from './types'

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
