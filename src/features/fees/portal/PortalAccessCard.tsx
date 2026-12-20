import { KeyRound, Landmark } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useDataSource } from '@/app/data-context'
import { useSession } from '@/app/session'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { errorMessage } from '@/data/errors'
import { formatDateTime } from '@/domain/format'
import { PORTAL_ACCESS_LABEL, isJobActive, searchBlockReason } from '@/domain/portal-fees'
import type { Company, PortalAccessStatus } from '@/domain/types'
import { useInvalidate, usePortalAccess, usePortalJobs } from '@/hooks/queries'
import { cn } from '@/lib/cn'
import { JobDetail, JobStatusBadge } from './PortalSearchModal'
import { PortalSecretModal } from './PortalSecretModal'

const STATUS_COLOR: Record<PortalAccessStatus, string> = {
  sem_senha: 'text-ink-soft',
  pronta: 'text-ok-ink',
  senha_recusada: 'text-danger-ink',
  intervencao: 'text-warn-ink',
}

/** Acesso da empresa ao Portal da Prefeitura: senha, última busca, o botão de buscar e `extra` (ex.: "Emitir extrato"). */
export function PortalAccessCard({ company, onSearch, extra }: { company: Company; onSearch: () => void; extra?: ReactNode }) {
  const ds = useDataSource()
  const toast = useToast()
  const invalidate = useInvalidate()
  const { can } = useSession()
  const { data: access } = usePortalAccess()
  const { data: jobs } = usePortalJobs({ companyId: company.id })
  const [secretOpen, setSecretOpen] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [busy, setBusy] = useState(false)

  const mine = access?.find((a) => a.companyId === company.id)
  const status: PortalAccessStatus = mine?.status ?? 'sem_senha'
  const lastJob = jobs?.[0]
  const running = !!lastJob && isJobActive(lastJob.status)
  const blocked = running ? 'Já tem uma busca em andamento' : searchBlockReason(status)

  async function clear() {
    setBusy(true)
    try {
      await ds.portal.clearSecret(company.id)
      await invalidate.portal()
      toast.success('Senha removida', 'O robô não consegue mais buscar as taxas desta empresa.')
      setConfirmClear(false)
    } catch (e) {
      toast.error('Não foi possível remover a senha', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="Acesso à Prefeitura de Teresina" className="rounded-xl border border-[#e3e9f2] bg-[#f8fafd] px-3.5 py-3">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
        <div className="min-w-[200px] flex-1">
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
            <Landmark className="size-4 text-primary" aria-hidden />
            Prefeitura de Teresina
          </h3>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
            <dt className="text-muted">Inscrição municipal</dt>
            <dd className="text-ink">{company.municipalRegistration || 'não informada (o robô usa o cadastro único da empresa no portal)'}</dd>
            <dt className="text-muted">Senha</dt>
            <dd className={cn('font-medium', STATUS_COLOR[status])}>
              {PORTAL_ACCESS_LABEL[status]}
              {mine?.secretSetAt && status !== 'sem_senha' && <span className="font-normal text-muted"> · guardada em {formatDateTime(mine.secretSetAt)}</span>}
            </dd>
            <dt className="text-muted">Última busca certa</dt>
            <dd className="text-ink">{mine?.lastSuccessAt ? formatDateTime(mine.lastSuccessAt) : 'nenhuma ainda'}</dd>
          </dl>
          {mine?.lastMessage && status !== 'pronta' && <p className="mt-1 text-[12px] text-ink-soft">{mine.lastMessage}</p>}
          {lastJob && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <JobStatusBadge status={lastJob.status} />
              <JobDetail job={lastJob} />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {can('portal:secret') &&
            (confirmClear ? (
              <span className="inline-flex items-center gap-2 text-[12px] text-ink-soft">
                Remover a senha?
                <Button size="sm" variant="danger" loading={busy} onClick={clear}>
                  Remover
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)} disabled={busy}>
                  Não
                </Button>
              </span>
            ) : (
              <>
                <Button size="sm" variant="secondary" icon={<KeyRound className="size-4" />} onClick={() => setSecretOpen(true)}>
                  {status === 'sem_senha' ? 'Configurar senha' : 'Trocar senha'}
                </Button>
                {status !== 'sem_senha' && (
                  <Button size="sm" variant="ghost" onClick={() => setConfirmClear(true)}>
                    Remover senha
                  </Button>
                )}
              </>
            ))}
          {can('fee:write') && (
            <span title={blocked ?? undefined}>
              <Button size="sm" icon={<Landmark className="size-4" />} onClick={onSearch} disabled={!!blocked}>
                Buscar na Prefeitura
              </Button>
            </span>
          )}
          {extra}
        </div>
      </div>
      {can('fee:write') && blocked && !running && <p className="mt-2 text-[11.5px] text-muted">{blocked}.</p>}

      <PortalSecretModal open={secretOpen} onClose={() => setSecretOpen(false)} company={company} />
    </section>
  )
}
