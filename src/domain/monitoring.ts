import { evaluateCompanyHealth } from './company-health'
import { COMPANY_HEALTH_LABEL } from './labels'
import { resolveLicenseStatus, type LicenseEvaluation } from './license-status'
import { calculateRegularityIndex } from './regularity'
import type {
  Company,
  CompanyHealth,
  CompanyLicense,
  ISODate,
  LicenseType,
  Sector,
  SystemSettings,
} from './types'

export interface EvaluatedLicense {
  license: CompanyLicense
  type: LicenseType
  evaluation: LicenseEvaluation
}

export interface CompanyOverview {
  company: Company
  sector: Sector | undefined
  licenses: EvaluatedLicense[]
  health: CompanyHealth
  regularityIndex: number | null
  lastCheckedAt: string | null
  monitored: boolean
}

export interface MonitoringInput {
  companies: readonly Company[]
  licenses: readonly CompanyLicense[]
  licenseTypes: readonly LicenseType[]
  sectors: readonly Sector[]
}

export function isMonitored(company: Pick<Company, 'status'>): boolean {
  return company.status !== 'inativa'
}

export function evaluateCompany(
  company: Company,
  licenses: readonly CompanyLicense[],
  typesById: ReadonlyMap<string, LicenseType>,
  sector: Sector | undefined,
  today: ISODate,
  settings: SystemSettings,
): CompanyOverview {
  const evaluated: EvaluatedLicense[] = []
  for (const license of licenses) {
    const type = typesById.get(license.licenseTypeId)
    if (!type) continue
    evaluated.push({ license, type, evaluation: resolveLicenseStatus(license, today, settings.expirationThresholds) })
  }
  evaluated.sort((a, b) => a.type.sortOrder - b.type.sortOrder)

  const lastCheckedAt = licenses.reduce<string | null>(
    (max, l) => (l.lastCheckedAt && (!max || l.lastCheckedAt > max) ? l.lastCheckedAt : max),
    null,
  )

  return {
    company,
    sector,
    licenses: evaluated,
    health: evaluateCompanyHealth(evaluated.map((e) => e.evaluation)),
    regularityIndex: calculateRegularityIndex(
      evaluated.map((e) => ({ applicability: e.license.applicability, evaluation: e.evaluation })),
      settings.regularityWeights,
    ),
    lastCheckedAt,
    monitored: isMonitored(company),
  }
}

export function buildCompanyOverviews(
  input: MonitoringInput,
  today: ISODate,
  settings: SystemSettings,
): CompanyOverview[] {
  const typesById = new Map(input.licenseTypes.map((t) => [t.id, t]))
  const sectorsById = new Map(input.sectors.map((s) => [s.id, s]))
  const licensesByCompany = new Map<string, CompanyLicense[]>()
  for (const l of input.licenses) {
    const list = licensesByCompany.get(l.companyId)
    if (list) list.push(l)
    else licensesByCompany.set(l.companyId, [l])
  }
  return input.companies.map((c) =>
    evaluateCompany(c, licensesByCompany.get(c.id) ?? [], typesById, sectorsById.get(c.sectorId), today, settings),
  )
}

export interface DashboardMetrics {
  monitoredCompanies: number
  expiredLicenses: number
  expiringWithin30: number
  expiringWithin60: number
  fullyRegularCompanies: number
}

function isExpiringWithin(e: EvaluatedLicense, days: number): boolean {
  const { evaluation } = e
  if (e.license.applicability !== 'aplicavel') return false
  if (evaluation.status === 'vencida' || evaluation.status === 'pendente') return false
  return evaluation.daysRemaining !== null && evaluation.daysRemaining >= 0 && evaluation.daysRemaining <= days
}

export type DashboardKpi = keyof DashboardMetrics

export interface KpiLicenseItem {
  overview: CompanyOverview
  item: EvaluatedLicense
}

/** O que está por trás de cada número do topo: empresas ou licenças. */
export type KpiDetails =
  | { kind: 'companies'; companies: CompanyOverview[] }
  | { kind: 'licenses'; licenses: KpiLicenseItem[] }

const isExpiredApplicable = (e: EvaluatedLicense) => e.license.applicability === 'aplicavel' && e.evaluation.status === 'vencida'

/**
 * Itens de um KPI do topo. Empresas em ordem alfabética; licenças pelo prazo
 * (as vencidas há mais tempo e as que vencem antes primeiro).
 */
