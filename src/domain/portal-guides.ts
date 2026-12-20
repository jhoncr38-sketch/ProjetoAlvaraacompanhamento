import { normalizeRegistration } from './portal-fees'
import type { CompanyFee, PortalGuide, PortalGuideStatus } from './types'

/**
 * Guia da Prefeitura emitida pelo robô (Etapa 3). As regras de verdade estão no banco
 * (supabase/migrations/20261219000700_guias_prefeitura.sql); aqui ficam os textos e as contas da tela.
 */

export const GUIDE_STATUS_LABEL: Record<PortalGuideStatus, string> = {
  conferindo: 'Conferindo no portal',
  aguardando_confirmacao: 'Prévia pronta',
  emitindo: 'Emitindo',
  emitida: 'Guia emitida',
  conferir: 'Conferir o PDF',
  pendente: 'Não emitida',
  incerta: 'Conferir no portal',
  falhou: 'Falhou',
  cancelada: 'Cancelada',
}

export const GUIDE_STATUS_TONE: Record<PortalGuideStatus, 'neutral' | 'blue' | 'warn' | 'danger' | 'ok'> = {
  conferindo: 'blue',
  aguardando_confirmacao: 'blue',
  emitindo: 'blue',
  emitida: 'ok',
  conferir: 'warn',
  pendente: 'warn',
  incerta: 'danger',
  falhou: 'danger',
  cancelada: 'neutral',
}

/** Guia "em uso": a mesma taxa não entra noutra guia (igual a `portal_guide_open` no banco). */
export const OPEN_GUIDE_STATUSES: readonly PortalGuideStatus[] = ['conferindo', 'aguardando_confirmacao', 'emitindo', 'incerta']
export const isGuideOpen = (status: PortalGuideStatus) => OPEN_GUIDE_STATUSES.includes(status)

/** O robô está trabalhando nela (a tela atualiza sozinha). */
export const isGuideWorking = (status: PortalGuideStatus) => status === 'conferindo' || status === 'emitindo'

/** Tem PDF guardado. */
export const guideHasFile = (status: PortalGuideStatus) => status === 'emitida' || status === 'conferir'

/** A guia mais recente de cada taxa (as guias vêm das mais novas para as mais antigas). */
export function latestGuideByFee(guides: readonly PortalGuide[]): Map<string, PortalGuide> {
  const map = new Map<string, PortalGuide>()
  for (const guide of [...guides].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    for (const feeId of guide.feeIds) if (!map.has(feeId)) map.set(feeId, guide)
  }
  return map
}

/** A taxa pode entrar numa guia nova? (veio do extrato, não está paga, não está noutra guia em uso) */
export function canRequestGuide(fee: Pick<CompanyFee, 'origin' | 'status'>, guide: Pick<PortalGuide, 'status'> | undefined): boolean {
  return fee.origin === 'prefeitura' && fee.status !== 'paga' && !(guide && isGuideOpen(guide.status))
}

/** Taxas que podem ir na mesma guia da taxa escolhida: mesma empresa e mesma inscrição. */
export function guideCandidates(fees: readonly CompanyFee[], seed: CompanyFee, guides: ReadonlyMap<string, PortalGuide>): CompanyFee[] {
  const reg = normalizeRegistration(seed.municipalRegistration)
  return fees
    .filter((f) => f.companyId === seed.companyId && normalizeRegistration(f.municipalRegistration) === reg && canRequestGuide(f, guides.get(f.id)))
    .sort((a, b) => (a.fiscalYear ?? 0) - (b.fiscalYear ?? 0) || (a.taxName ?? '').localeCompare(b.taxName ?? '') || a.dueDate.localeCompare(b.dueDate))
}

const WEEKDAY = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']

/** Teresina não tem horário de verão: o dia do portal é sempre UTC-3. Devolve "sábado"/"domingo" ou null. */
export function weekendInTeresina(now: Date = new Date()): string | null {
  const local = new Date(now.getTime() - 3 * 3600_000)
  const day = local.getUTCDay()
  return day === 0 || day === 6 ? WEEKDAY[day]! : null
}

/** Dia (AAAA-MM-DD) em Teresina. */
export function dateInTeresina(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso
  return new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10)
}

/** Total dos débitos e total com emolumento, como o portal mostrou na prévia. */
export function previewTotals(guide: Pick<PortalGuide, 'preview'>): { debts: number | null; emolument: number | null; withEmolument: number | null } {
  const p = guide.preview
  if (!p) return { debts: null, emolument: null, withEmolument: null }
  const debts = p.rowsTotal ?? (p.includesEmolument && p.total !== null && p.emolument !== null ? round(p.total - p.emolument) : p.total)
  const emolument = p.emolument
  const withEmolument = debts === null ? null : round(debts + (emolument ?? 0))
  return { debts, emolument, withEmolument }
}

const round = (v: number) => Math.round(v * 100) / 100
