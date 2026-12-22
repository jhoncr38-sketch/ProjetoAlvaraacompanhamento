import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useDataSource } from '@/app/data-context'
import type { AlertFilter, ConsultationFilter } from '@/data/types'
import type { PortalFeeJob, PortalStatement } from '@/domain/types'
import { todayISO } from '@/domain/dates'
import { buildCompanyOverviews } from '@/domain/monitoring'
import { isJobActive } from '@/domain/portal-fees'
import { isGuideWorking } from '@/domain/portal-guides'

export const qk = {
  catalog: ['catalog'] as const,
  companies: ['companies'] as const,
  licenses: ['licenses'] as const,
  consultations: (f: ConsultationFilter = {}) => ['consultations', f] as const,
  changes: (f: { companyId?: string; limit?: number } = {}) => ['changes', f] as const,
  alerts: (f: AlertFilter = {}) => ['alerts', f] as const,
  documents: (f: { companyId?: string; companyLicenseId?: string } = {}) => ['documents', f] as const,
  fees: (f: { companyId?: string } = {}) => ['fees', f] as const,
  portalRobots: ['portal', 'robots'] as const,
  portalSecretKey: ['portal', 'secret-key'] as const,
  portalAccess: ['portal', 'access'] as const,
  portalJobs: (f: { companyId?: string; batchId?: string } = {}) => ['portal', 'jobs', f] as const,
  feeReviews: (f: { companyId?: string } = {}) => ['portal', 'reviews', f] as const,
  portalGuides: (f: { companyId?: string } = {}) => ['portal', 'guides', f] as const,
  portalStatements: (f: { companyId?: string } = {}) => ['portal', 'statements', f] as const,
  audit: (f: { companyId?: string; limit?: number } = {}) => ['audit', f] as const,
  users: ['users'] as const,
  notifications: ['notifications'] as const,
  search: (q: string) => ['search', q] as const,
}

export function useCatalog() {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.catalog, queryFn: () => ds.catalog.getCatalog(), staleTime: 5 * 60_000 })
}

export function useCompanies() {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.companies, queryFn: () => ds.companies.list() })
}

export function useAllLicenses() {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.licenses, queryFn: () => ds.licenses.listAll() })
}

export function useConsultations(filter: ConsultationFilter = {}, enabled = true) {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.consultations(filter), queryFn: () => ds.consultations.list(filter), enabled })
}

export function useChanges(filter: { companyId?: string; limit?: number } = {}) {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.changes(filter), queryFn: () => ds.consultations.listChanges(filter) })
}

export function useAlerts(filter: AlertFilter = {}) {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.alerts(filter), queryFn: () => ds.alerts.list(filter) })
}

export function useDocuments(filter: { companyId?: string; companyLicenseId?: string } = {}) {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.documents(filter), queryFn: () => ds.documents.list(filter) })
}

export function useFees(filter: { companyId?: string } = {}) {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.fees(filter), queryFn: () => ds.fees.list(filter) })
}

/** Robôs da Prefeitura; com `poll`, atualiza a cada 3 s (ex.: esperando a ativação). */
export function usePortalRobots(poll = false) {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.portalRobots, queryFn: () => ds.portal.listRobots(), refetchInterval: poll ? 3000 : false })
}

/** Chave das senhas do escritório (parte pública), para trancar a senha no navegador. */
export function usePortalSecretKey() {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.portalSecretKey, queryFn: () => ds.portal.getSecretKey() })
}

export function usePortalAccess() {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.portalAccess, queryFn: () => ds.portal.listAccess() })
}

/**
 * Buscas na Prefeitura; enquanto alguma estiver na fila ou em andamento, atualiza a cada 1,5 s.
 * Quando uma busca termina, recarrega as taxas, as revisões e o acesso (o robô mexeu neles).
 */
export function usePortalJobs(filter: { companyId?: string; batchId?: string } = {}, enabled = true) {
  const ds = useDataSource()
  const client = useQueryClient()
  return useQuery({
    queryKey: qk.portalJobs(filter),
    queryFn: async () => {
      const previous = client.getQueryData<PortalFeeJob[]>(qk.portalJobs(filter))
      const jobs = await ds.portal.listJobs(filter)
      if (previous) {
        const before = new Map(previous.map((j) => [j.id, j.status]))
        const finished = jobs.some((j) => !isJobActive(j.status) && (before.has(j.id) ? isJobActive(before.get(j.id)!) : true))
        if (finished) {
          for (const queryKey of [['fees'], ['portal', 'reviews'], ['portal', 'access'], ['portal', 'guides'], ['portal', 'statements'], ['audit']]) void client.invalidateQueries({ queryKey })
        }
      }
      return jobs
    },
    enabled,
    refetchInterval: (query) => (query.state.data?.some((j) => isJobActive(j.status)) ? 1500 : false),
  })
}

