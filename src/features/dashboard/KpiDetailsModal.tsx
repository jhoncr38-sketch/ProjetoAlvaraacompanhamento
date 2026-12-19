import { Link } from 'react-router'
import { HealthBadge } from '@/components/ui/Badge'
import { Modal } from '@/components/ui/Modal'
import { EmptyState } from '@/components/ui/States'
import { Table, TableFrame, TD, TH, THead, TR } from '@/components/ui/Table'
import { formatExpirationSpan } from '@/domain/dates'
import { formatDate } from '@/domain/format'
import type { CompanyOverview, DashboardKpi, KpiDetails, KpiLicenseItem } from '@/domain/monitoring'
import { cn } from '@/lib/cn'
import { KPIS } from './KpiCards'

const EMPTY: Record<DashboardKpi, string> = {
  monitoredCompanies: 'Nenhuma empresa monitorada',
  expiredLicenses: 'Nenhuma licença vencida',
  expiringWithin30: 'Nenhuma licença vence nos próximos 30 dias',
  expiringWithin60: 'Nenhuma licença vence nos próximos 60 dias',
  fullyRegularCompanies: 'Nenhuma empresa com todas as licenças regulares',
}

/** Lista do que foi contado num KPI do topo; cada linha leva à empresa. */
export function KpiDetailsModal({ kpi, details, onClose }: { kpi: DashboardKpi | null; details: KpiDetails | null; onClose: () => void }) {
  const meta = KPIS.find((k) => k.key === kpi)
  const count = !details ? 0 : details.kind === 'companies' ? details.companies.length : details.licenses.length
  return (
    <Modal open={!!kpi && !!details} onClose={onClose} title={meta ? `${meta.label} (${count})` : ''} description={meta?.hint} size="lg">
      {!kpi || !details ? null : count === 0 ? (
        <EmptyState title={EMPTY[kpi]} />
      ) : details.kind === 'companies' ? (
        <CompanyList companies={details.companies} />
      ) : (
        <LicenseList items={details.licenses} />
      )}
    </Modal>
  )
}

function CompanyName({ overview }: { overview: CompanyOverview }) {
  const { company } = overview
  return (
    <>
      <span className="font-medium text-link group-hover:underline">{company.legalName}</span>
      {company.tradeName && company.tradeName !== company.legalName && <span className="block text-[11.5px] text-muted">{company.tradeName}</span>}
    </>
  )
}

function CompanyList({ companies }: { companies: CompanyOverview[] }) {
  return (
    <TableFrame>
      <Table className="text-[13px]">
        <THead>
          <tr className="h-[36px] text-[12.5px]">
            <TH>Empresa</TH>
            <TH>Setor</TH>
            <TH>Situação</TH>
            <TH className="text-right">Índice</TH>
          </tr>
        </THead>
        <tbody>
          {companies.map((o) => (
            <TR key={o.company.id} className="h-[40px] hover:bg-hover">
              <TD>
                <Link to={`/empresas/${o.company.id}`} className="group block">
                  <CompanyName overview={o} />
                </Link>
              </TD>
              <TD className="whitespace-nowrap">{o.sector?.name ?? '—'}</TD>
              <TD>
                <HealthBadge overview={o} />
              </TD>
              <TD className="tabular text-right">{o.regularityIndex === null ? '—' : `${o.regularityIndex}%`}</TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </TableFrame>
  )
}

function Deadline({ item }: { item: KpiLicenseItem['item'] }) {
  const days = item.evaluation.daysRemaining
  const expiresAt = item.license.expiresAt
  if (days === null || !expiresAt) return <span className="text-muted">—</span>
  const overdue = days < 0
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-[9px] px-1.5 py-px text-[11.5px] leading-4 font-semibold',
        overdue ? 'bg-danger-soft text-danger-ink' : 'bg-warn-soft text-[#b86500]',
      )}
    >
      {days === 0 ? 'vence hoje' : `${overdue ? 'vencida há' : 'vence em'} ${formatExpirationSpan(expiresAt, days)}`}
    </span>
  )
}

function LicenseList({ items }: { items: KpiLicenseItem[] }) {
  return (
    <TableFrame>
      <Table className="text-[13px]">
        <THead>
          <tr className="h-[36px] text-[12.5px]">
            <TH>Empresa</TH>
            <TH>Licença</TH>
            <TH>Validade</TH>
            <TH>Prazo</TH>
          </tr>
        </THead>
        <tbody>
          {items.map(({ overview, item }) => (
            <TR key={item.license.id} className="h-[40px] hover:bg-hover">
              <TD>
                <Link to={`/empresas/${overview.company.id}?licenca=${item.license.id}`} className="group block">
                  <CompanyName overview={overview} />
                </Link>
              </TD>
              <TD>{item.type.name}</TD>
              <TD className="tabular whitespace-nowrap">{formatDate(item.license.expiresAt)}</TD>
              <TD>
                <Deadline item={item} />
              </TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </TableFrame>
  )
}
