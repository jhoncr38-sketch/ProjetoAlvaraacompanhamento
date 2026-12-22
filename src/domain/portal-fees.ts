import type {
  CompanyFee,
  FeeReview,
  FeeReviewAction,
  FeeReviewKind,
  PortalAccessStatus,
  PortalFeeItem,
  PortalFeeJob,
  PortalImportResult,
  PortalJobKind,
  PortalJobStatus,
  PortalRobot,
} from './types'

/**
 * Busca de taxas no extrato da Prefeitura de Teresina (Portal THE 4).
 * As regras de importação espelham `import_portal_fees` (supabase/migrations/20261219000400_taxas_prefeitura.sql):
 * a segurança e a gravação real estão no banco; aqui ficam a demonstração e os textos da tela.
 */

export { DEFAULT_PORTAL_TAX_NAMES } from './settings'

/** Só letras e números, sem pontuação; zeros à esquerda preservados. */
export function normalizeRegistration(value: string | null | undefined): string {
  return (value ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase()
}

export function normalizeTaxName(value: string | null | undefined): string {
  return (value ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
}

/** "TLFF 2026 · parcela 1": tributo com exercício e parcela. */
export function portalFeeLabel(taxName: string, fiscalYear: number, installment: string): string {
  return `${taxName} ${fiscalYear} · parcela ${installment}`
}

/**
 * Ligado = falou com o sistema há pouco. Enquanto está aberto, o robô pergunta pela fila a cada poucos segundos
 * e informa cada etapa da busca; 2 minutos de folga cobrem uma etapa demorada do portal.
 */
export const ROBOT_OFFLINE_AFTER_MS = 2 * 60_000

/** Instalador do robô (Windows): a Release mais nova do repositório, a mesma de onde os robôs instalados se atualizam. */
export const ROBOT_DOWNLOAD_URL = 'https://github.com/jhoncr38-sketch/ProjetoAlvaraacompanhamento/releases/latest/download/Instalar-Robo-Prefeitura.exe'

export function isRobotOnline(robot: Pick<PortalRobot, 'lastSeenAt'> | undefined | null, now: number = Date.now()): boolean {
  if (!robot?.lastSeenAt) return false
  return now - new Date(robot.lastSeenAt).getTime() < ROBOT_OFFLINE_AFTER_MS
}

/** Computadores que podem trabalhar: ativos e já com a chave das senhas. */
export function workingRobots(robots: readonly PortalRobot[] | undefined): PortalRobot[] {
  return (robots ?? []).filter((r) => r.active && r.keyReady)
}

/** Algum computador com a chave das senhas está ligado agora? */
export function anyRobotOnline(robots: readonly PortalRobot[] | undefined, now: number = Date.now()): boolean {
  return workingRobots(robots).some((r) => isRobotOnline(r, now))
}

/** O computador com a chave visto por último (para o aviso de "desligado"); sem nenhum, um ativo qualquer. */
export function lastSeenRobot(robots: readonly PortalRobot[] | undefined): PortalRobot | undefined {
  const seen = (list: PortalRobot[]) => [...list].sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''))[0]
  return seen(workingRobots(robots)) ?? seen((robots ?? []).filter((r) => r.active))
}

export const ACTIVE_JOB_STATUSES: readonly PortalJobStatus[] = ['na_fila', 'em_andamento', 'intervencao']
export const isJobActive = (status: PortalJobStatus) => ACTIVE_JOB_STATUSES.includes(status)

export const PORTAL_JOB_STATUS_LABEL: Record<PortalJobStatus, string> = {
  na_fila: 'Na fila',
  em_andamento: 'Buscando',
  intervencao: 'Intervenção necessária',
  concluida: 'Concluída',
  falhou: 'Falhou',
  cancelada: 'Cancelada',
}

