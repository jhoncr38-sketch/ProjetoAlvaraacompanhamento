import { DEFAULT_SETTINGS } from '@/domain/settings'
import type {
  Alert,
  AuditLog,
  Cnae,
  CnaeLicenseRule,
  CnaeSectorRule,
  Company,
  CompanyFee,
  CompanyPortalAccess,
  FeeReview,
  PortalFeeItem,
  PortalFeeJob,
  PortalGuide,
  PortalStatement,
  PortalGuideItem,
  PortalGuidePreview,
  PortalRobot,
  CompanyLicense,
  IntegrationProvider,
  LicenseChange,
  LicenseConsultation,
  LicenseDocument,
  LicenseType,
  NotificationLog,
  Sector,
  SectorLicenseRule,
  SystemSettings,
  UserProfile,
} from '@/domain/types'
import type { CompanyInput } from '../types'

/** Linha crua vinda do PostgREST (snake_case). */
export type Row = Record<string, any>

export const toProfile = (r: Row): UserProfile => ({ id: r.id, fullName: r.full_name, email: r.email, role: r.role, active: r.active })

export const toSector = (r: Row): Sector => ({
  id: r.id,
  slug: r.slug,
  name: r.name,
  color: r.color,
  icon: r.icon,
  coverImageUrl: r.cover_image_url,
  sortOrder: r.sort_order,
  active: r.active,
})

export const toProvider = (r: Row): IntegrationProvider => ({
  id: r.id,
  code: r.code,
  name: r.name,
  shortName: r.short_name,
  agency: r.agency,
  status: r.status,
  notes: r.notes,
})

export const toLicenseType = (r: Row): LicenseType => ({
  id: r.id,
  code: r.code,
  name: r.name,
  shortName: r.short_name,
  agency: r.agency,
  agencyScope: r.agency_scope,
  defaultProviderCode: r.default_provider_code,
  hasExpiration: r.has_expiration,
  sortOrder: r.sort_order,
  active: r.active,
})

export const fromLicenseType = (t: Omit<LicenseType, 'id'> & { id?: string }): Row => ({
  ...(t.id ? { id: t.id } : {}),
  code: t.code,
  name: t.name,
  short_name: t.shortName,
  agency: t.agency,
  agency_scope: t.agencyScope,
  default_provider_code: t.defaultProviderCode,
  has_expiration: t.hasExpiration,
  sort_order: t.sortOrder,
  active: t.active,
})

export const toSectorRule = (r: Row): SectorLicenseRule => ({
  id: r.id,
  sectorId: r.sector_id,
  licenseTypeId: r.license_type_id,
  defaultApplicability: r.default_applicability,
  showInTable: r.show_in_table,
  sortOrder: r.sort_order,
  notes: r.notes,
})

export const toCnae = (r: Row): Cnae => ({ id: r.id, code: r.code, description: r.description })
export const toCnaeSectorRule = (r: Row): CnaeSectorRule => ({ id: r.id, cnaeId: r.cnae_id, sectorId: r.sector_id, priority: r.priority })
export const toCnaeLicenseRule = (r: Row): CnaeLicenseRule => ({
  id: r.id,
  cnaeId: r.cnae_id,
  licenseTypeId: r.license_type_id,
  applicability: r.applicability,
  notes: r.notes,
})

const SETTING_KEYS = {
  expirationThresholds: 'expiration_thresholds',
  regularityWeights: 'regularity_weights',
  notificationScheduleDays: 'notification_schedule_days',
  monitoringJob: 'monitoring_job',
  portalFeeTaxNames: 'portal_fee_tax_names',
} as const

export function toSettings(rows: Row[]): SystemSettings {
  const byKey = new Map(rows.map((r) => [r.key as string, r.value]))
  return {
    expirationThresholds: { ...DEFAULT_SETTINGS.expirationThresholds, ...byKey.get(SETTING_KEYS.expirationThresholds) },
    regularityWeights: { ...DEFAULT_SETTINGS.regularityWeights, ...byKey.get(SETTING_KEYS.regularityWeights) },
    notificationScheduleDays: byKey.get(SETTING_KEYS.notificationScheduleDays) ?? DEFAULT_SETTINGS.notificationScheduleDays,
    monitoringJob: { ...DEFAULT_SETTINGS.monitoringJob, ...byKey.get(SETTING_KEYS.monitoringJob) },
    portalFeeTaxNames: byKey.get(SETTING_KEYS.portalFeeTaxNames) ?? DEFAULT_SETTINGS.portalFeeTaxNames,
  }
}