export function kpiDetails(overviews: readonly CompanyOverview[], settings: SystemSettings, kpi: DashboardKpi): KpiDetails {
  const monitored = overviews
    .filter((o) => o.monitored)
    .sort((a, b) => a.company.legalName.localeCompare(b.company.legalName, 'pt-BR'))
  const licensesWhere = (keep: (e: EvaluatedLicense) => boolean): KpiDetails => ({
    kind: 'licenses',
    licenses: monitored
      .flatMap((overview) => overview.licenses.filter(keep).map((item) => ({ overview, item })))
      .sort((a, b) => (a.item.evaluation.daysRemaining ?? 0) - (b.item.evaluation.daysRemaining ?? 0)),
  })
  switch (kpi) {
    case 'monitoredCompanies':
      return { kind: 'companies', companies: monitored }
    case 'fullyRegularCompanies':
      return { kind: 'companies', companies: monitored.filter((o) => o.health === 'regular') }
    case 'expiredLicenses':
      return licensesWhere(isExpiredApplicable)
    case 'expiringWithin30':
      return licensesWhere((e) => isExpiringWithin(e, settings.expirationThresholds.attentionDays))
    case 'expiringWithin60':
      return licensesWhere((e) => isExpiringWithin(e, settings.expirationThresholds.preventiveDays))
  }
}

/** KPIs do topo. "Vencem em até 60 dias" é cumulativo (inclui as que vencem em até 30). */
export function computeDashboardMetrics(
  overviews: readonly CompanyOverview[],
  settings: SystemSettings,
): DashboardMetrics {
  const count = (kpi: DashboardKpi) => {
    const d = kpiDetails(overviews, settings, kpi)
    return d.kind === 'companies' ? d.companies.length : d.licenses.length
  }
  return {
    monitoredCompanies: count('monitoredCompanies'),
    expiredLicenses: count('expiredLicenses'),
    expiringWithin30: count('expiringWithin30'),
    expiringWithin60: count('expiringWithin60'),
    fullyRegularCompanies: count('fullyRegularCompanies'),
  }
}

export interface HealthCounts {
  total: number
  regular: number
  atencao: number
  pendencia: number
}

export function countHealth(overviews: readonly CompanyOverview[]): HealthCounts {
  const counts: HealthCounts = { total: overviews.length, regular: 0, atencao: 0, pendencia: 0 }
  for (const o of overviews) counts[o.health] += 1
  return counts
}

/**
 * Selo da empresa. O grupo `pendencia` (filtros, contagens, ordenação) reúne licenças vencidas
 * e pendentes; no selo, "Vencida" só aparece quando há licença de fato vencida.
 */
export function companyHealthLabel(overview: Pick<CompanyOverview, 'health' | 'licenses'>): string {
  if (overview.health === 'pendencia' && !overview.licenses.some((e) => e.evaluation.status === 'vencida')) return 'Pendente'
  return COMPANY_HEALTH_LABEL[overview.health]
}

export interface NextExpiration {
  date: ISODate
  /** Negativo quando já venceu. */
  daysRemaining: number
  licenseName: string
}

/** Menor vencimento entre as licenças aplicáveis da empresa (coluna "Próx. venc."). */
export function nextExpiration(overview: Pick<CompanyOverview, 'licenses'>): NextExpiration | null {
  let next: NextExpiration | null = null
  for (const e of overview.licenses) {
    const { expiresAt } = e.license
    const days = e.evaluation.daysRemaining
    if (e.license.applicability !== 'aplicavel' || !expiresAt || days === null) continue
    if (!next || expiresAt < next.date) next = { date: expiresAt, daysRemaining: days, licenseName: e.type.name }
  }
  return next
}

export type CompanySort = 'gravidade' | 'vencimento'

const HEALTH_RANK: Record<CompanyHealth, number> = { pendencia: 0, atencao: 1, regular: 2 }

export interface RankedCompany {
  overview: CompanyOverview
  next: NextExpiration | null
}

/**
 * Ordem da tabela do setor.
 * - `gravidade`: Vencida → Atenção → Regular; em cada grupo, o vencimento mais próximo primeiro.
 * - `vencimento`: só pela data do próximo vencimento.
 * Empresas sem vencimento ficam no fim do grupo; empate desfeito pelo nome.
 */
export function rankCompanies(overviews: readonly CompanyOverview[], sort: CompanySort): RankedCompany[] {
  const byDue = (a: RankedCompany, b: RankedCompany) =>
    (a.next?.daysRemaining ?? Number.MAX_SAFE_INTEGER) - (b.next?.daysRemaining ?? Number.MAX_SAFE_INTEGER)
  const byName = (a: RankedCompany, b: RankedCompany) =>
    a.overview.company.legalName.localeCompare(b.overview.company.legalName, 'pt-BR')
  return overviews
    .map((overview) => ({ overview, next: nextExpiration(overview) }))
    .sort((a, b) =>
      sort === 'vencimento'
        ? byDue(a, b) || byName(a, b)
        : HEALTH_RANK[a.overview.health] - HEALTH_RANK[b.overview.health] || byDue(a, b) || byName(a, b),
    )
}

export interface SectorSummary extends HealthCounts {
  sector: Sector
}

export function computeSectorSummaries(
  sectors: readonly Sector[],
  overviews: readonly CompanyOverview[],
): SectorSummary[] {
  return [...sectors]
    .filter((s) => s.active)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((sector) => ({
      sector,
      ...countHealth(overviews.filter((o) => o.monitored && o.company.sectorId === sector.id)),
    }))
}