/** Guias da Prefeitura; enquanto o robô trabalha numa delas, atualiza a cada 1,5 s. */
export function usePortalGuides(filter: { companyId?: string } = {}, enabled = true) {
  const ds = useDataSource()
  return useQuery({
    queryKey: qk.portalGuides(filter),
    queryFn: () => ds.portal.listGuides(filter),
    enabled,
    refetchInterval: (query) => (query.state.data?.some((g) => isGuideWorking(g.status)) ? 1500 : false),
  })
}

/**
 * Extratos oficiais da Prefeitura; enquanto o robô trabalha num deles, atualiza a cada 1,5 s.
 * Ao terminar, recarrega as taxas e a revisão: o extrato também confere as taxas no portal.
 */
export function usePortalStatements(filter: { companyId?: string } = {}, enabled = true) {
  const ds = useDataSource()
  const client = useQueryClient()
  return useQuery({
    queryKey: qk.portalStatements(filter),
    queryFn: async () => {
      const previous = client.getQueryData<PortalStatement[]>(qk.portalStatements(filter))
      const statements = await ds.portal.listStatements(filter)
      const before = new Map((previous ?? []).map((s) => [s.id, s.status]))
      if (statements.some((s) => before.get(s.id) === 'emitindo' && s.status !== 'emitindo')) {
        for (const queryKey of [['fees'], ['portal', 'reviews'], ['portal', 'jobs'], ['audit']]) void client.invalidateQueries({ queryKey })
      }
      return statements
    },
    enabled,
    refetchInterval: (query) => (query.state.data?.some((s) => s.status === 'emitindo') ? 1500 : false),
  })
}

/** Itens da Prefeitura pendentes de revisão. */
export function useFeeReviews(filter: { companyId?: string } = {}) {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.feeReviews(filter), queryFn: () => ds.portal.listReviews({ ...filter, status: 'pendente' }) })
}

export function useAuditLogs(filter: { companyId?: string; limit?: number } = {}, enabled = true) {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.audit(filter), queryFn: () => ds.audit.list(filter), enabled })
}

export function useUsers(enabled = true) {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.users, queryFn: () => ds.users.list(), enabled })
}

export function useNotificationLogs() {
  const ds = useDataSource()
  return useQuery({ queryKey: qk.notifications, queryFn: () => ds.notifications.list() })
}

export function useGlobalSearch(query: string) {
  const ds = useDataSource()
  const q = query.trim()
  return useQuery({ queryKey: qk.search(q), queryFn: () => ds.search.global(q), enabled: q.length >= 2, staleTime: 10_000 })
}

/**
 * Visão consolidada (empresas + licenças avaliadas). Todos os indicadores da tela vêm daqui,
 * calculados a partir dos registros — nada é fixo.
 */
export function useMonitor() {
  const catalog = useCatalog()
  const companies = useCompanies()
  const licenses = useAllLicenses()
  const today = todayISO()

  const overviews = useMemo(() => {
    if (!catalog.data || !companies.data || !licenses.data) return undefined
    return buildCompanyOverviews(
      {
        companies: companies.data,
        licenses: licenses.data,
        licenseTypes: catalog.data.licenseTypes,
        sectors: catalog.data.sectors,
      },
      today,
      catalog.data.settings,
    )
  }, [catalog.data, companies.data, licenses.data, today])

  return {
    catalog: catalog.data,
    overviews,
    today,
    isLoading: catalog.isLoading || companies.isLoading || licenses.isLoading,
    error: catalog.error ?? companies.error ?? licenses.error,
    refetch: () => {
      void catalog.refetch()
      void companies.refetch()
      void licenses.refetch()
    },
  }
}

/** Invalida os dados afetados depois de uma gravação. */
export function useInvalidate() {
  const client = useQueryClient()
  return useMemo(
    () => ({
      afterConsultation: () =>
        Promise.all(
          ['licenses', 'consultations', 'changes', 'alerts', 'documents', 'audit', 'search'].map((key) =>
            client.invalidateQueries({ queryKey: [key] }),
          ),
        ),
      companies: () =>
        Promise.all(['companies', 'licenses', 'audit', 'search', 'catalog'].map((key) => client.invalidateQueries({ queryKey: [key] }))),
      licenses: () => Promise.all(['licenses', 'audit'].map((key) => client.invalidateQueries({ queryKey: [key] }))),
      alerts: () => client.invalidateQueries({ queryKey: ['alerts'] }),
      documents: () => Promise.all(['documents', 'audit', 'search'].map((key) => client.invalidateQueries({ queryKey: [key] }))),
      fees: () => Promise.all(['fees', 'audit'].map((key) => client.invalidateQueries({ queryKey: [key] }))),
      /** Buscas, acessos e revisões da Prefeitura, e as taxas que elas mexem. */
      portal: () => Promise.all(['portal', 'fees', 'audit'].map((key) => client.invalidateQueries({ queryKey: [key] }))),
      catalog: () => Promise.all(['catalog', 'audit'].map((key) => client.invalidateQueries({ queryKey: [key] }))),
      all: () => client.invalidateQueries(),
    }),
    [client],
  )
}
