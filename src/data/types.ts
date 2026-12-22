import type { AlertDraft } from '@/domain/alert-rules'
import type {
  AppliedLicenseChange,
  CnaeRule,
  Legislation,
  LegislationAnnex,
  LegislationDocument,
  LegislationImportBatch,
  LegislationVersion,
  LicenseOutcome,
  RiskClassification,
  RuleBase,
  RuleCondition,
  RuleQuestion,
  SimulationCnae,
  SimulationResult,
  SimulationRun,
  SimulationRunSummary,
} from '@/domain/simulation/types'
import type { ImportPublication } from '@/domain/simulation/rule-import'
import type {
  Address,
  Alert,
  AuditLog,
  Cnae,
  CnaeLicenseRule,
  CnaeSectorRule,
  Company,
  CompanyFee,
  CompanyLicense,
  CompanyPortalAccess,
  FeeReview,
  FeeReviewAction,
  FeeReviewStatus,
  PortalFeeJob,
  PortalGuide,
  PortalRobot,
  PortalSecretKey,
  PortalStatement,
  CompanyStatus,
  ConsultationType,
  FeeStatus,
  FieldChange,
  IntegrationProvider,
  IntegrationStatus,
  LicenseApplicability,
  LicenseChange,
  LicenseConsultation,
  LicenseDocument,
  LicenseType,
  NotificationLog,
  Sector,
  SectorLicenseRule,
  SystemSettings,
  UserProfile,
  UserRole,
} from '@/domain/types'

/** Contratos da camada de dados. As telas e serviços dependem só destas interfaces. */

export interface CatalogSnapshot {
  sectors: Sector[]
  licenseTypes: LicenseType[]
  sectorLicenseRules: SectorLicenseRule[]
  cnaes: Cnae[]
  cnaeSectorRules: CnaeSectorRule[]
  cnaeLicenseRules: CnaeLicenseRule[]
  providers: IntegrationProvider[]
  settings: SystemSettings
}

export interface CompanyInput {
  legalName: string
  tradeName: string
  cnpj: string
  municipalRegistration: string
  sectorId: string
  mainCnae: string | null
  secondaryCnaes: string[]
  address: Address
  phone: string
  email: string
  responsibleName: string
  notes: string
  status: CompanyStatus
  photoUrl: string | null
}

export interface CompanyLicenseInput {
  licenseTypeId: string
  applicability: LicenseApplicability
  providerCode: string | null
}

export interface LicensePatch {
  applicability?: LicenseApplicability
  providerCode?: string | null
  notes?: string | null
}

export type ConsultationRecord = Omit<LicenseConsultation, 'createdAt'>

export type LicenseStateUpdate = Partial<
  Pick<
    CompanyLicense,
    'applicability' | 'situation' | 'expiresAt' | 'issuedAt' | 'documentNumber' | 'protocolNumber' | 'providerCode' | 'lastCheckedAt'
  >
> & { lastConsultationId: string }

export interface DocumentInput {
  companyLicenseId: string
  companyId: string
  consultationId: string | null
  documentType: string
  name: string
  number: string | null
  issuingAgency: string | null
  issuedAt: string | null
  expiresAt: string | null
}

/** Tudo o que uma consulta grava, persistido de forma atômica. */
export interface ConsultationBundle {
  consultation: ConsultationRecord
  change: { id: string; changes: FieldChange[] } | null
  /** `null` quando a consulta falhou: o estado atual da licença não muda. */
  licenseUpdate: LicenseStateUpdate | null
  alerts: AlertDraft[]
  document: { input: DocumentInput; file: File } | null
}

export interface ConsultationFilter {
  companyId?: string
  companyLicenseId?: string
  type?: ConsultationType
  from?: string
  to?: string
  limit?: number
}

export interface AlertFilter {
  status?: Alert['status'] | 'pendentes'
  companyId?: string
}

export interface SearchResult {
  kind: 'empresa' | 'licenca' | 'protocolo' | 'documento'
  companyId: string
  companyLicenseId: string | null
  title: string
  subtitle: string
}

export interface AuthGateway {
  readonly requiresLogin: boolean
  getCurrentUser(): Promise<UserProfile | null>
  signIn(email: string, password: string): Promise<UserProfile>
  signOut(): Promise<void>
  onChange(listener: (user: UserProfile | null) => void): () => void
}