export function fromSettings(s: SystemSettings): Row[] {
  return (Object.keys(SETTING_KEYS) as (keyof typeof SETTING_KEYS)[]).map((k) => ({ key: SETTING_KEYS[k], value: s[k] }))
}

export const COMPANY_SELECT = '*, company_cnaes(is_primary, cnaes(code))'

export function toCompany(r: Row): Company {
  const cnaes: Row[] = r.company_cnaes ?? []
  return {
    id: r.id,
    legalName: r.legal_name,
    tradeName: r.trade_name,
    cnpj: r.cnpj,
    municipalRegistration: r.municipal_registration ?? '',
    sectorId: r.sector_id,
    mainCnae: cnaes.find((c) => c.is_primary)?.cnaes?.code ?? null,
    secondaryCnaes: cnaes.filter((c) => !c.is_primary).map((c) => c.cnaes?.code as string).filter(Boolean),
    address: {
      street: r.address_street,
      number: r.address_number,
      complement: r.address_complement,
      district: r.address_district,
      city: r.city,
      state: r.state,
      zipCode: r.zip_code,
    },
    phone: r.phone,
    email: r.email,
    responsibleName: r.responsible_name,
    notes: r.notes,
    status: r.status,
    photoUrl: r.photo_url,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    createdBy: r.created_by,
  }
}

export const fromCompany = (c: CompanyInput): Row => ({
  legal_name: c.legalName,
  trade_name: c.tradeName,
  cnpj: c.cnpj,
  municipal_registration: c.municipalRegistration,
  sector_id: c.sectorId,
  address_street: c.address.street,
  address_number: c.address.number,
  address_complement: c.address.complement,
  address_district: c.address.district,
  city: c.address.city,
  state: c.address.state,
  zip_code: c.address.zipCode,
  phone: c.phone,
  email: c.email,
  responsible_name: c.responsibleName,
  notes: c.notes,
  status: c.status,
  photo_url: c.photoUrl,
})

export const toLicense = (r: Row): CompanyLicense => ({
  id: r.id,
  companyId: r.company_id,
  licenseTypeId: r.license_type_id,
  applicability: r.applicability,
  situation: r.situation,
  issuedAt: r.issued_at,
  expiresAt: r.expires_at,
  documentNumber: r.document_number,
  protocolNumber: r.protocol_number,
  providerCode: r.provider_code,
  lastConsultationId: r.last_consultation_id,
  lastCheckedAt: r.last_checked_at,
  notes: r.notes,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

export const toConsultation = (r: Row): LicenseConsultation => ({
  id: r.id,
  companyLicenseId: r.company_license_id,
  companyId: r.company_id,
  licenseTypeId: r.license_type_id,
  consultedAt: r.consulted_at,
  type: r.type,
  outcome: r.outcome,
  errorMessage: r.error_message,
  situation: r.situation,
  issuedAt: r.issued_at,
  expiresAt: r.expires_at,
  providerCode: r.provider_code,
  sourceLabel: r.source_label,
  documentNumber: r.document_number,
  protocolNumber: r.protocol_number,
  notes: r.notes,
  responsibleId: r.responsible_id,
  responsibleName: r.responsible_name,
  previousConsultationId: r.previous_consultation_id,
  changeDetected: r.change_detected,
  createdAt: r.created_at,
})

export const fromConsultation = (c: Omit<LicenseConsultation, 'createdAt'>): Row => ({
  id: c.id,
  company_license_id: c.companyLicenseId,
  consulted_at: c.consultedAt,
  type: c.type,
  outcome: c.outcome,
  error_message: c.errorMessage,
  situation: c.situation,
  issued_at: c.issuedAt,
  expires_at: c.expiresAt,
  provider_code: c.providerCode,
  source_label: c.sourceLabel,
  document_number: c.documentNumber,
  protocol_number: c.protocolNumber,
  notes: c.notes,
  responsible_name: c.responsibleName,
  change_detected: c.changeDetected,
})

export const toChange = (r: Row): LicenseChange => ({
  id: r.id,
  companyLicenseId: r.company_license_id,
  companyId: r.company_id,
  consultationId: r.consultation_id,
  previousConsultationId: r.previous_consultation_id,
  changes: r.changes,
  detectedAt: r.detected_at,
})

export const toDocument = (r: Row): LicenseDocument => ({
  id: r.id,
  companyLicenseId: r.company_license_id,
  companyId: r.company_id,
  consultationId: r.consultation_id,
  documentType: r.document_type,
  name: r.name,
  number: r.number,
  issuingAgency: r.issuing_agency,
  issuedAt: r.issued_at,
  expiresAt: r.expires_at,
  fileName: r.file_name,
  mimeType: r.mime_type,
  sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes),
  storagePath: r.storage_path,
  uploadedAt: r.uploaded_at,
  uploadedBy: r.uploaded_by,
  uploadedByName: r.uploaded_by_name,
  archivedAt: r.archived_at,
})

export const toFee = (r: Row): CompanyFee => ({
  id: r.id,
  companyId: r.company_id,
  companyLicenseId: r.company_license_id,
  description: r.description,
  amount: r.amount === null ? null : Number(r.amount),
  dueDate: r.due_date,
  status: r.status,
  sentAt: r.sent_at,
  paidAt: r.paid_at,
  notes: r.notes,
  fileName: r.file_name,
  mimeType: r.mime_type,
  sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes),
  storagePath: r.storage_path,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  origin: r.origin ?? 'manual',
  municipalRegistration: r.municipal_registration ?? '',
  taxName: r.tax_name ?? null,
  fiscalYear: r.fiscal_year ?? null,
  installment: r.installment ?? null,
  entryCode: r.entry_code ?? null,
  launchedAmount: num(r.launched_amount),
  updatedAmount: num(r.updated_amount),
  chargesAmount: num(r.charges_amount),
  daysOverdue: r.days_overdue ?? null,
  municipalStatus: r.municipal_status ?? null,
  portalUpdatedAt: r.portal_updated_at ?? null,
  portalGuideId: r.portal_guide_id ?? null,
})

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))

