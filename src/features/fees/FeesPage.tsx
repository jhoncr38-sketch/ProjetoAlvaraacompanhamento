import { usePageMeta } from '@/app/page-meta'
import { Card } from '@/components/ui/Card'
import { FeesPanel } from './FeesPanel'

export function FeesPage() {
  usePageMeta('Taxas', 'Guias enviadas ao cliente, vencimentos e pagamentos')
  return (
    <Card className="mt-[9px] p-[14px]">
      <FeesPanel />
    </Card>
  )
}
