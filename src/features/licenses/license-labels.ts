import type { CatalogSnapshot } from '@/data/types'
import { formatExpirationSpan } from '@/domain/dates'
import { EXPIRATION_LEVEL_LABEL, LICENSE_STATUS_LABEL } from '@/domain/labels'
import type { LicenseEvaluation } from '@/domain/license-status'
import type { Company, ISODate, LicenseType } from '@/domain/types'

/** "Prefeitura (Teresina)" para órgãos municipais; demais usam o nome do órgão. */
export function agencyLabel(type: LicenseType, company: Pick<Company, 'address'>): string {
  return type.agencyScope === 'municipal' && company.address.city ? `${type.agency} (${company.address.city})` : type.agency
}

export function providerLabel(catalog: CatalogSnapshot, code: string | null, short = false): string {
  if (!code) return 'Manual'
  const p = catalog.providers.find((x) => x.code === code)
  return p ? (short ? p.shortName : p.name) : code
}

export function evaluationTitle(e: LicenseEvaluation, expiresAt: ISODate | null = null): string {
  const base = LICENSE_STATUS_LABEL[e.status]
  if (e.daysRemaining === null) return base
  const span = expiresAt ? formatExpirationSpan(expiresAt, e.daysRemaining) : `${Math.abs(e.daysRemaining)} dia(s)`
  if (e.daysRemaining < 0) return `${base} — venceu há ${span}`
  return `${base} — ${EXPIRATION_LEVEL_LABEL[e.level]}, vence em ${span}`
}
