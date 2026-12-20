// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DataSourceProvider } from '@/app/data-context'
import { SessionProvider } from '@/app/session'
import { ToastProvider } from '@/components/ui/Toast'
import { createMockDataSource } from '@/data/mock/mock-data-source'
import type { DataSource } from '@/data/types'
import { FeesPanel } from '../FeesPanel'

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

/** Demonstração com taxas da Prefeitura já importadas para uma empresa com a senha pronta. */
async function withPortalFees() {
  const ds = createMockDataSource({ latencyMs: 0, storage: null, robotStepMs: 5 })
  const companyId = (await ds.portal.listAccess()).find((a) => a.status === 'pronta')!.companyId
  const batch = await ds.portal.requestJobs([companyId], [2026])
  await vi.waitFor(async () => expect((await ds.portal.listJobs({ batchId: batch }))[0]?.status).toBe('concluida'), { timeout: 4000, interval: 20 })
  const company = (await ds.companies.list()).find((c) => c.id === companyId)!
  return { ds, name: company.tradeName || company.legalName }
}

afterEach(cleanup)

describe('Emitir extrato da Prefeitura (robô simulado)', () => {
  it('no cabeçalho da empresa: pede, mostra "Emitindo extrato…" e depois "Abrir extrato"', async () => {
    const user = userEvent.setup()
    const { ds, name } = await withPortalFees()
    renderWith(ds)

    await user.click(await screen.findByRole('button', { name: `Emitir extrato: ${name}` }, { timeout: 4000 }))
    expect(await screen.findByText('Extrato pronto', {}, { timeout: 6000 })).toBeTruthy()
    expect(screen.getByRole('button', { name: `Abrir extrato de hoje: ${name}` }).textContent).toContain('· hoje')
    const update = screen.getByRole('button', { name: `Atualizar extrato: ${name}` })
    expect(update.textContent).toBe('Atualizar extrato')
  }, 20000)

  it('perfil Consulta não vê o botão de pedir o extrato', async () => {
    const { ds, name } = await withPortalFees()
    await ds.demo!.switchUser('consulta')
    renderWith(ds)
    await screen.findByRole('table', {}, { timeout: 4000 })
    expect(screen.queryByRole('button', { name: `Emitir extrato: ${name}` })).toBeNull()
  }, 20000)
})
