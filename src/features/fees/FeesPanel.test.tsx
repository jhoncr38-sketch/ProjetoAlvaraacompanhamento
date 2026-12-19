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
import { FeesPanel } from './FeesPanel'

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

describe('página de Taxas', () => {
  it('mostra as taxas por situação, filtra as vencidas e marca uma taxa como enviada', async () => {
    const user = userEvent.setup()
    renderWith(createMockDataSource({ latencyMs: 0, storage: null }))

    expect(await screen.findByRole('button', { name: 'Todas (5)' }, { timeout: 4000 })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Vencidas (2)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'A enviar (1)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Enviadas (1)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Pagas (1)' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Vencidas (2)' }))
    const table = screen.getByRole('table')
    expect(within(table).getByText('Taxa de renovação do Alvará')).toBeTruthy()
    expect(within(table).getByText('Taxa de vistoria dos Bombeiros')).toBeTruthy()
    expect(within(table).queryByText('Taxa do Alvará')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'A enviar (1)' }))
    const row = screen.getByText('Taxa da Vigilância Sanitária').closest('tr')!
    await user.click(within(row as HTMLElement).getByRole('button', { name: 'Marcar enviada' }))
    expect(await screen.findByRole('button', { name: 'Enviadas (2)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'A enviar (0)' })).toBeTruthy()
  })

  it('perfil Consulta vê a lista, mas sem os botões de cadastrar, avançar ou editar', async () => {
    const ds = createMockDataSource({ latencyMs: 0, storage: null })
    await ds.demo!.switchUser('consulta')
    renderWith(ds)
    expect(await screen.findByRole('button', { name: 'Todas (5)' }, { timeout: 4000 })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Nova taxa/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Marcar/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Editar taxa/ })).toBeNull()
  })
})
