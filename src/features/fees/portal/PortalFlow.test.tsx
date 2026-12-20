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

    // "Revisar itens" fecha a busca e abre a aba "Revisão da Prefeitura".
    await user.click(within(dialog).getByRole('button', { name: /Revisar itens/ }))
    expect(screen.getByRole('tab', { name: /^Revisão da Prefeitura/ }).getAttribute('aria-selected')).toBe('true')
    const review = screen.getByRole('tabpanel', { name: 'Revisão da Prefeitura' })
    expect((await within(review).findAllByText('Tributo fora da lista')).length).toBeGreaterThan(0)
    const before = within(review).getAllByRole('button', { name: 'Ignorar' }).length
    await user.click(within(review).getAllByRole('button', { name: 'Ignorar' })[0]!)
    await screen.findByText('Item revisado')
    expect(within(review).queryAllByRole('button', { name: 'Ignorar' }).length).toBe(before - 1)

    // As taxas importadas aparecem em "Lançamentos" com o nome legível do tributo.
    await user.click(screen.getByRole('tab', { name: 'Lançamentos' }))
    await openFeeGroups(user)
    expect((await screen.findAllByText('Licença de Operação')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Exercício 2026').length).toBeGreaterThan(0)
  }, 20000)
})