export const PORTAL_JOB_KIND_LABEL: Record<PortalJobKind, string> = {
  consulta: 'Busca no extrato',
  previa_guia: 'Prévia da guia',
  emissao_guia: 'Emissão da guia',
  extrato: 'Extrato da Prefeitura',
}

/** "Busca no extrato · 2026" ou "Emissão da guia". */
export function portalJobTaskLabel(job: Pick<PortalFeeJob, 'kind' | 'fiscalYears'>): string {
  return job.kind === 'consulta' ? `${PORTAL_JOB_KIND_LABEL.consulta} · ${fiscalYearsLabel(job.fiscalYears)}` : PORTAL_JOB_KIND_LABEL[job.kind]
}

export const PORTAL_ACCESS_LABEL: Record<PortalAccessStatus, string> = {
  sem_senha: 'Senha não configurada',
  pronta: 'Pronta para buscar',
  senha_recusada: 'Senha recusada pela Prefeitura',
  intervencao: 'Intervenção necessária',
}

/** Empresa pode entrar numa busca? Devolve o motivo quando não pode. */
export function searchBlockReason(status: PortalAccessStatus | undefined): string | null {
  if (!status || status === 'sem_senha') return 'Senha da Prefeitura não configurada'
  if (status === 'senha_recusada') return 'A Prefeitura recusou a senha: troque a senha antes de buscar'
  return null
}

export const FEE_REVIEW_KIND_LABEL: Record<FeeReviewKind, string> = {
  tributo_desconhecido: 'Tributo fora da lista',
  identificador_insuficiente: 'Lançamento sem identificação completa',
  possivel_duplicidade: 'Parece uma taxa já cadastrada à mão',
  sumiu_do_extrato: 'Sumiu do extrato da Prefeitura',
  valor_alterado_apos_envio: 'Valor mudou depois do envio ao cliente',
}

export const FEE_REVIEW_HELP: Record<FeeReviewKind, string> = {
  tributo_desconhecido: 'O extrato trouxe um tributo que não está na lista de tributos aceitos (Configurações). Ele não entra sozinho.',
  identificador_insuficiente: 'Faltou o código do lançamento, a parcela ou o exercício: não dá para saber se é o mesmo lançamento nas próximas buscas.',
  possivel_duplicidade: 'Já existe uma taxa cadastrada à mão com o mesmo vencimento e o mesmo valor. Diga se é a mesma.',
  sumiu_do_extrato: 'A taxa não apareceu na última busca ou atualização do extrato. Ela NÃO foi marcada como paga sozinha: se o cliente pagou, clique em "Cliente pagou" (fica paga com a data de hoje).',
  valor_alterado_apos_envio: 'O valor na Prefeitura mudou depois que a guia foi enviada ao cliente. A guia enviada pode estar com o valor antigo.',
}

export const FEE_REVIEW_ACTIONS: Record<FeeReviewKind, { action: FeeReviewAction; label: string; primary?: boolean }[]> = {
  possivel_duplicidade: [
    { action: 'mesma_taxa', label: 'É a mesma taxa', primary: true },
    { action: 'taxa_nova', label: 'São taxas diferentes' },
  ],
  tributo_desconhecido: [
    { action: 'importar', label: 'Importar como taxa', primary: true },
    { action: 'ignorar', label: 'Ignorar' },
  ],
  identificador_insuficiente: [
    { action: 'importar', label: 'Cadastrar como taxa manual', primary: true },
    { action: 'ignorar', label: 'Ignorar' },
  ],
  sumiu_do_extrato: [
    { action: 'marcar_paga', label: 'Cliente pagou', primary: true },
    { action: 'ciente', label: 'Só ciente' },
  ],
  valor_alterado_apos_envio: [{ action: 'ciente', label: 'Ciente', primary: true }],
}

export function fiscalYearsLabel(years: readonly number[] | null): string {
  return years && years.length ? [...years].sort().join(', ') : 'Todos os exercícios'
}

