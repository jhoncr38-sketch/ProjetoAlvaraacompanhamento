import { addDays } from '@/domain/dates'
import { DEFAULT_PORTAL_TAX_NAMES } from '@/domain/portal-fees'
import type { Company, CompanyFee, CompanyPortalAccess, ISODate, PortalFeeItem, PortalRobot } from '@/domain/types'
import type { MockDb } from './mock-db'

/**
 * Peças da demonstração da busca de taxas na Prefeitura: robô fictício, acessos e o extrato SIMULADO.
 * Nenhum dado aqui vem do portal real; valores e códigos são inventados.
 */

/** Só a chave PÚBLICA (gerada para a demonstração; a privada foi descartada). */
export const DEMO_ROBOT_KEY: JsonWebKey = {"kty":"RSA","n":"5Bt89TN1JrZjz1X0kX5ef50PBHPK-ta4NM0aloRHEDbWUnJSIBRUxdYNyY9UGcNxO-2lhku0S9dHJswzi4lIXg6UbbDhjiBSSU1T_Ke-1qP9cZuYmYDXwvxXAbMcQ2g8gMIxOT52-zwiFFFG96Ae76_J441B9n2KCCj_kmlXf-eY9Kzc7zzfkZRU-9dW_X2jqgYPTEcbIGmJ8rKVP_btQ2P0_ThFw3cmGmrNkWfb7L1YonNrMd5P1XxB25jMc-cSsYwi_4wfEml1gfbVHxkS9RNFxKlDjtFfl0EU2PcIjSYo0P_Szc2CS3Ncqx63CQ85QGmGTumtkaYsfRi3v5gWcQ","e":"AQAB","alg":"RSA-OAEP-256"}

/** Campos de taxa cadastrada à mão (sem dados da Prefeitura). */
export const MANUAL_FEE_FIELDS: Pick<
  CompanyFee,
  | 'origin'
  | 'municipalRegistration'
  | 'taxName'
  | 'fiscalYear'
  | 'installment'
  | 'entryCode'
  | 'launchedAmount'
  | 'updatedAmount'
  | 'chargesAmount'
  | 'daysOverdue'
  | 'municipalStatus'
  | 'portalUpdatedAt'
  | 'portalGuideId'
> = {
  origin: 'manual',
  municipalRegistration: '',
  taxName: null,
  fiscalYear: null,
  installment: null,
  entryCode: null,
  launchedAmount: null,
  updatedAmount: null,
  chargesAmount: null,
  daysOverdue: null,
  municipalStatus: null,
  portalUpdatedAt: null,
  portalGuideId: null,
}

/** Chave das senhas da demonstração (a mesma do robô simulado). */
export const DEMO_SECRET_KEY_ID = 'demo-key'

export function demoRobot(now: string): PortalRobot {
  return { id: 'demo-robot', name: 'Robô do escritório (demonstração)', publicKey: DEMO_ROBOT_KEY, active: true, keyReady: true, lastSeenAt: now, createdAt: now }
}

/** Inscrição municipal fictícia (8 dígitos, com zero à esquerda). */
export function demoRegistration(n: number): string {
  return String((n * 48_271) % 9_000_000 + 100_000).padStart(8, '0')
}

function hash(s: string): number {
  let h = 7
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 1_000_003
  return h
}

/** Senha "configurada" para algumas empresas; uma com a senha recusada; uma que cai em verificação (CAPTCHA). */
export function demoPortalSetup(companies: Company[], now: string, adminId: string) {
  const active = companies.filter((c) => c.status !== 'inativa')
  const access: CompanyPortalAccess[] = active.slice(0, 6).map((c, i) => ({
    id: crypto.randomUUID(),
    companyId: c.id,
    status: i === 5 ? 'senha_recusada' : 'pronta',
    secretSetAt: now,
    secretSetBy: adminId,
    lastSuccessAt: null,
    lastMessage: i === 5 ? 'A Prefeitura recusou a senha na última busca.' : null,
    updatedAt: now,
  }))
  return { access, captcha: active[4] ? [active[4].id] : [] }
}

const round = (v: number) => Math.round(v * 100) / 100

