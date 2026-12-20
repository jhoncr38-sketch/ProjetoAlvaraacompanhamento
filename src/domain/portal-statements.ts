import type { PortalStatement, PortalStatementStatus } from './types'

/**
 * Extrato oficial da Prefeitura (botão "Extrato Débito" do portal), pedido ao robô pela tela Taxas.
 * As regras de verdade estão no banco (supabase/migrations/20261219000800_extrato_prefeitura.sql).
 */

export const STATEMENT_STATUS_LABEL: Record<PortalStatementStatus, string> = {
  emitindo: 'Emitindo extrato',
  emitido: 'Extrato emitido',
  conferir: 'Conferir o extrato',
  falhou: 'Extrato não saiu',
  cancelado: 'Extrato cancelado',
}

/** Tem PDF guardado. */
export const statementHasFile = (status: PortalStatementStatus) => status === 'emitido' || status === 'conferir'

/** Extrato mais recente de cada empresa. */
export function latestStatementByCompany(statements: readonly PortalStatement[]): Map<string, PortalStatement> {
  const by = new Map<string, PortalStatement>()
  for (const s of statements) {
    const current = by.get(s.companyId)
    if (!current || s.createdAt > current.createdAt) by.set(s.companyId, s)
  }
  return by
}

/** Último extrato com PDF de cada empresa (para abrir mesmo se o pedido seguinte falhou). */
export function latestStatementFileByCompany(statements: readonly PortalStatement[]): Map<string, PortalStatement> {
  return latestStatementByCompany(statements.filter((s) => statementHasFile(s.status)))
}
