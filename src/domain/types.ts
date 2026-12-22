/** Data no formato ISO `YYYY-MM-DD` (sem fuso). */
export type ISODate = string
/** Data e hora ISO 8601 com fuso. */
export type ISODateTime = string
export type UUID = string

export type UserRole = 'administrador' | 'contador' | 'colaborador' | 'consulta'

export type CompanyStatus = 'ativa' | 'inativa' | 'em_implantacao'

/** Decisão do escritório sobre a licença para aquela empresa. */
export type LicenseApplicability = 'aplicavel' | 'nao_aplicavel' | 'dispensada' | 'em_analise'

/** Situação informada pela fonte (órgão) ou registrada manualmente numa consulta. */
export type LicenseSituation = 'regular' | 'vencida' | 'pendente' | 'em_renovacao' | 'em_analise'

/** Status exibido, calculado a partir de aplicabilidade + situação + vencimento. */
export type LicenseStatus =
  | 'regular'
  | 'atencao'
  | 'vencida'
  | 'pendente'
  | 'em_renovacao'
  | 'nao_aplicavel'
  | 'dispensada'
  | 'em_analise'

export type ExpirationLevel =
  | 'sem_validade'
  | 'regular'
  | 'atencao_preventiva'
  | 'atencao'
  | 'atencao_alta'
  | 'critico'
  | 'vencida'

/** Situação agregada da empresa (badge da tabela do setor). */
export type CompanyHealth = 'regular' | 'atencao' | 'pendencia'

export type ConsultationType = 'automatica' | 'manual'
export type ConsultationOutcome = 'sucesso' | 'erro'

export type AlertCategory =
  | 'vencimento_proximo'
  | 'licenca_vencida'
  | 'alteracao_detectada'
  | 'consulta_com_erro'
  | 'documento_pendente'
  | 'renovacao_em_andamento'

export type AlertPriority = 'baixa' | 'media' | 'alta' | 'critica'
export type AlertStatus = 'aberto' | 'lido' | 'resolvido'

export type IntegrationStatus = 'pendente' | 'ativa' | 'inativa' | 'erro'
export type AgencyScope = 'municipal' | 'estadual' | 'federal' | 'conselho'

export type SectorColor = 'orange' | 'green' | 'purple' | 'blue' | 'pink' | 'amber' | 'lime' | 'indigo' | 'cyan' | 'slate'
export type SectorIcon = 'utensils' | 'stethoscope' | 'scale' | 'factory' | 'paw' | 'hardhat' | 'basket' | 'truck' | 'tower' | 'store'

export type NotificationChannelKind = 'interna' | 'email' | 'whatsapp'
export type NotificationTemplateCode = 'd90' | 'd60' | 'd30' | 'd15' | 'd7' | 'vencida'

export interface UserProfile {
  id: UUID
  fullName: string
  email: string
  role: UserRole
  active: boolean
}

export interface Sector {
  id: UUID
  slug: string
  name: string
  color: SectorColor
  icon: SectorIcon
  coverImageUrl: string | null
  sortOrder: number
  active: boolean
}

export interface IntegrationProvider {
  id: UUID
  code: string
  name: string
  shortName: string
  agency: string
  status: IntegrationStatus
  notes: string | null
}

export interface LicenseType {
  id: UUID
  code: string
  name: string
  shortName: string
  agency: string
  agencyScope: AgencyScope
  defaultProviderCode: string | null
  hasExpiration: boolean
  sortOrder: number
  active: boolean
}

/** Perfil de licenciamento do setor: licença sugerida e aplicabilidade inicial (sempre editável). */
export interface SectorLicenseRule {
  id: UUID
  sectorId: UUID
  licenseTypeId: UUID
  defaultApplicability: LicenseApplicability
  showInTable: boolean
  sortOrder: number
  notes: string | null
}

export interface Cnae {
  id: UUID
  code: string
  description: string
}

export interface CnaeSectorRule {
  id: UUID
  cnaeId: UUID
  sectorId: UUID
  priority: number
}

export interface CnaeLicenseRule {
  id: UUID
  cnaeId: UUID
  licenseTypeId: UUID
  applicability: LicenseApplicability
  notes: string | null
}

export interface Address {
  street: string
  number: string
  complement: string
  district: string
  city: string
  state: string
  zipCode: string
}

