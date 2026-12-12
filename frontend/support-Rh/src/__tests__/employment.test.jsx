import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../utils/punchFile', async (importOriginal) => ({
  ...(await importOriginal()),
  readPunchFile: vi.fn(async () => [['Tabi Collins Ashu', 'TEACHER', 'REL', 'Perm']]),
}))

const { EmploymentBadge, EmploymentPanel } = await import('../EmploymentPanel.jsx')
const { employmentHint, employmentLabel, overtimeLabel, workDaysLabel } = await import('../utils/employment')

const STAFF = [
  { id: 1, code: 'NC3-226', name: 'TABI COLLINS ASHU', subject: 'REL', personnelType: 'collaborator', employment: 'permanent', workDays: ['lundi', 'mercredi'], lessonsByDay: { lundi: 3, mercredi: 2, vendredi: 1 }, history: [{ id: 10, employment: 'permanent', workDays: ['lundi', 'mercredi'], effectiveFrom: '2026-10-01', source: 'manual', comment: '', changedBy: 'drh', changedAt: '' }] },
  { id: 2, code: 'NC3-219', name: 'AJANG NGIDE MICHAEL', subject: '', personnelType: 'collaborator', employment: 'vacataire', workDays: [], lessonsByDay: { mardi: 2, jeudi: 4 }, history: [] },
  { id: 3, code: 'NC3-001', name: 'BIYAGA BABOULE', subject: '', personnelType: 'collaborator', employment: 'permanent', workDays: [], lessonsByDay: {}, history: [{ id: 12, employment: 'permanent', workDays: [], effectiveFrom: '2000-01-01', source: 'import', comment: '', changedBy: 'drh', changedAt: '' }] },
]
const LIST = { school: { code: 'NCIL', name: 'NCIL' }, personnelType: 'collaborator', counts: { permanent: 2, vacataire: 1, daysMissing: 1 }, staff: STAFF }
const DRIVER_LIST = {
  school: { code: 'NCIL', name: 'NCIL' }, personnelType: 'driver', counts: {},
  staff: [{ id: 4, code: 'CH-01', name: 'CHAUFFEUR NCIL', personnelType: 'driver', lessonsByDay: {} }],
}
const ADMIN_LIST = {
  school: { code: 'NCIL', name: 'NCIL' }, personnelType: 'administration', counts: {},
  staff: [{ id: 5, code: 'AD-01', name: 'AGENT ADMINISTRATIF', personnelType: 'administration', lessonsByDay: {} }],
}
const IMPORT_RESULT = {
  entries: 2, applied: [{ name: 'Tabi Collins Ashu', staffCode: 'NC3-226', employment: 'permanent' }], unchanged: [], keptManual: [],
  unmatched: [{ line: 2, name: 'Kenfack Tamegue Sandio', employment: 'permanent', candidates: [] }], ambiguous: [],
}

let fetchMock
beforeEach(() => {
  fetchMock = vi.fn(async (url, init) => {
    if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
    if (url.startsWith('/api/rh/staff/employment/?')) {
      const personnelType = new URL(url, 'http://localhost').searchParams.get('personnelType')
      if (personnelType === 'administration') return new Response(JSON.stringify(ADMIN_LIST))
      return new Response(JSON.stringify(personnelType === 'driver' ? DRIVER_LIST : LIST))
    }
    if (url === '/api/rh/staff/employment/import/') return new Response(JSON.stringify(IMPORT_RESULT))
    if (/\/api\/rh\/staff\/\d+\/employment\/$/.test(url) && init?.method === 'POST') return new Response(JSON.stringify({ staff: { ...STAFF[1], employment: 'permanent' } }))
    return new Response(JSON.stringify({ error: 'Statut invalide' }), { status: 400 })
  })
  vi.stubGlobal('fetch', fetchMock)
})
// La catégorie choisie est mémorisée (localStorage) : chaque test repart de « Collaborateur ».
afterEach(() => { cleanup(); window.localStorage.clear() })

