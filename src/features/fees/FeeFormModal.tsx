import { Paperclip } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useDataSource } from '@/app/data-context'
import { Button } from '@/components/ui/Button'
import { Field, Input, Select, Textarea } from '@/components/ui/Form'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { errorMessage } from '@/data/errors'
import type { FeeInput } from '@/data/types'
import { todayISO } from '@/domain/dates'
import { FEE_STATUS_LABEL, feeDatesError, formatMoney, parseMoney } from '@/domain/fees'
import { formatDateTime } from '@/domain/format'
import type { CompanyOverview } from '@/domain/monitoring'
import type { CompanyFee, FeeStatus } from '@/domain/types'
import { useInvalidate } from '@/hooks/queries'

interface FormState {
  companyId: string
  companyLicenseId: string
  description: string
  amount: string
  dueDate: string
  status: FeeStatus
  sentAt: string
  paidAt: string
  notes: string
}

type Errors = Partial<Record<keyof FormState | 'file', string>>

const STATUSES = Object.entries(FEE_STATUS_LABEL) as [FeeStatus, string][]

function initialState(fee: CompanyFee | null, companyId: string): FormState {
  return {
    companyId: fee?.companyId ?? companyId,
    companyLicenseId: fee?.companyLicenseId ?? '',
    description: fee?.description ?? '',
    amount: fee?.amount === null || fee?.amount === undefined ? '' : fee.amount.toFixed(2).replace('.', ','),
    dueDate: fee?.dueDate ?? '',
    status: fee?.status ?? 'a_enviar',
    sentAt: fee?.sentAt ?? '',
    paidAt: fee?.paidAt ?? '',
    notes: fee?.notes ?? '',
  }
}