export interface Company {
  id: UUID
  legalName: string
  tradeName: string
  /** 14 caracteres sem máscara (aceita CNPJ alfanumérico). */
  cnpj: string
  /** Inscrição municipal sem pontuação (zeros à esquerda preservados); vazia quando não informada. */
  municipalRegistration: string
  sectorId: UUID
  mainCnae: string | null
  secondaryCnaes: string[]
  address: Address
  phone: string
  email: string
  responsibleName: string
  notes: string
  status: CompanyStatus
  photoUrl: string | null
  createdAt: ISODateTime
  updatedAt: ISODateTime
  createdBy: UUID | null
}

export interface CompanyLicense {
  id: UUID
  companyId: UUID
  licenseTypeId: UUID
  applicability: LicenseApplicability
  situation: LicenseSituation | null
  issuedAt: ISODate | null
  expiresAt: ISODate | null
  documentNumber: string | null
  protocolNumber: string | null
  providerCode: string | null
  lastConsultationId: UUID | null
  lastCheckedAt: ISODateTime | null
  notes: string | null
  createdAt: ISODateTime
  updatedAt: ISODateTime
}

export interface LicenseConsultation {
  id: UUID
  companyLicenseId: UUID
  companyId: UUID
  licenseTypeId: UUID
  consultedAt: ISODateTime
  type: ConsultationType
  outcome: ConsultationOutcome
  errorMessage: string | null
  situation: LicenseSituation | null
  issuedAt: ISODate | null
  expiresAt: ISODate | null
  providerCode: string | null
  sourceLabel: string | null
  documentNumber: string | null
  protocolNumber: string | null
  notes: string | null
  responsibleId: UUID | null
  responsibleName: string
  previousConsultationId: UUID | null
  changeDetected: boolean
  createdAt: ISODateTime
}

export type ComparableField = 'situation' | 'expiresAt' | 'issuedAt' | 'documentNumber' | 'protocolNumber'

export interface FieldChange {
  field: ComparableField
  previous: string | null
  current: string | null
}

export interface LicenseChange {
  id: UUID
  companyLicenseId: UUID
  companyId: UUID
  consultationId: UUID
  previousConsultationId: UUID
  changes: FieldChange[]
  detectedAt: ISODateTime
}

/** Situação gravada de uma taxa. "Vencida" não é gravada: é calculada pelo vencimento (ver domain/fees). */
export type FeeStatus = 'a_enviar' | 'enviada' | 'paga'

/** Manual (cadastrada pela equipe) ou Prefeitura (importada do extrato pela busca). */
export type FeeOrigin = 'manual' | 'prefeitura'

/** Taxa (guia) da empresa: controle de envio ao cliente e de pagamento. */
export interface CompanyFee {
  id: UUID
  companyId: UUID
  /** Licença a que a taxa se refere (opcional). */
  companyLicenseId: UUID | null
  description: string
  /** Valor em reais; `null` quando ainda não se sabe. */
  amount: number | null
  dueDate: ISODate
  status: FeeStatus
  sentAt: ISODate | null
  paidAt: ISODate | null
  notes: string | null
  fileName: string | null
  mimeType: string | null
  sizeBytes: number | null
  storagePath: string | null
  createdAt: ISODateTime
  updatedAt: ISODateTime
  origin: FeeOrigin
  /** Dados do extrato da Prefeitura (só nas taxas de origem "prefeitura"); campo ausente fica `null`, nunca zero. */
  municipalRegistration: string
  taxName: string | null
  fiscalYear: number | null
  installment: string | null
  entryCode: string | null
  launchedAmount: number | null
  updatedAmount: number | null
  chargesAmount: number | null
  daysOverdue: number | null
  municipalStatus: string | null
  portalUpdatedAt: ISODateTime | null
  /** Guia emitida pelo robô na Prefeitura que inclui esta taxa (a mais recente). */
  portalGuideId: UUID | null
}

/** Uma linha do extrato da Prefeitura, como o robô leu (valores em reais, datas de calendário). */
export interface PortalFeeItem {
  municipalRegistration?: string
  taxName?: string
  fiscalYear?: number
  installment?: string
  entryCode?: string
  dueDate?: ISODate
  launchedAmount?: number
  updatedAmount?: number
  chargesAmount?: number
  total?: number
  daysOverdue?: number
  municipalStatus?: string
  /** Só em "valor alterado depois do envio": o total anterior. */
  previousTotal?: number
  /** Só em "sumiu do extrato": a descrição da taxa. */
  description?: string
}