/** Item do extrato gravado pelo banco (chaves em inglês, snake_case) → formato do sistema. */
export function toPortalItem(r: Row | null): PortalFeeItem | null {
  if (!r) return null
  const item: PortalFeeItem = {
    municipalRegistration: r.municipal_registration ?? undefined,
    taxName: r.tax_name ?? undefined,
    fiscalYear: r.fiscal_year ?? undefined,
    installment: r.installment ?? undefined,
    entryCode: r.entry_code ?? undefined,
    dueDate: r.due_date ?? undefined,
    launchedAmount: num(r.launched_amount) ?? undefined,
    updatedAmount: num(r.updated_amount) ?? undefined,
    chargesAmount: num(r.charges_amount) ?? undefined,
    total: num(r.total) ?? undefined,
    daysOverdue: r.days_overdue ?? undefined,
    municipalStatus: r.municipal_status ?? undefined,
    previousTotal: num(r.previous_total) ?? undefined,
    description: r.description ?? undefined,
  }
  for (const key of Object.keys(item) as (keyof PortalFeeItem)[]) if (item[key] === undefined) delete item[key]
  return item
}

export const toPortalRobot = (r: Row, activeKeyId: string | null): PortalRobot => ({
  id: r.id,
  name: r.name,
  publicKey: r.public_key,
  active: r.active,
  keyReady: !!activeKeyId && r.key_id === activeKeyId,
  lastSeenAt: r.last_seen_at,
  createdAt: r.created_at,
})

export const toPortalAccess = (r: Row): CompanyPortalAccess => ({
  id: r.id,
  companyId: r.company_id,
  status: r.status,
  secretSetAt: r.secret_set_at,
  secretSetBy: r.secret_set_by,
  lastSuccessAt: r.last_success_at,
  lastMessage: r.last_message,
  updatedAt: r.updated_at,
})

export const toPortalJob = (r: Row): PortalFeeJob => ({
  id: r.id,
  batchId: r.batch_id,
  companyId: r.company_id,
  kind: r.kind ?? 'consulta',
  guideId: r.guide_id ?? null,
  statementId: r.statement_id ?? null,
  fiscalYears: r.fiscal_years,
  status: r.status,
  step: r.step,
  message: r.message,
  failedStep: r.failed_step,
  municipalRegistration: r.municipal_registration,
  result: r.result
    ? {
        included: r.result.incluidas ?? 0,
        updated: r.result.atualizadas ?? 0,
        kept: r.result.mantidas ?? 0,
        review: r.result.revisao ?? 0,
        outsideFilter: r.result.fora_do_filtro ?? 0,
        read: r.result.lidas ?? 0,
        complete: !!r.result.completa,
      }
    : null,
  cancelRequested: r.cancel_requested,
  requestedBy: r.requested_by,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
})