/** Resumo de uma busca concluída, para a tela. */
export function importSummary(result: PortalImportResult | null): string {
  if (!result) return ''
  if (result.complete && result.read === 0) return 'Sem débitos no extrato'
  if (result.read > 0 && result.outsideFilter === result.read) return 'Nenhuma taxa nos exercícios escolhidos'
  const parts = [`${result.included} incluída(s)`, `${result.updated} atualizada(s)`, `${result.kept} mantida(s)`, `${result.review} para revisão`]
  return parts.join(' · ')
}

const money = (v: number | undefined) => (v === undefined || Number.isNaN(v) ? undefined : Math.round(v * 100) / 100)
const text = (v: string | undefined) => {
  const t = v?.trim()
  return t ? t : undefined
}

/** Item do extrato normalizado: campo ausente continua ausente (nunca vira zero). */
export function normalizePortalItem(raw: PortalFeeItem, registration: string): PortalFeeItem {
  const item: PortalFeeItem = {
    municipalRegistration: normalizeRegistration(registration),
    taxName: text(raw.taxName),
    fiscalYear: raw.fiscalYear,
    installment: text(raw.installment),
    entryCode: text(raw.entryCode),
    dueDate: raw.dueDate,
    launchedAmount: money(raw.launchedAmount),
    updatedAmount: money(raw.updatedAmount),
    chargesAmount: money(raw.chargesAmount),
    total: money(raw.total),
    daysOverdue: raw.daysOverdue,
    municipalStatus: text(raw.municipalStatus),
  }
  for (const key of Object.keys(item) as (keyof PortalFeeItem)[]) if (item[key] === undefined || item[key] === null) delete item[key]
  return item
}

/** Campos de uma taxa da Prefeitura a partir do item do extrato. */
export function portalFeeFields(item: PortalFeeItem) {
  return {
    origin: 'prefeitura' as const,
    municipalRegistration: item.municipalRegistration ?? '',
    taxName: item.taxName ?? null,
    fiscalYear: item.fiscalYear ?? null,
    installment: item.installment ?? null,
    entryCode: item.entryCode ?? null,
    launchedAmount: item.launchedAmount ?? null,
    updatedAmount: item.updatedAmount ?? null,
    chargesAmount: item.chargesAmount ?? null,
    daysOverdue: item.daysOverdue ?? null,
    municipalStatus: item.municipalStatus ?? null,
  }
}

export interface PlannedReview {
  kind: FeeReviewKind
  itemKey: string
  feeId: string | null
  item: PortalFeeItem
}

export interface PortalImportPlan {
  inserts: PortalFeeItem[]
  updates: { feeId: string; item: PortalFeeItem }[]
  reviews: PlannedReview[]
  result: PortalImportResult
}

/**
 * Planeja a importação do extrato de UMA empresa (mesmas regras do banco):
 * fora dos exercícios → ignorado; mesmo lançamento → atualiza só os dados da Prefeitura;
 * tributo não aceito, identificação incompleta ou possível duplicidade com taxa manual → revisão;
 * consulta completa e taxa não paga que sumiu → revisão. Nada vira "paga", nada é excluído.
 */
