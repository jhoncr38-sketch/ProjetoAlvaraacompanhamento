import { deserializeDb, serializeDb } from './compact-storage'
import type { AlertDraft } from '@/domain/alert-rules'
import { todayISO } from '@/domain/dates'
import { feeDatesError, formatMoney } from '@/domain/fees'
import { DEFAULT_PORTAL_TAX_NAMES, importSummary, isJobActive, normalizeRegistration, planPortalImport, portalFeeFields, portalFeeLabel, searchBlockReason } from '@/domain/portal-fees'
import { formatCnae, normalizeCnae } from '@/domain/format'
import { formatCnpj, normalizeCnpj } from '@/domain/cnpj'
import { can, type Permission } from '@/domain/permissions'
import type { Alert, AuditLog, Company, CompanyLicense, FeeReview, LicenseConsultation, PortalFeeItem, PortalFeeJob, PortalGuide, PortalGuidePreview, PortalStatement, UserProfile, UserRole } from '@/domain/types'
import { GUIDE_STATUS_LABEL, guideHasFile, isGuideOpen } from '@/domain/portal-guides'
import { STATEMENT_STATUS_LABEL } from '@/domain/portal-statements'
import { AppError } from '../errors'
import type {
  AlertFilter,
  CompanyHistoryCounts,
  CompanyInput,
  CompanyLicenseInput,
  ConsultationBundle,
  ConsultationFilter,
  DataSource,
  DocumentInput,
  FeeInput,
  SearchResult,
} from '../types'
import { addGuideDemo, addPortalDemo, addStatementDemo, DEMO_ROBOT_KEY, DEMO_SECRET_KEY_ID, demoGuidePdf, demoPortalExtract, demoRegistration, MANUAL_FEE_FIELDS } from './demo-portal'
import { addMissingCatalog, createDemoDatabase } from './demo-seed'
import { createDemoSimulationData } from './demo-simulation-seed'
import { createMockSimulationRepository } from './mock-simulation-repository'
import { MOCK_DB_VERSION, type MockDb, type StoredDocument, type StoredFee } from './mock-db'

const STORAGE_KEY = 'alexandre-alvaras:demo-db'
const MAX_DEMO_FILE_BYTES = 750 * 1024

export interface MockDataSourceOptions {
  /** Atraso artificial para exibir estados de carregamento como num servidor real. */
  latencyMs?: number
  storage?: Storage | null
  today?: () => string
  /** Tempo de cada etapa do robô simulado da Prefeitura (padrão 700 ms; 0 nos testes). */
  robotStepMs?: number
}

const uid = () => crypto.randomUUID()
const nowISO = () => new Date().toISOString()
const clone = <T>(value: T): T => structuredClone(value)
const asRecord = (value: object): Record<string, unknown> => ({ ...value })

function normalizeText(s: string) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

