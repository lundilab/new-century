import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TimetableView } from '../Timetable.jsx'

const DAYS = [{ day: 'lundi', label: 'Lundi', file: 'lundi.xlsx', courses: 2, exists: true }, { day: 'mardi', label: 'Mardi', file: 'mardi.xlsx', courses: 1, exists: true }]
const BASE_MONDAY = {
  columns: ['1A', '1B'],
  slots: [
    { time: '7:30 - 8:15', kind: 'course', label: '', cells: { '1A': 'MATHS\n(NGANTCHA ALAIN)', '1B': '' } },
    { time: '10:30 - 10:45', kind: 'break', label: 'SHORT BREAK', cells: { '1A': 'SHORT BREAK', '1B': 'SHORT BREAK' } },
    { time: '10:45 - 11:30', kind: 'course', label: '', cells: { '1A': '', '1B': 'FRE\n(BONTSEBE ANNE)' } },
  ],
}
const TUESDAY = { columns: ['1A'], slots: [{ time: '8:00 - 9:00', kind: 'course', label: '', cells: { '1A': 'CHEM (EBOLO)' } }] }

let MONDAY
let fetchMock
beforeEach(() => {
  window.localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  MONDAY = { ...BASE_MONDAY, slots: BASE_MONDAY.slots.map((slot) => ({ ...slot, cells: { ...slot.cells } })) }
  fetchMock = vi.fn(async (url, init) => {
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
    const path = url.split('?')[0]
    if (path === '/api/rh/timetable/') return json({ days: DAYS })
    if (path === '/api/rh/timetable/lundi/') return json(MONDAY)
    if (path === '/api/rh/timetable/mardi/') return json(TUESDAY)
    if (url === '/api/auth/csrf/') return json({ csrfToken: 'tok' })
    if (path.endsWith('/cell/') && init?.method === 'PATCH') {
      const { classCode, value } = JSON.parse(init.body)
      return json({ ...MONDAY, slots: MONDAY.slots.map((s, i) => (i === 0 ? { ...s, cells: { ...s.cells, [classCode]: value } } : s)) })
    }
    if (path.endsWith('/upload/')) return json({ ok: true })
    if (url.startsWith('/api/rh/timetable/replace/')) {
      const dry = init.body.get('dryRun') === '1'
      const scope = init.body.get('scope')
      return json({ ok: true, dryRun: dry, scope, source: 'classes', classes: ['6E', '5E'], teachers: ['mbassi', 'nganosi'], archived: !dry, archive: dry ? null : '20261019-120000-000001',
        days: scope === 'day' ? [{ day: init.body.get('day'), classes: 2, slots: 11, lessons: 18 }] : [{ day: 'lundi', classes: 2, slots: 11, lessons: 18 }],
        overview: DAYS })
    }
    return json({ error: 'inconnu' }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(cleanup)

const open = (props = {}) => render(<TimetableView language="fr" canEdit {...props} />)

describe('Module Emploi du temps', () => {
  it('remplace un jour précis : aperçu, confirmation, notification', async () => {
    const notices = []
    const listener = (event) => notices.push(event.detail)
    window.addEventListener('ncil-notify', listener)
    open({ school: 'NCILII' })
    await screen.findByText('SHORT BREAK')
    fireEvent.click(screen.getByRole('button', { name: /Remplacer l’EDT/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Jour à remplacer'), { target: { value: 'mardi' } })
    const file = new File(['x'], 'EMPLOI DE TEMPS_ncil2-6E.xlsx')
    fireEvent.change(within(dialog).getByLabelText('Fichiers de l’emploi du temps'), { target: { files: [file] } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Vérifier le fichier' }))
    expect(await within(dialog).findByText(/2 classe\(s\) \(6E, 5E\)/)).toBeTruthy()
    const preview = fetchMock.mock.calls.find(([url]) => url.startsWith('/api/rh/timetable/replace/'))
    expect(preview[0]).toBe('/api/rh/timetable/replace/?school=NCILII&personnelType=collaborator')
    expect([preview[1].body.get('scope'), preview[1].body.get('day'), preview[1].body.get('dryRun'), preview[1].body.get('files').name]).toEqual(['day', 'mardi', '1', 'EMPLOI DE TEMPS_ncil2-6E.xlsx'])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remplacer Mardi' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const final = fetchMock.mock.calls.filter(([url]) => url.startsWith('/api/rh/timetable/replace/')).at(-1)
    expect(final[1].body.get('dryRun')).toBeNull()
    expect(screen.getByRole('tab', { name: /Mardi/ }).getAttribute('aria-selected')).toBe('true')
    expect(notices.at(-1)).toMatchObject({ tone: 'success', text: 'Emploi du temps NCILII remplacé (Mardi) : 2 classe(s), 2 enseignant(s). Ancienne version archivée.', undoLabel: 'Annuler' })
    window.removeEventListener('ncil-notify', listener)
  })

  it('remplacement global : changer la portée annule l’aperçu', async () => {
    open({ school: 'NCILII' })
    await screen.findByText('SHORT BREAK')
    fireEvent.click(screen.getByRole('button', { name: /Remplacer l’EDT/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Fichiers de l’emploi du temps'), { target: { files: [new File(['x'], 'a.xlsx')] } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Vérifier le fichier' }))
    await within(dialog).findByRole('button', { name: 'Remplacer Lundi' })
    fireEvent.click(within(dialog).getByRole('radio', { name: /Tout l’emploi du temps/ }))
    expect(within(dialog).getByRole('button', { name: 'Vérifier le fichier' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Vérifier le fichier' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Remplacer les 6 jours' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText(/remplacé \(les 6 jours\)/)).toBeTruthy()
  })

  it('affiche la grille du lundi avec le libellé de pause et la colonne Heure', async () => {
    open()
    expect(await screen.findByText('SHORT BREAK')).toBeTruthy()
    expect(screen.getByRole('rowheader', { name: /7:30 - 8:15/ })).toBeTruthy()
    expect(screen.getByText('MATHS')).toBeTruthy()
    expect(screen.getByRole('tab', { name: /Lundi/ }).getAttribute('aria-selected')).toBe('true')
  })

  it('recherche d’un enseignant : ses cases ciblées en rouge dans la grille', async () => {
    open()
    await screen.findByText('SHORT BREAK')
    const cellOf = (text) => screen.getAllByText(text)[0].closest('td')
    expect(document.querySelector('.tt-cell-target')).toBeNull()
    // Sans casse ni accents : « ngantcha » cible « (NGANTCHA ALAIN) ».
    fireEvent.change(screen.getByLabelText('Rechercher une matière ou un enseignant'), { target: { value: 'ngântcha' } })
    expect(cellOf('MATHS').className).toContain('tt-cell-target')
    expect(cellOf('FRE').className).not.toContain('tt-cell-target')
    expect(screen.getByText('1 case(s) ciblée(s) en rouge')).toBeTruthy()
    // La recherche « Charge d’un enseignant » cible aussi ses cases.
    fireEvent.change(screen.getByLabelText('Rechercher une matière ou un enseignant'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Charge d’un enseignant'), { target: { value: 'Bontsebe' } })
    expect(cellOf('FRE').className).toContain('tt-cell-target')
    expect(cellOf('MATHS').className).not.toContain('tt-cell-target')
    fireEvent.change(screen.getByLabelText('Charge d’un enseignant'), { target: { value: 'Inconnu' } })
    expect(screen.getByText('Aucune case ciblée ce jour')).toBeTruthy()
    expect(document.querySelector('.tt-cell-target')).toBeNull()
  })

  it('vue par classe : le cours de l’enseignant recherché est ciblé en rouge', async () => {
    open()
    await screen.findByText('SHORT BREAK')
    fireEvent.click(screen.getByRole('button', { name: /Par classe/ }))
    fireEvent.change(screen.getByLabelText('Rechercher une matière ou un enseignant'), { target: { value: 'ngantcha' } })
    const timeline = document.querySelector('.tt-timeline')
    expect(within(timeline).getByText('MATHS').closest('li').className).toContain('tt-timeline-target')
  })

  it('change de jour', async () => {
    open()
    await screen.findByText('SHORT BREAK')
    fireEvent.click(screen.getByRole('tab', { name: /Mardi/ }))
    expect(await screen.findByText('CHEM (EBOLO)')).toBeTruthy()
  })

  it('charge les données de la catégorie sélectionnée', async () => {
    open({ school: 'NCILII' })
    await screen.findByText('SHORT BREAK')
    fireEvent.change(screen.getByLabelText('Type de personnel'), { target: { value: 'driver' } })
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.includes('personnelType=driver'))).toBe(true))
  })

  it('vue par classe : liste chronologique d’une classe', async () => {
    open()
    await screen.findByText('SHORT BREAK')
    fireEvent.click(screen.getByRole('button', { name: /Par classe/ }))
    fireEvent.click(screen.getByRole('tab', { name: '1B' }))
    const list = screen.getByRole('list')
    expect(within(list).getByText('FRE')).toBeTruthy()
    expect(within(list).getByText('SHORT BREAK')).toBeTruthy()
    expect(screen.getByText('Classe 1B · 1 cours')).toBeTruthy()
  })

  it('vue par classe par défaut sur téléphone', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    open()
    expect(await screen.findByRole('tab', { name: '1A' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Par classe/ }).getAttribute('aria-pressed')).toBe('true')
  })

  it('édite une case et l’enregistre dans le fichier', async () => {
    open()
    await screen.findByText('SHORT BREAK')
    fireEvent.click(screen.getByTitle('1B · 7:30 - 8:15'))
    expect(screen.getByText('Le libellé remplace le contenu de toutes les classes sur ce créneau et s’affiche en bandeau.')).toBeTruthy()
    expect(screen.getByText('Efface uniquement cette classe sur ce créneau ; les autres classes et les autres créneaux restent inchangés.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Matière / activité'), { target: { value: 'SVT' } })
    fireEvent.change(screen.getByLabelText('Enseignant (facultatif)'), { target: { value: 'JANE ROE' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))
    await screen.findByText('Case enregistrée (Lundi 7:30 - 8:15 · 1B).')
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(patch[1].body)).toEqual({ slot: '7:30 - 8:15', classCode: '1B', value: 'SVT\n(JANE ROE)' })
  })

  it('modifie matière et enseignant dans toutes les cases ciblées en préservant les autres', async () => {
    MONDAY.slots[0].cells['1B'] = 'MATHS\n(NGANTCHA ALAIN)'
    MONDAY.slots[2].cells['1A'] = 'BIO\n(BONTSEBE ANNE)'
    open()
    await screen.findByText('SHORT BREAK')
    fireEvent.change(screen.getByLabelText('Rechercher une matière ou un enseignant'), { target: { value: 'ngantcha' } })
    fireEvent.click(screen.getByTitle('1A · 7:30 - 8:15'))

    expect(screen.getByLabelText('Appliquer matière et enseignant aux 2 cases ciblées')).toBeTruthy()
    expect(screen.getByText('La matière et l’enseignant seront mis à jour dans toutes les cases rouges de ce jour. Les autres cases restent inchangées ; cette option conserve les cours et ne crée pas de bandeau de pause.')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Appliquer matière et enseignant aux 2 cases ciblées'))
    fireEvent.change(screen.getByLabelText('Matière / activité'), { target: { value: 'SCIENCE' } })
    fireEvent.change(screen.getByLabelText('Enseignant (facultatif)'), { target: { value: 'JANE ROE' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))

    expect(await screen.findByText('2 case(s) ciblée(s) mise(s) à jour — cliquez sur « Enregistrer » pour écrire dans le fichier Excel.')).toBeTruthy()
    const dirtyBar = screen.getByText('Modifications non enregistrées dans le fichier Excel.').closest('.tt-dirty-bar')
    fireEvent.click(within(dirtyBar).getByRole('button', { name: /Enregistrer/ }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.split('?')[0].endsWith('/upload/'))).toBe(true))

    const upload = fetchMock.mock.calls.find(([url]) => url.split('?')[0].endsWith('/upload/'))
    const savedGrid = JSON.parse(upload[1].body)
    expect(savedGrid.slots[0]).toMatchObject({
      kind: 'course',
      cells: { '1A': 'SCIENCE\n(JANE ROE)', '1B': 'SCIENCE\n(JANE ROE)' },
    })
    expect(savedGrid.slots[2].cells['1A']).toBe('BIO\n(BONTSEBE ANNE)')
    expect(savedGrid.slots[1]).toMatchObject({ kind: 'break', label: 'SHORT BREAK' })
  })

  it('supprime un créneau localement puis enregistre la journée', async () => {
    open()
    await screen.findByText('SHORT BREAK')
    fireEvent.click(screen.getByRole('button', { name: 'Supprimer le créneau 10:30 - 10:45' }))
    expect(screen.queryByText('SHORT BREAK')).toBeNull()
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: /Enregistrer/ }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.split('?')[0].endsWith('/upload/'))).toBe(true))
    const upload = fetchMock.mock.calls.find(([url]) => url.split('?')[0].endsWith('/upload/'))
    expect(JSON.parse(upload[1].body).slots.map((s) => s.time)).toEqual(['7:30 - 8:15', '10:45 - 11:30'])
  })

  it('lecture seule : pas de bouton d’édition ni de suppression', async () => {
    open({ canEdit: false })
    await screen.findByText('SHORT BREAK')
    expect(screen.queryByRole('button', { name: /Supprimer le créneau/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Créneau/ })).toBeNull()
  })

  it('école sans emploi du temps : message d’aide avec le dossier à remplir', async () => {
    fetchMock.mockImplementation(async (url) => new Response(JSON.stringify(url.startsWith('/api/rh/timetable/?')
      ? { days: DAYS.map((d) => ({ ...d, exists: false })), directory: '/data/DATA_POINTEUSE/NCILII' }
      : { error: 'Fichier introuvable : lundi.xlsx' }), { status: url.startsWith('/api/rh/timetable/?') ? 200 : 404 }))
    render(<TimetableView language="fr" canEdit school="NCILII" />)
    expect(await screen.findByText('Aucun emploi du temps pour NCILII')).toBeTruthy()
    expect(screen.getByText('/data/DATA_POINTEUSE/NCILII')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(fetchMock.mock.calls.map(([url]) => url.split('?')[0])).toContain('/api/rh/timetable/lundi/')
  })

  it('affiche l’erreur de chargement d’un jour', async () => {
    fetchMock.mockImplementation(async (url) => new Response(JSON.stringify(url.split('?')[0] === '/api/rh/timetable/' ? { days: DAYS } : { error: 'Fichier introuvable : lundi.xlsx' }), { status: url.split('?')[0] === '/api/rh/timetable/' ? 200 : 404 }))
    open()
    expect((await screen.findByRole('alert')).textContent).toBe('Fichier introuvable : lundi.xlsx')
  })
})
