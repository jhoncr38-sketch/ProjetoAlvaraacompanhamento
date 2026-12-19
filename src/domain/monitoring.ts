import { evaluateCompanyHealth } from './company-health'
import { formatExpirationSpan } from './dates'
import { COMPANY_HEALTH_LABEL } from './labels'
import { resolveLicenseStatus, type LicenseEvaluation } from './license-status'
import { calculateRegularityIndex } from './regularity'
import type {
  Company,
  CompanyHealth,
  CompanyLicense,
  ExpirationLevel,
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

/** KPIs do topo. "Vencem em até 60 dias" é cumulativo (inclui as que vencem em até 30). */
export function computeDashboardMetrics(
  overviews: readonly CompanyOverview[],
  settings: SystemSettings,
): DashboardMetrics {
  const monitored = overviews.filter((o) => o.monitored)
  const licenses = monitored.flatMap((o) => o.licenses)
  return {
    monitoredCompanies: monitored.length,
    expiredLicenses: licenses.filter(
      (l) => l.license.applicability === 'aplicavel' && l.evaluation.status === 'vencida',
    ).length,
    expiringWithin30: licenses.filter((l) => isExpiringWithin(l, settings.expirationThresholds.attentionDays)).length,
    expiringWithin60: licenses.filter((l) => isExpiringWithin(l, settings.expirationThresholds.preventiveDays)).length,
    fullyRegularCompanies: monitored.filter((o) => o.health === 'regular').length,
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

export type AttentionTone = 'danger' | 'orange' | 'yellow'

export interface AttentionItem {
  key: string
  companyId: string
  companyName: string
  companyLicenseId: string
  licenseName: string
  message: string
  tone: AttentionTone
  rank: number
  daysRemaining: number | null
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`
}

/** "3 meses e 5 dias" pelo calendário quando há data; senão, só os dias. */
function span(expiresAt: ISODate | null, days: number): string {
  return expiresAt ? formatExpirationSpan(expiresAt, days) : plural(Math.abs(days), 'dia', 'dias')
}

function expirationMessage(short: string, days: number, expiresAt: ISODate | null): string {
  if (days === 0) return `${short} vence hoje`
  if (days === 1) return `${short} vence amanhã`
  return `${short} vence em ${span(expiresAt, days)}`
}

const LEVEL_RANK: Partial<Record<ExpirationLevel, number>> = {
  critico: 1,
  atencao_alta: 3,
  atencao: 4,
  atencao_preventiva: 6,
}

type AttentionDescription = Pick<AttentionItem, 'message' | 'tone' | 'rank' | 'daysRemaining'>

function describe(e: EvaluatedLicense): AttentionDescription | null {
  const { evaluation, type } = e
  const short = type.shortName
  const days = evaluation.daysRemaining
  switch (evaluation.status) {
    case 'vencida':
      return {
        message: days !== null && days < 0 ? `${short} vencida há ${span(e.license.expiresAt, days)}` : `${short} vencida`,
        tone: 'danger',
        rank: 0,
        daysRemaining: days,
      }
    case 'pendente':
      return { message: `${short} pendente de regularização`, tone: 'danger', rank: 2, daysRemaining: days }
    case 'atencao': {
      const rank = LEVEL_RANK[evaluation.level] ?? 6
      return { message: expirationMessage(short, days ?? 0, e.license.expiresAt), tone: rank <= 3 ? 'orange' : 'yellow', rank, daysRemaining: days }
    }
    case 'em_renovacao':
      return { message: `${short} em renovação`, tone: 'yellow', rank: 5, daysRemaining: days }
    case 'em_analise':
      return { message: `${short} com aplicabilidade em análise`, tone: 'yellow', rank: 7, daysRemaining: days }
    default:
      return null
  }
}

/** Situações prioritárias do dia, das mais críticas para as menos críticas. */
export function buildAttentionList(overviews: readonly CompanyOverview[]): AttentionItem[] {
  const items: AttentionItem[] = []
  for (const o of overviews) {
    if (!o.monitored) continue
    for (const e of o.licenses) {
      const d = describe(e)
      if (!d) continue
      items.push({
        ...d,
        key: e.license.id,
        companyId: o.company.id,
        companyName: o.company.tradeName || o.company.legalName,
        companyLicenseId: e.license.id,
        licenseName: e.type.name,
      })
    }
  }
  return items.sort(
    (a, b) =>
      a.rank - b.rank ||
      (a.daysRemaining ?? Number.MAX_SAFE_INTEGER) - (b.daysRemaining ?? Number.MAX_SAFE_INTEGER) ||
      a.companyName.localeCompare(b.companyName, 'pt-BR'),
  )
}
