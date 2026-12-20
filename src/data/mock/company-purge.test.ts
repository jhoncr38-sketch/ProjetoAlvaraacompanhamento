import { beforeEach, describe, expect, it } from 'vitest'
import { createMockDataSource } from '@/data/mock/mock-data-source'
import type { DataSource } from '@/data/types'

const TODAY = '2026-12-20'
let ds: DataSource

beforeEach(() => {
  ds = createMockDataSource({ latencyMs: 0, storage: null, today: () => TODAY })
})

/** Empresa da demonstração com mais histórico (consultas, taxas e alertas). */
async function companyWithHistory() {
  const companies = await ds.companies.list()
  const fees = await ds.fees.list()
  const consultations = await ds.consultations.list({})
  const alerts = await ds.alerts.list({})
  const score = (id: string) =>
    fees.filter((f) => f.companyId === id).length + consultations.filter((c) => c.companyId === id).length + alerts.filter((a) => a.companyId === id).length
  return [...companies].sort((a, b) => score(b.id) - score(a.id))[0]!
}

describe('excluir empresa com histórico (demonstração)', () => {
  it('mostra quanto será apagado e exclui a empresa com todo o histórico, deixando um resumo na auditoria', async () => {
    const company = await companyWithHistory()
    const counts = await ds.companies.historyCounts(company.id)
    expect(counts.licenses).toBeGreaterThan(0)
    expect(counts.consultations + counts.fees + counts.alerts).toBeGreaterThan(0)
    const others = (await ds.companies.list()).length - 1

    await expect(ds.companies.remove(company.id, 'apagar')).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(await ds.companies.get(company.id)).not.toBeNull()

    await ds.companies.remove(company.id, ' excluir ')
    expect(await ds.companies.get(company.id)).toBeNull()
    expect(await ds.companies.list()).toHaveLength(others)
    expect(await ds.licenses.listByCompany(company.id)).toHaveLength(0)
    expect(await ds.consultations.list({ companyId: company.id })).toHaveLength(0)
    expect((await ds.fees.list()).filter((f) => f.companyId === company.id)).toHaveLength(0)
    expect((await ds.alerts.list({})).filter((a) => a.companyId === company.id)).toHaveLength(0)

    const log = (await ds.audit.list({ companyId: company.id })).filter((a) => a.action === 'empresa_excluida_com_historico')
    expect(log).toHaveLength(1)
    expect(log[0]!.oldValues).toMatchObject({ razao_social: company.legalName, cnpj: company.cnpj, apagados: counts })
  })

  it('só o administrador exclui (nem vê o resumo)', async () => {
    const company = await companyWithHistory()
    await ds.demo!.switchUser('colaborador')
    await expect(ds.companies.historyCounts(company.id)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(ds.companies.remove(company.id, 'EXCLUIR')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await ds.companies.get(company.id)).not.toBeNull()
  })
})
