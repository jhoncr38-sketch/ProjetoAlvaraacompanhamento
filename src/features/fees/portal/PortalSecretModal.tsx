import { LockKeyhole } from 'lucide-react'
import { useState } from 'react'
import { useDataSource } from '@/app/data-context'
import { Button } from '@/components/ui/Button'
import { Field, Input } from '@/components/ui/Form'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { errorMessage } from '@/data/errors'
import type { Company } from '@/domain/types'
import { useInvalidate, usePortalRobots } from '@/hooks/queries'
import { sealSecret } from '@/lib/seal'

/**
 * Senha do Portal da Prefeitura de uma empresa. A senha é trancada aqui no
 * navegador com a chave pública do robô: só o robô consegue abrir. Ninguém
 * (nem o administrador) consegue ver a senha depois de salva.
 */
export function PortalSecretModal({ open, onClose, company }: { open: boolean; onClose: () => void; company: Company }) {
  const ds = useDataSource()
  const toast = useToast()
  const invalidate = useInvalidate()
  const { data: robots } = usePortalRobots()
  const robot = robots?.find((r) => r.active)
  const [secret, setSecret] = useState('')
  const [saving, setSaving] = useState(false)

  function close() {
    setSecret('')
    onClose()
  }

  async function save() {
    if (!robot || !secret) return
    setSaving(true)
    try {
      const sealed = await sealSecret(robot.publicKey, secret)
      setSecret('')
      await ds.portal.setSecret(company.id, robot.id, sealed)
      await invalidate.portal()
      toast.success('Senha guardada', 'Ela foi trancada para o robô e não aparece mais na tela.')
      onClose()
    } catch (e) {
      toast.error('Não foi possível guardar a senha', errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      size="sm"
      title="Senha do Portal da Prefeitura"
      description={company.legalName}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancelar
          </Button>
          <Button icon={<LockKeyhole className="size-4" />} loading={saving} disabled={!robot || !secret} onClick={save}>
            Guardar senha
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Field label="Senha de acesso da empresa no Portal" hint="Use a senha do portal da Prefeitura. Não use a senha do Gov.br.">
          {(a) => (
            <Input
              {...a}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              maxLength={128}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          )}
        </Field>
        <p className="rounded-lg bg-[#f5f8fc] px-3 py-2 text-[12px] text-ink-soft">
          A senha é trancada aqui mesmo, antes de sair do seu computador. Só o robô do escritório consegue abrir. Depois de guardada, ninguém consegue vê-la, nem o
          administrador. Para trocar, é só guardar uma nova.
        </p>
        {!robot && (
          <p role="alert" className="rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">
            Ainda não há um robô ativado. A senha só pode ser guardada depois que o robô for instalado no computador do escritório.
          </p>
        )}
      </form>
    </Modal>
  )
}