/** Dados que vieram do extrato da Prefeitura (somente leitura). Campo que o portal não mostrou aparece como "—". */
function PortalFacts({ fee }: { fee: CompanyFee }) {
  const money = (v: number | null) => (v === null ? '—' : formatMoney(v))
  const rows: [string, string][] = [
    ['Tributo', fee.taxName ?? '—'],
    ['Exercício', fee.fiscalYear === null ? '—' : String(fee.fiscalYear)],
    ['Parcela', fee.installment ?? '—'],
    ['Cód. lançamento', fee.entryCode ?? '—'],
    ['Inscrição municipal', fee.municipalRegistration || '—'],
    ['Vlr lançado', money(fee.launchedAmount)],
    ['Vlr atualizado', money(fee.updatedAmount)],
    ['Jur/Mul/Desc', money(fee.chargesAmount)],
    ['Total', money(fee.amount)],
    ['Dias em atraso', fee.daysOverdue === null ? '—' : String(fee.daysOverdue)],
    ['Situação no portal', fee.municipalStatus ?? '—'],
    ['Atualizado em', fee.portalUpdatedAt ? formatDateTime(fee.portalUpdatedAt) : '—'],
  ]
  return (
    <section aria-label="Dados da Prefeitura" className="rounded-xl border border-[#e3e9f2] bg-[#f8fafd] px-3 py-2.5 sm:col-span-2">
      <h3 className="mb-1.5 text-[12px] font-semibold text-ink-soft">Dados da Prefeitura (extrato)</h3>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] sm:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-muted">{label}</dt>
            <dd className="tabular truncate font-medium text-ink">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** Cadastro e edição de uma taxa. Em edição, permite excluir. */
export function FeeFormModal({
  open,
  onClose,
  fee,
  companies,
  fixedCompanyId,
}: {
  open: boolean
  onClose: () => void
  /** `null` cadastra uma taxa nova. */
  fee: CompanyFee | null
  /** Empresas que podem ser escolhidas (com as licenças de cada uma). */
  companies: CompanyOverview[]
  /** Dentro da página da empresa: a empresa já vem escolhida. */
  fixedCompanyId?: string
}) {
  const ds = useDataSource()
  const toast = useToast()
  const invalidate = useInvalidate()
  const [form, setForm] = useState<FormState>(() => initialState(fee, fixedCompanyId ?? ''))
  const [file, setFile] = useState<File | null>(null)
  const [errors, setErrors] = useState<Errors>({})
  const [saving, setSaving] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  /** Taxa do extrato: empresa, descrição, valor e vencimento vêm da Prefeitura e não se editam aqui. */
  const fromPortal = fee?.origin === 'prefeitura'
  const portalHint = fromPortal ? 'Vem do extrato da Prefeitura' : undefined

  useEffect(() => {
    if (!open) return
    setForm(initialState(fee, fixedCompanyId ?? ''))
    setFile(null)
    setErrors({})
    setConfirmingDelete(false)
    // reinicia somente ao abrir
  }, [open, fee, fixedCompanyId])

  const sortedCompanies = useMemo(
    () => [...companies].sort((a, b) => a.company.legalName.localeCompare(b.company.legalName, 'pt-BR')),
    [companies],
  )
  const company = companies.find((o) => o.company.id === form.companyId)
  const licenses = (company?.licenses ?? []).filter((e) => e.license.applicability !== 'nao_aplicavel')

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }))

  function setStatus(status: FeeStatus) {
    const today = todayISO()
    setForm((f) => ({
      ...f,
      status,
      sentAt: status === 'enviada' && !f.sentAt ? today : f.sentAt,
      paidAt: status === 'paga' && !f.paidAt ? today : f.paidAt,
    }))
  }

  function setLicense(licenseId: string) {
    const type = licenses.find((e) => e.license.id === licenseId)?.type
    setForm((f) => ({ ...f, companyLicenseId: licenseId, description: f.description.trim() || !type ? f.description : `Taxa — ${type.name}` }))
  }

  function toInput(): FeeInput | null {
    const e: Errors = {}
    if (!form.companyId) e.companyId = 'Escolha a empresa.'
    if (!form.description.trim()) e.description = 'Informe a descrição.'
    if (!form.dueDate) e.dueDate = 'Informe o vencimento.'
    const amount = parseMoney(form.amount)
    if (Number.isNaN(amount)) e.amount = 'Use só números, por exemplo 186,90.'
    const input: FeeInput = {
      companyId: form.companyId,
      companyLicenseId: form.companyLicenseId || null,
      description: form.description.trim(),
      amount: Number.isNaN(amount) ? null : amount,
      dueDate: form.dueDate,
      status: form.status,
      // Datas que não combinam com a situação escolhida não são gravadas.
      sentAt: form.status === 'a_enviar' ? null : form.sentAt || null,
      paidAt: form.status === 'paga' ? form.paidAt || null : null,
      notes: form.notes.trim() || null,
    }
    const datesError = feeDatesError(input)
    if (datesError) e[input.status === 'enviada' && !input.sentAt ? 'sentAt' : 'paidAt'] = datesError
    setErrors(e)
    return Object.keys(e).length ? null : input
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    const input = toInput()
    if (!input) return
    setSaving(true)
    try {
      if (fee) await ds.fees.update(fee.id, input, file)
      else await ds.fees.create(input, file)
      await invalidate.fees()
      toast.success(fee ? 'Taxa atualizada' : 'Taxa cadastrada')
      onClose()
    } catch (error) {
      toast.error('Não foi possível salvar a taxa', errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!fee) return
    setSaving(true)
    try {
      await ds.fees.remove(fee.id)
      await invalidate.fees()
      toast.success('Taxa excluída')
      onClose()
    } catch (error) {
      toast.error('Não foi possível excluir', errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const showSent = form.status !== 'a_enviar'
  const showPaid = form.status === 'paga'

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={fee ? 'Editar taxa' : 'Nova taxa'}
      description={fixedCompanyId ? company?.company.legalName : 'Guia a enviar ao cliente, com vencimento e pagamento'}
      footer={
        confirmingDelete ? (
          <>
            <span className="mr-auto self-center text-[13px] text-danger-ink">
              {fromPortal ? 'Excluir esta taxa? Se ela continuar no extrato, volta na próxima busca.' : 'Excluir esta taxa? Não dá para desfazer.'}
            </span>
            <Button variant="secondary" onClick={() => setConfirmingDelete(false)} disabled={saving}>
              Não
            </Button>
            <Button variant="danger" onClick={remove} loading={saving}>
              Sim, excluir
            </Button>
          </>
        ) : (
          <>
            {fee && (
              <Button variant="ghost" className="mr-auto text-danger-ink" onClick={() => setConfirmingDelete(true)} disabled={saving}>
                Excluir taxa
              </Button>
            )}
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              Cancelar
            </Button>
            <Button type="submit" form="fee-form" loading={saving}>
              Salvar
            </Button>
          </>
        )
      }
    >
      <form id="fee-form" onSubmit={onSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-2" noValidate>
        {!fixedCompanyId && (
          <Field label="Empresa" required error={errors.companyId} hint={portalHint} className="sm:col-span-2">
            {(p) => (
              <Select {...p} disabled={fromPortal} value={form.companyId} onChange={(e) => setForm((f) => ({ ...f, companyId: e.target.value, companyLicenseId: '' }))}>
                <option value="">Selecione…</option>
                {sortedCompanies.map((o) => (
                  <option key={o.company.id} value={o.company.id}>
                    {o.company.legalName}
                    {o.company.tradeName && o.company.tradeName !== o.company.legalName ? ` (${o.company.tradeName})` : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Licença" hint="Opcional: a licença a que a taxa se refere" className="sm:col-span-2">
          {(p) => (
            <Select {...p} value={form.companyLicenseId} onChange={(e) => setLicense(e.target.value)} disabled={!company}>
              <option value="">Nenhuma (taxa avulsa)</option>
              {licenses.map((e) => (
                <option key={e.license.id} value={e.license.id}>
                  {e.type.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Descrição" required error={errors.description} hint={portalHint} className="sm:col-span-2">
          {(p) => <Input {...p} readOnly={fromPortal} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="Ex.: Taxa de renovação do Alvará 2027" maxLength={160} />}
        </Field>
        <Field label="Valor (R$)" error={errors.amount}>
          {(p) => <Input {...p} readOnly={fromPortal} inputMode="decimal" value={form.amount} onChange={(e) => set('amount', e.target.value)} placeholder="0,00" />}
        </Field>
        <Field label="Vencimento" required error={errors.dueDate}>
          {(p) => <Input {...p} readOnly={fromPortal} type="date" value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} />}
        </Field>
        {fromPortal && fee && <PortalFacts fee={fee} />}

        <fieldset className="sm:col-span-2">
          <legend className="mb-1 text-[12px] font-semibold text-ink-soft">Situação</legend>
          <div className="grid grid-cols-3 gap-2" role="radiogroup">
            {STATUSES.map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={form.status === value}
                onClick={() => setStatus(value)}
                className={
                  form.status === value
                    ? 'h-[34px] rounded-lg border border-primary bg-primary-soft text-[13px] font-semibold text-primary'
                    : 'h-[34px] rounded-lg border border-[#d9e1ec] bg-white text-[13px] text-ink hover:bg-hover'
                }
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
        {showSent && (
          <Field label="Enviada ao cliente em" required={form.status === 'enviada'} error={errors.sentAt} hint={form.status === 'paga' ? 'Deixe em branco se a guia não foi enviada' : undefined}>
            {(p) => <Input {...p} type="date" value={form.sentAt} onChange={(e) => set('sentAt', e.target.value)} />}
          </Field>
        )}
        {showPaid && (
          <Field label="Paga em" required error={errors.paidAt}>
            {(p) => <Input {...p} type="date" value={form.paidAt} onChange={(e) => set('paidAt', e.target.value)} />}
          </Field>
        )}

        <Field label="Guia (PDF ou imagem)" className="sm:col-span-2" hint={fee?.fileName && !file ? `Guia atual: ${fee.fileName}. Escolha outro arquivo só para trocar.` : undefined}>
          {(p) => (
            <Input
              {...p}
              type="file"
              accept=".pdf,image/*"
              className="py-1.5 text-[12px] file:mr-3 file:rounded-lg file:border-0 file:bg-primary-soft file:px-2.5 file:py-1 file:text-[12px] file:font-semibold file:text-primary"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          )}
        </Field>
        {file && (
          <p className="-mt-1.5 flex items-center gap-1.5 text-[12px] text-ink-soft sm:col-span-2">
            <Paperclip className="size-3.5" aria-hidden /> {file.name}
          </p>
        )}
        <Field label="Observações" className="sm:col-span-2">
          {(p) => <Textarea {...p} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Ex.: enviada pelo WhatsApp para o financeiro" />}
        </Field>
      </form>
    </Modal>
  )
}
