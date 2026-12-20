// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { DataSourceProvider } from '@/app/data-context'
import { SessionProvider } from '@/app/session'
import { ToastProvider } from '@/components/ui/Toast'
import { createMockDataSource } from '@/data/mock/mock-data-source'
import { ROBOT_DOWNLOAD_URL } from '@/domain/portal-fees'
import { useCatalog } from '@/hooks/queries'
import { PortalSection } from './PortalSection'

function Harness() {
  const { data } = useCatalog()
  return data ? <PortalSection catalog={data} readOnly={false} /> : <p>carregando</p>
}

function renderSection() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DataSourceProvider dataSource={createMockDataSource({ latencyMs: 0, storage: null })}>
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

    await user.click(screen.getByRole('button', { name: /Ativar (o robô|outro computador)/ }))
    const inline = await screen.findByRole('link', { name: 'baixe o instalador' })
    expect(inline.getAttribute('href')).toBe(ROBOT_DOWNLOAD_URL)
    expect(screen.getAllByText('Ativar este computador', { selector: 'strong' })).toHaveLength(2)
    expect(screen.queryByText('ativar-robo')).toBeNull()
  })
})
