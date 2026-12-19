import { describe, expect, it } from 'vitest'
import { MANUAL_FEE_FIELDS } from '@/data/mock/demo-portal'
import { importSummary, isRobotOnline, normalizeRegistration, planPortalImport, portalFeeFields, portalFeeLabel, searchBlockReason } from './portal-fees'
import type { CompanyFee, FeeReview, PortalFeeItem } from './types'

// Cenário da gravação, com dados fictícios: exercício 2026 → licença de operação (parcela 3) e TLFF (parcela 1).
const LIC_3: PortalFeeItem = { taxName: 'TAXA LICENCA OPERACAO', fiscalYear: 2026, installment: '3', entryCode: '0004471', dueDate: '2026-09-10', launchedAmount: 520, updatedAmount: 560.12, chargesAmount: 41.38, total: 601.5, daysOverdue: 100, municipalStatus: 'ABERTO' }
const TLFF_1: PortalFeeItem = { taxName: 'TLFF', fiscalYear: 2026, installment: '1', entryCode: '0009102', dueDate: '2026-03-10', launchedAmount: 130, updatedAmount: 139.4, chargesAmount: 9.41, total: 148.81, daysOverdue: 284, municipalStatus: 'ABERTO' }
const LIC_4_2027: PortalFeeItem = { taxName: 'TAXA LICENCA OPERACAO', fiscalYear: 2027, installment: '4', entryCode: '0004472', dueDate: '2027-01-10', total: 520 }
const REG = '001.234-5'
const NAMES = ['TAXA LICENCA OPERACAO', 'TLFF']

function fee(extra: Partial<CompanyFee>): CompanyFee {
  return {
    id: crypto.randomUUID(),
    companyId: 'c1',
    companyLicenseId: null,
    description: 'x',
    amount: null,
    dueDate: '2026-01-01',
    status: 'a_enviar',
    sentAt: null,
    paidAt: null,
    notes: null,
    fileName: null,
    mimeType: null,
    sizeBytes: null,
    storagePath: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...MANUAL_FEE_FIELDS,
    ...extra,
  }
}

/** Taxa da Prefeitura como ficaria gravada a partir do item. */
function imported(item: PortalFeeItem, extra: Partial<CompanyFee> = {}): CompanyFee {
  return fee({
    ...portalFeeFields({ ...item, municipalRegistration: normalizeRegistration(REG) }),
    description: portalFeeLabel(item.taxName!, item.fiscalYear!, item.installment!),
    amount: item.total!,
    dueDate: item.dueDate!,
    ...extra,
  })
}

const plan = (items: PortalFeeItem[], fees: CompanyFee[] = [], opts: { years?: number[] | null; complete?: boolean; reviews?: Pick<FeeReview, 'kind' | 'itemKey' | 'status'>[] } = {}) =>
  planPortalImport({ job: { fiscalYears: opts.years === undefined ? [2026] : opts.years }, registration: REG, items, complete: opts.complete ?? true, fees, reviews: opts.reviews ?? [], acceptedNames: NAMES })

