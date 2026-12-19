// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { DataSourceProvider } from '@/app/data-context'
import { SessionProvider } from '@/app/session'
import { ToastProvider } from '@/components/ui/Toast'
import { createMockDataSource } from '@/data/mock/mock-data-source'
import type { DataSource } from '@/data/types'
import { useMonitor } from '@/hooks/queries'
import { RegisterConsultationModal } from './RegisterConsultationModal'

function Harness() {
  const { overviews } = useMonitor()
  const overview = overviews?.find((o) => o.licenses.some((l) => l.license.applicability !== 'nao_aplicavel'))
  if (!overview) return <p>carregando</p>
  return <RegisterConsultationModal open onClose={() => {}} company={overview.company} licenses={overview.licenses} initialLicenseId={null} />
}

function renderWith(ds: DataSource) {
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

describe('Registrar consulta › data e hora', () => {
  it('por padrão usa o momento do salvamento; "Informar outra" mostra os campos', async () => {
    const user = userEvent.setup()
    renderWith(createMockDataSource({ latencyMs: 0, storage: null }))

    expect(await screen.findByText('No momento em que salvar', {}, { timeout: 3000 })).toBeTruthy()
    expect(screen.queryByLabelText(/^Data/)).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Informar outra' }))
    expect(screen.getByLabelText(/^Data/)).toBeTruthy()
    expect(screen.getByLabelText(/^Hora/)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Usar o momento do salvamento' }))
    expect(screen.getByText('No momento em que salvar')).toBeTruthy()
  })

  it('ao salvar, grava a data e hora daquele instante', async () => {
    const user = userEvent.setup()
    const ds = createMockDataSource({ latencyMs: 0, storage: null })
    const before = await ds.consultations.list()
    renderWith(ds)

    await screen.findByText('No momento em que salvar', {}, { timeout: 3000 })
    await user.click(screen.getByRole('radio', { name: 'Erro na consulta' }))
    await user.type(screen.getByLabelText(/^Erro ocorrido/), 'Site do órgão fora do ar')

    const start = Date.now()
    await user.click(screen.getByRole('button', { name: 'Salvar no histórico' }))

    await waitFor(async () => expect((await ds.consultations.list()).length).toBe(before.length + 1), { timeout: 3000 })
    const known = new Set(before.map((c) => c.id))
    const saved = (await ds.consultations.list()).find((c) => !known.has(c.id))!
    const savedAt = new Date(saved.consultedAt).getTime()
    expect(savedAt).toBeGreaterThanOrEqual(start - 1000)
    expect(savedAt).toBeLessThanOrEqual(Date.now() + 1000)
  })
})
