import { Bot, Download, KeyRound } from 'lucide-react'
import { useState } from 'react'
import { useDataSource } from '@/app/data-context'
import { useSession } from '@/app/session'
import { Button } from '@/components/ui/Button'
import { Field, Textarea } from '@/components/ui/Form'
import { useToast } from '@/components/ui/Toast'
import { errorMessage } from '@/data/errors'
import type { CatalogSnapshot } from '@/data/types'
import { formatDateTime } from '@/domain/format'
import { DEFAULT_PORTAL_TAX_NAMES, normalizeTaxName, ROBOT_DOWNLOAD_URL } from '@/domain/portal-fees'
import { useInvalidate, usePortalRobots } from '@/hooks/queries'
import { useSaveSettings } from './RulesSections'
import { SectionHeader } from './SectionHeader'

function parseNames(text: string): string[] {
  return [...new Set(text.split(/\n|;/).map(normalizeTaxName).filter(Boolean))]
}

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

/** Link para baixar o instalador do robô, com a cara de botão secundário. */
function DownloadRobotLink({ compact = false }: { compact?: boolean }) {
  return (
    <a
      href={ROBOT_DOWNLOAD_URL}
      className={
        compact
          ? 'font-semibold text-primary underline underline-offset-2 hover:text-primary-hover'
          : 'inline-flex h-[34px] shrink-0 items-center justify-center gap-2 rounded-lg border border-[#d9e1ec] bg-white px-3.5 text-[13px] font-semibold whitespace-nowrap text-ink transition-colors hover:bg-hover'
      }
    >
      {!compact && <Download className="size-4" aria-hidden />}
      {compact ? 'baixe o instalador' : 'Baixar o robô (Windows)'}
    </a>
  )
}

/** Robô do escritório: ativação com código, situação e desativação (só administrador mexe). */
function RobotPanel() {
  const ds = useDataSource()
  const toast = useToast()
  const invalidate = useInvalidate()
  const { can } = useSession()
  const isAdmin = can('portal:secret')
  const [activation, setActivation] = useState<{ code: string; expiresAt: string; activeBefore: string | null } | null>(null)
  const { data: robots } = usePortalRobots(!!activation)
  const [busy, setBusy] = useState(false)
  const [confirmOff, setConfirmOff] = useState<string | null>(null)

  const active = robots?.find((r) => r.active) ?? null
  const activated = activation && active && active.id !== activation.activeBefore ? active : null
  const shown = (robots ?? []).filter((r) => r.active || r.id === activation?.activeBefore).slice(-3)

  async function createCode() {
    setBusy(true)
    try {
      const r = await ds.portal.createRobotActivation()
      setActivation({ ...r, activeBefore: active?.id ?? null })
    } catch (e) {
      toast.error('Não foi possível gerar o código', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function deactivate(id: string) {
    setBusy(true)
    try {
      await ds.portal.deactivateRobot(id)
      await invalidate.portal()
      toast.success('Robô desativado', 'As senhas guardadas para ele foram descartadas.')
      setConfirmOff(null)
    } catch (e) {
      toast.error('Não foi possível desativar', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <SectionHeader
        title="Robô da Prefeitura"
        description="O robô roda num computador do escritório, com um ícone ao lado do relógio. Ele entra no portal com a senha de cada empresa, lê o extrato e importa as taxas. Liga sozinho com o Windows e se atualiza sozinho."
      />
      {!shown.length ? (
        <p className="rounded-lg bg-[#f6f9fc] p-3 text-[12.5px] text-ink-soft">Nenhum robô ativado ainda. Enquanto isso, as buscas pedidas ficam na fila.</p>
      ) : (
        <ul className="divide-y divide-[#eef2f7] rounded-xl border border-[#e3e9f2]">
          {shown.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-[12.5px]">
              <Bot className="size-5 text-primary" aria-hidden />
              <span className="min-w-[180px] flex-1">
                <span className="block font-medium text-ink">{r.name}</span>
                <span className="block text-muted">{r.lastSeenAt ? `Visto por último em ${formatDateTime(r.lastSeenAt)}` : 'Ainda não se conectou'}</span>
              </span>
              <span className={r.active ? 'font-medium text-ok-ink' : 'text-muted'}>{r.active ? 'Ativo' : 'Desativado'}</span>
              {isAdmin &&
                r.active &&
                (confirmOff === r.id ? (
                  <span className="inline-flex items-center gap-2 text-ink-soft">
                    Desativar? As senhas guardadas serão descartadas.
                    <Button size="sm" variant="danger" loading={busy} onClick={() => deactivate(r.id)}>
                      Desativar
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmOff(null)} disabled={busy}>
                      Não
                    </Button>
                  </span>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => setConfirmOff(r.id)}>
                    Desativar
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      )}

      {isAdmin && !activation && (
        <div className="mt-3">
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" icon={<KeyRound className="size-4" />} onClick={createCode} loading={busy}>
              {active ? 'Ativar outro computador' : 'Ativar o robô'}
            </Button>
            <DownloadRobotLink />
          </div>
          {active && <p className="mt-1 text-[11.5px] text-muted">Ativar outro computador desativa o robô atual: as senhas guardadas precisarão ser configuradas de novo.</p>}
        </div>
      )}

      {activation && (
        <div className="mt-3 rounded-xl border border-primary-line bg-primary-soft px-4 py-3 text-[13px] text-ink" role="status">
          {activated ? (
            <p>
              <strong className="font-semibold">Pronto!</strong> O robô <strong className="font-semibold">{activated.name}</strong> foi ativado. Agora configure a senha da
              Prefeitura nas empresas (aba Taxas de cada empresa).
            </p>
          ) : (
            <>
              <p className="font-semibold">Código de ativação (vale até {timeOf(activation.expiresAt)}, uma vez só):</p>
              <p className="tabular my-2 text-[26px] font-bold tracking-[0.12em] text-primary">{activation.code}</p>
              <ol className="list-decimal space-y-0.5 pl-5 text-[12.5px] text-ink-soft">
                <li>
                  No computador do escritório, <DownloadRobotLink compact /> e abra (se o Windows avisar, clique em{' '}
                  <strong className="font-semibold text-ink">Mais informações → Executar assim mesmo</strong>).
                </li>
                <li>
                  Na tela <strong className="font-semibold text-ink">Ativar este computador</strong>, digite este código.
                </li>
                <li>
                  Robô já instalado: botão direito no ícone ao lado do relógio → <strong className="font-semibold text-ink">Ativar este computador</strong>.
                </li>
                <li>Esta tela mostra “Pronto!” sozinha quando o robô for ativado.</li>
              </ol>
              {ds.mode === 'demo' && <p className="mt-2 text-[11.5px] text-muted">Demonstração: o código é só ilustrativo.</p>}
            </>
          )}
          <div className="mt-2">
            <Button size="sm" variant="ghost" onClick={() => setActivation(null)}>
              {activated ? 'Fechar' : 'Cancelar'}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Busca de taxas no portal da Prefeitura de Teresina: robô do escritório e tributos que entram como taxa. */
export function PortalSection({ catalog, readOnly }: { catalog: CatalogSnapshot; readOnly: boolean }) {
  const [text, setText] = useState(catalog.settings.portalFeeTaxNames.join('\n'))
  const { save, saving } = useSaveSettings()
  const names = parseNames(text)

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <RobotPanel />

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