describe('importação do extrato da Prefeitura', () => {
  it('gravação: 2026 inclui as 2 taxas (R$ 750,31 no total) e deixa a parcela de 2027 fora', () => {
    const p = plan([LIC_3, TLFF_1, LIC_4_2027])
    expect(p.result).toMatchObject({ included: 2, outsideFilter: 1, review: 0, read: 3 })
    expect(p.inserts.reduce((s, i) => s + (i.total ?? 0), 0).toFixed(2)).toBe('750.31')
    expect(p.inserts.every((i) => i.municipalRegistration === '0012345')).toBe(true)
  })

  it('repetir a busca não duplica; mudança de valor atualiza só os dados da Prefeitura', () => {
    const fees = [imported(LIC_3), imported(TLFF_1)]
    expect(plan([LIC_3, TLFF_1], fees).result).toMatchObject({ included: 0, kept: 2, updated: 0 })
    const changed = plan([LIC_3, { ...TLFF_1, total: 152 }], fees)
    expect(changed.result).toMatchObject({ updated: 1, kept: 1, review: 0 })
    expect(changed.updates[0]?.item.total).toBe(152)
  })

  it('valor mudou depois do envio ao cliente → revisão; taxa que sumiu numa busca completa → revisão (nunca "paga")', () => {
    const fees = [imported(LIC_3), imported(TLFF_1, { status: 'enviada', sentAt: '2026-12-01' })]
    const p = plan([{ ...TLFF_1, total: 152 }], fees)
    expect(p.reviews.map((r) => r.kind).sort()).toEqual(['sumiu_do_extrato', 'valor_alterado_apos_envio'])
    expect(p.reviews.find((r) => r.kind === 'valor_alterado_apos_envio')?.item.previousTotal).toBe(148.81)
  })

  it('consulta incompleta não aponta taxa sumida; taxa já paga também não', () => {
    expect(plan([], [imported(LIC_3)], { complete: false }).result.review).toBe(0)
    expect(plan([], [imported(LIC_3, { status: 'paga', paidAt: '2026-12-01' })]).result.review).toBe(0)
  })

  it('tributo fora da lista, identificação incompleta e possível duplicidade com taxa manual vão para revisão', () => {
    const manual = fee({ description: 'TLFF 2ª parcela', amount: 99.9, dueDate: '2026-08-10' })
    const p = plan(
      [
        { taxName: 'TAXA DE PUBLICIDADE', fiscalYear: 2026, installment: '1', entryCode: '0007000', dueDate: '2026-05-10', total: 80 },
        { taxName: 'TLFF', fiscalYear: 2026, installment: '2', entryCode: '0009103', dueDate: '2026-08-10', total: 99.9 },
        { taxName: 'TLFF', fiscalYear: 2026, dueDate: '2026-11-10', total: 60 },
      ],
      [manual],
    )
    expect(p.result).toMatchObject({ included: 0, review: 3 })
    expect(p.reviews.map((r) => r.kind).sort()).toEqual(['identificador_insuficiente', 'possivel_duplicidade', 'tributo_desconhecido'])
    expect(p.reviews.find((r) => r.kind === 'possivel_duplicidade')?.feeId).toBe(manual.id)
  })

  it('decisão anterior não volta para a revisão; item ainda pendente continua contando', () => {
    const unknown: PortalFeeItem = { taxName: 'TAXA DE PUBLICIDADE', fiscalYear: 2026, installment: '1', entryCode: '0007000', dueDate: '2026-05-10', total: 80 }
    const key = '0012345|0007000|2026|1'
    expect(plan([unknown], [], { reviews: [{ kind: 'tributo_desconhecido', itemKey: key, status: 'descartada' }] }).result).toMatchObject({ review: 0, kept: 1 })
    const pending = plan([unknown], [], { reviews: [{ kind: 'tributo_desconhecido', itemKey: key, status: 'pendente' }] })
    expect(pending.result.review).toBe(1)
    expect(pending.reviews).toHaveLength(0)
  })

  it('"Todos" os exercícios importa também 2027; lançamento repetido no mesmo extrato conta uma vez', () => {
    expect(plan([LIC_3, TLFF_1, LIC_4_2027], [], { years: null }).result.included).toBe(3)
    expect(plan([LIC_3, LIC_3]).result).toMatchObject({ included: 1, kept: 1 })
  })

  it('campo ausente continua ausente (não vira zero)', () => {
    const p = plan([{ ...LIC_3, launchedAmount: undefined, chargesAmount: undefined }])
    expect(p.inserts[0]).not.toHaveProperty('launchedAmount')
    expect(portalFeeFields(p.inserts[0]!).chargesAmount).toBeNull()
  })
})

describe('textos da busca', () => {
  it('resumo: sem débitos, nada no filtro e contagem', () => {
    expect(importSummary({ included: 0, updated: 0, kept: 0, review: 0, outsideFilter: 0, read: 0, complete: true })).toBe('Sem débitos no extrato')
    expect(importSummary({ included: 0, updated: 0, kept: 0, review: 0, outsideFilter: 2, read: 2, complete: true })).toBe('Nenhuma taxa nos exercícios escolhidos')
    expect(importSummary({ included: 2, updated: 0, kept: 1, review: 1, outsideFilter: 0, read: 4, complete: true })).toBe('2 incluída(s) · 0 atualizada(s) · 1 mantida(s) · 1 para revisão')
  })

  it('empresa sem senha ou com a senha recusada não entra na busca', () => {
    expect(searchBlockReason(undefined)).toMatch(/não configurada/)
    expect(searchBlockReason('senha_recusada')).toMatch(/recusou/)
    expect(searchBlockReason('pronta')).toBeNull()
    expect(searchBlockReason('intervencao')).toBeNull()
  })

  it('robô ligado = falou com o sistema nos últimos 2 minutos', () => {
    const now = Date.parse('2026-12-19T20:20:00Z')
    expect(isRobotOnline({ lastSeenAt: '2026-12-19T20:19:30Z' }, now)).toBe(true)
    expect(isRobotOnline({ lastSeenAt: '2026-12-19T20:17:59Z' }, now)).toBe(false)
    expect(isRobotOnline({ lastSeenAt: null }, now)).toBe(false) // ativado, mas nunca ligado
    expect(isRobotOnline(undefined, now)).toBe(false) // nenhum robô ativado
  })

  it('inscrição municipal: tira a pontuação e preserva os zeros', () => {
    expect(normalizeRegistration(' 001.234-5 ')).toBe('0012345')
    expect(normalizeRegistration('ab-12')).toBe('AB12')
  })
})