function overdueItem(taxName: string, year: number, installment: number, launched: number, dueDate: ISODate, today: ISODate, code: string): PortalFeeItem {
  const days = Math.max(0, Math.round((Date.parse(today) - Date.parse(dueDate)) / 86_400_000))
  const months = Math.floor(days / 30)
  const updated = round(launched * (1 + 0.004 * months))
  const charges = days > 0 ? round(updated * (0.02 + 0.01 * months) - (updated - launched)) : 0
  return {
    taxName,
    fiscalYear: year,
    installment: String(installment),
    entryCode: code,
    dueDate,
    launchedAmount: launched,
    updatedAmount: updated,
    chargesAmount: charges,
    total: round(updated + charges),
    daysOverdue: days,
    municipalStatus: days > 0 ? 'EM ATRASO' : 'A VENCER',
  }
}

/** Extrato SIMULADO de uma empresa: licença de operação em parcelas, TLFF, a parcela do ano seguinte e um tributo fora da lista. */
export function demoPortalExtract(company: Company, today: ISODate): PortalFeeItem[] {
  const h = hash(company.cnpj)
  const year = Number(today.slice(0, 4))
  const base = 380 + (h % 9) * 35
  const code = (n: number) => String((h * 13 + n) % 10_000_000).padStart(7, '0')
  const items: PortalFeeItem[] = [
    overdueItem('TAXA LICENCA OPERACAO', year, 1, base, `${year}-03-10`, today, code(1)),
    overdueItem('TAXA LICENCA OPERACAO', year, 2, base, `${year}-06-10`, today, code(2)),
    overdueItem('TLFF', year, 1, round(base * 0.28), `${year}-04-15`, today, code(3)),
    overdueItem('TAXA LICENCA OPERACAO', year + 1, 1, base + 20, `${year + 1}-03-10`, today, code(4)),
  ]
  items.push(overdueItem('TAXA DE PUBLICIDADE', year, 1, 95 + (h % 5) * 10, addDays(today, 20), today, code(5)))
  return items
}

/** Atualiza um banco de demonstração salvo na v7 para a v8 sem perder nada. */
export function addPortalDemo(db: MockDb): MockDb {
  const now = new Date().toISOString()
  const companies = db.companies.map((c, i) => ({ ...c, municipalRegistration: c.municipalRegistration ?? (i % 4 === 3 ? '' : demoRegistration(i + 1)) }))
  const admin = db.users.find((u) => u.role === 'administrador') ?? db.users[0]
  const setup = demoPortalSetup(companies, now, admin?.id ?? db.currentUserId)
  return {
    ...db,
    companies,
    fees: db.fees.map((f) => ({ ...MANUAL_FEE_FIELDS, ...f })),
    settings: { ...db.settings, portalFeeTaxNames: db.settings.portalFeeTaxNames ?? DEFAULT_PORTAL_TAX_NAMES },
    portalRobots: db.portalRobots ?? [demoRobot(now)],
    portalAccess: db.portalAccess ?? setup.access,
    portalJobs: db.portalJobs ?? [],
    feeReviews: db.feeReviews ?? [],
    demoPortalCaptcha: db.demoPortalCaptcha ?? setup.captcha,
  }
}

/** Atualiza um banco de demonstração salvo na v8 para a v9 (guias da Prefeitura) sem perder nada. */
/** v9 → v10: extratos oficiais da Prefeitura (começa sem nenhum). */
export function addStatementDemo(db: MockDb): MockDb {
  return {
    ...db,
    portalJobs: db.portalJobs.map((j) => ({ ...j, statementId: j.statementId ?? null })),
    portalStatements: db.portalStatements ?? [],
    portalStatementFiles: db.portalStatementFiles ?? {},
  }
}

export function addGuideDemo(db: MockDb): MockDb {
  return {
    ...db,
    fees: db.fees.map((f) => ({ ...f, portalGuideId: f.portalGuideId ?? null })),
    portalJobs: db.portalJobs.map((j) => ({ ...j, kind: j.kind ?? 'consulta', guideId: j.guideId ?? null })),
    portalGuides: db.portalGuides ?? [],
    portalGuideFiles: db.portalGuideFiles ?? {},
  }
}

/** PDF mínimo (uma página de texto) para a guia de DEMONSTRAÇÃO, em base64. Não é uma guia de verdade. */
export function demoGuidePdf(lines: string[]): string {
  const esc = (s: string) => s.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
  const content = `BT /F1 11 Tf 50 790 Td 16 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((obj, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return btoa(out)
}
