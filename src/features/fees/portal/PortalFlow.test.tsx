// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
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

afterEach(cleanup)

describe('Buscar na Prefeitura (robô simulado)', () => {
  it('pede a busca, acompanha o lote até o fim e revisa o tributo fora da lista', async () => {
    const user = userEvent.setup()
    renderWith(createMockDataSource({ latencyMs: 0, storage: null, robotStepMs: 5 }))

    await user.click(await screen.findByRole('button', { name: 'Buscar na Prefeitura' }, { timeout: 4000 }))
    const dialog = await screen.findByRole('dialog')
    // Empresa com a senha recusada aparece bloqueada, com o motivo.
    expect(within(dialog).getAllByText(/A Prefeitura recusou a senha/).length).toBeGreaterThan(0)

    await user.click(within(dialog).getByRole('button', { name: /Marcar as liberadas/ }))
    await user.click(within(dialog).getByRole('button', { name: /^Buscar \d+ empresa/ }))

    expect(await within(dialog).findByText(/Busca encerrada · [1-9]/, {}, { timeout: 8000 })).toBeTruthy()
    // A empresa que caiu em verificação (CAPTCHA) para; as outras seguem.
    expect(within(dialog).getByText(/Intervenção necessária: o portal pediu uma verificação/)).toBeTruthy()
    expect(within(dialog).getByText('Falhou')).toBeTruthy()
    expect(within(dialog).getAllByText('Concluída').length).toBeGreaterThan(0)

    await user.click(within(dialog).getByRole('button', { name: /Revisar itens/ }))
    const review = await screen.findByRole('dialog', { name: 'Revisar itens da Prefeitura' })
    expect(within(review).getAllByText('Tributo fora da lista').length).toBeGreaterThan(0)
    const before = within(review).getAllByRole('button', { name: 'Ignorar' }).length
    await user.click(within(review).getAllByRole('button', { name: 'Ignorar' })[0]!)
    await screen.findByText('Item revisado')
    expect(within(review).queryAllByRole('button', { name: 'Ignorar' }).length).toBe(before - 1)
    await user.click(within(review).getAllByRole('button', { name: 'Fechar' }).at(-1)!)

    // As taxas importadas aparecem com a etiqueta "Prefeitura".
    expect((await screen.findAllByText('Prefeitura')).length).toBeGreaterThan(0)
  }, 20000)
})