export interface CatalogRepository {
  getCatalog(): Promise<CatalogSnapshot>
  saveSettings(settings: SystemSettings): Promise<void>
  saveLicenseType(input: Omit<LicenseType, 'id'> & { id?: string }): Promise<LicenseType>
  saveSectorLicenseRule(input: Omit<SectorLicenseRule, 'id'> & { id?: string }): Promise<void>
  deleteSectorLicenseRule(id: string): Promise<void>
  saveCnae(input: { code: string; description: string }): Promise<Cnae>
  saveCnaeSectorRule(input: { cnaeId: string; sectorId: string; priority: number }): Promise<void>
  deleteCnaeSectorRule(id: string): Promise<void>
  saveCnaeLicenseRule(input: Omit<CnaeLicenseRule, 'id'>): Promise<void>
  deleteCnaeLicenseRule(id: string): Promise<void>
  updateProvider(code: string, patch: { status: IntegrationStatus; notes: string | null }): Promise<void>
}

export interface CompanyRepository {
  list(): Promise<Company[]>
  get(id: string): Promise<Company | null>
  create(input: CompanyInput, licenses: CompanyLicenseInput[]): Promise<Company>
  update(id: string, input: CompanyInput): Promise<Company>
  /** Quanto a empresa tem de histórico (mostrado antes de excluir). Só administrador. */
  historyCounts(id: string): Promise<CompanyHistoryCounts>
  /**
   * Exclui a empresa de vez, com todo o histórico (licenças, consultas, documentos, alertas, taxas, guias,
   * extratos e simulações). Só administrador; `confirmation` precisa ser "EXCLUIR". A auditoria guarda um resumo.
   */
  remove(id: string, confirmation: string): Promise<void>
}

export interface CompanyHistoryCounts {
  licenses: number
  consultations: number
  documents: number
  alerts: number
  fees: number
  guides: number
  statements: number
  simulations: number
}

export interface LicenseRepository {
  listAll(): Promise<CompanyLicense[]>
  listByCompany(companyId: string): Promise<CompanyLicense[]>
  get(id: string): Promise<CompanyLicense | null>
  add(companyId: string, input: CompanyLicenseInput): Promise<CompanyLicense>
  update(id: string, patch: LicensePatch): Promise<CompanyLicense>
}

export interface ConsultationRepository {
  list(filter?: ConsultationFilter): Promise<LicenseConsultation[]>
  latestSuccessful(companyLicenseId: string): Promise<LicenseConsultation | null>
  /**
   * Grava consulta + alteração + estado da licença + alertas (+ documento) numa única operação.
   * Falha com CONCURRENT_UPDATE se outra consulta bem-sucedida entrou depois de `expectedPreviousId`.
   */
  record(bundle: ConsultationBundle, expectedPreviousId: string | null): Promise<LicenseConsultation>
  listChanges(filter?: { companyId?: string; limit?: number }): Promise<LicenseChange[]>
}

export interface DocumentRepository {
  list(filter?: { companyId?: string; companyLicenseId?: string; includeArchived?: boolean }): Promise<LicenseDocument[]>
  upload(input: DocumentInput, file: File | null): Promise<LicenseDocument>
  archive(id: string): Promise<void>
  getFileUrl(document: LicenseDocument): Promise<string | null>
}

export interface FeeInput {
  companyId: string
  companyLicenseId: string | null
  description: string
  amount: number | null
  dueDate: string
  status: FeeStatus
  sentAt: string | null
  paidAt: string | null
  notes: string | null
}

/** Taxas das empresas. A guia (arquivo) é opcional; ao trocar, a anterior fica preservada no armazenamento. */
export interface FeeRepository {
  list(filter?: { companyId?: string }): Promise<CompanyFee[]>
  create(input: FeeInput, file: File | null): Promise<CompanyFee>
  update(id: string, input: FeeInput, file: File | null): Promise<CompanyFee>
  remove(id: string): Promise<void>
  getFileUrl(fee: CompanyFee): Promise<string | null>
}

/**
 * Busca de taxas na Prefeitura (Portal THE 4). O site só pede, acompanha e revisa:
 * quem acessa o portal é o robô instalado num computador do escritório.
 */
