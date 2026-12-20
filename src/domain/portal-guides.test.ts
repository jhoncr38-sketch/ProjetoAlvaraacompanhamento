import { describe, expect, it } from 'vitest'
import { canRequestGuide, dateInTeresina, guideCandidates, isGuideOpen, latestGuideByFee, previewTotals, weekendInTeresina } from './portal-guides'
import type { CompanyFee, PortalGuide } from './types'

const fee = (id: string, extra: Partial<CompanyFee> = {}) =>
  ({ id, companyId: 'c1', origin: 'prefeitura', status: 'a_enviar', municipalRegistration: '0012345', fiscalYear: 2026, taxName: 'TLFF', dueDate: '2026-03-10', ...extra }) as CompanyFee

const guide = (id: string, feeIds: string[], status: PortalGuide['status'], createdAt: string) => ({ id, feeIds, status, createdAt }) as PortalGuide

describe('guias da Prefeitura (tela)', () => {
  it('guia em uso trava a taxa; emitida, pendente ou cancelada liberam uma guia nova', () => {
    expect(['conferindo', 'aguardando_confirmacao', 'emitindo', 'incerta'].every((s) => isGuideOpen(s as PortalGuide['status']))).toBe(true)
    expect(canRequestGuide(fee('a'), undefined)).toBe(true)
    expect(canRequestGuide(fee('a'), { status: 'incerta' })).toBe(false)
    expect(canRequestGuide(fee('a'), { status: 'pendente' })).toBe(true)
    expect(canRequestGuide(fee('a', { status: 'paga' }), undefined)).toBe(false)
    expect(canRequestGuide(fee('a', { origin: 'manual' }), undefined)).toBe(false)
  })

  it('a guia mais recente de cada taxa vale', () => {
    const map = latestGuideByFee([guide('velha', ['a', 'b'], 'cancelada', '2026-12-01T10:00:00Z'), guide('nova', ['a'], 'emitida', '2026-12-10T10:00:00Z')])
    expect(map.get('a')?.id).toBe('nova')
    expect(map.get('b')?.id).toBe('velha')
  })

  it('só entram na mesma guia taxas da mesma empresa e inscrição, livres e não pagas', () => {
    const seed = fee('a')
    const fees = [seed, fee('b', { municipalRegistration: '001234-5' }), fee('c', { municipalRegistration: '999' }), fee('d', { companyId: 'c2' }), fee('e', { status: 'paga' }), fee('f')]
    const guides = latestGuideByFee([guide('g', ['f'], 'aguardando_confirmacao', '2026-12-10T10:00:00Z')])
    expect(guideCandidates(fees, seed, guides).map((f) => f.id)).toEqual(['a', 'b'])
  })

  it('fim de semana e dia em Teresina (UTC-3)', () => {
    expect(weekendInTeresina(new Date('2026-12-19T15:00:00Z'))).toBe('sábado')
    expect(weekendInTeresina(new Date('2026-12-21T02:00:00Z'))).toBe('domingo') // 23h de domingo em Teresina
    expect(weekendInTeresina(new Date('2026-12-21T12:00:00Z'))).toBeNull()
    expect(dateInTeresina('2026-12-21T02:00:00Z')).toBe('2026-12-20')
  })

  it('totais da prévia: débitos, emolumento e total com emolumento', () => {
    const base = { items: [], count: 2, guides: 1, emolument: 3.88, readAt: null }
    expect(previewTotals({ preview: { ...base, total: 1121.5, rowsTotal: 1121.5, includesEmolument: false } })).toEqual({ debts: 1121.5, emolument: 3.88, withEmolument: 1125.38 })
    expect(previewTotals({ preview: { ...base, total: 1125.38, rowsTotal: null, includesEmolument: true } })).toEqual({ debts: 1121.5, emolument: 3.88, withEmolument: 1125.38 })
    expect(previewTotals({ preview: null }).debts).toBeNull()
  })
})