async function fileToDataUrl(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:${file.type || 'application/octet-stream'};base64,${btoa(binary)}`
}

/** Liga a coluna da Licença de Acessibilidade nos setores que ainda têm espaço (até 5 colunas). */
function showAccessibilityColumn(db: MockDb): MockDb {
  const type = db.licenseTypes.find((t) => t.code === 'acessibilidade')
  if (!type) return db
  const shown = (sectorId: string) => db.sectorLicenseRules.filter((r) => r.sectorId === sectorId && r.showInTable).length
  return {
    ...db,
    sectorLicenseRules: db.sectorLicenseRules.map((r) => (r.licenseTypeId === type.id && !r.showInTable && shown(r.sectorId) < 5 ? { ...r, showInTable: true } : r)),
  }
}

export function createMockDataSource(options: MockDataSourceOptions = {}): DataSource {
  const latency = options.latencyMs ?? 150
  const storage = options.storage === undefined ? defaultStorage() : options.storage
  const today = options.today ?? (() => todayISO())
  const robotStepMs = options.robotStepMs ?? 700
  const listeners = new Set<(user: UserProfile | null) => void>()

  function load(): MockDb {
    try {
      const raw = storage?.getItem(STORAGE_KEY)
      if (raw) {
        let parsed = deserializeDb<MockDb>(raw)
        // Até a v4: atualiza a base de regras da Simulação e preserva empresas, licenças, consultas e o
        // histórico de simulações já feito na demonstração.
        if (parsed.version >= 2 && parsed.version < 5) {
          const { simulationRuns: _runs, simulationApplications: _applications, ...rules } = createDemoSimulationData(parsed.licenseTypes)
          parsed = { ...parsed, ...rules, simulationRuns: parsed.simulationRuns ?? [], simulationApplications: parsed.simulationApplications ?? [], version: 5 }
        }
        // v5 → v6: Licença de Acessibilidade passa a aparecer na tabela dos setores (nada mais é alterado).
        if (parsed.version === 5) parsed = { ...showAccessibilityColumn(parsed), version: 6 }
        // v6 → v7: setores e licenças novos do catálogo e a lista de taxas (começa vazia).
        if (parsed.version === 6) parsed = { ...addMissingCatalog(parsed), fees: parsed.fees ?? [], version: 7 }
        // v7 → v8: busca de taxas na Prefeitura (inscrição municipal, acessos, buscas e revisão).
        if (parsed.version === 7) parsed = { ...addPortalDemo(parsed), version: 8 }
        // v8 → v9: guias da Prefeitura (começa sem nenhuma).
        if (parsed.version === 8) parsed = { ...addGuideDemo(parsed), version: 9 }
        // v9 → v10: extratos oficiais da Prefeitura (começa sem nenhum).
        if (parsed.version === 9) parsed = { ...addStatementDemo(parsed), version: 10 }
        if (parsed.version === MOCK_DB_VERSION) return parsed
      }
    } catch {
      // armazenamento indisponível ou corrompido: recomeça com o seed
    }
    return createDemoDatabase(today())
  }

  let db = load()

  function persist() {
    try {
      storage?.setItem(STORAGE_KEY, serializeDb(db))
    } catch (error) {
      console.warn('[demo] não foi possível salvar no navegador', error)
    }
  }
  persist()

  const wait = () => (latency > 0 ? new Promise<void>((r) => setTimeout(r, latency)) : Promise.resolve())

  function currentUser(): UserProfile {
    const user = db.users.find((u) => u.id === db.currentUserId)
    if (!user) throw new AppError('UNAUTHENTICATED', 'Sessão expirada.')
    return user
  }

  function authorize(permission: Permission) {
    if (!can(currentUser().role, permission)) {
      throw new AppError('FORBIDDEN', 'Seu perfil de acesso não permite esta operação.')
    }
  }

  function audit(entry: Pick<AuditLog, 'action' | 'tableName' | 'recordId' | 'companyId' | 'oldValues' | 'newValues'>) {
    const user = currentUser()
    db.audit.unshift({ id: uid(), occurredAt: nowISO(), userId: user.id, userName: user.fullName, origin: 'app', ...entry })
  }

  function diff(before: object, after: object) {
    const oldValues: Record<string, unknown> = {}
    const newValues: Record<string, unknown> = {}
    const b = before as Record<string, unknown>
    const a = after as Record<string, unknown>
    for (const key of Object.keys(a)) {
      if (JSON.stringify(b[key]) !== JSON.stringify(a[key])) {
        oldValues[key] = b[key]
        newValues[key] = a[key]
      }
    }
    return { oldValues, newValues, changed: Object.keys(newValues).length > 0 }
  }

  function findCompany(id: string): Company {
    const company = db.companies.find((c) => c.id === id)
    if (!company) throw new AppError('NOT_FOUND', 'Empresa não encontrada.')
    return company
  }

  function companyHistoryCounts(id: string): CompanyHistoryCounts {
    const n = (rows: { companyId: string | null }[]) => rows.filter((r) => r.companyId === id).length
    return {
      licenses: n(db.licenses),
      consultations: n(db.consultations),
      documents: n(db.documents),
      alerts: n(db.alerts),
      fees: n(db.fees),
      guides: n(db.portalGuides),
      statements: n(db.portalStatements),
      simulations: n(db.simulationRuns),
    }
  }

  function findLicense(id: string): CompanyLicense {
    const license = db.licenses.find((l) => l.id === id)
    if (!license) throw new AppError('NOT_FOUND', 'Licença não encontrada.')
    return license
  }

  function assertUniqueCnpj(cnpj: string, ignoreId?: string) {
    if (db.companies.some((c) => c.cnpj === cnpj && c.id !== ignoreId)) {
      throw new AppError('CONFLICT', 'Já existe uma empresa cadastrada com este CNPJ.')
    }
  }

  function ensureCnae(code: string) {
    const normalized = normalizeCnae(code)
    if (normalized.length === 7 && !db.cnaes.some((c) => normalizeCnae(c.code) === normalized)) {
      db.cnaes.push({ id: uid(), code: normalized, description: `CNAE ${formatCnae(normalized)}` })
    }
  }

  function latestSuccessful(companyLicenseId: string): LicenseConsultation | null {
    return (
      db.consultations
        .filter((c) => c.companyLicenseId === companyLicenseId && c.outcome === 'sucesso')
        .sort((a, b) => b.consultedAt.localeCompare(a.consultedAt) || b.createdAt.localeCompare(a.createdAt))[0] ?? null
    )
  }

  function insertAlerts(drafts: AlertDraft[]): Alert[] {
    const created: Alert[] = []
    for (const d of drafts) {
      if (d.dedupeKey && db.alerts.some((a) => a.dedupeKey === d.dedupeKey && a.status !== 'resolvido')) continue
      const alert: Alert = {
        id: uid(),
        companyId: d.companyId,
        companyLicenseId: d.companyLicenseId,
        category: d.category,
        priority: d.priority,
        title: d.title,
        message: d.message,
        status: 'aberto',
        dedupeKey: d.dedupeKey,
        consultationId: d.consultationId ?? null,
        changeId: d.changeId ?? null,
        readAt: null,
        resolvedAt: null,
        resolutionNote: null,
        notes: [],
        createdAt: nowISO(),
      }
      db.alerts.unshift(alert)
      created.push(alert)
    }
    return created
  }

  async function storeDocument(input: DocumentInput, file: File | null): Promise<StoredDocument> {
    if (file && file.size > MAX_DEMO_FILE_BYTES) {
      throw new AppError('VALIDATION', 'No modo demonstração, anexe arquivos de até 750 KB.')
    }
    const user = currentUser()
    const doc: StoredDocument = {
      id: uid(),
      ...input,
      fileName: file?.name ?? null,
      mimeType: file?.type || null,
      sizeBytes: file?.size ?? null,
      storagePath: null,
      uploadedAt: nowISO(),
      uploadedBy: user.id,
      uploadedByName: user.fullName,
      archivedAt: null,
      dataUrl: file ? await fileToDataUrl(file) : null,
    }
    db.documents.unshift(doc)
    return doc
  }

  function stripDocument({ dataUrl: _dataUrl, ...doc }: StoredDocument) {
    return clone(doc)
  }

  function stripFee({ dataUrl: _dataUrl, ...fee }: StoredFee) {
    return clone(fee)
  }

  function validateFee(input: FeeInput) {
    findCompany(input.companyId)
    if (!input.description.trim()) throw new AppError('VALIDATION', 'Informe a descrição da taxa.')
    if (input.amount !== null && (!Number.isFinite(input.amount) || input.amount < 0)) throw new AppError('VALIDATION', 'Valor inválido.')
    if (!input.dueDate) throw new AppError('VALIDATION', 'Informe o vencimento.')
    const datesError = feeDatesError(input)
    if (datesError) throw new AppError('VALIDATION', datesError)
    if (input.companyLicenseId && !db.licenses.some((l) => l.id === input.companyLicenseId && l.companyId === input.companyId)) {
      throw new AppError('VALIDATION', 'A licença escolhida não é desta empresa.')
    }
  }

  async function feeFile(file: File | null) {
    if (!file) return null
    if (file.size > MAX_DEMO_FILE_BYTES) throw new AppError('VALIDATION', 'No modo demonstração, anexe arquivos de até 750 KB.')
    return { fileName: file.name, mimeType: file.type || null, sizeBytes: file.size, dataUrl: await fileToDataUrl(file) }
  }

  // --- Busca na Prefeitura (demonstração): robô SIMULADO, extrato fictício -----------------------
  function insertPortalFee(companyId: string, item: PortalFeeItem): StoredFee {
    const now = nowISO()
    const fee: StoredFee = {
      id: uid(),
      companyId,
      companyLicenseId: null,
      description: portalFeeLabel(item.taxName ?? 'Taxa', item.fiscalYear ?? 0, item.installment ?? '—'),
      amount: item.total ?? null,
      dueDate: item.dueDate ?? today(),
      status: 'a_enviar',
      sentAt: null,
      paidAt: null,
      notes: null,
      fileName: null,
      mimeType: null,
      sizeBytes: null,
      storagePath: null,
      createdAt: now,
      updatedAt: now,
      dataUrl: null,
      ...portalFeeFields(item),
      portalUpdatedAt: now,
      portalGuideId: null,
    }
    db.fees.unshift(fee)
    audit({ action: 'insert', tableName: 'company_fees', recordId: fee.id, companyId, oldValues: null, newValues: { descricao: fee.description, valor: fee.amount, vencimento: fee.dueDate, origem: 'prefeitura' } })
    return fee
  }

  function applyPortalImport(job: PortalFeeJob, registration: string, items: PortalFeeItem[], complete: boolean) {
    const plan = planPortalImport({
      job,
      registration,
      items,
      complete,
      fees: db.fees.filter((f) => f.companyId === job.companyId),
      reviews: db.feeReviews.filter((r) => r.companyId === job.companyId),
      acceptedNames: db.settings.portalFeeTaxNames ?? DEFAULT_PORTAL_TAX_NAMES,
    })
    for (const item of plan.inserts) insertPortalFee(job.companyId, item)
    for (const { feeId, item } of plan.updates) {
      const fee = db.fees.find((f) => f.id === feeId)
      if (!fee) continue
      const before = { valor: fee.amount, vencimento: fee.dueDate }
      Object.assign(fee, portalFeeFields(item), {
        amount: item.total ?? fee.amount,
        dueDate: item.dueDate ?? fee.dueDate,
        description: portalFeeLabel(item.taxName ?? '', item.fiscalYear ?? 0, item.installment ?? ''),
        portalUpdatedAt: nowISO(),
        updatedAt: nowISO(),
      })
      audit({ action: 'update', tableName: 'company_fees', recordId: fee.id, companyId: fee.companyId, oldValues: before, newValues: { valor: fee.amount, vencimento: fee.dueDate } })
    }
    for (const review of plan.reviews) {
      db.feeReviews.unshift({
        id: uid(),
        companyId: job.companyId,
        jobId: job.id,
        feeId: review.feeId,
        kind: review.kind,
        itemKey: review.itemKey,
        item: review.item,
        status: 'pendente',
        resolution: null,
        createdAt: nowISO(),
        resolvedAt: null,
        resolvedBy: null,
      })
    }
    return plan.result
  }

  const ROBOT_STEPS = [
    'Abrindo o portal da Prefeitura',
    'Entrando com a senha da empresa',
    'Conferindo o cadastro (CNPJ e inscrição)',
    'Lendo o extrato (Extrato/Guia)',
    'Importando as taxas',
  ] as const
  let robotBusy = false
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

  function finishJob(job: PortalFeeJob, status: PortalFeeJob['status'], message: string, failedStep: string | null = null) {
    Object.assign(job, { status, message, failedStep, step: null, finishedAt: nowISO() })
    persist()
  }

  async function processJob(jobId: string) {
    const job = db.portalJobs.find((j) => j.id === jobId)
    if (!job) return
    Object.assign(job, { status: 'em_andamento', startedAt: nowISO() })
    persist()
    const company = db.companies.find((c) => c.id === job.companyId)
    const access = db.portalAccess.find((a) => a.companyId === job.companyId)
    for (const step of ROBOT_STEPS) {
      const current = db.portalJobs.find((j) => j.id === jobId)
      if (!current) return
      if (current.cancelRequested) return finishJob(current, 'cancelada', 'Cancelada durante a busca')
      current.step = step
      persist()
      await sleep(robotStepMs)
      if (!company) return finishJob(current, 'falhou', 'Empresa não encontrada.', step)
      if (step === ROBOT_STEPS[1] && db.demoPortalCaptcha.includes(company.id)) {
        if (access) Object.assign(access, { status: 'intervencao', lastMessage: 'O portal pediu uma verificação (CAPTCHA).', updatedAt: nowISO() })
        return finishJob(current, 'falhou', 'Intervenção necessária: o portal pediu uma verificação (CAPTCHA). Conclua no computador do robô e busque de novo.', step)
      }
      if (step === ROBOT_STEPS[4]) {
        // Sem inscrição no cadastro, o robô usa a única inscrição do tipo Empresa encontrada para o CNPJ.
        const registration = company.municipalRegistration || demoRegistration(Number.parseInt(company.cnpj.slice(0, 6), 36) % 997)
        const result = applyPortalImport(current, registration, demoPortalExtract(company, today()), true)
        current.result = result
        current.municipalRegistration = normalizeRegistration(registration)
        if (access) Object.assign(access, { status: 'pronta', lastSuccessAt: nowISO(), lastMessage: null, updatedAt: nowISO() })
        return finishJob(current, 'concluida', importSummary(result))
      }
    }
  }

  function findGuide(id: string): PortalGuide {
    const guide = db.portalGuides.find((g) => g.id === id)
    if (!guide) throw new AppError('NOT_FOUND', 'Guia não encontrada.')
    return guide
  }

  /** Mesmas travas do banco: senha configurada e aceita, e o robô livre para esta empresa. */
  function checkGuideCompany(companyId: string) {
    const company = findCompany(companyId)
    const status = db.portalAccess.find((a) => a.companyId === companyId)?.status
    if (!status || status === 'sem_senha') throw new AppError('VALIDATION', `A empresa ${company.legalName} não tem a senha da Prefeitura configurada.`)
    if (status === 'senha_recusada') throw new AppError('VALIDATION', `A Prefeitura recusou a senha de ${company.legalName}. Troque a senha antes de pedir ao robô.`)
    if (db.portalJobs.some((j) => j.companyId === companyId && isJobActive(j.status)))
      throw new AppError('CONFLICT', `O robô já está trabalhando para ${company.legalName} (busca, guia ou extrato). Espere terminar.`)
  }

  function queueGuideJob(guide: PortalGuide, kind: 'previa_guia' | 'emissao_guia') {
    db.portalJobs.push({
      id: uid(),
      batchId: uid(),
      companyId: guide.companyId,
      kind,
      guideId: guide.id,
      statementId: null,
      fiscalYears: null,
      status: 'na_fila',
      step: null,
      message: null,
      failedStep: null,
      municipalRegistration: guide.municipalRegistration,
      result: null,
      cancelRequested: false,
      requestedBy: currentUser().id,
      createdAt: nowISO(),
      startedAt: null,
      finishedAt: null,
    })
    persist()
    kickRobot()
  }

  // --- Guias (demonstração): o robô simulado marca as taxas, lê a prévia e "emite" um PDF fictício ----------
  const GUIDE_STEPS = [...ROBOT_STEPS.slice(0, 4), 'Marcando os lançamentos da guia'] as const
  const EMIT_STEPS = ['Conferindo os valores com a prévia confirmada', 'Emitindo a guia (um clique)', 'Guardando o PDF da guia'] as const
  const DEMO_EMOLUMENT = 3.88

  function guidePreviewNow(guide: PortalGuide): PortalGuidePreview {
    const items = guide.items.map((it) => {
      const fee = db.fees.find((f) => f.id === it.feeId)
      return { ...it, total: fee?.amount ?? it.total, updatedAmount: fee?.updatedAmount ?? null, chargesAmount: fee?.chargesAmount ?? null, municipalStatus: fee?.municipalStatus ?? null }
    })
    const rowsTotal = Math.round(items.reduce((s, i) => s + (i.total ?? 0), 0) * 100) / 100
    return { items, count: items.length, guides: 1, emolument: DEMO_EMOLUMENT, total: rowsTotal, rowsTotal, includesEmolument: false, readAt: nowISO() }
  }

  function finishGuide(job: PortalFeeJob, guide: PortalGuide, status: PortalGuide['status'], message: string | null, jobStatus: PortalFeeJob['status'] = 'concluida', jobMessage?: string) {
    Object.assign(guide, { status, message, updatedAt: nowISO() })
    finishJob(job, jobStatus, jobMessage ?? message ?? GUIDE_STATUS_LABEL[status], jobStatus === 'falhou' ? job.step : null)
  }

  async function processGuideJob(jobId: string) {
    const job = db.portalJobs.find((j) => j.id === jobId)
    const guide = db.portalGuides.find((g) => g.id === job?.guideId)
    if (!job || !guide) return
    Object.assign(job, { status: 'em_andamento', startedAt: nowISO() })
    persist()
    const company = db.companies.find((c) => c.id === job.companyId)
    const emission = job.kind === 'emissao_guia'
    const weekday = new Date(`${today()}T12:00:00Z`).getUTCDay()
    if (emission && (weekday === 0 || weekday === 6)) {
      return finishGuide(job, guide, 'pendente', `Hoje é ${weekday === 0 ? 'domingo' : 'sábado'}: o portal só emite guia em dia útil. Peça de novo num dia útil.`)
    }
    for (const step of emission ? [...GUIDE_STEPS, ...EMIT_STEPS] : GUIDE_STEPS) {
      const current = db.portalJobs.find((j) => j.id === jobId)
      if (!current) return
      if (current.cancelRequested && step !== 'Guardando o PDF da guia') return finishGuide(current, guide, 'cancelada', 'Cancelada', 'cancelada', 'Cancelada durante a tarefa')
      current.step = step
      persist()
      await sleep(robotStepMs)
      if (!company) return finishGuide(current, guide, 'falhou', 'Empresa não encontrada.', 'falhou')
      if (step === ROBOT_STEPS[1] && db.demoPortalCaptcha.includes(company.id)) {
        return finishGuide(current, guide, 'falhou', 'Intervenção necessária: o portal pediu uma verificação (CAPTCHA).', 'falhou')
      }
      if (step === 'Marcando os lançamentos da guia') {
        const preview = guidePreviewNow(guide)
        if (!emission) {
          Object.assign(guide, { preview, status: 'aguardando_confirmacao', message: null, updatedAt: nowISO() })
          return finishJob(current, 'concluida', 'Prévia conferida no portal')
        }
        const before = guide.preview
        const changed = !before || before.total !== preview.total || before.emolument !== preview.emolument || before.items.some((i, k) => i.total !== preview.items[k]?.total)
        if (changed) {
          Object.assign(guide, { preview, status: 'aguardando_confirmacao', confirmedBy: null, confirmedAt: null, message: 'Os valores mudaram no portal: confira a prévia nova e confirme de novo.', updatedAt: nowISO() })
          return finishJob(current, 'concluida', 'Valores mudaram no portal: nada foi emitido')
        }
      }
      if (step === 'Guardando o PDF da guia') {
        const p = guide.preview!
        const total = (p.rowsTotal ?? 0) + (p.emolument ?? 0)
        const pdf = demoGuidePdf([
          'DEMONSTRACAO - NAO E UMA GUIA DE VERDADE',
          company.legalName,
          `CNPJ ${formatCnpj(company.cnpj)}  Inscricao ${guide.municipalRegistration}`,
          ...p.items.map((i) => `${i.taxName ?? 'Taxa'} ${i.fiscalYear ?? ''} parc ${i.installment ?? ''} cod ${i.entryCode ?? ''}: ${formatMoney(i.total)}`),
          `Emolumento: ${formatMoney(p.emolument)}   Total: ${formatMoney(total)}`,
        ])
        db.portalGuideFiles[guide.id] = pdf
        Object.assign(guide, {
          fileName: `guia-prefeitura-${guide.municipalRegistration || 'empresa'}-${today()}.pdf`,
          fileSize: Math.round((pdf.length * 3) / 4),
          checksOk: true,
          emittedAt: nowISO(),
        })
        for (const fee of db.fees) if (guide.feeIds.includes(fee.id)) fee.portalGuideId = guide.id
        audit({ action: 'update', tableName: 'portal_guides', recordId: guide.id, companyId: guide.companyId, oldValues: { situacao: 'emitindo' }, newValues: { situacao: 'emitida' } })
        return finishGuide(current, guide, 'emitida', null, 'concluida', 'Guia emitida')
      }
    }
  }

  // --- Extrato oficial (demonstração): o robô simulado "clica" em Extrato Débito e devolve um PDF fictício ----
  const STATEMENT_STEPS = [...ROBOT_STEPS.slice(0, 4), 'Conferindo as taxas do extrato', 'Emitindo o extrato (Extrato Débito)'] as const

  function finishStatement(job: PortalFeeJob, statement: PortalStatement, status: PortalStatement['status'], message: string | null, jobStatus: PortalFeeJob['status']) {
    Object.assign(statement, { status, message, updatedAt: nowISO() })
    finishJob(job, jobStatus, message ?? (status === 'emitido' ? 'Extrato emitido' : STATEMENT_STATUS_LABEL[status]), jobStatus === 'falhou' ? job.step : null)
  }

  async function processStatementJob(jobId: string) {
    const job = db.portalJobs.find((j) => j.id === jobId)
    const statement = db.portalStatements.find((s) => s.id === job?.statementId)
    if (!job || !statement) return
    Object.assign(job, { status: 'em_andamento', startedAt: nowISO() })
    persist()
    const company = db.companies.find((c) => c.id === job.companyId)
    for (const step of STATEMENT_STEPS) {
      const current = db.portalJobs.find((j) => j.id === jobId)
      if (!current) return
      if (current.cancelRequested) return finishStatement(current, statement, 'cancelado', 'Cancelado', 'cancelada')
      current.step = step
      persist()
      await sleep(robotStepMs)
      if (!company) return finishStatement(current, statement, 'falhou', 'Empresa não encontrada.', 'falhou')
      if (step === ROBOT_STEPS[1] && db.demoPortalCaptcha.includes(company.id)) {
        return finishStatement(current, statement, 'falhou', 'Intervenção necessária: o portal pediu uma verificação (CAPTCHA).', 'falhou')
      }
    }
    const current = db.portalJobs.find((j) => j.id === jobId)!
    const registration =
      statement.municipalRegistration || company!.municipalRegistration || demoRegistration(Number.parseInt(company!.cnpj.slice(0, 6), 36) % 997)
    // Como o robô: a lista de débitos da tela também atualiza as taxas (o que sumiu vai para a revisão).
    current.result = applyPortalImport(current, registration, demoPortalExtract(company!, today()), true)
    current.municipalRegistration = normalizeRegistration(registration)
    const open = db.fees.filter((f) => f.companyId === statement.companyId && f.origin === 'prefeitura' && f.status !== 'paga')
    const pdf = demoGuidePdf([
      'DEMONSTRACAO - NAO E UM EXTRATO DE VERDADE',
      'EXTRATO DE DEBITOS',
      company!.legalName,
      `CNPJ ${formatCnpj(company!.cnpj)}  Inscricao ${registration || '-'}`,
      ...open.map((f) => `${f.taxName ?? f.description} ${f.fiscalYear ?? ''} parc ${f.installment ?? ''} venc ${f.dueDate}: ${formatMoney(f.amount)}`),
      `Total: ${formatMoney(open.reduce((s, f) => s + (f.amount ?? 0), 0))}`,
    ])
    db.portalStatementFiles[statement.id] = pdf
    Object.assign(statement, {
      fileName: `extrato-prefeitura-${registration || 'empresa'}-${today()}.pdf`,
      fileSize: Math.round((pdf.length * 3) / 4),
      emittedAt: nowISO(),
    })
    const access = db.portalAccess.find((a) => a.companyId === statement.companyId)
    if (access) Object.assign(access, { status: 'pronta', lastSuccessAt: nowISO(), lastMessage: null, updatedAt: nowISO() })
    return finishStatement(current, statement, 'emitido', null, 'concluida')
  }

  function findStatement(id: string): PortalStatement {
    const statement = db.portalStatements.find((s) => s.id === id)
    if (!statement) throw new AppError('NOT_FOUND', 'Extrato não encontrado.')
    return statement
  }

  function kickRobot() {
    if (robotBusy) return
    robotBusy = true
    void (async () => {
      try {
        for (;;) {
          const next = db.portalJobs.filter((j) => j.status === 'na_fila').sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
          if (!next) break
          if (next.kind === 'consulta') await processJob(next.id)
          else if (next.kind === 'extrato') await processStatementJob(next.id)
          else await processGuideJob(next.id)
        }
      } finally {
        robotBusy = false
      }
    })()
  }

  function notify() {
    const user = db.users.find((u) => u.id === db.currentUserId) ?? null
    listeners.forEach((l) => l(user))
  }

  return {
    mode: 'demo',

    auth: {
      requiresLogin: false,
      async getCurrentUser() {
        return clone(currentUser())
      },
      async signIn() {
        return clone(currentUser())
      },
      async signOut() {
        // No modo demonstração a sessão é sempre do usuário de demonstração.
      },
      onChange(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },

    catalog: {
      async getCatalog() {
        await wait()
        return clone({
          sectors: db.sectors,
          licenseTypes: db.licenseTypes,
          sectorLicenseRules: db.sectorLicenseRules,
          cnaes: db.cnaes,
          cnaeSectorRules: db.cnaeSectorRules,
          cnaeLicenseRules: db.cnaeLicenseRules,
          providers: db.providers,
          settings: db.settings,
        })
      },
      async saveSettings(settings) {
        await wait()
        authorize('settings:manage')
        const { oldValues, newValues } = diff(db.settings, settings)
        db.settings = clone(settings)
        audit({ action: 'configuracoes_alteradas', tableName: 'system_settings', recordId: null, companyId: null, oldValues, newValues })
        persist()
      },
      async saveLicenseType(input) {
        await wait()
        authorize('settings:manage')
        if (db.licenseTypes.some((t) => t.code === input.code && t.id !== input.id)) {
          throw new AppError('CONFLICT', 'Já existe uma licença com este código.')
        }
        const existing = input.id ? db.licenseTypes.find((t) => t.id === input.id) : undefined
        const saved = { ...input, id: existing?.id ?? uid() }
        const before = existing ? asRecord(existing) : null
        if (existing) Object.assign(existing, saved)
        else db.licenseTypes.push(saved)
        audit({ action: existing ? 'licenca_tipo_alterada' : 'licenca_tipo_criada', tableName: 'license_types', recordId: saved.id, companyId: null, oldValues: before, newValues: asRecord(saved) })
        persist()
        return clone(saved)
      },
      async saveSectorLicenseRule(input) {
        await wait()
        authorize('settings:manage')
        const existing = db.sectorLicenseRules.find(
          (r) => r.id === input.id || (r.sectorId === input.sectorId && r.licenseTypeId === input.licenseTypeId),
        )
        if (existing) Object.assign(existing, { ...input, id: existing.id })
        else db.sectorLicenseRules.push({ ...input, id: uid() })
        audit({ action: 'perfil_setor_alterado', tableName: 'sector_license_rules', recordId: existing?.id ?? null, companyId: null, oldValues: null, newValues: clone(input) })
        persist()
      },
      async deleteSectorLicenseRule(id) {
        await wait()
        authorize('settings:manage')
        db.sectorLicenseRules = db.sectorLicenseRules.filter((r) => r.id !== id)
        persist()
      },
      async saveCnae(input) {
        await wait()
        authorize('company:write')
        const code = normalizeCnae(input.code)
        if (code.length !== 7) throw new AppError('VALIDATION', 'CNAE deve ter 7 dígitos.')
        const existing = db.cnaes.find((c) => normalizeCnae(c.code) === code)
        if (existing) {
          if (input.description.trim()) {
            authorize('settings:manage')
            existing.description = input.description.trim()
          }
          persist()
          return clone(existing)
        }
        const cnae = { id: uid(), code, description: input.description.trim() || `CNAE ${formatCnae(code)}` }
        db.cnaes.push(cnae)
        persist()
        return clone(cnae)
      },
      async saveCnaeSectorRule(input) {
        await wait()
        authorize('settings:manage')
        const existing = db.cnaeSectorRules.find((r) => r.cnaeId === input.cnaeId)
        if (existing) Object.assign(existing, input)
        else db.cnaeSectorRules.push({ ...input, id: uid() })
        persist()
      },
      async deleteCnaeSectorRule(id) {
        await wait()
        authorize('settings:manage')
        db.cnaeSectorRules = db.cnaeSectorRules.filter((r) => r.id !== id)
        persist()
      },
      async saveCnaeLicenseRule(input) {
        await wait()
        authorize('settings:manage')
        const existing = db.cnaeLicenseRules.find((r) => r.cnaeId === input.cnaeId && r.licenseTypeId === input.licenseTypeId)
        if (existing) Object.assign(existing, input)
        else db.cnaeLicenseRules.push({ ...input, id: uid() })
        persist()
      },
      async deleteCnaeLicenseRule(id) {
        await wait()
        authorize('settings:manage')
        db.cnaeLicenseRules = db.cnaeLicenseRules.filter((r) => r.id !== id)
        persist()
      },
      async updateProvider(code, patch) {
        await wait()
        authorize('settings:manage')
        const provider = db.providers.find((p) => p.code === code)
        if (!provider) throw new AppError('NOT_FOUND', 'Fonte não encontrada.')
        const before = clone(provider)
        Object.assign(provider, patch)
        audit({ action: 'integracao_alterada', tableName: 'integration_providers', recordId: provider.id, companyId: null, oldValues: { status: before.status }, newValues: { status: provider.status } })
        persist()
      },
    },

    companies: {
      async list() {
        await wait()
        return clone(db.companies)
      },
      async get(id) {
        await wait()
        return clone(db.companies.find((c) => c.id === id) ?? null)
      },
      async create(input: CompanyInput, licenseInputs: CompanyLicenseInput[]) {
        await wait()
        authorize('company:write')
        const cnpj = normalizeCnpj(input.cnpj)
        assertUniqueCnpj(cnpj)
        const user = currentUser()
        const ts = nowISO()
        const company: Company = { ...clone(input), cnpj, municipalRegistration: normalizeRegistration(input.municipalRegistration), id: uid(), createdAt: ts, updatedAt: ts, createdBy: user.id }
        db.companies.push(company)
        ;[input.mainCnae, ...input.secondaryCnaes].forEach((c) => c && ensureCnae(c))
        for (const li of licenseInputs) {
          db.licenses.push({
            id: uid(),
            companyId: company.id,
            licenseTypeId: li.licenseTypeId,
            applicability: li.applicability,
            providerCode: li.providerCode,
            situation: null,
            issuedAt: null,
            expiresAt: null,
            documentNumber: null,
            protocolNumber: null,
            lastConsultationId: null,
            lastCheckedAt: null,
            notes: null,
            createdAt: ts,
            updatedAt: ts,
          })
        }
        audit({ action: 'empresa_criada', tableName: 'companies', recordId: company.id, companyId: company.id, oldValues: null, newValues: { razao_social: company.legalName, cnpj } })
        persist()
        return clone(company)
      },
      async update(id, input) {
        await wait()
        authorize('company:write')
        const company = findCompany(id)
        const cnpj = normalizeCnpj(input.cnpj)
        assertUniqueCnpj(cnpj, id)
        const next = { ...clone(input), cnpj, municipalRegistration: normalizeRegistration(input.municipalRegistration) }
        const { oldValues, newValues, changed } = diff(company, next)
        Object.assign(company, next, { updatedAt: nowISO() })
        ;[input.mainCnae, ...input.secondaryCnaes].forEach((c) => c && ensureCnae(c))
        if (changed) audit({ action: 'empresa_alterada', tableName: 'companies', recordId: id, companyId: id, oldValues, newValues })
        persist()
        return clone(company)
      },
      async historyCounts(id) {
        await wait()
        authorize('company:delete')
        findCompany(id)
        return companyHistoryCounts(id)
      },
      async remove(id, confirmation) {
        await wait()
        authorize('company:delete')
        if (confirmation.trim().toUpperCase() !== 'EXCLUIR') throw new AppError('VALIDATION', 'Para confirmar, digite EXCLUIR.')
        const company = findCompany(id)
        const counts = companyHistoryCounts(id)
        const mine = <T extends { companyId: string | null }>(rows: T[]) => rows.filter((r) => r.companyId !== id)
        const alertIds = new Set(db.alerts.filter((a) => a.companyId === id).map((a) => a.id))
        const runIds = new Set(db.simulationRuns.filter((r) => r.companyId === id).map((r) => r.id))
        for (const g of db.portalGuides) if (g.companyId === id) delete db.portalGuideFiles[g.id]
        for (const s of db.portalStatements) if (s.companyId === id) delete db.portalStatementFiles[s.id]
        db.notificationLogs = db.notificationLogs.filter((n) => !n.alertId || !alertIds.has(n.alertId))
        db.alerts = mine(db.alerts)
        db.documents = mine(db.documents)
        db.changes = mine(db.changes)
        db.consultations = mine(db.consultations)
        db.simulationApplications = db.simulationApplications.filter((a) => a.companyId !== id && !runIds.has(a.runId))
        db.simulationRuns = db.simulationRuns.filter((r) => !runIds.has(r.id))
        db.fees = mine(db.fees)
        db.feeReviews = mine(db.feeReviews)
        db.portalGuides = mine(db.portalGuides)
        db.portalStatements = mine(db.portalStatements)
        db.portalJobs = mine(db.portalJobs)
        db.portalAccess = mine(db.portalAccess)
        db.demoPortalCaptcha = db.demoPortalCaptcha.filter((c) => c !== id)
        db.licenses = mine(db.licenses)
        db.companies = db.companies.filter((c) => c.id !== id)
        audit({
          action: 'empresa_excluida_com_historico',
          tableName: 'companies',
          recordId: id,
          companyId: id,
          oldValues: { razao_social: company.legalName, cnpj: company.cnpj, apagados: counts },
          newValues: null,
        })
        persist()
      },
    },

    licenses: {
      async listAll() {
        await wait()
        return clone(db.licenses)
      },
      async listByCompany(companyId) {
        await wait()
        return clone(db.licenses.filter((l) => l.companyId === companyId))
      },
      async get(id) {
        await wait()
        return clone(db.licenses.find((l) => l.id === id) ?? null)
      },
      async add(companyId, input) {
        await wait()
        authorize('license:write')
        findCompany(companyId)
        if (db.licenses.some((l) => l.companyId === companyId && l.licenseTypeId === input.licenseTypeId)) {
          throw new AppError('CONFLICT', 'Esta licença já está sendo monitorada para a empresa.')
        }
        const ts = nowISO()
        const license: CompanyLicense = {
          id: uid(),
          companyId,
          ...input,
          situation: null,
          issuedAt: null,
          expiresAt: null,
          documentNumber: null,
          protocolNumber: null,
          lastConsultationId: null,
          lastCheckedAt: null,
          notes: null,
          createdAt: ts,
          updatedAt: ts,
        }
        db.licenses.push(license)
        audit({ action: 'licenca_adicionada', tableName: 'company_licenses', recordId: license.id, companyId, oldValues: null, newValues: { tipo: input.licenseTypeId, aplicabilidade: input.applicability } })
        persist()
        return clone(license)
      },
      async update(id, patch) {
        await wait()
        authorize('license:write')
        const license = findLicense(id)
        const { oldValues, newValues, changed } = diff(license, patch)
        Object.assign(license, patch, { updatedAt: nowISO() })
        if (changed) audit({ action: 'licenca_alterada', tableName: 'company_licenses', recordId: id, companyId: license.companyId, oldValues, newValues })
        persist()
        return clone(license)
      },
    },

    consultations: {
      async list(filter: ConsultationFilter = {}) {
        await wait()
        let rows = db.consultations
        if (filter.companyId) rows = rows.filter((c) => c.companyId === filter.companyId)
        if (filter.companyLicenseId) rows = rows.filter((c) => c.companyLicenseId === filter.companyLicenseId)
        if (filter.type) rows = rows.filter((c) => c.type === filter.type)
        if (filter.from) rows = rows.filter((c) => c.consultedAt >= filter.from!)
        if (filter.to) rows = rows.filter((c) => c.consultedAt <= filter.to!)
        rows = [...rows].sort((a, b) => b.consultedAt.localeCompare(a.consultedAt))
        return clone(filter.limit ? rows.slice(0, filter.limit) : rows)
      },
      async latestSuccessful(companyLicenseId) {
        await wait()
        return clone(latestSuccessful(companyLicenseId))
      },
      async record(bundle: ConsultationBundle, expectedPreviousId) {
        await wait()
        authorize('consultation:create')
        const license = findLicense(bundle.consultation.companyLicenseId)
        const latest = latestSuccessful(license.id)
        if ((latest?.id ?? null) !== expectedPreviousId) {
          throw new AppError('CONCURRENT_UPDATE', 'Outra consulta desta licença foi registrada enquanto você preenchia. Revise e tente novamente.')
        }
        const consultation: LicenseConsultation = { ...clone(bundle.consultation), createdAt: nowISO() }
        db.consultations.push(consultation)
        if (bundle.change && consultation.previousConsultationId) {
          db.changes.unshift({
            id: bundle.change.id,
            companyLicenseId: license.id,
            companyId: license.companyId,
            consultationId: consultation.id,
            previousConsultationId: consultation.previousConsultationId,
            changes: clone(bundle.change.changes),
            detectedAt: consultation.consultedAt,
          })
        }
        const before = { situation: license.situation, expiresAt: license.expiresAt }
        Object.assign(license, bundle.licenseUpdate, { updatedAt: nowISO() })
        insertAlerts(bundle.alerts)
        if (bundle.document) await storeDocument(bundle.document.input, bundle.document.file)
        audit({
          action: 'consulta_registrada',
          tableName: 'license_consultations',
          recordId: consultation.id,
          companyId: license.companyId,
          oldValues: before,
          newValues: { situation: license.situation, expiresAt: license.expiresAt },
        })
        persist()
        return clone(consultation)
      },
      async listChanges(filter = {}) {
        await wait()
        let rows = db.changes
        if (filter.companyId) rows = rows.filter((c) => c.companyId === filter.companyId)
        rows = [...rows].sort((a, b) => b.detectedAt.localeCompare(a.detectedAt))
        return clone(filter.limit ? rows.slice(0, filter.limit) : rows)
      },
    },

    documents: {
      async list(filter = {}) {
        await wait()
        return db.documents
          .filter(
            (d) =>
              (!filter.companyId || d.companyId === filter.companyId) &&
              (!filter.companyLicenseId || d.companyLicenseId === filter.companyLicenseId) &&
              (filter.includeArchived || !d.archivedAt),
          )
          .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
          .map(stripDocument)
      },
      async upload(input, file) {
        await wait()
        authorize('document:write')
        const doc = await storeDocument(input, file)
        audit({ action: 'documento_anexado', tableName: 'license_documents', recordId: doc.id, companyId: doc.companyId, oldValues: null, newValues: { nome: doc.name, arquivo: doc.fileName } })
        persist()
        return stripDocument(doc)
      },
      async archive(id) {
        await wait()
        authorize('document:write')
        const doc = db.documents.find((d) => d.id === id)
        if (!doc) throw new AppError('NOT_FOUND', 'Documento não encontrado.')
        doc.archivedAt = nowISO()
        audit({ action: 'documento_arquivado', tableName: 'license_documents', recordId: id, companyId: doc.companyId, oldValues: null, newValues: { arquivado: true } })
        persist()
      },
      async getFileUrl(document) {
        return db.documents.find((d) => d.id === document.id)?.dataUrl ?? null
      },
    },

    fees: {
      async list(filter = {}) {
        await wait()
        return db.fees.filter((f) => !filter.companyId || f.companyId === filter.companyId).map(stripFee)
      },
      async create(input, file) {
        await wait()
        authorize('fee:write')
        validateFee(input)
        const attached = await feeFile(file)
        const now = nowISO()
        const fee: StoredFee = {
          id: uid(),
          ...MANUAL_FEE_FIELDS,
          ...input,
          description: input.description.trim(),
          fileName: attached?.fileName ?? null,
          mimeType: attached?.mimeType ?? null,
          sizeBytes: attached?.sizeBytes ?? null,
          storagePath: null,
          createdAt: now,
          updatedAt: now,
          dataUrl: attached?.dataUrl ?? null,
        }
        db.fees.unshift(fee)
        audit({ action: 'insert', tableName: 'company_fees', recordId: fee.id, companyId: fee.companyId, oldValues: null, newValues: { descricao: fee.description, valor: fee.amount, vencimento: fee.dueDate, situacao: fee.status } })
        persist()
        return stripFee(fee)
      },
      async update(id, input, file) {
        await wait()
        authorize('fee:write')
        const fee = db.fees.find((f) => f.id === id)
        if (!fee) throw new AppError('NOT_FOUND', 'Taxa não encontrada.')
        // Taxa da Prefeitura: empresa, descrição, valor e vencimento vêm do extrato e não mudam por aqui.
        if (fee.origin === 'prefeitura') input = { ...input, companyId: fee.companyId, description: fee.description, amount: fee.amount, dueDate: fee.dueDate }
        validateFee(input)
        const attached = await feeFile(file)
        const before = stripFee(fee)
        Object.assign(fee, input, { description: input.description.trim(), updatedAt: nowISO() }, attached ?? {})
        const { oldValues, newValues } = diff(before, stripFee(fee))
        delete oldValues.updatedAt
        delete newValues.updatedAt
        if (Object.keys(newValues).length) audit({ action: 'update', tableName: 'company_fees', recordId: id, companyId: fee.companyId, oldValues, newValues })
        persist()
        return stripFee(fee)
      },
      async remove(id) {
        await wait()
        authorize('fee:write')
        const fee = db.fees.find((f) => f.id === id)
        if (!fee) throw new AppError('NOT_FOUND', 'Taxa não encontrada.')
        db.fees = db.fees.filter((f) => f.id !== id)
        audit({ action: 'delete', tableName: 'company_fees', recordId: id, companyId: fee.companyId, oldValues: { descricao: fee.description, valor: fee.amount, vencimento: fee.dueDate, situacao: fee.status }, newValues: null })
        persist()
      },
      async getFileUrl(fee) {
        return db.fees.find((f) => f.id === fee.id)?.dataUrl ?? null
      },
    },

    portal: {
      async listRobots() {
        await wait()
        // O robô simulado da demonstração está sempre ligado e com a chave das senhas.
        const now = new Date().toISOString()
        return clone(db.portalRobots).map((r) => (r.active ? { ...r, keyReady: r.keyReady ?? true, lastSeenAt: now } : { ...r, keyReady: r.keyReady ?? false }))
      },
      async getSecretKey() {
        await wait()
        return { id: DEMO_SECRET_KEY_ID, publicKey: DEMO_ROBOT_KEY }
      },
      async createRobotActivation() {
        await wait()
        authorize('portal:secret')
        // Demonstração: o código é só ilustrativo (não existe programa de robô para ativar aqui).
        const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
        const chars = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => alphabet[b % alphabet.length])
        return { code: `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() }
      },
      async deactivateRobot(robotId) {
        await wait()
        authorize('portal:secret')
        const robot = db.portalRobots.find((r) => r.id === robotId && r.active)
        if (!robot) throw new AppError('NOT_FOUND', 'Robô não encontrado ou já desativado.')
        // As senhas continuam: valem para os outros computadores.
        robot.active = false
        persist()
      },
      async resetSecretKey(robotId) {
        await wait()
        authorize('portal:secret')
        if (!db.portalRobots.some((r) => r.id === robotId && r.active)) throw new AppError('NOT_FOUND', 'Robô não encontrado ou desativado.')
        const now = nowISO()
        for (const access of db.portalAccess) {
          if (access.status === 'sem_senha') continue
          Object.assign(access, { status: 'sem_senha', secretSetAt: null, secretSetBy: null, lastMessage: 'A chave das senhas foi recomeçada: configure a senha de novo.', updatedAt: now })
        }
        for (const r of db.portalRobots) r.keyReady = r.id === robotId
        persist()
      },
      async listAccess() {
        await wait()
        return clone(db.portalAccess)
      },
      async setSecret(companyId, keyId, sealedSecret) {
        await wait()
        authorize('portal:secret')
        findCompany(companyId)
        if (keyId !== DEMO_SECRET_KEY_ID) throw new AppError('NOT_FOUND', 'A chave das senhas mudou. Recarregue a página e digite a senha de novo.')
        // A senha já chega trancada; a demonstração nem guarda o envelope (só registra que existe senha).
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(sealedSecret) || sealedSecret.length < 300 || sealedSecret.length > 1400) {
          throw new AppError('VALIDATION', 'Senha trancada inválida.')
        }
        const user = currentUser()
        const now = nowISO()
        let access = db.portalAccess.find((a) => a.companyId === companyId)
        const before = access ? { situacao: access.status } : null
        if (!access) {
          access = { id: uid(), companyId, status: 'pronta', secretSetAt: now, secretSetBy: user.id, lastSuccessAt: null, lastMessage: null, updatedAt: now }
          db.portalAccess.push(access)
        } else {
          Object.assign(access, { status: 'pronta', secretSetAt: now, secretSetBy: user.id, lastMessage: null, updatedAt: now })
        }
        audit({ action: before ? 'update' : 'insert', tableName: 'company_portal_access', recordId: access.id, companyId, oldValues: before, newValues: { situacao: 'pronta', senha_trocada_em: now } })
        persist()
        return clone(access)
      },
      async clearSecret(companyId) {
        await wait()
        authorize('portal:secret')
        const access = db.portalAccess.find((a) => a.companyId === companyId)
        if (!access) return
        Object.assign(access, { status: 'sem_senha', secretSetAt: null, secretSetBy: null, lastMessage: null, updatedAt: nowISO() })
        audit({ action: 'update', tableName: 'company_portal_access', recordId: access.id, companyId, oldValues: null, newValues: { situacao: 'sem_senha' } })
        persist()
      },
      async listJobs(filter = {}) {
        await wait()
        return clone(
          db.portalJobs
            .filter((j) => (!filter.companyId || j.companyId === filter.companyId) && (!filter.batchId || j.batchId === filter.batchId))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .slice(0, filter.limit ?? 200),
        )
      },
      async requestJobs(companyIds, fiscalYears) {
        await wait()
        authorize('fee:write')
        const ids = [...new Set(companyIds)]
        if (!ids.length) throw new AppError('VALIDATION', 'Escolha ao menos uma empresa.')
        if (ids.length > 50) throw new AppError('VALIDATION', 'Escolha no máximo 50 empresas por vez.')
        if (fiscalYears?.some((y) => !Number.isInteger(y) || y < 2000 || y > 2100)) throw new AppError('VALIDATION', 'Exercício inválido.')
        const years = fiscalYears?.length ? [...new Set(fiscalYears)].sort((a, b) => a - b) : null
        for (const id of ids) {
          const company = findCompany(id)
          const reason = searchBlockReason(db.portalAccess.find((a) => a.companyId === id)?.status)
          if (reason) throw new AppError('VALIDATION', `${company.legalName}: ${reason}.`)
          if (db.portalJobs.some((j) => j.companyId === id && isJobActive(j.status))) throw new AppError('CONFLICT', `Já existe uma busca em andamento para ${company.legalName}.`)
        }
        const batchId = uid()
        const user = currentUser()
        const base = Date.now()
        ids.forEach((companyId, i) => {
          db.portalJobs.push({
            id: uid(),
            batchId,
            companyId,
            kind: 'consulta',
            guideId: null,
            statementId: null,
            fiscalYears: years,
            status: 'na_fila',
            step: null,
            message: null,
            failedStep: null,
            municipalRegistration: null,
            result: null,
            cancelRequested: false,
            requestedBy: user.id,
            createdAt: new Date(base + i).toISOString(),
            startedAt: null,
            finishedAt: null,
          })
        })
        persist()
        kickRobot()
        return batchId
      },
      async cancelBatch(batchId) {
        await wait()
        authorize('fee:write')
        let n = 0
        for (const job of db.portalJobs.filter((j) => j.batchId === batchId)) {
          if (job.status === 'na_fila') {
            Object.assign(job, { status: 'cancelada', finishedAt: nowISO(), message: 'Cancelada antes de começar' })
            n++
          } else if ((job.status === 'em_andamento' || job.status === 'intervencao') && !job.cancelRequested) {
            job.cancelRequested = true
            n++
          }
        }
        persist()
        return n
      },
      async listReviews(filter = {}) {
        await wait()
        return clone(
          db.feeReviews
            .filter((r) => (!filter.companyId || r.companyId === filter.companyId) && (!filter.status || r.status === filter.status))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        )
      },
      async resolveReview(id, action) {
        await wait()
        authorize('fee:write')
        const review = db.feeReviews.find((r) => r.id === id)
        if (!review) throw new AppError('NOT_FOUND', 'Item não encontrado.')
        if (review.status !== 'pendente') throw new AppError('VALIDATION', 'Este item já foi revisado.')
        const item = review.item ?? {}
        let status: FeeReview['status'] = 'resolvida'
        if (review.kind === 'possivel_duplicidade' && action === 'mesma_taxa') {
          const fee = db.fees.find((f) => f.id === review.feeId)
          if (!fee) throw new AppError('NOT_FOUND', 'A taxa cadastrada à mão não existe mais.')
          Object.assign(fee, portalFeeFields(item), { portalUpdatedAt: nowISO(), updatedAt: nowISO() })
          audit({ action: 'update', tableName: 'company_fees', recordId: fee.id, companyId: fee.companyId, oldValues: { origem: 'manual' }, newValues: { origem: 'prefeitura', codigo: fee.entryCode } })
        } else if ((review.kind === 'possivel_duplicidade' && action === 'taxa_nova') || (review.kind === 'tributo_desconhecido' && action === 'importar')) {
          insertPortalFee(review.companyId, item)
        } else if (review.kind === 'identificador_insuficiente' && action === 'importar') {
          if (!item.dueDate || item.total === undefined) throw new AppError('VALIDATION', 'Faltam o vencimento ou o valor: cadastre esta taxa pelo botão "Nova taxa".')
          const now = nowISO()
          const fee: StoredFee = {
            id: uid(),
            companyId: review.companyId,
            companyLicenseId: null,
            description: [item.taxName, item.fiscalYear].filter(Boolean).join(' ') || 'Taxa da Prefeitura',
            amount: item.total,
            dueDate: item.dueDate,
            status: 'a_enviar',
            sentAt: null,
            paidAt: null,
            notes: 'Importada da Prefeitura sem identificação completa do lançamento',
            fileName: null,
            mimeType: null,
            sizeBytes: null,
            storagePath: null,
            createdAt: now,
            updatedAt: now,
            dataUrl: null,
            ...MANUAL_FEE_FIELDS,
          }
          db.fees.unshift(fee)
          audit({ action: 'insert', tableName: 'company_fees', recordId: fee.id, companyId: fee.companyId, oldValues: null, newValues: { descricao: fee.description, valor: fee.amount } })
        } else if ((review.kind === 'tributo_desconhecido' || review.kind === 'identificador_insuficiente') && action === 'ignorar') {
          status = 'descartada'
        } else if (review.kind === 'sumiu_do_extrato' && action === 'marcar_paga') {
          const fee = db.fees.find((f) => f.id === review.feeId)
          if (fee && fee.status !== 'paga') {
            const day = today()
            Object.assign(fee, { status: 'paga', paidAt: fee.sentAt && fee.sentAt > day ? fee.sentAt : day, updatedAt: nowISO() })
            audit({ action: 'update', tableName: 'company_fees', recordId: fee.id, companyId: fee.companyId, oldValues: null, newValues: { situacao: 'paga', pago_em: fee.paidAt } })
          }
        } else if ((review.kind === 'sumiu_do_extrato' || review.kind === 'valor_alterado_apos_envio') && action === 'ciente') {
          // só registra que a equipe viu
        } else {
          throw new AppError('VALIDATION', 'Ação inválida para este item.')
        }
        Object.assign(review, { status, resolution: action, resolvedAt: nowISO(), resolvedBy: currentUser().id })
        persist()
        return clone(review)
      },
      async listGuides(filter = {}) {
        await wait()
        return clone(db.portalGuides.filter((g) => !filter.companyId || g.companyId === filter.companyId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
      },
      async requestGuide(feeIds) {
        await wait()
        authorize('fee:write')
        const ids = [...new Set(feeIds)]
        if (!ids.length) throw new AppError('VALIDATION', 'Escolha ao menos uma taxa.')
        if (ids.length > 50) throw new AppError('VALIDATION', 'Escolha no máximo 50 taxas por guia.')
        const fees = ids.map((id) => db.fees.find((f) => f.id === id))
        if (fees.some((f) => !f)) throw new AppError('NOT_FOUND', 'Taxa não encontrada.')
        const chosen = fees as StoredFee[]
        const companyId = chosen[0]!.companyId
        const reg = normalizeRegistration(chosen[0]!.municipalRegistration)
        if (chosen.some((f) => f.companyId !== companyId || normalizeRegistration(f.municipalRegistration) !== reg))
          throw new AppError('VALIDATION', 'Uma guia reúne só taxas da mesma empresa e da mesma inscrição municipal.')
        if (chosen.some((f) => f.origin !== 'prefeitura')) throw new AppError('VALIDATION', 'Só taxas que vieram do extrato da Prefeitura podem ter a guia emitida pelo robô.')
        if (chosen.some((f) => f.status === 'paga')) throw new AppError('VALIDATION', 'Há taxa já paga na seleção.')
        if (db.portalGuides.some((g) => isGuideOpen(g.status) && g.feeIds.some((id) => ids.includes(id))))
          throw new AppError('CONFLICT', 'Uma das taxas já está numa guia em andamento (ou com resultado a conferir no portal).')
        checkGuideCompany(companyId)
        const now = nowISO()
        const guide: PortalGuide = {
          id: uid(),
          companyId,
          municipalRegistration: reg,
          status: 'conferindo',
          feeIds: ids,
          items: chosen
            .map((f) => ({ feeId: f.id, taxName: f.taxName, fiscalYear: f.fiscalYear, installment: f.installment, entryCode: f.entryCode, dueDate: f.dueDate, total: f.amount }))
            .sort((a, b) => (a.fiscalYear ?? 0) - (b.fiscalYear ?? 0) || (a.taxName ?? '').localeCompare(b.taxName ?? '')),
          preview: null,
          message: null,
          fileName: null,
          fileSize: null,
          checksOk: null,
          requestedBy: currentUser().id,
          confirmedBy: null,
          confirmedAt: null,
          emittedAt: null,
          createdAt: now,
          updatedAt: now,
        }
        db.portalGuides.push(guide)
        queueGuideJob(guide, 'previa_guia')
        return guide.id
      },
      async confirmGuide(guideId) {
        await wait()
        authorize('fee:write')
        const guide = findGuide(guideId)
        if (guide.status !== 'aguardando_confirmacao' || !guide.preview) throw new AppError('VALIDATION', 'Esta guia não está esperando confirmação.')
        if (db.fees.some((f) => guide.feeIds.includes(f.id) && f.status === 'paga')) throw new AppError('VALIDATION', 'Uma das taxas foi marcada como paga depois da prévia.')
        checkGuideCompany(guide.companyId)
        Object.assign(guide, { status: 'emitindo', confirmedBy: currentUser().id, confirmedAt: nowISO(), message: null, updatedAt: nowISO() })
        queueGuideJob(guide, 'emissao_guia')
      },
      async recheckGuide(guideId) {
        await wait()
        authorize('fee:write')
        const guide = findGuide(guideId)
        if (!['pendente', 'falhou', 'aguardando_confirmacao'].includes(guide.status)) throw new AppError('VALIDATION', 'Esta guia não pode ser conferida de novo agora.')
        if (db.fees.some((f) => guide.feeIds.includes(f.id) && f.status === 'paga')) throw new AppError('VALIDATION', 'Uma das taxas já está paga: faça uma guia nova sem ela.')
        checkGuideCompany(guide.companyId)
        Object.assign(guide, { status: 'conferindo', preview: null, confirmedBy: null, confirmedAt: null, message: null, updatedAt: nowISO() })
        queueGuideJob(guide, 'previa_guia')
      },
      async cancelGuide(guideId) {
        await wait()
        authorize('fee:write')
        const guide = findGuide(guideId)
        if (guide.status === 'emitida' || guide.status === 'conferir' || guide.status === 'cancelada') throw new AppError('VALIDATION', 'Esta guia já terminou.')
        for (const job of db.portalJobs.filter((j) => j.guideId === guideId)) {
          if (job.status === 'na_fila') Object.assign(job, { status: 'cancelada', finishedAt: nowISO(), message: 'Cancelada antes de começar' })
          else if (isJobActive(job.status)) job.cancelRequested = true
        }
        Object.assign(guide, { status: 'cancelada', message: guide.status === 'incerta' ? 'Conferida no portal e encerrada por quem pediu' : 'Cancelada', updatedAt: nowISO() })
        persist()
      },
      async acceptGuide(guideId) {
        await wait()
        authorize('fee:write')
        const guide = findGuide(guideId)
        if (guide.status !== 'conferir') throw new AppError('VALIDATION', 'Esta guia não está esperando conferência.')
        Object.assign(guide, { status: 'emitida', message: 'PDF conferido por quem pediu', updatedAt: nowISO() })
        persist()
      },
      async getGuideFile(guideId) {
        await wait()
        const guide = findGuide(guideId)
        const content = db.portalGuideFiles[guideId]
        if (!guideHasFile(guide.status) || !content) throw new AppError('NOT_FOUND', 'A guia não tem PDF guardado.')
        return { fileName: guide.fileName ?? 'guia.pdf', contentBase64: content }
      },
      async listStatements(filter = {}) {
        await wait()
        return clone(db.portalStatements.filter((s) => !filter.companyId || s.companyId === filter.companyId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
      },
      async requestStatement(companyId) {
        await wait()
        authorize('fee:write')
        const company = findCompany(companyId)
        checkGuideCompany(companyId)
        const statement: PortalStatement = {
          id: uid(),
          companyId,
          municipalRegistration: company.municipalRegistration,
          status: 'emitindo',
          message: null,
          fileName: null,
          fileSize: null,
          requestedBy: currentUser().id,
          emittedAt: null,
          createdAt: nowISO(),
          updatedAt: nowISO(),
        }
        db.portalStatements.push(statement)
        db.portalJobs.push({
          id: uid(),
          batchId: uid(),
          companyId,
          kind: 'extrato',
          guideId: null,
          statementId: statement.id,
          fiscalYears: null,
          status: 'na_fila',
          step: null,
          message: null,
          failedStep: null,
          municipalRegistration: company.municipalRegistration,
          result: null,
          cancelRequested: false,
          requestedBy: currentUser().id,
          createdAt: nowISO(),
          startedAt: null,
          finishedAt: null,
        })
        persist()
        kickRobot()
        return statement.id
      },
      async cancelStatement(statementId) {
        await wait()
        authorize('fee:write')
        const statement = findStatement(statementId)
        if (statement.status !== 'emitindo') throw new AppError('VALIDATION', 'Este extrato já terminou.')
        for (const job of db.portalJobs.filter((j) => j.statementId === statementId)) {
          if (job.status === 'na_fila') Object.assign(job, { status: 'cancelada', finishedAt: nowISO(), message: 'Cancelada antes de começar' })
          else if (isJobActive(job.status)) job.cancelRequested = true
        }
        Object.assign(statement, { status: 'cancelado', message: 'Cancelado', updatedAt: nowISO() })
        persist()
      },
      async getStatementFile(statementId) {
        await wait()
        const statement = findStatement(statementId)
        const content = db.portalStatementFiles[statementId]
        if ((statement.status !== 'emitido' && statement.status !== 'conferir') || !content) throw new AppError('NOT_FOUND', 'O extrato não tem PDF guardado.')
        return { fileName: statement.fileName ?? 'extrato.pdf', contentBase64: content }
      },
    },

    alerts: {
      async list(filter: AlertFilter = {}) {
        await wait()
        return clone(
          db.alerts
            .filter(
              (a) =>
                (!filter.companyId || a.companyId === filter.companyId) &&
                (!filter.status ||
                  (filter.status === 'pendentes' ? a.status !== 'resolvido' : a.status === filter.status)),
            )
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        )
      },
      async createMany(drafts) {
        await wait()
        authorize('alert:manage')
        const created = insertAlerts(drafts)
        persist()
        return clone(created)
      },
      async markRead(id) {
        await wait()
        authorize('alert:manage')
        const alert = db.alerts.find((a) => a.id === id)
        if (alert && alert.status === 'aberto') {
          alert.status = 'lido'
          alert.readAt = nowISO()
          persist()
        }
      },
      async resolve(id, note) {
        await wait()
        authorize('alert:manage')
        const alert = db.alerts.find((a) => a.id === id)
        if (!alert) throw new AppError('NOT_FOUND', 'Alerta não encontrado.')
        alert.status = 'resolvido'
        alert.resolvedAt = nowISO()
        alert.readAt ??= alert.resolvedAt
        alert.resolutionNote = note
        audit({ action: 'alerta_resolvido', tableName: 'alerts', recordId: id, companyId: alert.companyId, oldValues: null, newValues: { observacao: note } })
        persist()
      },
      async reopen(id) {
        await wait()
        authorize('alert:manage')
        const alert = db.alerts.find((a) => a.id === id)
        if (!alert) throw new AppError('NOT_FOUND', 'Alerta não encontrado.')
        alert.status = 'lido'
        alert.resolvedAt = null
        persist()
      },
      async addNote(id, note) {
        await wait()
        authorize('alert:manage')
        const alert = db.alerts.find((a) => a.id === id)
        if (!alert) throw new AppError('NOT_FOUND', 'Alerta não encontrado.')
        alert.notes.push({ id: uid(), alertId: id, note, authorName: currentUser().fullName, createdAt: nowISO() })
        persist()
      },
    },

    notifications: {
      async list(limit = 100) {
        await wait()
        return clone(db.notificationLogs.slice(0, limit))
      },
      async create(log) {
        db.notificationLogs.unshift({ ...log, id: uid(), createdAt: nowISO() })
        persist()
      },
    },

    audit: {
      async list(filter = {}) {
        await wait()
        authorize('audit:view')
        const rows = db.audit.filter((a) => !filter.companyId || a.companyId === filter.companyId)
        return clone(rows.slice(0, filter.limit ?? 200))
      },
    },

    users: {
      async list() {
        await wait()
        return clone(db.users)
      },
      async updateRole(id, role) {
        await wait()
        authorize('users:manage')
        if (id === db.currentUserId) throw new AppError('FORBIDDEN', 'Você não pode alterar o próprio perfil de acesso.')
        const user = db.users.find((u) => u.id === id)
        if (!user) throw new AppError('NOT_FOUND', 'Usuário não encontrado.')
        audit({ action: 'perfil_alterado', tableName: 'profiles', recordId: id, companyId: null, oldValues: { role: user.role }, newValues: { role } })
        user.role = role
        persist()
      },
      async setActive(id, active) {
        await wait()
        authorize('users:manage')
        if (id === db.currentUserId) throw new AppError('FORBIDDEN', 'Você não pode desativar o próprio usuário.')
        const user = db.users.find((u) => u.id === id)
        if (!user) throw new AppError('NOT_FOUND', 'Usuário não encontrado.')
        user.active = active
        persist()
      },
    },

    search: {
      async global(query) {
        await wait()
        const q = normalizeText(query.trim())
        if (q.length < 2) return []
        const qAlnum = normalizeCnpj(query)
        const companies = new Map(db.companies.map((c) => [c.id, c]))
        const typeName = new Map(db.licenseTypes.map((t) => [t.id, t.name]))
        const results: SearchResult[] = []
        const seen = new Set<string>()
        const push = (r: SearchResult) => {
          const key = `${r.kind}:${r.companyLicenseId ?? r.companyId}:${r.title}`
          if (!seen.has(key)) {
            seen.add(key)
            results.push(r)
          }
        }

        for (const c of db.companies) {
          const byName = normalizeText(`${c.legalName} ${c.tradeName}`).includes(q)
          const byCnpj = qAlnum.length >= 3 && c.cnpj.includes(qAlnum)
          if (byName || byCnpj) push({ kind: 'empresa', companyId: c.id, companyLicenseId: null, title: c.legalName, subtitle: c.cnpj })
        }
        for (const l of db.licenses) {
          const company = companies.get(l.companyId)
          if (!company) continue
          if (l.documentNumber && normalizeText(l.documentNumber).includes(q)) {
            push({ kind: 'licenca', companyId: company.id, companyLicenseId: l.id, title: l.documentNumber, subtitle: `${typeName.get(l.licenseTypeId)} · ${company.legalName}` })
          }
          if (l.protocolNumber && normalizeText(l.protocolNumber).includes(q)) {
            push({ kind: 'protocolo', companyId: company.id, companyLicenseId: l.id, title: l.protocolNumber, subtitle: `${typeName.get(l.licenseTypeId)} · ${company.legalName}` })
          }
        }
        for (const c of db.consultations) {
          const company = companies.get(c.companyId)
          if (!company || !c.protocolNumber || !normalizeText(c.protocolNumber).includes(q)) continue
          push({ kind: 'protocolo', companyId: company.id, companyLicenseId: c.companyLicenseId, title: c.protocolNumber, subtitle: `${typeName.get(c.licenseTypeId)} · ${company.legalName}` })
        }
        for (const d of db.documents) {
          const company = companies.get(d.companyId)
          if (!company || d.archivedAt) continue
          if (normalizeText(`${d.name} ${d.number ?? ''} ${d.fileName ?? ''}`).includes(q)) {
            push({ kind: 'documento', companyId: company.id, companyLicenseId: d.companyLicenseId, title: d.name, subtitle: company.legalName })
          }
        }
        return results.slice(0, 12)
      },
    },

    simulation: createMockSimulationRepository({ db: () => db, persist, wait, authorize, currentUser, audit }),

    demo: {
      async reset() {
        const currentUserId = db.currentUserId
        db = createDemoDatabase(today())
        if (db.users.some((u) => u.id === currentUserId)) db.currentUserId = currentUserId
        persist()
        notify()
      },
      async switchUser(role: UserRole) {
        const user = db.users.find((u) => u.role === role)
        if (!user) throw new AppError('NOT_FOUND', 'Usuário de demonstração não encontrado.')
        db.currentUserId = user.id
        persist()
        notify()
        return clone(user)
      },
    },
  }
}