export interface PortalRepository {
  /** Computadores com o robô (ativos e desativados), e se cada um já tem a chave das senhas. */
  listRobots(): Promise<PortalRobot[]>
  /** Chave das senhas do escritório (parte pública); `null` antes do primeiro computador ser ativado. */
  getSecretKey(): Promise<PortalSecretKey | null>
  /** Código de uso único (30 min) para ativar o robô em mais um computador (só administrador). */
  createRobotActivation(): Promise<{ code: string; expiresAt: string }>
  /** Desativa um computador; as senhas continuam valendo para os outros (só administrador). */
  deactivateRobot(robotId: string): Promise<void>
  /**
   * Saída de emergência (nenhum computador com a chave sobrou): recomeça a chave das senhas neste computador.
   * Todas as senhas guardadas são apagadas e precisam ser digitadas de novo (só administrador).
   */
  resetSecretKey(robotId: string): Promise<void>
  listAccess(): Promise<CompanyPortalAccess[]>
  /** Guarda a senha já TRANCADA com a chave das senhas (só administrador). */
  setSecret(companyId: string, keyId: string, sealedSecret: string): Promise<CompanyPortalAccess>
  clearSecret(companyId: string): Promise<void>
  listJobs(filter?: { companyId?: string; batchId?: string; limit?: number }): Promise<PortalFeeJob[]>
  /** Cria uma busca por empresa; `null` = todos os exercícios. Devolve o lote. */
  requestJobs(companyIds: string[], fiscalYears: number[] | null): Promise<string>
  /** Tira da fila o que não começou e pede para parar o que está em andamento. */
  cancelBatch(batchId: string): Promise<number>
  listReviews(filter?: { companyId?: string; status?: FeeReviewStatus }): Promise<FeeReview[]>
  resolveReview(id: string, action: FeeReviewAction): Promise<FeeReview>
  /** Guias da Prefeitura (mais recentes primeiro). */
  listGuides(filter?: { companyId?: string }): Promise<PortalGuide[]>
  /** Pede a prévia de uma guia com taxas da Prefeitura da mesma empresa e inscrição. Devolve a guia. */
  requestGuide(feeIds: string[]): Promise<string>
  /** Confirma a prévia: o robô confere de novo e clica uma vez em "Emitir Guia". */
  confirmGuide(guideId: string): Promise<void>
  /** Nova prévia (guia pendente, que falhou ou com prévia antiga). */
  recheckGuide(guideId: string): Promise<void>
  /** Cancela (ou encerra uma guia "incerta" depois de conferir no portal). */
  cancelGuide(guideId: string): Promise<void>
  /** PDF que o robô não conseguiu conferir: alguém abriu e aceitou. */
  acceptGuide(guideId: string): Promise<void>
  /** PDF da guia (base64). */
  getGuideFile(guideId: string): Promise<{ fileName: string; contentBase64: string }>
  /** Extratos oficiais da Prefeitura (mais recentes primeiro). */
  listStatements(filter?: { companyId?: string }): Promise<PortalStatement[]>
  /** Pede ao robô o extrato da empresa (botão "Extrato Débito" do portal). Devolve o extrato. */
  requestStatement(companyId: string): Promise<string>
  /** Desiste de um extrato que ainda não saiu. */
  cancelStatement(statementId: string): Promise<void>
  /** PDF do extrato (base64). */
  getStatementFile(statementId: string): Promise<{ fileName: string; contentBase64: string }>
}

export interface AlertRepository {
  list(filter?: AlertFilter): Promise<Alert[]>
  /** Ignora rascunhos cuja `dedupeKey` já tenha alerta não resolvido. */
  createMany(drafts: AlertDraft[]): Promise<Alert[]>
  markRead(id: string): Promise<void>
  resolve(id: string, note: string | null): Promise<void>
  reopen(id: string): Promise<void>
  addNote(id: string, note: string): Promise<void>
}

export interface NotificationLogRepository {
  list(limit?: number): Promise<NotificationLog[]>
  create(log: Omit<NotificationLog, 'id' | 'createdAt'>): Promise<void>
}

export interface AuditRepository {
  list(filter?: { companyId?: string; limit?: number }): Promise<AuditLog[]>
}

export interface UserRepository {
  list(): Promise<UserProfile[]>
  updateRole(id: string, role: UserRole): Promise<void>
  setActive(id: string, active: boolean): Promise<void>
}

