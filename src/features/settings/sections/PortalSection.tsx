import { Bot } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Field, Textarea } from '@/components/ui/Form'
import type { CatalogSnapshot } from '@/data/types'
import { formatDateTime } from '@/domain/format'
import { DEFAULT_PORTAL_TAX_NAMES, normalizeTaxName } from '@/domain/portal-fees'
import { usePortalRobots } from '@/hooks/queries'
import { useSaveSettings } from './RulesSections'
import { SectionHeader } from './SectionHeader'

function parseNames(text: string): string[] {
  return [...new Set(text.split(/\n|;/).map(normalizeTaxName).filter(Boolean))]
}

/** Busca de taxas no portal da Prefeitura de Teresina: robô do escritório e tributos que entram como taxa. */
export function PortalSection({ catalog, readOnly }: { catalog: CatalogSnapshot; readOnly: boolean }) {
  const { data: robots } = usePortalRobots()
  const [text, setText] = useState(catalog.settings.portalFeeTaxNames.join('\n'))
  const { save, saving } = useSaveSettings()
  const names = parseNames(text)

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div>
        <SectionHeader title="Robô da Prefeitura" description="O robô roda num computador do escritório. Ele entra no portal com a senha de cada empresa, lê o extrato e importa as taxas." />
        {!robots?.length ? (
          <p className="rounded-lg bg-[#f6f9fc] p-3 text-[12.5px] text-ink-soft">
            Nenhum robô instalado ainda. Enquanto isso, as buscas pedidas ficam na fila.
          </p>
        ) : (
          <ul className="divide-y divide-[#eef2f7] rounded-xl border border-[#e3e9f2]">
            {robots.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-3 py-2.5 text-[12.5px]">
                <Bot className="size-5 text-primary" aria-hidden />
                <span className="flex-1">
                  <span className="block font-medium text-ink">{r.name}</span>
                  <span className="block text-muted">{r.lastSeenAt ? `Visto por último em ${formatDateTime(r.lastSeenAt)}` : 'Ainda não se conectou'}</span>
                </span>
                <span className={r.active ? 'font-medium text-ok-ink' : 'text-muted'}>{r.active ? 'Ativo' : 'Desativado'}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <SectionHeader
          title="Tributos que entram como taxa"
          description="Só os tributos desta lista viram taxa automaticamente. Outros tributos do extrato vão para a revisão, para alguém decidir."
        />
        <Field label="Um tributo por linha (como aparece no extrato)" hint={`${names.length} tributo(s). Maiúsculas e acentos não importam.`}>
          {(p) => <Textarea {...p} rows={5} value={text} disabled={readOnly} onChange={(e) => setText(e.target.value)} />}
        </Field>
        {!readOnly && (
          <div className="mt-3 flex gap-2">
            <Button onClick={() => save({ ...catalog.settings, portalFeeTaxNames: names })} loading={saving} disabled={!names.length}>
              Salvar tributos
            </Button>
            <Button variant="ghost" onClick={() => setText(DEFAULT_PORTAL_TAX_NAMES.join('\n'))}>
              Restaurar padrão
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
