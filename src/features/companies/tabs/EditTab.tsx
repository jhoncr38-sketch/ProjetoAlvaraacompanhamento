import { useQuery } from '@tanstack/react-query'
import { Trash } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useDataSource } from '@/app/data-context'
import { useSession } from '@/app/session'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Form'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import type { CatalogSnapshot, CompanyHistoryCounts } from '@/data/types'
import { errorMessage } from '@/data/errors'
import type { CompanyOverview } from '@/domain/monitoring'
import { useInvalidate } from '@/hooks/queries'
import { LicenseManager } from '../../licenses/LicenseManager'
import { CompanyForm } from '../CompanyForm'
import { companyToValues } from '../company-schema'

export function EditTab({ overview, catalog }: { overview: CompanyOverview; catalog: CatalogSnapshot }) {
  const { company } = overview
  const ds = useDataSource()
  const { can } = useSession()
  const toast = useToast()
  const invalidate = useInvalidate()
  const navigate = useNavigate()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [typed, setTyped] = useState('')
  const typedId = useId()
  const initialValues = useMemo(() => companyToValues(company), [company])
  const history = useQuery({
    queryKey: ['company-history', company.id],
    queryFn: () => ds.companies.historyCounts(company.id),
    enabled: confirmDelete,
    staleTime: 0,
  })
  const confirmed = typed.trim().toUpperCase() === 'EXCLUIR'

  function closeDelete() {
    setConfirmDelete(false)
    setTyped('')
  }

  async function remove() {
    if (!confirmed) return
    setDeleting(true)
    try {
      await ds.companies.remove(company.id, typed)
      toast.success('Empresa excluída', company.legalName)
      navigate('/empresas')
      void invalidate.all()
    } catch (error) {
      toast.error('Não foi possível excluir', errorMessage(error))
      setDeleting(false)
    }
  }

  return (
    <div className="mt-4 flex flex-col gap-6">
      <CompanyForm
        mode="edit"
        catalog={catalog}
        initialValues={initialValues}
        photoUrl={company.photoUrl}
        onSubmit={async (input) => {
          try {
            await ds.companies.update(company.id, input)
            await invalidate.companies()
            toast.success('Cadastro atualizado')
          } catch (error) {
            toast.error('Não foi possível salvar', errorMessage(error))
          }
        }}
      />

      <section>
        <h3 className="mb-2 text-[13px] font-bold tracking-wide text-ink uppercase">Licenças monitoradas</h3>
        <LicenseManager overview={overview} catalog={catalog} />
      </section>

      {can('company:delete') && (
        <section className="rounded-xl border border-[#f7c3cb] bg-[#fff7f8] p-4">
          <h3 className="text-[13px] font-bold text-danger-ink">Excluir empresa</h3>
          <p className="mt-1 text-[12px] text-ink-soft">
            Apaga a empresa e todo o histórico dela. Não dá para desfazer. Para só parar de acompanhar, mude a situação para Inativa.
          </p>
          <Button variant="danger" size="sm" className="mt-3" icon={<Trash className="size-4" />} onClick={() => setConfirmDelete(true)}>
            Excluir empresa
          </Button>
        </section>
      )}

      <Modal
        open={confirmDelete}
        onClose={closeDelete}
        size="sm"
        title="Excluir empresa?"
        description={company.legalName}
        footer={
          <>
            <Button variant="secondary" onClick={closeDelete}>
              Cancelar
            </Button>
            <Button variant="danger" onClick={remove} loading={deleting} disabled={!confirmed || history.isError}>
              Excluir definitivamente
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-[13px] text-ink-soft">
          {history.isPending ? (
            <p>Conferindo o histórico da empresa…</p>
          ) : history.isError ? (
            <p className="text-danger-ink">{errorMessage(history.error)}</p>
          ) : (
            <HistorySummary counts={history.data} />
          )}
          <p>A auditoria guarda quem excluiu, quando, a razão social e o CNPJ.</p>
          <div className="flex flex-col gap-1">
            <label htmlFor={typedId} className="text-[12px] font-semibold text-ink">
              Para confirmar, digite EXCLUIR
            </label>
            <Input id={typedId} value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
          </div>
        </div>
      </Modal>
    </div>
  )
}

const HISTORY_LABELS: [keyof CompanyHistoryCounts, string, string][] = [
  ['licenses', 'licença', 'licenças'],
  ['consultations', 'consulta', 'consultas'],
  ['documents', 'documento', 'documentos'],
  ['alerts', 'alerta', 'alertas'],
  ['fees', 'taxa', 'taxas'],
  ['guides', 'guia', 'guias'],
  ['statements', 'extrato', 'extratos'],
  ['simulations', 'simulação', 'simulações'],
]

function HistorySummary({ counts }: { counts: CompanyHistoryCounts }) {
  const items = HISTORY_LABELS.filter(([key]) => counts[key] > 0).map(([key, one, many]) => `${counts[key]} ${counts[key] === 1 ? one : many}`)
  if (!items.length) return <p>Esta empresa não tem histórico.</p>
  return (
    <p>
      Também serão apagados para sempre: <strong className="text-ink">{items.join(', ')}</strong>.
    </p>
  )
}