export function planPortalImport(input: {
  job: Pick<PortalFeeJob, 'fiscalYears'>
  registration: string
  items: readonly PortalFeeItem[]
  complete: boolean
  /** Taxas da empresa. */
  fees: readonly CompanyFee[]
  /** Itens de revisão da empresa (qualquer situação): decisões anteriores não são repetidas. */
  reviews: readonly Pick<FeeReview, 'kind' | 'itemKey' | 'status'>[]
  acceptedNames: readonly string[]
}): PortalImportPlan {
  const reg = normalizeRegistration(input.registration)
  const accepted = new Set(input.acceptedNames.map(normalizeTaxName))
  const years = input.job.fiscalYears
  const plan: PortalImportPlan = {
    inserts: [],
    updates: [],
    reviews: [],
    result: { included: 0, updated: 0, kept: 0, review: 0, outsideFilter: 0, read: input.items.length, complete: input.complete },
  }
  const seen = new Set<string>()
  const r = plan.result

  /** true = item pendente de revisão (novo ou já pendente). */
  function addReview(review: PlannedReview): boolean {
    const existing =
      input.reviews.find((x) => x.kind === review.kind && x.itemKey === review.itemKey) ??
      plan.reviews.find((x) => x.kind === review.kind && x.itemKey === review.itemKey)
    if (!existing) {
      plan.reviews.push(review)
      return true
    }
    return !('status' in existing) || existing.status === 'pendente'
  }

  for (const raw of input.items) {
    const item = normalizePortalItem(raw, reg)
    const { taxName, fiscalYear, installment, entryCode, dueDate, total } = item

    if (!taxName || fiscalYear === undefined || !installment || !entryCode || !dueDate || total === undefined) {
      const key = `incompleto:${JSON.stringify(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))}`
      if (addReview({ kind: 'identificador_insuficiente', itemKey: key, feeId: null, item })) r.review++
      else r.kept++
      continue
    }
    if (years && !years.includes(fiscalYear)) {
      r.outsideFilter++
      continue
    }

    const key = [reg, entryCode, fiscalYear, installment].join('|')
    const existing = input.fees.find(
      (f) => f.origin === 'prefeitura' && f.municipalRegistration === reg && f.entryCode === entryCode && f.fiscalYear === fiscalYear && f.installment === installment,
    )
    if (existing) {
      seen.add(existing.id)
      const changed =
        existing.amount !== total ||
        existing.dueDate !== dueDate ||
        existing.taxName !== taxName ||
        existing.launchedAmount !== (item.launchedAmount ?? null) ||
        existing.updatedAmount !== (item.updatedAmount ?? null) ||
        existing.chargesAmount !== (item.chargesAmount ?? null) ||
        existing.daysOverdue !== (item.daysOverdue ?? null) ||
        existing.municipalStatus !== (item.municipalStatus ?? null)
      if (!changed) {
        r.kept++
        continue
      }
      if (existing.status === 'enviada' && existing.amount !== total) {
        if (addReview({ kind: 'valor_alterado_apos_envio', itemKey: `${existing.id}:${total.toFixed(2)}`, feeId: existing.id, item: { ...item, previousTotal: existing.amount ?? undefined } })) r.review++
      }
      plan.updates.push({ feeId: existing.id, item })
      r.updated++
      continue
    }

    // Mesmo lançamento repetido no extrato desta busca: conta uma vez só.
    if (plan.inserts.some((x) => x.entryCode === entryCode && x.fiscalYear === fiscalYear && x.installment === installment)) {
      r.kept++
      continue
    }

    if (!accepted.has(normalizeTaxName(taxName))) {
      if (addReview({ kind: 'tributo_desconhecido', itemKey: key, feeId: null, item })) r.review++
      else r.kept++
      continue
    }

    const manual = [...input.fees]
      .filter((f) => f.origin === 'manual' && f.dueDate === dueDate && f.amount === total)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
    if (manual) {
      if (addReview({ kind: 'possivel_duplicidade', itemKey: key, feeId: manual.id, item })) r.review++
      else r.kept++
      continue
    }

    plan.inserts.push(item)
    r.included++
  }

  if (input.complete) {
    for (const fee of input.fees) {
      if (fee.origin !== 'prefeitura' || fee.municipalRegistration !== reg || fee.status === 'paga' || seen.has(fee.id)) continue
      if (years && (fee.fiscalYear === null || !years.includes(fee.fiscalYear))) continue
      if (addReview({ kind: 'sumiu_do_extrato', itemKey: fee.id, feeId: fee.id, item: { description: fee.description, total: fee.amount ?? undefined, dueDate: fee.dueDate } })) r.review++
    }
  }
  return plan
}