/** Um computador do escritório com o robô. Vários podem ficar ativos ao mesmo tempo. */
export interface PortalRobot {
  id: UUID
  name: string
  /** Chave pública própria do computador (para receber a cópia da chave das senhas). */
  publicKey: JsonWebKey
  active: boolean
  /** Já tem a cópia da chave das senhas (pode abrir as senhas e pegar tarefas). */
  keyReady: boolean
  lastSeenAt: ISODateTime | null
  createdAt: ISODateTime
}

/** Chave das senhas do escritório (só a parte pública): o site tranca cada senha da Prefeitura com ela. */
export interface PortalSecretKey {
  id: UUID
  publicKey: JsonWebKey
}

export type PortalAccessStatus = 'sem_senha' | 'pronta' | 'senha_recusada' | 'intervencao'

export interface CompanyPortalAccess {
  id: UUID
  companyId: UUID
  status: PortalAccessStatus
  secretSetAt: ISODateTime | null
  secretSetBy: UUID | null
  lastSuccessAt: ISODateTime | null
  lastMessage: string | null
  updatedAt: ISODateTime
}

export type PortalJobStatus = 'na_fila' | 'em_andamento' | 'intervencao' | 'concluida' | 'falhou' | 'cancelada'

export interface PortalImportResult {
  included: number
  updated: number
  kept: number
  review: number
  outsideFilter: number
  read: number
  /** Consulta válida, com todas as páginas lidas. */
  complete: boolean
}

/** Tarefa da fila do robô: busca no extrato, prévia da guia ou emissão da guia. */
export type PortalJobKind = 'consulta' | 'previa_guia' | 'emissao_guia' | 'extrato'

export interface PortalFeeJob {
  id: UUID
  batchId: UUID
  companyId: UUID
  kind: PortalJobKind
  /** Guia da tarefa (prévia ou emissão). */
  guideId: UUID | null
  /** Extrato oficial da tarefa ("Extrato Débito"). */
  statementId: UUID | null
  /** `null` = todos os exercícios. */
  fiscalYears: number[] | null
  status: PortalJobStatus
  /** Etapa atual, para a tela. */
  step: string | null
  message: string | null
  failedStep: string | null
  municipalRegistration: string | null
  result: PortalImportResult | null
  cancelRequested: boolean
  requestedBy: UUID | null
  createdAt: ISODateTime
  startedAt: ISODateTime | null
  finishedAt: ISODateTime | null
}

/**
 * Guia da Prefeitura emitida pelo robô (Etapa 3): prévia no portal → confirmação → um clique em "Emitir Guia".
 * conferindo/emitindo = robô trabalhando; aguardando_confirmacao = prévia pronta; emitida/conferir = PDF guardado
 * ("conferir": o robô não conseguiu conferir o conteúdo); pendente = o portal recusou (nada foi gerado);
 * incerta = clicou e não ficou claro se saiu (conferir no portal antes de emitir de novo).
 */
export type PortalGuideStatus =
  | 'conferindo'
  | 'aguardando_confirmacao'
  | 'emitindo'
  | 'emitida'
  | 'conferir'
  | 'pendente'
  | 'incerta'
  | 'falhou'
  | 'cancelada'

/** Uma taxa da guia como está no sistema (no pedido). */
export interface PortalGuideItem {
  feeId: UUID
  taxName: string | null
  fiscalYear: number | null
  installment: string | null
  entryCode: string | null
  dueDate: ISODate | null
  /** Valor no sistema quando a guia foi pedida. */
  total: number | null
}

/** O que o portal mostrou na prévia (valores do dia). */
export interface PortalGuidePreview {
  items: (PortalGuideItem & { updatedAmount: number | null; chargesAmount: number | null; municipalStatus: string | null })[]
  count: number
  guides: number | null
  emolument: number | null
  /** Total do resumo "Selecionado". */
  total: number | null
  /** Soma das linhas marcadas (sem o emolumento). */
  rowsTotal: number | null
  includesEmolument: boolean | null
  readAt: ISODateTime | null
}

export interface PortalGuide {
  id: UUID
  companyId: UUID
  municipalRegistration: string
  status: PortalGuideStatus
  feeIds: UUID[]
  items: PortalGuideItem[]
  preview: PortalGuidePreview | null
  message: string | null
  fileName: string | null
  fileSize: number | null
  /** O robô conferiu o PDF (CNPJ/inscrição e total ou códigos)? */
  checksOk: boolean | null
  requestedBy: UUID | null
  confirmedBy: UUID | null
  confirmedAt: ISODateTime | null
  emittedAt: ISODateTime | null
  createdAt: ISODateTime
  updatedAt: ISODateTime
}

