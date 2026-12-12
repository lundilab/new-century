import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../utils/punchFile', async (importOriginal) => ({
  ...(await importOriginal()),
  // Lecture du classeur simulee : le parsing xlsx est teste ailleurs.
  readPunchFile: vi.fn(async () => [
    ['Staff Code', 'Name', '10-01', '10-02'],
    ['NC3-000', 'NGANTCHA ALAIN', '07:01', ''],
  ]),
}))

const { OverviewPipeline } = await import('../Overview.jsx')
const { countIrregularPeople } = await import('../utils/irregularities')

const SCHOOLS = [
  { code: 'NCIL', name: 'NCIL — Secondaire anglophone' },
  { code: 'NCILII', name: 'NCILII — Secondaire francophone' },
]
const EXISTING = { id: 7, department: 'NCIL', month: '2026-10', version: 1, evaluatedUntil: '2026-10-10', filename: 'ncil-111026.xls', absent: 3, late: 2, irregular: 5, irregularStaff: ['NC3-000', 'NC3-001'], rate: 91 }
const SUMMARY = {
  department: 'NCIL', personnelType: 'collaborator', month: '2026-10', version: 2, staffCount: 1, present: 1, rate: 50, timetableMatched: true,
  evaluatedUntil: '2026-10-10', upcomingDays: 21, timetableUnmatched: ['BIYAGA BABOULE ALAIN MICHEL'],
  irregularities: [{ staffCode: 'NC3-000', staffName: 'NGANTCHA ALAIN', date: '2026-10-05', status: 'ABSENT', reason: 'Absent — cours attendu (07:30-08:15, lundi).', firstScan: null }],
}

let fetchMock
beforeEach(() => {
  try { window.localStorage.clear() } catch { /* ignore */ }
  fetchMock = vi.fn(async (url, init) => {
    if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
    if (url === '/api/rh/pointages/synchroniser/' && init?.method === 'POST') {
      return new Response(JSON.stringify({
        month: '2026-11',
        rowsImported: 2,
        imports: [{ import: { id: 12, department: 'NCIL', month: '2026-11', personnelType: 'collaborator' } }],
      }), { status: 201 })
    }
    if (url === '/api/rh/weekly-imports/' && init?.method === 'POST') {
      return new Response(JSON.stringify({ import: { ...EXISTING, id: 8, version: 2 }, summary: SUMMARY }), { status: 201 })
    }
    if (/\/api\/rh\/weekly-imports\/\d+\/report\/$/.test(url)) {
      return new Response(JSON.stringify({ import: EXISTING, summary: SUMMARY }))
    }
    return new Response('{}', { status: 404 })
  })

  vi.stubGlobal('fetch', fetchMock)
})
afterEach(cleanup)

function open(props = {}) {
  const handlers = { onImported: vi.fn(), onOpenIrregularities: vi.fn() }
  // Mois global tenu par l'application (sélecteur de l'en-tête) :
  // handlers.setMonth simule un choix dans l'en-tête.
  function Harness() {
    const [month, setMonth] = useState('')
    handlers.setMonth = (value) => act(() => setMonth(value))
    // Mois en cours fixé : les tests ne dépendent pas de la date du jour.
    return <OverviewPipeline language="fr" canImport schools={SCHOOLS} imports={[EXISTING]} currentMonth="2026-10" {...handlers} analysisMonth={month} onAnalysisMonthChange={setMonth} {...props} />
  }
  render(<Harness />)
  return handlers
}

async function dropFile() {
  if (!document.querySelector('input[type="file"]')) {
    fireEvent.click(screen.getByRole('button', { name: 'Importer un fichier' }))
  }
  const input = document.querySelector('input[type="file"]')
  fireEvent.change(input, { target: { files: [new File(['x'], 'ncil-171026.xls')] } })
  await screen.findByText('ncil-171026.xls')
}

