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
import { DEFAULT_PORTAL_TAX_NAMES, isRobotOnline, normalizeTaxName, ROBOT_DOWNLOAD_URL } from '@/domain/portal-fees'
import type { PortalRobot } from '@/domain/types'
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

/** Situação de um computador: pronto (tem a chave das senhas) ou esperando a chave. */
function RobotKeyState({ robot }: { robot: PortalRobot }) {
  return robot.keyReady ? (
    <span className="font-medium text-ok-ink">Pronto</span>
  ) : (
    <span className="font-medium text-warn-ink">Esperando a chave das senhas</span>
  )
}

/**
 * Computadores com o robô: vários podem ficar ativos ao mesmo tempo, e as senhas valem para todos.
 * Ativação com código, situação de cada um, desativação e a saída de emergência da chave (só administrador mexe).
 */
function RobotPanel() {
  const ds = useDataSource()
  const toast = useToast()
  const invalidate = useInvalidate()
  const { can } = useSession()
  const isAdmin = can('portal:secret')
  const [activation, setActivation] = useState<{ code: string; expiresAt: string; before: ReadonlySet<string> } | null>(null)
  const [polling, setPolling] = useState(false)
  const { data: robots } = usePortalRobots(!!activation || polling)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<{ id: string; action: 'off' | 'reset' } | null>(null)

  const active = (robots ?? []).filter((r) => r.active)
  const waiting = active.filter((r) => !r.keyReady)
  const anyWithKey = active.some((r) => r.keyReady)
  const activated = activation ? active.find((r) => !activation.before.has(r.id)) ?? null : null
  // Enquanto algum computador espera a chave, confere a cada 3 s (a situação muda sozinha para "Pronto").
  if (polling !== waiting.length > 0) setPolling(waiting.length > 0)

  async function createCode() {
    setBusy(true)
    try {
      const r = await ds.portal.createRobotActivation()
      setActivation({ ...r, before: new Set(active.map((a) => a.id)) })
    } catch (e) {
      toast.error('Não foi possível gerar o código', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function act(id: string, action: 'off' | 'reset') {
    setBusy(true)
    try {
      if (action === 'off') {
        await ds.portal.deactivateRobot(id)
        toast.success('Computador desativado', 'As senhas continuam valendo nos outros computadores.')
      } else {
        await ds.portal.resetSecretKey(id)
        toast.success('Chave das senhas recomeçada', 'Digite de novo a senha da Prefeitura de cada empresa.')
      }
      await invalidate.portal()
      setConfirm(null)
    } catch (e) {
      toast.error(action === 'off' ? 'Não foi possível desativar' : 'Não foi possível recomeçar a chave', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <SectionHeader
        title="Robô da Prefeitura"
        description="O robô roda nos computadores do escritório, com um ícone ao lado do relógio. Pode ter mais de um computador ativo: quem estiver ligado faz as tarefas, e as senhas das empresas valem para todos. Liga sozinho com o Windows e se atualiza sozinho."
      />
      {!active.length ? (
        <p className="rounded-lg bg-[#f6f9fc] p-3 text-[12.5px] text-ink-soft">Nenhum robô ativado ainda. Enquanto isso, as buscas pedidas ficam na fila.</p>
      ) : (
        <ul className="divide-y divide-[#eef2f7] rounded-xl border border-[#e3e9f2]">
          {active.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-[12.5px]">
              <Bot className="size-5 text-primary" aria-hidden />
              <span className="min-w-[180px] flex-1">
                <span className="block font-medium text-ink">{r.name}</span>
                <span className="block text-muted">
                  {isRobotOnline(r) ? 'Ligado agora' : r.lastSeenAt ? `Visto por último em ${formatDateTime(r.lastSeenAt)}` : 'Ainda não se conectou'}
                </span>
              </span>
              <RobotKeyState robot={r} />
              {isAdmin &&
                (confirm?.id === r.id ? (
                  <span className="inline-flex flex-wrap items-center gap-2 text-ink-soft">
                    {confirm.action === 'off'
                      ? 'Desativar? Este computador para de fazer tarefas.'
                      : 'Recomeçar a chave aqui? As senhas de todas as empresas serão apagadas e precisarão ser digitadas de novo.'}
                    <Button size="sm" variant="danger" loading={busy} onClick={() => act(r.id, confirm.action)}>
                      {confirm.action === 'off' ? 'Desativar' : 'Recomeçar'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirm(null)} disabled={busy}>
                      Não
                    </Button>
                  </span>
                ) : (
                  <span className="inline-flex gap-1">
                    {!anyWithKey && !r.keyReady && (
                      <Button size="sm" variant="ghost" onClick={() => setConfirm({ id: r.id, action: 'reset' })}>
                        Recomeçar a chave aqui
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => setConfirm({ id: r.id, action: 'off' })}>
                      Desativar
                    </Button>
                  </span>
                ))}
            </li>
          ))}
        </ul>
      )}

      {waiting.length > 0 && (
        <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-ink" role="status">
          {anyWithKey ? (
            <>
              A chave das senhas chega sozinha quando um computador <strong className="font-semibold">Pronto</strong> estiver ligado ao mesmo tempo. Não
              precisa digitar as senhas de novo.
            </>
          ) : (
            <>
              Nenhum computador ativo tem a chave das senhas. Se o computador antigo ainda existe, ative-o de novo e deixe os dois ligados. Se ele não
              existe mais, use <strong className="font-semibold">Recomeçar a chave aqui</strong>: as senhas das empresas precisarão ser digitadas de
              novo.
            </>
          )}
        </p>
      )}

      {isAdmin && !activation && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" icon={<KeyRound className="size-4" />} onClick={createCode} loading={busy}>
            {active.length ? 'Adicionar computador' : 'Ativar o robô'}
          </Button>
          <DownloadRobotLink />
        </div>
      )}

      {activation && (
        <div className="mt-3 rounded-xl border border-primary-line bg-primary-soft px-4 py-3 text-[13px] text-ink" role="status">
          {activated ? (
            <p>
              <strong className="font-semibold">Pronto!</strong> O computador <strong className="font-semibold">{activated.name}</strong> foi ativado.{' '}
              {activated.keyReady
                ? 'Agora configure a senha da Prefeitura nas empresas (aba Taxas de cada empresa).'
                : 'As senhas das empresas chegam sozinhas de outro computador com o robô, assim que os dois estiverem ligados.'}
            </p>
          ) : (
            <>
              <p className="font-semibold">Código de ativação (vale até {timeOf(activation.expiresAt)}, uma vez só):</p>
              <p className="tabular my-2 text-[26px] font-bold tracking-[0.12em] text-primary">{activation.code}</p>
              <ol className="list-decimal space-y-0.5 pl-5 text-[12.5px] text-ink-soft">
                <li>
                  No computador, <DownloadRobotLink compact /> e abra (se o Windows avisar, clique em{' '}
                  <strong className="font-semibold text-ink">Mais informações → Executar assim mesmo</strong>).
                </li>
                <li>
                  Na tela <strong className="font-semibold text-ink">Ativar este computador</strong>, digite este código.
                </li>
                <li>
                  Robô já instalado: botão direito no ícone ao lado do relógio → <strong className="font-semibold text-ink">Ativar este computador</strong>.
                </li>
                <li>Esta tela mostra “Pronto!” sozinha quando o computador for ativado. Os outros computadores continuam ativos.</li>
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