const toGuideItem = (r: Row): PortalGuideItem => ({
  feeId: r.fee_id,
  taxName: r.tax_name ?? null,
  fiscalYear: r.fiscal_year ?? null,
  installment: r.installment === null || r.installment === undefined ? null : String(r.installment),
  entryCode: r.entry_code ?? null,
  dueDate: r.due_date ?? null,
  total: num(r.total),
})

/** Prévia gravada pelo robô (chaves snake_case, valores em texto "1234.56"). */
export function toGuidePreview(r: Row | null): PortalGuidePreview | null {
  if (!r || !Array.isArray(r.items)) return null
  const s = r.summary ?? {}
  return {
    items: r.items.map((i: Row) => ({ ...toGuideItem(i), updatedAmount: num(i.updated_amount), chargesAmount: num(i.charges_amount), municipalStatus: i.municipal_status ?? null })),
    count: Number(s.count ?? r.items.length),
    guides: s.guides === null || s.guides === undefined ? null : Number(s.guides),
    emolument: num(s.emolument),
    total: num(s.total),
    rowsTotal: num(s.rows_total),
    includesEmolument: typeof s.includes_emolument === 'boolean' ? s.includes_emolument : null,
    readAt: r.read_at ?? null,
  }
}

export const toPortalGuide = (r: Row): PortalGuide => ({
  id: r.id,
  companyId: r.company_id,
  municipalRegistration: r.municipal_registration ?? '',
  status: r.status,
  feeIds: r.fee_ids ?? [],
  items: (r.items ?? []).map(toGuideItem),
  preview: toGuidePreview(r.preview),
  message: r.message ?? null,
  fileName: r.file_name ?? null,
  fileSize: r.file_size === null || r.file_size === undefined ? null : Number(r.file_size),
  checksOk: r.checks && typeof r.checks.ok === 'boolean' ? r.checks.ok : null,
  requestedBy: r.requested_by ?? null,
  confirmedBy: r.confirmed_by ?? null,
  confirmedAt: r.confirmed_at ?? null,
  emittedAt: r.emitted_at ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

export const toPortalStatement = (r: Row): PortalStatement => ({
  id: r.id,
  companyId: r.company_id,
  municipalRegistration: r.municipal_registration ?? '',
  status: r.status,
  message: r.message ?? null,
  fileName: r.file_name ?? null,
  fileSize: r.file_size === null || r.file_size === undefined ? null : Number(r.file_size),
  requestedBy: r.requested_by ?? null,
  emittedAt: r.emitted_at ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

export const toFeeReview = (r: Row): FeeReview => ({
  id: r.id,
  companyId: r.company_id,
  jobId: r.job_id,
  feeId: r.fee_id,
  kind: r.kind,
  itemKey: r.item_key,
  item: toPortalItem(r.item),
  status: r.status,
  resolution: r.resolution,
  createdAt: r.created_at,
  resolvedAt: r.resolved_at,
  resolvedBy: r.resolved_by,
})

export const ALERT_SELECT = '*, alert_notes(*)'

export const toAlert = (r: Row): Alert => ({
  id: r.id,
  companyId: r.company_id,
  companyLicenseId: r.company_license_id,
  category: r.category,
  priority: r.priority,
  title: r.title,
  message: r.message,
  status: r.status,
  dedupeKey: r.dedupe_key,
  consultationId: r.consultation_id,
  changeId: r.change_id,
  readAt: r.read_at,
  resolvedAt: r.resolved_at,
  resolutionNote: r.resolution_note,
  notes: ((r.alert_notes ?? []) as Row[])
    .map((n) => ({ id: n.id, alertId: n.alert_id, note: n.note, authorName: n.author_name, createdAt: n.created_at }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  createdAt: r.created_at,
})

export const toNotificationLog = (r: Row): NotificationLog => ({
  id: r.id,
  alertId: r.alert_id,
  channel: r.channel,
  template: r.template,
  recipient: r.recipient,
  status: r.status,
  error: r.error,
  createdAt: r.created_at,
})

export const toAudit = (r: Row): AuditLog => ({
  id: String(r.id),
  occurredAt: r.occurred_at,
  userId: r.user_id,
  userName: r.user_name,
  action: r.action,
  tableName: r.table_name,
  recordId: r.record_id,
  companyId: r.company_id,
  oldValues: r.old_values,
  newValues: r.new_values,
  origin: r.origin,
})
