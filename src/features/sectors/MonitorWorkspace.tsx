import { useEffect, useMemo, useRef } from 'react'
import { Building } from 'lucide-react'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/States'
import type { CatalogSnapshot } from '@/data/types'
import type { CompanyOverview } from '@/domain/monitoring'
import type { Sector } from '@/domain/types'
import { cn } from '@/lib/cn'
import { CompanyPanel } from '../companies/CompanyPanel'
import { SectorCompaniesPanel } from './SectorCompaniesPanel'

/**
 * Tabela do setor + painel da empresa. Lado a lado quando cabem; abaixo de ~1200px
 * de conteúdo o painel da empresa desce para baixo da tabela (flex-wrap).
 */
export function MonitorWorkspace({
  sector,
  overviews,
  catalog,
  selectedCompanyId,
  onSelectCompany,
  highlightLicenseId,
  className,
}: {
  sector: Sector
  overviews: CompanyOverview[]
  catalog: CatalogSnapshot
  selectedCompanyId: string | null
  onSelectCompany: (companyId: string) => void
  highlightLicenseId?: string | null
  className?: string
}) {
  const tableRef = useRef<HTMLDivElement>(null)
  const companyRef = useRef<HTMLDivElement>(null)
  const lastSelection = useRef(selectedCompanyId)

  const inSector = useMemo(
    () =>
      overviews
        .filter((o) => o.monitored && o.company.sectorId === sector.id)
        .sort((a, b) => a.company.createdAt.localeCompare(b.company.createdAt)),
    [overviews, sector.id],
  )
  const selected = inSector.find((o) => o.company.id === selectedCompanyId) ?? inSector[0]

  useEffect(() => {
    if (lastSelection.current === selectedCompanyId) return
    lastSelection.current = selectedCompanyId
    // Com o painel empilhado embaixo da tabela, leva o usuário até a empresa escolhida.
    const table = tableRef.current
    const company = companyRef.current
    if (table && company && company.offsetTop > table.offsetTop) company.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [selectedCompanyId])

  return (
    <div className={cn('flex flex-wrap items-stretch gap-[10px]', className)}>
      <div ref={tableRef} className="flex min-w-0 flex-[1.33_1_680px] flex-col">
        <SectorCompaniesPanel
          sector={sector}
          overviews={overviews}
          catalog={catalog}
          selectedCompanyId={selected?.company.id ?? null}
          onSelectCompany={onSelectCompany}
          className="flex-1"
        />
      </div>
      <div ref={companyRef} className="min-w-0 flex-[1_1_512px] scroll-mt-4">
        {selected ? (
          <CompanyPanel overview={selected} catalog={catalog} highlightLicenseId={highlightLicenseId} className="h-full" />
        ) : (
          <Card className="h-full">
            <EmptyState icon={Building} title="Nenhuma empresa selecionada" description="Cadastre ou selecione uma empresa para ver o perfil." />
          </Card>
        )}
      </div>
    </div>
  )
}
