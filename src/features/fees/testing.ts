import { screen, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'

/** Botão que abre/recolhe uma empresa na lista de taxas (o nome traz "N taxa(s) · R$ …"). */
const GROUP = /\d+ taxas? ·/

/** A lista de taxas começa com as empresas recolhidas: abre todas (só nos testes). */
export async function openFeeGroups(user: UserEvent) {
  const table = await screen.findByRole('table', {}, { timeout: 4000 })
  for (const group of within(table).queryAllByRole('button', { name: GROUP, expanded: false })) await user.click(group)
  return table
}
