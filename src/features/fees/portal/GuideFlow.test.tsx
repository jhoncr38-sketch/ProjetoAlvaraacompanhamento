// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DataSourceProvider } from '@/app/data-context'
import { SessionProvider } from '@/app/session'
import { ToastProvider } from '@/components/ui/Toast'
import { createMockDataSource } from '@/data/mock/mock-data-source'
import type { DataSource } from '@/data/types'
import { FeesPanel } from '../FeesPanel'
import { openFeeGroups } from '../testing'

function renderWith(ds: DataSource) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DataSourceProvider dataSource={ds}>
        <ToastProvider>
          <SessionProvider>
            <MemoryRouter>
              <FeesPanel />
            </MemoryRouter>
          </SessionProvider>
        </ToastProvider>
      </DataSourceProvider>
    </QueryClientProvider>,
  )
}

/** Demonstração com taxas da Prefeitura já importadas para uma empresa. */
async function withPortalFees(day: string) {
  const ds = createMockDataSource({ latencyMs: 0, storage: null, robotStepMs: 5, today: () => day })
  const companyId = (await ds.portal.listAccess()).find((a) => a.status === 'pronta')!.companyId
  const batch = await ds.portal.requestJobs([companyId], [2026])
  await vi.waitFor(async () => expect((await ds.portal.listJobs({ batchId: batch }))[0]?.status).toBe('concluida'), { timeout: 4000, interval: 20 })
  return ds
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Emitir guia na Prefeitura (robô simulado)', () => {
  it('escolhe a taxa, vê a prévia do portal, confirma e recebe a guia', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-21T15:00:00Z')) // segunda-feira
    const user = userEvent.setup()
    renderWith(await withPortalFees('2026-12-21'))

    await openFeeGroups(user)
    const [emit] = await screen.findAllByRole('button', { name: /^Emitir guia na Prefeitura:/ }, { timeout: 4000 })
    await user.click(emit!)
    const dialog = await screen.findByRole('dialog', { name: 'Emitir guia na Prefeitura' })
    expect(within(dialog).getByText(/Nada é emitido nesta etapa/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Conferir no portal (1)' }))

    const guide = await screen.findByRole('dialog', { name: 'Guia da Prefeitura' })
    expect(await within(guide).findByText('Prévia pronta', {}, { timeout: 6000 })).toBeTruthy()
    expect(within(guide).getByText(/Total com emolumento/)).toBeTruthy()
    expect(within(guide).getByText(/clica uma única vez/)).toBeTruthy()

    await user.click(within(guide).getByRole('button', { name: 'Emitir guia' }))
    expect(await within(guide).findByText(/Guia emitida em/, {}, { timeout: 6000 })).toBeTruthy()
    expect(within(guide).getByRole('button', { name: 'Abrir PDF' })).toBeTruthy()
    expect(within(guide).getByRole('button', { name: 'Baixar PDF' })).toBeTruthy()
    await user.click(within(guide).getAllByRole('button', { name: 'Fechar' }).at(-1)!)

    // Na tabela, a taxa ganha o atalho para o PDF da guia.
    expect(await screen.findByRole('button', { name: /^Abrir guia da Prefeitura:/ })).toBeTruthy()
  }, 20000)

  it('no sábado a prévia aparece, mas o botão de emitir fica desligado com o motivo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-19T15:00:00Z'))
    const user = userEvent.setup()
    renderWith(await withPortalFees('2026-12-19'))

    await openFeeGroups(user)
    const [emit] = await screen.findAllByRole('button', { name: /^Emitir guia na Prefeitura:/ }, { timeout: 4000 })
    await user.click(emit!)
    const dialog = await screen.findByRole('dialog', { name: 'Emitir guia na Prefeitura' })
    await user.click(within(dialog).getByRole('button', { name: /^Conferir no portal/ }))
    const guide = await screen.findByRole('dialog', { name: 'Guia da Prefeitura' })
    expect(await within(guide).findByText('Prévia pronta', {}, { timeout: 6000 })).toBeTruthy()
    expect(within(guide).getByText(/Hoje é sábado: o portal só emite guia em dia útil/)).toBeTruthy()
    expect((within(guide).getByRole('button', { name: 'Emitir guia' }) as HTMLButtonElement).disabled).toBe(true)

    await user.click(within(guide).getByRole('button', { name: 'Cancelar guia' }))
    expect(await screen.findByText('Guia cancelada')).toBeTruthy()
  }, 20000)
})