async function openPanel(props = {}) {
  const onChanged = vi.fn()
  render(<EmploymentPanel fr school="NCIL" canManage onChanged={onChanged} {...props} />)
  // Le panneau est ouvert par défaut : la liste se charge sans clic.
  await screen.findByText('TABI COLLINS ASHU')
  return onChanged
}

describe('libellés du statut', () => {
  it('libellés et aides en français et en anglais', () => {
    // 2026-12-01 : une personne SANS statut (administration hors NCIL/NCIL2,
    // NCBS/NC2BS) n'est jamais étiquetée « Vacataire ».
    expect(['permanent', 'vacataire', ''].map((value) => employmentLabel(value))).toEqual(['Permanent', 'Vacataire', ''])
    expect(employmentLabel('vacataire', false)).toBe('Part-time')
    expect(employmentHint('vacataire')).toContain('chacun de ses cours')
    expect(employmentHint('')).toContain('chacun de ses cours')
    expect(employmentHint('permanent', true, ['lundi', 'jeudi'])).toContain('Vient Lun, Jeu')
    expect(employmentHint('permanent')).toContain('Jours de présence à cocher')
  })

  it('jours contractuels et heures supplémentaires lisibles', () => {
    expect(workDaysLabel(['jeudi', 'lundi', 'mercredi'])).toBe('Lun, Mer, Jeu')
    expect(workDaysLabel(['samedi'], false)).toBe('Sat')
    expect(workDaysLabel(undefined)).toBe('')
    expect([overtimeLabel(0), overtimeLabel(45), overtimeLabel(125)]).toEqual(['—', '45 min', '2 h 05'])
  })

  it('badge coloré selon le statut', () => {
    render(<EmploymentBadge value="vacataire" fr workDays={['lundi']} />)
    const badge = screen.getByText('Vacataire')
    expect(badge.className).toContain('emp-badge-vacataire')
    expect(badge.title).toContain('chacun de ses cours')
    // Un vacataire n'a pas de jours contractuels.
    expect(badge.textContent).toBe('Vacataire')
  })

  it('badge d’un permanent avec ses jours', () => {
    render(<EmploymentBadge value="permanent" fr workDays={['jeudi', 'lundi']} />)
    expect(screen.getByText(/Permanent/).textContent).toBe('Permanent · Lun, Jeu')
  })
})