export interface SearchRepository {
  global(query: string): Promise<SearchResult[]>
}

export type LegislationInput = Omit<Legislation, 'id'> & { id?: string }
export type LegislationVersionInput = Omit<LegislationVersion, 'id'> & { id?: string }
export type LegislationAnnexInput = Omit<LegislationAnnex, 'id'> & { id?: string }
export type LegislationDocumentInput = Omit<LegislationDocument, 'id'> & { id?: string }
export type RiskClassificationInput = Omit<RiskClassification, 'id'> & { id?: string }
export type RuleQuestionInput = Omit<RuleQuestion, 'id'> & { id?: string }

export interface SaveVersionOptions {
  /** Copia regras e efeitos nas licenças de outra versão (ex.: a versão anterior). */
  copyRulesFromVersionId?: string | null
  /** Encerra a vigência desta versão no dia anterior ao início da nova. */
  closePreviousVersionId?: string | null
}

export interface CnaeRuleInput extends Omit<CnaeRule, 'id' | 'conditions'> {
  id?: string
  /** Usada apenas se o CNAE ainda não existir no catálogo. */
  cnaeDescription?: string | null
  conditions: Omit<RuleCondition, 'id'>[]
}

export interface LicenseRuleInput {
  legislationVersionId: string
  classificationId: string
  licenseTypeId: string
  /** `null` remove o efeito (a regra é desativada, não excluída). */
  outcome: LicenseOutcome | null
  notes?: string | null
}

export interface SimulationRunInput {
  companyId: string | null
  companyName: string | null
  cnpj: string | null
  uf: string
  city: string
  referenceDate: string
  cnaes: SimulationCnae[]
  result: SimulationResult
}

/**
 * Legislação, regras e histórico da Simulação de Licenciamento.
 * Regras nunca são excluídas: são desativadas. Simulações são imutáveis.
 */
export interface SimulationRepository {
  getRuleBase(): Promise<RuleBase>
  saveLegislation(input: LegislationInput): Promise<Legislation>
  saveVersion(input: LegislationVersionInput, options?: SaveVersionOptions): Promise<LegislationVersion>
  saveClassification(input: RiskClassificationInput): Promise<RiskClassification>
  saveQuestion(input: RuleQuestionInput): Promise<RuleQuestion>
  saveCnaeRule(input: CnaeRuleInput): Promise<CnaeRule>
  setCnaeRuleActive(id: string, active: boolean): Promise<void>
  saveLicenseRule(input: LicenseRuleInput): Promise<void>
  saveAnnex(input: LegislationAnnexInput): Promise<LegislationAnnex>
  /** Registra/atualiza um documento da biblioteca de legislação (metadados; o arquivo fica preservado na biblioteca). */
  saveDocument(input: LegislationDocumentInput): Promise<LegislationDocument>
  /**
   * Publica uma importação revisada pelo administrador, numa única operação: cria a nova versão (ou complementa
   * uma existente), copia as regras inalteradas, desativa as substituídas e registra o lote. Nada é excluído.
   */
  publishImport(publication: ImportPublication): Promise<{ versionId: string; inserted: number }>
  listImportBatches(): Promise<LegislationImportBatch[]>
  saveRun(input: SimulationRunInput): Promise<SimulationRun>
  listRuns(filter?: { companyId?: string; limit?: number }): Promise<SimulationRunSummary[]>
  getRun(id: string): Promise<SimulationRun | null>
  /** Atualiza o perfil de licenciamento da empresa. Nunca exclui registros. */
  applyToCompany(runId: string, companyId: string, changes: AppliedLicenseChange[]): Promise<void>
}

export interface DataSource {
  readonly mode: 'demo' | 'supabase'
  auth: AuthGateway
  catalog: CatalogRepository
  companies: CompanyRepository
  licenses: LicenseRepository
  consultations: ConsultationRepository
  documents: DocumentRepository
  fees: FeeRepository
  portal: PortalRepository
  alerts: AlertRepository
  notifications: NotificationLogRepository
  audit: AuditRepository
  users: UserRepository
  search: SearchRepository
  simulation: SimulationRepository
  /** Somente no modo demonstração. */
  demo?: {
    reset(): Promise<void>
    switchUser(role: UserRole): Promise<UserProfile>
  }
}