describe('Vue d’ensemble : école → fichier → résultat', () => {
  it('propose Aide seulement pour NCBS et NCIIBS', () => {
    const schools = [
      { code: 'NCBS', name: 'NCBS' },
      { code: 'NCIIBS', name: 'NCIIBS' },
      { code: 'NCIL', name: 'NCIL' },
    ]
    open({ schools })
    fireEvent.click(screen.getByRole('radio', { name: /^NCBS/ }))
    expect(screen.getByRole('radio', { name: 'Aide' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /^NCIIBS/ }))
    expect(screen.getByRole('radio', { name: 'Aide' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /^NCIL/ }))
    expect(screen.queryByRole('radio', { name: 'Aide' })).toBeNull()
  })

  it('impose de choisir l’école avant le fichier', () => {
    open()
    expect(screen.getByText('Choisissez d’abord une école.')).toBeTruthy()
    expect(document.querySelector('input[type="file"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Importer un fichier' }).disabled).toBe(true)
  })

  const syncBodies = () => fetchMock.mock.calls.filter(([url]) => url === '/api/rh/pointages/synchroniser/').map(([, init]) => JSON.parse(init.body))

  it('tout synchroniser : écoles et catégories configurées, mois analysé', async () => {
    const handlers = open()
    fireEvent.click(screen.getByRole('button', { name: 'Tout synchroniser · 4 écoles, catégories configurées · 2026-10' }))
    await waitFor(() => expect(handlers.onImported).toHaveBeenCalledWith({
      id: 12, department: 'NCIL', month: '2026-11', personnelType: 'collaborator',
    }))
    expect(syncBodies()).toEqual([{ mois: '2026-10' }])
    expect(fetchMock.mock.calls.find(([url]) => url === '/api/rh/pointages/synchroniser/')[1].method).toBe('POST')
  })

  it('synchroniser une école : la catégorie cliquée seulement', async () => {
    const handlers = open({ currentMonth: '2026-11' })
    // Seulement deux synchronisations ; celle d'une école attend le choix de l'école.
    expect(screen.queryByRole('button', { name: /toutes les écoles/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Synchroniser — · Collaborateur · 2026-11' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    fireEvent.click(screen.getByRole('radio', { name: /^Administration/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Synchroniser NCIL · Administration · 2026-11' }))
    await waitFor(() => expect(handlers.onImported).toHaveBeenCalledTimes(1))
    // Un mois terminé choisi dans l'en-tête (mois global) se resynchronise aussi.
    handlers.setMonth('2026-10')
    fireEvent.click(screen.getByRole('button', { name: 'Synchroniser NCIL · Administration · 2026-10' }))
    await waitFor(() => expect(handlers.onImported).toHaveBeenCalledTimes(2))
    expect(syncBodies()).toEqual([
      { ecole: 'NCIL', personnelType: 'administration', mois: '2026-11' },
      { ecole: 'NCIL', personnelType: 'administration', mois: '2026-10' },
    ])
  })

  it('un fichier choisi pour l’import manuel ne change pas le mois synchronisé', async () => {
    open({ currentMonth: '2026-11' })
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    await dropFile()
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Tout synchroniser · 4 écoles, catégories configurées · 2026-11' }))
    await waitFor(() => expect(syncBodies()).toEqual([{ mois: '2026-11' }]))
  })

  it('affiche le dernier relevé de chaque école et mémorise le choix', () => {
    open()
    const card = screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ })
    expect(within(card).getByText('2026-10 · jusqu’au 10/10/2026')).toBeTruthy()
    expect(within(screen.getByRole('radio', { name: /NCILII/ })).getByText('Aucun relevé · 2026-10')).toBeTruthy()
    fireEvent.click(card)
    expect(card.getAttribute('aria-checked')).toBe('true')
    expect(window.localStorage.getItem('ncil-school')).toBe('NCIL')
    cleanup()
    open()
    expect(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }).getAttribute('aria-checked')).toBe('true')
  })

  it('isole les compteurs par mois et permet d’analyser un relevé historique', async () => {
    const handlers = open({ imports: [
      { ...EXISTING, irregularStaff: ['OCT-01'], pendingIrregularStaff: ['OCT-01'] },
      { ...EXISTING, id: 8, month: '2026-09', irregularStaff: ['SEP-01', 'SEP-02'], pendingIrregularStaff: ['SEP-01', 'SEP-02'] },
      { ...EXISTING, id: 9, month: '2026-10', personnelType: 'administration', irregularStaff: [], pendingIrregularStaff: [] },
      { ...EXISTING, id: 10, month: '2026-09', personnelType: 'administration', irregularStaff: ['ADMIN-01'], pendingIrregularStaff: ['ADMIN-01'] },
    ] })
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    const collaborator = screen.getByRole('radio', { name: /Collaborateur/ })
    expect(within(collaborator).getByText('1')).toBeTruthy()
    handlers.setMonth('2026-09')
    expect(within(collaborator).getByText('2')).toBeTruthy()
    expect(within(screen.getByRole('radio', { name: /Administration/ })).getByText('1')).toBeTruthy()

    fireEvent.click(screen.getAllByRole('button', { name: /Analyser/ })[0])
    await screen.findByText(/Résultat : NCIL · 2026-10/)
    fireEvent.click(screen.getByRole('button', { name: 'Traiter dans Irrégularités' }))
    expect(handlers.onOpenIrregularities).toHaveBeenCalledWith('2026-10', 'collaborator')
  })

  it('annonce la mise à jour versionnée d’un mois déjà importé', async () => {
    open()
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    await dropFile()
    expect(screen.getByRole('status').textContent).toContain('choisir s’il s’agit d’une mise à jour ou d’un nouveau fichier')
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeTruthy()
    expect(screen.queryByLabelText(/Même fichier : remplacer tout le mois/)).toBeNull()
  })

  it('choisit la catégorie dans les tuiles, affiche les compteurs et ne la redemande pas dans la popup', async () => {
    const handlers = open({ imports: [
      EXISTING,
      { ...EXISTING, id: 8, personnelType: 'administration', irregular: 2, irregularStaff: ['AD-1'] },
      { ...EXISTING, id: 9, personnelType: 'driver', irregular: 3, irregularStaff: ['CH-1', 'CH-2', 'CH-3'] },
      { ...EXISTING, id: 10, personnelType: 'cleaning', irregular: 1, irregularStaff: ['NE-1'] },
    ] })
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    expect(screen.getByRole('radio', { name: /Personnel chauffeur/ }).textContent).toContain('3')
    expect(screen.getByRole('radio', { name: /Service d’entretien/ }).textContent).toContain('1')
    fireEvent.click(screen.getByRole('radio', { name: /Administration/ }))
    expect(handlers.onOpenIrregularities).not.toHaveBeenCalled()
    expect(screen.getByRole('radio', { name: /Administration/ }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Importer un fichier' }))
    expect(screen.getByRole('heading', { name: /Importer un relevé · Administration/ })).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Type de relevé' })).toBeNull()
    expect(screen.queryByLabelText('Collaborateur')).toBeNull()
  })

  it('import standard : mode « week » et période mise à jour affichée', async () => {
    fetchMock.mockImplementation(async (url, init) => (url === '/api/auth/csrf/'
      ? new Response(JSON.stringify({ csrfToken: 'tok' }))
      : new Response(JSON.stringify({ import: { ...EXISTING, id: 8, version: 2 }, summary: { ...SUMMARY, merge: { mode: 'week', updatedFrom: '2026-10-12', keptUntil: '2026-10-10', addedStaff: [], changedDays: 3 } } }), { status: init?.method === 'POST' ? 201 : 200 })))
    open()
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    await dropFile()
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))
    expect(screen.getByRole('dialog', { name: /Confirmer le réimport/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Oui, mettre à jour ce relevé' }))
    expect(await screen.findByText(/mise à jour à partir du 12\/10\/2026, données conservées jusqu’au 10\/10\/2026/)).toBeTruthy()
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(post[1].body).mode).toBe('week')
  })

  it('Fondateur : peut demander le remplacement complet du mois', async () => {
    open({ canReplace: true })
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    await dropFile()
    fireEvent.click(screen.getByLabelText(/Même fichier : remplacer tout le mois/))
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Oui, mettre à jour ce relevé' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true))
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(post[1].body).mode).toBe('replace')
  })

  it('envoie l’école choisie et le mois, puis affiche le résultat avec la date limite', async () => {
    const handlers = open()
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    await dropFile()
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Oui, mettre à jour ce relevé' }))
    await screen.findByText(/Résultat : NCIL · 2026-10/)

    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    const body = JSON.parse(post[1].body)
    expect([body.department, body.weekStart, body.filename]).toEqual(['NCIL', '2026-10-01', 'ncil-171026.xls'])
    expect(post[1].headers['X-CSRFToken']).toBe('tok')

    expect(screen.getByText(/évalué jusqu’au 10\/10\/2026 · 21 jours à venir \(non comptés\)/)).toBeTruthy()
    expect(screen.getByText('1 cas transmis au module Irrégularités.')).toBeTruthy()
    expect(screen.getByText(/1 collaborateur\(s\) introuvable\(s\) dans l’emploi du temps/)).toBeTruthy()
    expect(screen.getByText('BIYAGA BABOULE ALAIN MICHEL')).toBeTruthy()
    expect(handlers.onImported).toHaveBeenCalledWith(expect.objectContaining({ id: 8, version: 2 }))

    fireEvent.click(screen.getByRole('button', { name: /Traiter dans Irrégularités/ }))
    expect(handlers.onOpenIrregularities).toHaveBeenCalledOnce()
  })

  it('affiche l’erreur du serveur', async () => {
    fetchMock.mockImplementation(async (url) => (url === '/api/auth/csrf/'
      ? new Response(JSON.stringify({ csrfToken: 'tok' }))
      : new Response(JSON.stringify({ error: 'Département invalide : choisissez une école reconnue.' }), { status: 400 })))
    open()
    fireEvent.click(screen.getByRole('radio', { name: /NCILII/ }))
    await dropFile()
    fireEvent.click(screen.getByRole('button', { name: 'Analyser et importer' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Département invalide'))
  })

  it('affiche un message clair si le serveur renvoie une page HTML (erreur 500)', async () => {
    fetchMock.mockImplementation(async (url) => (url === '/api/auth/csrf/'
      ? new Response(JSON.stringify({ csrfToken: 'tok' }))
      : new Response('<!DOCTYPE html><html><title>OperationalError</title></html>', { status: 500, headers: { 'Content-Type': 'text/html' } })))
    open()
    fireEvent.click(screen.getByRole('radio', { name: /NCILII/ }))
    await dropFile()
    fireEvent.click(screen.getByRole('button', { name: 'Analyser et importer' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Actualisez la page'))
    expect(screen.getByRole('alert').textContent).not.toContain('Unexpected token')
  })

  it('bloque l’ouverture de la popup pour un profil sans droit', () => {
    open({ canImport: false })
    fireEvent.click(screen.getByRole('radio', { name: /NCILII/ }))
    expect(screen.getByRole('alert').textContent).toContain('réservé au Fondateur et à la DRH')
    expect(screen.getByRole('button', { name: 'Importer un fichier' }).disabled).toBe(true)
    expect(document.querySelector('input[type="file"]')).toBeNull()
  })

  it('historique filtré sur l’école choisie', () => {
    open()
    fireEvent.click(screen.getByRole('radio', { name: /NCILII/ }))
    expect(screen.getByText('Aucun relevé importé pour NCILII · Collaborateur.')).toBeTruthy()
  })

  it('signale un fichier d’une autre école (nom exporté par la pointeuse) et propose de basculer', async () => {
    open()
    fireEvent.click(screen.getByRole('radio', { name: /^NCIL\b(?!2)/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Importer un fichier' }))
    const input = document.querySelector('input[type="file"]')
    fireEvent.change(input, { target: { files: [new File(['x'], 'Enregistrement+de+pointage (ncil2).xls')] } })
    await screen.findByText('Enregistrement+de+pointage (ncil2).xls')
    expect(screen.getByText(/semble concerner l’école NCILII/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Importer dans NCILII' }))
    expect(screen.getByRole('radio', { name: /NCILII/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByText(/semble concerner/)).toBeNull()
    // Le fichier choisi est conservé après la bascule.
    expect(screen.getByText('Enregistrement+de+pointage (ncil2).xls')).toBeTruthy()
  })

  it('aucun avertissement quand le fichier correspond à l’école', async () => {
    open()
    fireEvent.click(screen.getByRole('radio', { name: /NCILII/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Importer un fichier' }))
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'Enregistrement+de+pointage (ncil2).xls')] } })
    await screen.findByText('Enregistrement+de+pointage (ncil2).xls')
    expect(screen.queryByText(/semble concerner/)).toBeNull()
  })

  it('permet un import Administration indépendant du relevé Collaborateur du même mois', async () => {
    open()
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    fireEvent.click(screen.getByRole('radio', { name: /Administration/ }))
    await dropFile()
    expect(screen.getByRole('button', { name: 'Analyser et importer' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Analyser et importer' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true))
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(post[1].body)).toMatchObject({ personnelType: 'administration', mode: 'week' })
  })

  it('demande confirmation et démarre un nouveau relevé si le fichier est différent', async () => {
    open()
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    await dropFile()
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Non, nouveau fichier' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true))
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(post[1].body)).toMatchObject({ personnelType: 'collaborator', mode: 'new' })
  })

  it('isole historique et indicateurs sur la catégorie sélectionnée', () => {
    open({ imports: [
      EXISTING,
      { ...EXISTING, id: 9, personnelType: 'administration', filename: 'admin-octobre.xls' },
      { ...EXISTING, id: 10, personnelType: 'driver', filename: 'chauffeurs-octobre.xls' },
      { ...EXISTING, id: 11, personnelType: 'cleaning', filename: 'nettoyage-octobre.xls' },
    ] })
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    const history = screen.getByRole('heading', { name: /Historique des relevés · NCIL · Collaborateur/ }).closest('section')
    expect(within(history).getByText('ncil-111026.xls')).toBeTruthy()
    expect(within(history).queryByText('admin-octobre.xls')).toBeNull()
    expect(within(history).queryByText('chauffeurs-octobre.xls')).toBeNull()
    expect(within(history).queryByText('nettoyage-octobre.xls')).toBeNull()
    expect(screen.getByText(/^Relevés · Collaborateur · /).nextElementSibling.textContent).toBe('1')

    fireEvent.click(screen.getByRole('radio', { name: /Administration/ }))
    const administrationHistory = screen.getByRole('heading', { name: /Historique des relevés · NCIL · Administration/ }).closest('section')
    expect(within(administrationHistory).getByText('admin-octobre.xls')).toBeTruthy()
    expect(within(administrationHistory).queryByText('ncil-111026.xls')).toBeNull()
    expect(screen.getByText(/^Relevés · Administration · /).nextElementSibling.textContent).toBe('1')
  })
})

describe('Tuiles : personnes irrégulières', () => {
  it('compte une personne une seule fois, quels que soient ses séances ou ses mois', () => {
    expect(countIrregularPeople([
      { month: '2026-09', irregularStaff: ['A', 'B'], pendingIrregularStaff: ['A', 'B'] },
      { month: '2026-10', irregularStaff: ['A'], pendingIrregularStaff: [] },
      { month: '2026-10', personnelType: 'driver', irregularStaff: ['A'] },
      { month: '2026-08' },
    ])).toBe(3)
  })

  it('compte les enseignants concernés, et non le nombre de cas ou seulement les cas en attente', () => {
    expect(countIrregularPeople([
      { irregular: 49, irregularStaff: ['AD-1', 'AD-1', 'AD-2'], pendingIrregularStaff: ['AD-2'] },
      { irregular: 4, irregularStaff: ['AD-2', 'AD-3'] },
    ])).toBe(3)
  })

  it('ouvre le module Irrégularités sur le mois et la catégorie affichés', () => {
    const handlers = open({ imports: [
      { ...EXISTING, personnelType: 'administration', irregular: 49, irregularStaff: ['AD-1', 'AD-2'] },
    ] })
    fireEvent.click(screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ }))
    fireEvent.click(screen.getByRole('radio', { name: /Administration/ }))

    const tile = screen.getByRole('button', { name: /Personnes irrégulières · 2026-10/ })
    expect(tile.querySelector('.metric-value').textContent).toBe('2')
    fireEvent.click(tile)

    expect(handlers.onOpenIrregularities).toHaveBeenCalledWith('2026-10', 'administration', 'all')
  })
})

describe('Vue d’ensemble : un mois à la fois', () => {
  it('début de mois : tout repart de zéro, le mois précédent reste analysable', () => {
    const handlers = open({ currentMonth: '2026-11', imports: [{ ...EXISTING, pendingIrregularStaff: ['OCT-01', 'OCT-02'] }] })
    // Les cartes des écoles ne montrent plus le relevé d'octobre.
    const ncil = screen.getByRole('radio', { name: /NCIL — Secondaire anglophone/ })
    expect(within(ncil).getByText('Aucun relevé · 2026-11')).toBeTruthy()
    fireEvent.click(ncil)
    expect(within(screen.getByRole('radio', { name: /Collaborateur/ })).getByText('0')).toBeTruthy()
    expect(screen.getByText(/^Personnes irrégulières · 2026-11/).nextElementSibling.textContent).toBe('0')
    expect(screen.getByText(/^Présence moyenne · 2026-11/).nextElementSibling.textContent).toBe('—')
    expect(screen.getByText(/Aucun relevé Collaborateur pour NCIL en 2026-11/)).toBeTruthy()
    // Octobre terminé : on choisit de l'analyser.
    handlers.setMonth('2026-10')
    expect(within(ncil).getByText('2026-10 · jusqu’au 10/10/2026')).toBeTruthy()
    expect(within(screen.getByRole('radio', { name: /Collaborateur/ })).getByText('2')).toBeTruthy()
    expect(screen.getByText(/^Présence moyenne · 2026-10/).nextElementSibling.textContent).toBe('91 %')
  })

  it('plus de rubrique « Mois à analyser » : le mois se choisit dans l’en-tête', () => {
    open({ currentMonth: '2026-12', imports: [] })
    expect(screen.queryByLabelText('Mois à analyser')).toBeNull()
    expect(screen.getByText(/mois global choisi dans l’en-tête/)).toBeTruthy()
  })
})

describe('currentMonth', () => {
  it('suit l’heure de l’école (Africa/Dakar)', async () => {
    const { currentMonth } = await import('../utils/school')
    expect(currentMonth(new Date('2026-10-31T23:30:00Z'))).toBe('2026-10')
    expect(currentMonth(new Date('2026-11-01T00:30:00Z'))).toBe('2026-11')
  })
})