describe('panneau de gestion du personnel', () => {
  it('ouvert par défaut ; replié, il masque la liste et ne recharge plus', async () => {
    render(<EmploymentPanel fr school="NCIL" canManage />)
    await screen.findByText('TABI COLLINS ASHU')
    const toggle = screen.getByRole('button', { name: /Choisir le type de personnel/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const calls = fetchMock.mock.calls.length
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('TABI COLLINS ASHU')).toBeNull()
    expect(fetchMock.mock.calls.length).toBe(calls)
  })

  it('liste les collaborateurs avec compteurs, filtres et semaine', async () => {
    await openPanel()
    expect(fetchMock).toHaveBeenCalledWith('/api/rh/staff/employment/?school=NCIL&personnelType=collaborator')
    fireEvent.click(screen.getByRole('button', { name: 'Vacataires · 1' }))
    expect(screen.queryByText('TABI COLLINS ASHU')).toBeNull()
    expect(screen.getByText('AJANG NGIDE MICHAEL')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Jours à définir · 1' }))
    expect(screen.getByText('BIYAGA BABOULE')).toBeTruthy()
    expect(screen.getByText(/jours à définir/, { selector: 'small' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Tous · 3' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Rechercher un collaborateur' }), { target: { value: 'nc3-226' } })
    const row = screen.getByText('TABI COLLINS ASHU').closest('tr')
    expect(row.querySelector('.emp-badge').textContent).toBe('Permanent · Lun, Mer')
    // Semaine : lundi (présence + cours), vendredi (cours seulement), samedi (rien).
    const week = within(row).getAllByTitle(/^(Lun|Mar|Mer|Jeu|Ven|Sam) :/)
    expect(week.map((day) => day.className.includes('emp-week-on'))).toEqual([true, false, true, false, false, false])
    expect(week[4].title).toBe('Ven : présence non exigée, 1 cours')
  })

  it('importe le fichier des grades et signale les noms introuvables', async () => {
    const onChanged = await openPanel()
    const input = document.querySelector('.emp-import input[type="file"]')
    fireEvent.change(input, { target: { files: [new File(['x'], 'perm_vaccat.xlsx')] } })
    await screen.findByText(/1 statut\(s\) appliqué\(s\)/)
    expect(screen.getByText(/Kenfack Tamegue Sandio/)).toBeTruthy()
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/rh/staff/employment/import/')
    expect(JSON.parse(call[1].body)).toEqual({ school: 'NCIL', personnelType: 'collaborator', filename: 'perm_vaccat.xlsx', rows: [['Tabi Collins Ashu', 'TEACHER', 'REL', 'Perm']] })
    expect(call[1].headers['X-CSRFToken']).toBe('tok')
    expect(onChanged).toHaveBeenCalled()
  })

  it('liste les chauffeurs sans exposer les statuts ni les actions permanent/vacataire', async () => {
    await openPanel()
    const driverCard = screen.getByRole('radio', { name: /Personnel chauffeur/ })
    fireEvent.click(driverCard)
    expect(await screen.findByText('CHAUFFEUR NCIL')).toBeTruthy()
    expect(driverCard.getAttribute('aria-checked')).toBe('true')
    expect(fetchMock).toHaveBeenCalledWith('/api/rh/staff/employment/?school=NCIL&personnelType=driver')
    expect(screen.queryByRole('group', { name: 'Filtrer par statut' })).toBeNull()
    expect(screen.queryByText('Permanent')).toBeNull()
    expect(screen.queryByText('Vacataire')).toBeNull()
    expect(document.querySelector('.emp-import')).toBeNull()
    expect(screen.getByRole('columnheader', { name: 'Personnel chauffeur' })).toBeTruthy()
  })

  it('administration : présente chaque jour, sans statut permanent/vacataire', async () => {
    await openPanel()
    fireEvent.click(screen.getByRole('radio', { name: /Administration/ }))
    expect(await screen.findByText('AGENT ADMINISTRATIF')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Filtrer par statut' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Modifier le statut/ })).toBeNull()
    expect(document.querySelector('.emp-import')).toBeNull()
  })

  async function openDialog(name) {
    const onChanged = await openPanel()
    fireEvent.click(screen.getByRole('button', { name: `Modifier le statut de ${name}` }))
    return { onChanged, dialog: screen.getByRole('dialog', { name: `Statut de ${name}` }) }
  }

  it('fenêtre : passer un vacataire en permanent avec ses jours', async () => {
    const { onChanged, dialog } = await openDialog('AJANG NGIDE MICHAEL')
    expect(within(dialog).getByText(/cours à l’emploi du temps : Mar, Jeu/)).toBeTruthy()
    expect(within(dialog).getByRole('radio', { name: /Vacataire/ }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(dialog).getByRole('radio', { name: /Permanent/ }))
    // Sans jour coché : enregistrement impossible, invitation à cocher.
    expect(within(dialog).getByText('Cochez les jours où il doit venir.')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Enregistrer' }).disabled).toBe(true)
    // Les tuiles montrent les cours de l'emploi du temps.
    expect(within(dialog).getByLabelText('jeudi').closest('label').textContent).toContain('4 cours')
    fireEvent.click(within(dialog).getByLabelText('lundi'))
    fireEvent.click(within(dialog).getByLabelText('mardi'))
    // Résumé en clair : seuls le lundi et le mardi sont obligatoires.
    expect(within(dialog).getByText(/Doit venir le lundi et mardi/)).toBeTruthy()
    expect(within(dialog).getByText(/Les autres jours, sa présence n’est pas exigée/)).toBeTruthy()
    expect(within(dialog).queryByText(/jugé comme un vacataire/)).toBeNull()
    expect(within(dialog).getByText(/heures supplémentaires/)).toBeTruthy()
    // Par défaut : correction (pas de date) ; ici, vrai changement de contrat daté.
    expect(within(dialog).queryByLabelText('À partir du')).toBeNull()
    fireEvent.click(within(dialog).getByRole('radio', { name: /Changement à partir d’une date/ }))
    fireEvent.change(within(dialog).getByLabelText('À partir du'), { target: { value: '2026-10-15' } })
    fireEvent.change(within(dialog).getByLabelText('Motif (facultatif)'), { target: { value: 'CDI' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/rh/staff/2/employment/')
    expect(JSON.parse(call[1].body)).toEqual({ employment: 'permanent', workDays: ['lundi', 'mardi'], effectiveFrom: '2026-10-15', comment: 'CDI', mode: 'date' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('fenêtre : corriger les jours (par défaut) les applique à tous les mois', async () => {
    const { onChanged, dialog } = await openDialog('TABI COLLINS ASHU')
    const correction = within(dialog).getByRole('radio', { name: /Corriger \(tous les mois\)/ })
    expect(correction.checked).toBe(true)
    expect(within(dialog).getByText(/les nouveaux remplacent l’historique et les mois passés sont recalculés/)).toBeTruthy()
    fireEvent.click(within(dialog).getByLabelText('lundi'))
    fireEvent.click(within(dialog).getByLabelText('mardi'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    const body = JSON.parse(fetchMock.mock.calls.find(([url, init]) => url === '/api/rh/staff/1/employment/' && init?.method === 'POST')[1].body)
    expect((({ mode, workDays }) => ({ mode, workDays }))(body)).toEqual({ mode: 'correction', workDays: ['mardi', 'mercredi'] })
  })

  it('fenêtre : « Ses jours de cours » coche les jours de l’emploi du temps, « Effacer » les retire', async () => {
    const { dialog } = await openDialog('TABI COLLINS ASHU')
    expect(within(dialog).getByLabelText('lundi').checked).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ses jours de cours' }))
    expect(['lundi', 'mercredi', 'vendredi'].every((day) => within(dialog).getByLabelText(day).checked)).toBe(true)
    expect(within(dialog).getByLabelText('mardi').checked).toBe(false)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Effacer' }))
    expect(within(dialog).getByLabelText('lundi').checked).toBe(false)
  })

  it('fenêtre : repasser en vacataire masque les jours et les retire de l’envoi', async () => {
    const { onChanged, dialog } = await openDialog('TABI COLLINS ASHU')
    fireEvent.click(within(dialog).getByRole('radio', { name: /Vacataire/ }))
    expect(within(dialog).queryByRole('group', { name: /Jours de présence/ })).toBeNull()
    expect(within(dialog).getByText(/présent ou absent à chaque cours/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/rh/staff/1/employment/')
    expect(JSON.parse(call[1].body)).toMatchObject({ employment: 'vacataire', workDays: [] })
  })

  it('fenêtre : Annuler, Échap ou clic à côté ferment sans rien envoyer', async () => {
    let { dialog } = await openDialog('BIYAGA BABOULE')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Modifier le statut de BIYAGA BABOULE' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Modifier le statut de BIYAGA BABOULE' }))
    dialog = screen.getByRole('dialog')
    fireEvent.mouseDown(dialog.parentElement)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/api/rh/staff/3/'))).toBe(false)
  })

  it('lecture seule sans le droit de gérer le personnel', async () => {
    await openPanel({ canManage: false })
    expect(screen.queryByRole('button', { name: /Modifier le statut/ })).toBeNull()
    expect(document.querySelector('.emp-import')).toBeNull()
  })

  it('affiche l’erreur du serveur', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'Accès refusé à cette école.' }), { status: 403 }))
    render(<EmploymentPanel fr school="NCIL" canManage />)
    expect((await screen.findByRole('alert')).textContent).toBe('Accès refusé à cette école.')
  })
})