/** Extrato oficial da Prefeitura (PDF do botão "Extrato Débito" do portal). */
export type PortalStatementStatus = 'emitindo' | 'emitido' | 'conferir' | 'falhou' | 'cancelado'

export interface PortalStatement {
  id: UUID
  companyId: UUID
  municipalRegistration: string
  status: PortalStatementStatus
  message: string | null
  fileName: string | null
  fileSize: number | null
  requestedBy: UUID | null
  emittedAt: ISODateTime | null
  createdAt: ISODateTime
  updatedAt: ISODateTime
}

export type FeeReviewKind = 'tributo_desconhecido' | 'identificador_insuficiente' | 'possivel_duplicidade' | 'sumiu_do_extrato' | 'valor_alterado_apos_envio'
export type FeeReviewStatus = 'pendente' | 'resolvida' | 'descartada'
export type FeeReviewAction = 'mesma_taxa' | 'taxa_nova' | 'importar' | 'ignorar' | 'ciente' | 'marcar_paga'

export interface FeeReview {
  id: UUID
  companyId: UUID
  jobId: UUID | null
  /** Taxa relacionada (manual parecida, taxa que sumiu ou que mudou de valor). */
  feeId: UUID | null
  kind: FeeReviewKind
  itemKey: string
  item: PortalFeeItem | null
  status: FeeReviewStatus
  resolution: FeeReviewAction | null
  createdAt: ISODateTime
  resolvedAt: ISODateTime | null
  resolvedBy: UUID | null
}

export interface LicenseDocument {
  id: UUID
  companyLicenseId: UUID
  companyId: UUID
  consultationId: UUID | null
  documentType: string
  name: string
  number: string | null
  issuingAgency: string | null
  issuedAt: ISODate | null
  expiresAt: ISODate | null
  fileName: string | null
  mimeType: string | null
  sizeBytes: number | null
  storagePath: string | null
  uploadedAt: ISODateTime
  uploadedBy: UUID | null
  uploadedByName: string
  archivedAt: ISODateTime | null
}

export interface AlertNote {
  id: UUID
  alertId: UUID
  note: string
  authorName: string
  createdAt: ISODateTime
}

export interface Alert {
  id: UUID
  companyId: UUID
  companyLicenseId: UUID | null
  category: AlertCategory
  priority: AlertPriority
  title: string
  message: string
  status: AlertStatus
  dedupeKey: string | null
  consultationId: UUID | null
  changeId: UUID | null
  readAt: ISODateTime | null
  resolvedAt: ISODateTime | null
  resolutionNote: string | null
  notes: AlertNote[]
  createdAt: ISODateTime
}

export interface NotificationLog {
  id: UUID
  alertId: UUID | null
  channel: NotificationChannelKind
  template: NotificationTemplateCode | null
  recipient: string | null
  status: 'pendente' | 'enviado' | 'falha' | 'ignorado'
  error: string | null
  createdAt: ISODateTime
}

export interface AuditLog {
  id: UUID
  occurredAt: ISODateTime
  userId: UUID | null
  userName: string | null
  action: string
  tableName: string
  recordId: string | null
  companyId: UUID | null
  oldValues: Record<string, unknown> | null
  newValues: Record<string, unknown> | null
  origin: 'app' | 'rotina' | 'integracao' | 'sistema'
}

export interface ExpirationThresholds {
  /** Até quantos dias antes do vencimento entra em "atenção preventiva". */
  preventiveDays: number
  attentionDays: number
  highDays: number
  criticalDays: number
}

export interface RegularityWeights {
  regular: number
  atencao_preventiva: number
  atencao: number
  atencao_alta: number
  critico: number
  em_renovacao: number
  vencida: number
  pendente: number
}

export interface SystemSettings {
  expirationThresholds: ExpirationThresholds
  regularityWeights: RegularityWeights
  /** Dias antes do vencimento em que um aviso é disparado (0 = no dia do vencimento/vencida). */
  notificationScheduleDays: number[]
  monitoringJob: { enabled: boolean; cron: string }
  /** Tributos do extrato da Prefeitura importados como taxa (texto original do portal). */
  portalFeeTaxNames: string[]
}
