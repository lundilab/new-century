import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MonthlyPointagesView } from '../MonthlyPointages.jsx'

const ROWS = Array.from({ length: 80 }, (_, index) => ({
  ecole: 'NCIL',
  departement: 'Teachers',
  code: `NCIL-${String(index).padStart(3, '0')}`,
  nom: `Staff ${index}`,
  days: { '01': '07:30' },
  pointages: { '01': ['07:30', '15:45'] },
}))

let fetchMock
beforeEach(() => {
  fetchMock = vi.fn(async (url) => {
    if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
    if (url === '/api/ecoles/') return new Response(JSON.stringify({ ecoles: [{ code: 'NCIL', name: 'NCIL' }] }))
    if (url.startsWith('/api/mois/')) return new Response(JSON.stringify({ mois: ['2026-11'] }))
    if (url.startsWith('/api/departements/')) {
      return new Response(JSON.stringify({
        departements: [{ id: 1, nom: 'Teachers', ecole: 'NCIL', personnelType: 'collaborator' }],
      }))
    }
    if (url.startsWith('/api/pointages/')) {
      const params = new URL(url, 'http://localhost').searchParams
      const rows = params.get('search') ? ROWS.filter((row) => row.code.includes(params.get('search'))) : ROWS
      return new Response(JSON.stringify({ total: rows.length, rows, limit: 500, offset: 0 }))
    }
    return new Response('{}', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(cleanup)

describe('Tableau mensuel des pointages NCSS', () => {
  it('charge les 80 lignes filtrees depuis le backend et recherche par code', async () => {
    render(<MonthlyPointagesView language="fr" school="NCIL" />)
    expect(await screen.findByText('NCIL-000')).toBeTruthy()
    expect(screen.getByText('Relevé mensuel · 80 personnes')).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: '30' })).toBeTruthy()
    expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/api/pointages/?'))).toBe(true)

    fireEvent.change(screen.getByLabelText('Rechercher un collaborateur'), { target: { value: '079' } })
    await waitFor(() => expect(screen.getByText('Relevé mensuel · 1 personne')).toBeTruthy())
    expect(screen.getByText('NCIL-079')).toBeTruthy()
  })

  it('sans import CSV ni colonnes Retards / Absences', async () => {
    render(<MonthlyPointagesView language="fr" school="NCIL" />)
    await screen.findByText('NCIL-000')
    expect(screen.queryByText(/Importer CSV/)).toBeNull()
    expect(document.querySelector('input[type="file"]')).toBeNull()
    expect(screen.queryByRole('columnheader', { name: 'Retards' })).toBeNull()
    expect(screen.queryByRole('columnheader', { name: 'Absences' })).toBeNull()
  })

  it('vue compacte (arrivée) ou détaillée (tous les pointages du jour)', async () => {
    render(<MonthlyPointagesView language="fr" school="NCIL" />)
    await screen.findByText('NCIL-000')
    expect(screen.getByRole('button', { name: 'Compacte' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryAllByText('15:45')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Détaillée' }))
    expect(screen.getAllByText('15:45')).toHaveLength(80)
    expect(screen.getByRole('button', { name: 'Détaillée' }).getAttribute('aria-pressed')).toBe('true')
  })
})
