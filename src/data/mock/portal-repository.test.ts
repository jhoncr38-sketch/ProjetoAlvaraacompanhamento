import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDemoDatabase } from '@/data/mock/demo-seed'
import { createMockDataSource } from '@/data/mock/mock-data-source'
import { MOCK_DB_VERSION } from '@/data/mock/mock-db'
import type { DataSource } from '@/data/types'
import { sealSecret } from '@/lib/seal'

const TODAY = '2026-12-19'
let ds: DataSource

async function readyCompanies() {
  const access = await ds.portal.listAccess()
  return access.filter((a) => a.status === 'pronta').map((a) => a.companyId)
}

async function waitBatch(batchId: string) {
  await vi.waitFor(
    async () => {
      const jobs = await ds.portal.listJobs({ batchId })
      expect(jobs.every((j) => ['concluida', 'falhou', 'cancelada'].includes(j.status))).toBe(true)
    },
    { timeout: 4000, interval: 20 },
  )
  return ds.portal.listJobs({ batchId })
}

beforeEach(() => {
  ds = createMockDataSource({ latencyMs: 0, storage: null, today: () => TODAY, robotStepMs: 0 })
})

describe('busca de taxas na Prefeitura (demonstração, robô simulado)', () => {
  it('a demonstração traz um robô, empresas com senha e uma com a senha recusada', async () => {
    expect((await ds.portal.listRobots())[0]).toMatchObject({ active: true })
    const access = await ds.portal.listAccess()
    expect(access.filter((a) => a.status === 'pronta').length).toBeGreaterThanOrEqual(3)
    expect(access.some((a) => a.status === 'senha_recusada')).toBe(true)
  })

  it('busca uma empresa: importa as taxas do exercício, registra o resultado e não duplica ao repetir', async () => {
    const [companyId] = await readyCompanies()
    const batch = await ds.portal.requestJobs([companyId!], [2026])
    const [job] = await waitBatch(batch)
    expect(job).toMatchObject({ status: 'concluida', fiscalYears: [2026] })
    expect(job!.result).toMatchObject({ included: 3, outsideFilter: 1, review: 1, complete: true })
    expect(job!.municipalRegistration).toMatch(/^\d+$/)
    const fees = (await ds.fees.list({ companyId })).filter((f) => f.origin === 'prefeitura')
    expect(fees).toHaveLength(3)
    expect(fees.every((f) => f.status === 'a_enviar' && f.fiscalYear === 2026 && f.entryCode)).toBe(true)
    expect((await ds.portal.listAccess()).find((a) => a.companyId === companyId)?.lastSuccessAt).toBeTruthy()

    const again = await waitBatch(await ds.portal.requestJobs([companyId!], [2026]))
    expect(again[0]!.result).toMatchObject({ included: 0, kept: 3, review: 1 })
    expect((await ds.fees.list({ companyId })).filter((f) => f.origin === 'prefeitura')).toHaveLength(3)
  })

  it('várias empresas em sequência: a que cai em verificação (CAPTCHA) falha com "Intervenção necessária" e as outras seguem', async () => {
    const ready = await readyCompanies()
    const jobs = await waitBatch(await ds.portal.requestJobs(ready, null))
    const failed = jobs.filter((j) => j.status === 'falhou')
    expect(failed).toHaveLength(1)
    expect(failed[0]!.message).toMatch(/Intervenção necessária/)
    expect(failed[0]!.failedStep).toMatch(/senha/)
    expect(jobs.filter((j) => j.status === 'concluida')).toHaveLength(ready.length - 1)
    expect((await ds.portal.listAccess()).find((a) => a.companyId === failed[0]!.companyId)?.status).toBe('intervencao')
  })

  it('cancelar o lote tira da fila o que não começou', async () => {
    ds = createMockDataSource({ latencyMs: 0, storage: null, today: () => TODAY, robotStepMs: 30 })
    const ready = await readyCompanies()
    const batch = await ds.portal.requestJobs(ready.slice(0, 3), [2026])
    await ds.portal.cancelBatch(batch)
    const jobs = await waitBatch(batch)
    expect(jobs.filter((j) => j.status === 'cancelada').length).toBeGreaterThanOrEqual(2)
    expect(jobs.filter((j) => j.status === 'concluida').length).toBeLessThanOrEqual(1)
  })

  it('não busca empresa sem senha, com a senha recusada ou que já está em busca', async () => {
    const access = await ds.portal.listAccess()
    const without = (await ds.companies.list()).find((c) => !access.some((a) => a.companyId === c.id))!
    await expect(ds.portal.requestJobs([without.id], null)).rejects.toThrow(/não configurada/)
    const refused = access.find((a) => a.status === 'senha_recusada')!
    await expect(ds.portal.requestJobs([refused.companyId], null)).rejects.toThrow(/recusou/)
    ds = createMockDataSource({ latencyMs: 0, storage: null, today: () => TODAY, robotStepMs: 50 })
    const [companyId] = await readyCompanies()
    await ds.portal.requestJobs([companyId!], null)
    await expect(ds.portal.requestJobs([companyId!], null)).rejects.toThrow(/em andamento/)
  })

  it('senha trancada no navegador com a chave das senhas: status "pronta" e a senha não fica guardada', async () => {
    const key = (await ds.portal.getSecretKey())!
    const access = await ds.portal.listAccess()
    const company = (await ds.companies.list()).find((c) => !access.some((a) => a.companyId === c.id))!
    const sealed = await sealSecret(key.publicKey, 'senha-ficticia-123')
    expect(sealed).not.toContain('senha-ficticia')
    expect((await ds.portal.setSecret(company.id, key.id, sealed)).status).toBe('pronta')
    await expect(ds.portal.setSecret(company.id, 'chave-antiga', sealed)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const store = new Map<string, string>()
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } as unknown as Storage
    const persisted = createMockDataSource({ latencyMs: 0, storage, today: () => TODAY, robotStepMs: 0 })
    await persisted.portal.setSecret((await persisted.companies.list())[0]!.id, key.id, sealed)
    expect([...store.values()].join()).not.toContain(sealed)
  })

  it('desativar um computador não apaga as senhas; recomeçar a chave apaga (só administrador)', async () => {
    const [robot] = await ds.portal.listRobots()
    expect(robot).toMatchObject({ active: true, keyReady: true })
    const ready = (await ds.portal.listAccess()).filter((a) => a.status !== 'sem_senha').length
    expect(ready).toBeGreaterThan(0)
    await ds.demo!.switchUser('contador')
    await expect(ds.portal.resetSecretKey(robot!.id)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await ds.demo!.switchUser('administrador')
    await ds.portal.resetSecretKey(robot!.id)
    const after = await ds.portal.listAccess()
    expect(after.every((a) => a.status === 'sem_senha')).toBe(true)
    expect(after.some((a) => /recomeçada/.test(a.lastMessage ?? ''))).toBe(true)
    await ds.portal.deactivateRobot(robot!.id)
    expect((await ds.portal.listRobots())[0]).toMatchObject({ active: false })
  })

  it('só o administrador configura a senha; perfil Consulta não busca nem revisa', async () => {
    const key = (await ds.portal.getSecretKey())!
    const [companyId] = await readyCompanies()
    const sealed = await sealSecret(key.publicKey, 'x')
    await ds.demo!.switchUser('contador')
    await expect(ds.portal.setSecret(companyId!, key.id, sealed)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await ds.demo!.switchUser('consulta')
    await expect(ds.portal.requestJobs([companyId!], null)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await ds.portal.listJobs()).toEqual([])
  })

  it('revisão: tributo fora da lista pode ser importado ou ignorado, e a decisão vale para as próximas buscas', async () => {
    const ready = await readyCompanies()
    await waitBatch(await ds.portal.requestJobs(ready, [2026]))
    const pending = await ds.portal.listReviews({ status: 'pendente' })
    const unknown = pending.filter((r) => r.kind === 'tributo_desconhecido')
    expect(unknown.length).toBeGreaterThan(0)
    const [first, second] = unknown
    await ds.portal.resolveReview(first!.id, 'importar')
    expect((await ds.fees.list({ companyId: first!.companyId })).some((f) => f.taxName === 'TAXA DE PUBLICIDADE')).toBe(true)
    await expect(ds.portal.resolveReview(first!.id, 'importar')).rejects.toThrow(/já foi revisado/)
    if (second) {
      await ds.portal.resolveReview(second.id, 'ignorar')
      const again = await waitBatch(await ds.portal.requestJobs([second.companyId], [2026]))
      expect(again[0]!.result?.review).toBe(0)
    }
  })

  it('taxa da Prefeitura: envio e pagamento mudam, valor e vencimento continuam os do extrato', async () => {
    const [companyId] = await readyCompanies()
    await waitBatch(await ds.portal.requestJobs([companyId!], [2026]))
    const fee = (await ds.fees.list({ companyId })).find((f) => f.origin === 'prefeitura')!
    const updated = await ds.fees.update(fee.id, { companyId: fee.companyId, companyLicenseId: null, description: 'outra', amount: 1, dueDate: '2030-01-01', status: 'enviada', sentAt: TODAY, paidAt: null, notes: 'WhatsApp' }, null)
    expect(updated).toMatchObject({ status: 'enviada', notes: 'WhatsApp', amount: fee.amount, dueDate: fee.dueDate, description: fee.description })
  })

  it('dados salvos na versão 7 ganham a busca e as guias da Prefeitura sem perder nada', async () => {
    const legacy = createDemoDatabase(TODAY) as unknown as Record<string, unknown>
    for (const key of ['portalRobots', 'portalAccess', 'portalJobs', 'feeReviews', 'demoPortalCaptcha', 'portalGuides', 'portalGuideFiles', 'portalStatements', 'portalStatementFiles']) delete legacy[key]
    legacy.companies = (legacy.companies as Record<string, unknown>[]).map(({ municipalRegistration: _m, ...c }) => c)
    ;(legacy.companies as { legalName: string }[])[0]!.legalName = 'Empresa Alterada Pelo Usuário'
    legacy.version = 7
    const store = new Map<string, string>([['alexandre-alvaras:demo-db', JSON.stringify(legacy)]])
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } as unknown as Storage
    const upgraded = createMockDataSource({ latencyMs: 0, storage, today: () => TODAY, robotStepMs: 0 })
    expect((await upgraded.companies.list())[0]?.legalName).toBe('Empresa Alterada Pelo Usuário')
    expect((await upgraded.portal.listRobots()).length).toBe(1)
    expect((await upgraded.portal.listAccess()).length).toBeGreaterThan(0)
    expect((await upgraded.fees.list()).every((f) => f.origin === 'manual')).toBe(true)
    expect(await upgraded.portal.listGuides()).toEqual([])
    expect((await upgraded.fees.list()).every((f) => f.portalGuideId === null)).toBe(true)
    expect(await upgraded.portal.listStatements()).toEqual([])
    expect(JSON.parse(store.get('alexandre-alvaras:demo-db')!).version).toBe(MOCK_DB_VERSION)
  })
})

describe('guia da Prefeitura (demonstração, robô simulado)', () => {
  async function prefeituraFees(day: string) {
    ds = createMockDataSource({ latencyMs: 0, storage: null, today: () => day, robotStepMs: 0 })
    const [companyId] = await readyCompanies()
    await waitBatch(await ds.portal.requestJobs([companyId!], [2026]))
    return (await ds.fees.list({ companyId })).filter((f) => f.origin === 'prefeitura')
  }

  async function waitGuide(id: string, status: string) {
    await vi.waitFor(
      async () => expect((await ds.portal.listGuides()).find((g) => g.id === id)?.status).toBe(status),
      { timeout: 4000, interval: 20 },
    )
    return (await ds.portal.listGuides()).find((g) => g.id === id)!
  }

  it('prévia, confirmação e PDF ligado às taxas; a situação das taxas não muda', async () => {
    const fees = await prefeituraFees('2026-12-21') // segunda-feira
    const ids = fees.slice(0, 2).map((f) => f.id)
    const guideId = await ds.portal.requestGuide(ids)
    const preview = await waitGuide(guideId, 'aguardando_confirmacao')
    expect(preview.preview).toMatchObject({ count: 2, emolument: 3.88 })
    expect(preview.preview!.rowsTotal).toBeCloseTo(fees[0]!.amount! + fees[1]!.amount!, 2)

    await ds.portal.confirmGuide(guideId)
    const done = await waitGuide(guideId, 'emitida')
    expect(done).toMatchObject({ checksOk: true })
    const file = await ds.portal.getGuideFile(guideId)
    expect(atob(file.contentBase64).startsWith('%PDF-')).toBe(true)
    const after = await ds.fees.list({ companyId: fees[0]!.companyId })
    expect(after.filter((f) => ids.includes(f.id)).every((f) => f.portalGuideId === guideId && f.status === 'a_enviar')).toBe(true)
    // Emitida não trava: dá para pedir outra guia das mesmas taxas (ex.: guia vencida).
    await expect(ds.portal.requestGuide(ids)).resolves.toBeTruthy()
  })

  it('no sábado a emissão fica "Não emitida" sem abrir o portal; conferir de novo refaz a prévia', async () => {
    const fees = await prefeituraFees('2026-12-19')
    const guideId = await ds.portal.requestGuide([fees[0]!.id])
    await waitGuide(guideId, 'aguardando_confirmacao')
    await ds.portal.confirmGuide(guideId)
    const pending = await waitGuide(guideId, 'pendente')
    expect(pending.message).toMatch(/sábado/)
    await expect(ds.portal.getGuideFile(guideId)).rejects.toThrow(/não tem PDF/)
    await ds.portal.recheckGuide(guideId)
    await waitGuide(guideId, 'aguardando_confirmacao')
  })

  it('travas: taxa manual, empresas diferentes, taxa paga e taxa já numa guia em uso', async () => {
    const fees = await prefeituraFees('2026-12-21')
    const all = await ds.fees.list()
    const manual = all.find((f) => f.origin === 'manual')!
    await expect(ds.portal.requestGuide([manual.id])).rejects.toThrow(/extrato da Prefeitura/)
    const otherCompany = all.find((f) => f.companyId !== fees[0]!.companyId)!
    await expect(ds.portal.requestGuide([fees[0]!.id, otherCompany.id])).rejects.toThrow(/mesma empresa/)

    const guideId = await ds.portal.requestGuide([fees[0]!.id])
    await waitGuide(guideId, 'aguardando_confirmacao')
    await expect(ds.portal.requestGuide([fees[0]!.id])).rejects.toThrow(/guia em andamento/)
    await ds.portal.cancelGuide(guideId)
    expect((await ds.portal.listGuides()).find((g) => g.id === guideId)?.status).toBe('cancelada')
    await expect(ds.portal.cancelGuide(guideId)).rejects.toThrow(/já terminou/)
  })
})

describe('extrato oficial da Prefeitura (demonstração, robô simulado)', () => {
  async function waitStatement(id: string) {
    await vi.waitFor(
      async () => expect((await ds.portal.listStatements()).find((s) => s.id === id)?.status).not.toBe('emitindo'),
      { timeout: 4000, interval: 20 },
    )
    return (await ds.portal.listStatements()).find((s) => s.id === id)!
  }

  it('pede o extrato, o robô devolve o PDF e também confere as taxas (sem duplicar)', async () => {
    const [companyId] = await readyCompanies()
    const portalFees = async () => (await ds.fees.list({ companyId: companyId! })).filter((f) => f.origin === 'prefeitura')
    const id = await ds.portal.requestStatement(companyId!)
    await expect(ds.portal.requestStatement(companyId!)).rejects.toThrow(/já está trabalhando/)
    const statement = await waitStatement(id)
    expect(statement).toMatchObject({ status: 'emitido', companyId })
    expect(statement.fileName).toMatch(/^extrato-prefeitura-.*\.pdf$/)
    const file = await ds.portal.getStatementFile(id)
    expect(atob(file.contentBase64).startsWith('%PDF-')).toBe(true)
    const job = (await ds.portal.listJobs({ companyId: companyId! })).find((j) => j.statementId === id)
    expect(job).toMatchObject({ kind: 'extrato', status: 'concluida' })
    expect(job?.result).toMatchObject({ complete: true, read: 5 })
    const first = await portalFees()
    expect(first.length).toBeGreaterThan(0)
    await waitStatement(await ds.portal.requestStatement(companyId!))
    expect((await portalFees()).length).toBe(first.length)
  })

  it('atualizar depois que o cliente pagou: a taxa sumida vai para a revisão e "Cliente pagou" marca paga com a data de hoje', async () => {
    let now = TODAY
    const local = createMockDataSource({ latencyMs: 0, storage: null, today: () => now, robotStepMs: 1 })
    const companyId = (await local.portal.listAccess()).find((a) => a.status === 'pronta')!.companyId
    const wait = async (id: string) =>
      vi.waitFor(async () => expect((await local.portal.listStatements()).find((s) => s.id === id)?.status).toBe('emitido'), { timeout: 4000, interval: 20 })
    await wait(await local.portal.requestStatement(companyId))
    const fees2026 = (await local.fees.list({ companyId })).filter((f) => f.origin === 'prefeitura' && f.fiscalYear === 2026)
    expect(fees2026.length).toBeGreaterThan(0)
    now = '2027-01-05' // os débitos de 2026 não aparecem mais no portal
    await wait(await local.portal.requestStatement(companyId))
    const reviews = (await local.portal.listReviews({ companyId, status: 'pendente' })).filter((r) => r.kind === 'sumiu_do_extrato')
    expect(reviews.map((r) => r.feeId)).toEqual(expect.arrayContaining(fees2026.map((f) => f.id)))
    expect((await local.fees.list({ companyId })).filter((f) => f.origin === 'prefeitura' && f.status === 'paga')).toEqual([])
    await local.portal.resolveReview(reviews[0]!.id, 'marcar_paga')
    const paid = (await local.fees.list({ companyId })).find((f) => f.id === reviews[0]!.feeId)
    expect(paid).toMatchObject({ status: 'paga', paidAt: '2027-01-05' })
  })

  it('empresa sem senha não pede; perfil Consulta não pede; extrato na fila pode ser cancelado', async () => {
    const access = await ds.portal.listAccess()
    const companies = await ds.companies.list()
    const noSecret = companies.find((c) => !access.some((a) => a.companyId === c.id && a.status !== 'sem_senha'))!
    await expect(ds.portal.requestStatement(noSecret.id)).rejects.toThrow(/senha da Prefeitura/)

    const slow = createMockDataSource({ latencyMs: 0, storage: null, today: () => TODAY, robotStepMs: 200 })
    const ready = (await slow.portal.listAccess()).filter((a) => a.status === 'pronta').map((a) => a.companyId)
    const id = await slow.portal.requestStatement(ready[0]!)
    await slow.portal.cancelStatement(id)
    expect((await slow.portal.listStatements())[0]?.status).toBe('cancelado')
    await expect(slow.portal.getStatementFile(id)).rejects.toThrow(/não tem PDF/)

    await ds.demo!.switchUser('consulta')
    await expect(ds.portal.requestStatement(ready[0]!)).rejects.toThrow()
  })
})
