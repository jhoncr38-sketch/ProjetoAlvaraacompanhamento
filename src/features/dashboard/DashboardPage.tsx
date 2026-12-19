import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { usePageMeta } from '@/app/page-meta'
import { ErrorState, Skeleton } from '@/components/ui/States'
import { brand } from '@/config/brand'
import { computeDashboardMetrics, computeSectorSummaries, kpiDetails, type DashboardKpi } from '@/domain/monitoring'
import { useMonitor } from '@/hooks/queries'
import { MonitorWorkspace } from '../sectors/MonitorWorkspace'
import { KpiCards } from './KpiCards'
import { KpiDetailsModal } from './KpiDetailsModal'
import { SECTOR_GRID, SectorCards, sectorGridStyle } from './SectorCards'

export function DashboardPage() {
  usePageMeta(brand.moduleName, 'Acompanhe a regularidade das empresas por setor')
  const { catalog, overviews, error, refetch } = useMonitor()
  const [params, setParams] = useSearchParams()

  const metrics = useMemo(() => (overviews && catalog ? computeDashboardMetrics(overviews, catalog.settings) : undefined), [overviews, catalog])
  const [openKpi, setOpenKpi] = useState<DashboardKpi | null>(null)
  const details = useMemo(() => (openKpi && overviews && catalog ? kpiDetails(overviews, catalog.settings, openKpi) : null), [openKpi, overviews, catalog])
  const summaries = useMemo(() => (overviews && catalog ? computeSectorSummaries(catalog.sectors, overviews) : []), [overviews, catalog])

  const selectedSlug = params.get('setor') ?? summaries[0]?.sector.slug ?? null
  const sector = summaries.find((s) => s.sector.slug === selectedSlug)?.sector ?? summaries[0]?.sector

  if (error) return <ErrorState error={error} onRetry={refetch} />

  return (
    <div className="flex flex-col gap-[14px] pt-[2px]">
      <KpiCards metrics={metrics} onSelect={setOpenKpi} />
      <KpiDetailsModal kpi={openKpi} details={details} onClose={() => setOpenKpi(null)} />

      {summaries.length === 0 ? (
        <div className={SECTOR_GRID} style={sectorGridStyle(5)}>
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-[256px] rounded-xl" />
          ))}
        </div>
      ) : (
        <SectorCards
          summaries={summaries}
          selectedSlug={sector?.slug ?? null}
          onSelect={(s) => {
            setParams({ setor: s.slug }, { replace: true })
            document.getElementById('monitor-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
          }}
        />
      )}

      <div id="monitor-workspace" className="scroll-mt-4">
        {sector && catalog && overviews ? (
          <MonitorWorkspace
            key={sector.id}
            sector={sector}
            overviews={overviews}
            catalog={catalog}
            selectedCompanyId={params.get('empresa')}
            onSelectCompany={(id) => setParams({ setor: sector.slug, empresa: id }, { replace: true })}
          />
        ) : (
          <div className="flex flex-wrap gap-[10px]">
            <Skeleton className="h-[568px] min-w-0 flex-[1.33_1_680px] rounded-xl" />
            <Skeleton className="h-[568px] min-w-0 flex-[1_1_512px] rounded-xl" />
          </div>
        )}
      </div>
    </div>
  )
}
