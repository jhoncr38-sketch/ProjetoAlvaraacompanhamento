import { useEffect, useMemo, useRef } from 'react'
import type { CatalogSnapshot } from '@/data/types'
import type { CompanyOverview } from '@/domain/monitoring'
import type { Sector } from '@/domain/types'
import { cn } from '@/lib/cn'
import { CompanyPanel } from '../companies/CompanyPanel'
import { SectorCompaniesPanel } from './SectorCompaniesPanel'

/**
 * Tabela do setor + painel da empresa. O painel só aparece quando uma empresa é escolhida
 * (até lá a tabela ocupa a largura toda). Lado a lado quando cabem; abaixo de ~1200px
 * de conteúdo o painel da empresa desce para baixo da tabela (flex-wrap).
 */
export function MonitorWorkspace({
  sector,
  overviews,
  catalog,
  selectedCompanyId,
  onSelectCompany,
  onCloseCompany,
  highlightLicenseId,
  className,
}: {
  sector: Sector
  overviews: CompanyOverview[]
  catalog: CatalogSnapshot
  selectedCompanyId: string | null
  onSelectCompany: (companyId: string) => void
  onCloseCompany: () => void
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
  const selected = inSector.find((o) => o.company.id === selectedCompanyId)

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
      {selected && (
        <div ref={companyRef} className="min-w-0 flex-[1_1_512px] scroll-mt-4">
          <CompanyPanel overview={selected} catalog={catalog} highlightLicenseId={highlightLicenseId} onClose={onCloseCompany} className="h-full" />
        </div>
      )}
    </div>
  )
}
