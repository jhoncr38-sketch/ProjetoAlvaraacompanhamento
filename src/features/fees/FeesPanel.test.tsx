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
import { openFeeGroups } from './testing'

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
  it('agrupa por empresa, filtra pelas pílulas e marca uma taxa como enviada pelo menu ⋯', async () => {
    const user = userEvent.setup()
    renderWith(createMockDataSource({ latencyMs: 0, storage: null }))

    const table = await screen.findByRole('table', {}, { timeout: 4000 })
    expect(screen.getByRole('tab', { name: 'Lançamentos' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: /^Revisão da Prefeitura/ })).toBeTruthy()
    // Um grupo por empresa, com quantidade e total; todos começam recolhidos.
    expect(within(table).getAllByRole('button', { name: /\d+ taxas? ·/, expanded: false }).length).toBe(2)
    expect(within(table).queryByText('Taxa de renovação do Alvará')).toBeNull()
    expect(screen.getByText(/^5 taxas em 2 empresas/)).toBeTruthy()
    await openFeeGroups(user)

    const due = screen.getByRole('combobox', { name: 'Vencimento' })
    expect(within(due).getByRole('option', { name: 'Vencidas (2)' })).toBeTruthy()
    await user.selectOptions(due, 'vencida')
    expect(within(table).getByText('Taxa de renovação do Alvará')).toBeTruthy()
    expect(within(table).getByText('Taxa de vistoria dos Bombeiros')).toBeTruthy()
    expect(within(table).queryByText('Taxa do Alvará')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    const send = screen.getByRole('combobox', { name: 'Envio' })
    expect(within(send).getByRole('option', { name: 'A enviar (2)' })).toBeTruthy()
    expect(within(send).getByRole('option', { name: 'Enviadas (3)' })).toBeTruthy()
    await user.selectOptions(send, 'a_enviar')
    await user.click(screen.getByRole('button', { name: 'Mais ações: Taxa da Vigilância Sanitária' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Marcar enviada' }))
    expect(await screen.findByText('Taxa marcada como enviada')).toBeTruthy()
    expect(await within(send).findByRole('option', { name: 'Enviadas (4)' })).toBeTruthy()
    expect(within(send).getByRole('option', { name: 'A enviar (1)' })).toBeTruthy()
  })

  it('começa com as empresas recolhidas, abre e recolhe ao clicar, e volta recolhida ao trocar de aba', async () => {
    const user = userEvent.setup()
    renderWith(createMockDataSource({ latencyMs: 0, storage: null }))
    const table = await screen.findByRole('table', {}, { timeout: 4000 })
    const group = within(table).getByRole('button', { name: /Restaurante ABC/, expanded: false })
    expect(within(table).queryByText('Taxa de renovação do Alvará')).toBeNull()
    await user.click(group)
    expect(group.getAttribute('aria-expanded')).toBe('true')
    expect(within(table).getByText('Taxa de renovação do Alvará')).toBeTruthy()
    await user.click(group)
    expect(within(table).queryByText('Taxa de renovação do Alvará')).toBeNull()

    await user.click(group)
    await user.click(screen.getByRole('tab', { name: /^Revisão da Prefeitura/ }))
    await user.click(screen.getByRole('tab', { name: 'Lançamentos' }))
    const again = await screen.findByRole('table', {}, { timeout: 4000 })
    expect(within(again).getByRole('button', { name: /Restaurante ABC/, expanded: false })).toBeTruthy()
    expect(within(again).queryByText('Taxa de renovação do Alvará')).toBeNull()
  })

  it('perfil Consulta vê a lista, mas sem os botões de cadastrar, marcar ou editar', async () => {
    const user = userEvent.setup()
    const ds = createMockDataSource({ latencyMs: 0, storage: null })
    await ds.demo!.switchUser('consulta')
    renderWith(ds)
    await openFeeGroups(user)
    expect(screen.queryByRole('button', { name: /Nova taxa/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Buscar na Prefeitura/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Mais ações: Taxa de renovação do Alvará' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: 'Abrir empresa' })).toBeTruthy()
    expect(within(menu).queryByRole('menuitem', { name: /Marcar/ })).toBeNull()
    expect(within(menu).queryByRole('menuitem', { name: /Editar taxa/ })).toBeNull()
  })
})
