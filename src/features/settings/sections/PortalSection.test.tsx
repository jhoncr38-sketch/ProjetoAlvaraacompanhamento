// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { DataSourceProvider } from '@/app/data-context'
import { SessionProvider } from '@/app/session'
import { ToastProvider } from '@/components/ui/Toast'
import { createMockDataSource } from '@/data/mock/mock-data-source'
import type { DataSource } from '@/data/types'
import { ROBOT_DOWNLOAD_URL } from '@/domain/portal-fees'
import { useCatalog } from '@/hooks/queries'
import { PortalSection } from './PortalSection'

function Harness() {
  const { data } = useCatalog()
  return data ? <PortalSection catalog={data} readOnly={false} /> : <p>carregando</p>
}

function renderSection(ds: DataSource = createMockDataSource({ latencyMs: 0, storage: null })) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DataSourceProvider dataSource={ds}>
        <ToastProvider>
          <SessionProvider>
            <Harness />
          </SessionProvider>
        </ToastProvider>
      </DataSourceProvider>
    </QueryClientProvider>,
  )
}

afterEach(cleanup)

describe('Configurações › Prefeitura (taxas) › robô', () => {
  it('oferece o instalador do robô e explica a ativação pelo instalador', async () => {
    const user = userEvent.setup()
    renderSection()
    const download = await screen.findByRole('link', { name: 'Baixar o robô (Windows)' })
    expect(download.getAttribute('href')).toBe(ROBOT_DOWNLOAD_URL)
    expect(ROBOT_DOWNLOAD_URL).toMatch(/\/releases\/latest\/download\/Instalar-Robo-Prefeitura\.exe$/)

    await user.click(screen.getByRole('button', { name: /Ativar o robô|Adicionar computador/ }))
    const inline = await screen.findByRole('link', { name: 'baixe o instalador' })
    expect(inline.getAttribute('href')).toBe(ROBOT_DOWNLOAD_URL)
    expect(screen.getAllByText('Ativar este computador', { selector: 'strong' })).toHaveLength(2)
    expect(screen.queryByText('ativar-robo')).toBeNull()
    expect(screen.getByText(/Os outros computadores continuam ativos/)).toBeTruthy()
  })

  it('mostra cada computador com a situação da chave; desativar avisa que as senhas continuam', async () => {
    const user = userEvent.setup()
    renderSection()
    const list = await screen.findByRole('list')
    const row = within(list).getByText('Robô do escritório (demonstração)').closest('li')!
    expect(within(row).getByText('Pronto')).toBeTruthy()
    expect(within(row).queryByRole('button', { name: 'Recomeçar a chave aqui' })).toBeNull() // só sem nenhum computador com a chave
    expect(screen.getByRole('button', { name: 'Adicionar computador' })).toBeTruthy()
    expect(screen.queryByText(/senhas guardadas precisarão ser configuradas de novo/)).toBeNull()
    await user.click(within(row).getByRole('button', { name: 'Desativar' }))
    await user.click(within(row).getByRole('button', { name: 'Desativar' }))
    expect(await screen.findByText('As senhas continuam valendo nos outros computadores.')).toBeTruthy()
  })
})
