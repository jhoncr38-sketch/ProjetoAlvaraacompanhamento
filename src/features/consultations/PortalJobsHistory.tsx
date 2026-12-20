import { Landmark } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { SearchInput } from '@/components/ui/Form'
import { Pagination } from '@/components/ui/Pagination'
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/States'
import { Table, TableFrame, TD, TH, THead, TR } from '@/components/ui/Table'
import { formatDateTime } from '@/domain/format'
import { portalJobTaskLabel } from '@/domain/portal-fees'
import { JobDetail, JobStatusBadge } from '@/features/fees/portal/PortalSearchModal'
import { useCompanies, usePortalJobs, useUsers } from '@/hooks/queries'

const PAGE_SIZE = 20

function normalize(s: string) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

/** Tudo o que o robô fez no portal da Prefeitura (buscas e guias): quem pediu, quando, e o que aconteceu. */
export function PortalJobsHistory() {
  const { data: jobs, isLoading, error, refetch } = usePortalJobs({})
  const { data: companies } = useCompanies()
  const { data: users } = useUsers()
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)

  const companyBy = useMemo(() => new Map((companies ?? []).map((c) => [c.id, c])), [companies])
  const userBy = useMemo(() => new Map((users ?? []).map((u) => [u.id, u])), [users])

  const rows = useMemo(() => {
    const q = normalize(query.trim())
    return (jobs ?? []).filter((j) => {
      if (!q) return true
      const c = companyBy.get(j.companyId)
      return normalize(`${c?.legalName ?? ''} ${c?.tradeName ?? ''} ${c?.cnpj ?? ''}`).includes(q)
    })
  }, [jobs, query, companyBy])

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const current = Math.min(page, totalPages)
  const pageRows = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)

  return (
    <>
      <div className="flex flex-wrap items-end gap-2.5">
        <SearchInput
          value={query}
          onChange={(v) => {
            setQuery(v)
            setPage(1)
          }}
          label="Pesquisar empresa ou CNPJ"
          placeholder="Pesquisar empresa ou CNPJ..."
          className="min-w-[220px] flex-1"
        />
      </div>
      {error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : isLoading ? (
        <LoadingState />
      ) : pageRows.length === 0 ? (
        <EmptyState icon={Landmark} title="Nenhuma busca na Prefeitura" description="As buscas pelo botão “Buscar na Prefeitura” e as guias emitidas pelo robô aparecem aqui." />
      ) : (
        <TableFrame className="mt-3">
          <Table className="text-[12.5px]">
            <THead>
              <tr className="h-[36px]">
                <TH>Data e hora</TH>
                <TH>Empresa</TH>
                <TH>Tarefa</TH>
                <TH>Pedida por</TH>
                <TH>Situação</TH>
                <TH>Resultado</TH>
              </tr>
            </THead>
            <tbody>
              {pageRows.map((j) => {
                const company = companyBy.get(j.companyId)
                return (
                  <TR key={j.id} className="h-[36px] hover:bg-hover">
                    <TD className="tabular whitespace-nowrap">{formatDateTime(j.createdAt)}</TD>
                    <TD>
                      {company ? (
                        <Link to={`/empresas/${company.id}`} className="text-link hover:underline">
                          {company.legalName}
                        </Link>
                      ) : (
                        '—'
                      )}
                    </TD>
                    <TD className="whitespace-nowrap">{portalJobTaskLabel(j)}</TD>
                    <TD className="whitespace-nowrap">{(j.requestedBy && userBy.get(j.requestedBy)?.fullName) || '—'}</TD>
                    <TD>
                      <JobStatusBadge status={j.status} />
                    </TD>
                    <TD>
                      <JobDetail job={j} />
                    </TD>
                  </TR>
                )
              })}
            </tbody>
          </Table>
        </TableFrame>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12px] text-ink-soft">
          {rows.length} {rows.length === 1 ? 'tarefa' : 'tarefas'}
        </p>
        <Pagination page={current} totalPages={totalPages} onChange={setPage} />
      </div>
    </>
  )
}
