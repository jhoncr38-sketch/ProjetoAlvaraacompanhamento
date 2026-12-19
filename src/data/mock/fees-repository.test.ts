import { beforeEach, describe, expect, it } from 'vitest'
import { AppError } from '@/data/errors'
import { createMockDataSource } from '@/data/mock/mock-data-source'
import type { DataSource, FeeInput } from '@/data/types'

const TODAY = '2026-12-19'
let ds: DataSource
let companyId: string
let otherCompanyId: string

function input(extra: Partial<FeeInput> = {}): FeeInput {
  return { companyId, companyLicenseId: null, description: 'TFF 2027', amount: 120.5, dueDate: '2027-01-15', status: 'a_enviar', sentAt: null, paidAt: null, notes: null, ...extra }
}

beforeEach(async () => {
  ds = createMockDataSource({ latencyMs: 0, storage: null, today: () => TODAY })
  const companies = await ds.companies.list()
  companyId = companies[0]!.id
  otherCompanyId = companies[1]!.id
})

describe('taxas das empresas (demonstração)', () => {
  it('a demonstração já traz taxas de exemplo em todas as situações', async () => {
    const statuses = new Set((await ds.fees.list()).map((f) => f.status))
    expect([...statuses].sort()).toEqual(['a_enviar', 'enviada', 'paga'])
  })

  it('cadastra, marca como enviada e depois como paga, registrando cada passo no histórico', async () => {
    const created = await ds.fees.create(input({ description: '  TFF 2027  ' }), null)
    expect(created).toMatchObject({ description: 'TFF 2027', status: 'a_enviar', amount: 120.5, fileName: null })
    expect((await ds.fees.list({ companyId })).some((f) => f.id === created.id)).toBe(true)
    expect((await ds.fees.list({ companyId: otherCompanyId })).some((f) => f.id === created.id)).toBe(false)

    const sent = await ds.fees.update(created.id, input({ status: 'enviada', sentAt: '2026-12-19' }), null)
    expect(sent).toMatchObject({ status: 'enviada', sentAt: '2026-12-19' })
    const paid = await ds.fees.update(created.id, input({ status: 'paga', sentAt: '2026-12-19', paidAt: '2026-12-20' }), null)
    expect(paid).toMatchObject({ status: 'paga', paidAt: '2026-12-20' })

    const log = (await ds.audit.list({ companyId })).filter((a) => a.recordId === created.id)
    expect(log.map((a) => a.action).sort()).toEqual(['insert', 'update', 'update'])
  })

  it('guarda a guia anexada e devolve o endereço para abrir', async () => {
    const file = new File(['%PDF-1.4 guia'], 'guia-tff.pdf', { type: 'application/pdf' })
    const created = await ds.fees.create(input(), file)
    expect(created).toMatchObject({ fileName: 'guia-tff.pdf', mimeType: 'application/pdf' })
    expect(await ds.fees.getFileUrl(created)).toMatch(/^data:application\/pdf;base64,/)
  })

  it('recusa datas incoerentes e licença de outra empresa', async () => {
    await expect(ds.fees.create(input({ status: 'enviada' }), null)).rejects.toThrow(/envio/)
    await expect(ds.fees.create(input({ status: 'paga', sentAt: '2026-12-10', paidAt: '2026-12-01' }), null)).rejects.toThrow(/antes do envio/)
    await expect(ds.fees.create(input({ description: '   ' }), null)).rejects.toBeInstanceOf(AppError)
    const otherLicense = (await ds.licenses.listByCompany(otherCompanyId))[0]!
    await expect(ds.fees.create(input({ companyLicenseId: otherLicense.id }), null)).rejects.toThrow(/licença/i)
  })

  it('perfil Consulta vê as taxas, mas não cadastra, altera nem exclui', async () => {
    const created = await ds.fees.create(input(), null)
    await ds.demo!.switchUser('consulta')
    expect((await ds.fees.list()).some((f) => f.id === created.id)).toBe(true)
    await expect(ds.fees.create(input(), null)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(ds.fees.update(created.id, input({ status: 'enviada', sentAt: TODAY }), null)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(ds.fees.remove(created.id)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('exclui a taxa', async () => {
    const created = await ds.fees.create(input(), null)
    await ds.fees.remove(created.id)
    expect((await ds.fees.list()).some((f) => f.id === created.id)).toBe(false)
  })
})
