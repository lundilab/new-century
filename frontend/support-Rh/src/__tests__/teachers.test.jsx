import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TeachersView } from '../Teachers.jsx'
import { arrivalDomain, calendarWeeks, initials, statusShares } from '../utils/teacherViz'

const stats = (extra = {}) => ({
  evaluatedDays: 10, punchedDays: 4, upcomingDays: 21, courseDays: 4, attendedDays: 3, attendanceRate: 75, punctualityRate: 66.7,
  absences: 1, justified: 0, lateDays: 1, lateMinutesTotal: 25, averageLateMinutes: 25, averageArrival: '07:50',
  averageDeparture: '15:30', averageWorkedHours: 7.5, averageMarginMinutes: 12, extraDays: 0,
  statusCounts: { PRESENT: 2, LATE: 1, ABSENT: 1, OFF: 6, UPCOMING: 21 },
  byWeekday: { lundi: { courseDays: 4, attended: 3, rate: 75, averageArrival: '07:50' } },
  ...extra,
})
const LIST = {
  school: { code: 'NCIL', name: 'NCIL — Secondaire anglophone' },
  import: { id: 9, month: '2026-10', version: 2, filename: 'ncil.xls', evaluatedUntil: '2026-10-10' },
  months: ['2026-10'], timetableAvailable: true, graceMinutes: 10, rankedTotal: 2,
  personnelType: 'collaborator', mode: 'timetable', dailyStart: null,
  categoryCounts: { collaborator: 3, administration: 1, driver: 0, cleaning: 0 },
  teachers: [
    { id: 'ngantcha alain', name: 'NGANTCHA ALAIN', staffCode: 'NC3-000', matched: true, inTimetable: true, timetableNames: ['ngantcha alain'], subjects: ['MATHS'], classes: ['1A', '1B'], weeklyLessons: 8, weeklyHours: 6, teachingDays: ['lundi'], stats: stats(), rank: 2 },
    { id: 'manka synthia', name: 'MANKA NCHU SYNTHIA', staffCode: 'NC3-010', matched: true, inTimetable: true, timetableNames: ['manka synthia'], subjects: ['ENG'], classes: ['3B'], weeklyLessons: 6, weeklyHours: 4.5, teachingDays: ['mardi'], stats: stats({ absences: 0, lateDays: 0, attendanceRate: 100, punctualityRate: 100, punchedDays: 0 }), rank: 1 },
    { id: 'masango', name: 'MASANGO', staffCode: null, matched: false, inTimetable: true, timetableNames: ['masango'], subjects: ['SPORT'], classes: ['1A'], weeklyLessons: 2, weeklyHours: 1.5, teachingDays: ['jeudi'], stats: null, rank: null },
  ],
}
const DAYS = [
  { date: '2026-10-05', weekday: 0, day: 'lundi', lessons: [{ time: '7:30 - 8:15', class: '1A', subject: 'MATHS' }], scans: [], firstScan: null, lastScan: null, status: 'ABSENT', detectedLate: false, lateMinutes: 0, marginMinutes: null, workedMinutes: null, reason: '' },
  { date: '2026-10-06', weekday: 1, day: 'mardi', lessons: [], scans: ['07:40'], firstScan: '07:40', lastScan: null, status: 'EXTRA', detectedLate: false, lateMinutes: 0, marginMinutes: null, workedMinutes: null, reason: '' },
  { date: '2026-10-12', weekday: 0, day: 'lundi', lessons: [{ time: '7:30 - 8:15', class: '1A', subject: 'MATHS' }], scans: ['08:25', '15:30'], firstScan: '08:25', lastScan: '15:30', status: 'LATE', detectedLate: true, lateMinutes: 25, marginMinutes: -55, workedMinutes: 425, reason: '' },
]
const DETAIL = { ...LIST, teacher: LIST.teachers[0], timetable: { lundi: [{ time: '7:30 - 8:15', class: '1A', subject: 'MATHS' }] }, days: DAYS }

let fetchMock
beforeEach(() => {
  try { window.localStorage.setItem('ncil-school', 'NCIL') } catch { /* ignore */ }
  fetchMock = vi.fn(async (url) => {
    if (url.startsWith('/api/rh/teachers/detail/')) return new Response(JSON.stringify(DETAIL))
    if (url.startsWith('/api/rh/teachers/')) return new Response(JSON.stringify(LIST))
    return new Response('{}', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
})
// Catégorie mémorisée (localStorage) : chaque test repart de « Collaborateur ».
afterEach(() => { cleanup(); try { window.localStorage.removeItem('ncil-personnel-type') } catch { /* ignore */ } })

describe('utilitaires de la fiche 360°', () => {
  it('calendrier : semaines du lundi au dimanche, mois complet', () => {
    const weeks = calendarWeeks(DAYS)
    expect(weeks[0].slice(0, 3)).toEqual([null, null, null]) // le 1er octobre 2026 est un jeudi
    expect(weeks[0][3].date).toBe('2026-10-01')
    expect(weeks.flat().filter(Boolean)).toHaveLength(31)
    expect(weeks.flat().find((day) => day?.date === '2026-10-05').status).toBe('ABSENT')
  })

  it('répartition des statuts dans l’ordre fixe', () => {
    expect(statusShares(DAYS).map((item) => [item.status, item.count])).toEqual([['EXTRA', 1], ['LATE', 1], ['ABSENT', 1]])
  })

  it('domaine des arrivées arrondi à l’heure, seuil inclus, vide sans pointage', () => {
    expect(arrivalDomain(DAYS, '08:00')).toEqual({ min: 420, max: 540, ticks: [420, 480, 540] })
    expect(arrivalDomain([DAYS[0]], '08:00')).toBeNull()
  })

  it('initiales', () => {
    expect(initials('MANKA NCHU SYNTHIA')).toBe('MN')
  })
})

describe('Module Collaborateurs', () => {
  it('prévisualise en lecture seule les écarts NCIL et NCIL2', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith('/api/rh/staff/alignment-preview/')) {
        return new Response(JSON.stringify({
          previewOnly: true,
          written: false,
          schools: [
            { school: 'NCIL', month: '2026-10', verifiable: true, activeCollaborators: 2, timetableTeachers: 1, candidateCount: 1, candidates: [{ staffCode: 'OLD-1', name: 'ANCIEN COLLABORATEUR', inPunch: false, inTimetable: false }] },
            { school: 'NCILII', month: '2026-10', verifiable: true, activeCollaborators: 1, timetableTeachers: 1, candidateCount: 0, candidates: [] },
          ],
        }))
      }
      if (url.startsWith('/api/rh/teachers/detail/')) return new Response(JSON.stringify(DETAIL))
      if (url.startsWith('/api/rh/teachers/')) return new Response(JSON.stringify(LIST))
      return new Response('{}', { status: 404 })
    })
    render(<TeachersView language="fr" canManage initialMonth="2026-10" />)
    await screen.findByText('NGANTCHA ALAIN')
    fireEvent.click(screen.getByRole('button', { name: 'Prévisualiser les écarts' }))
    const dialog = await screen.findByRole('dialog', { name: 'Aperçu d’alignement · NCIL et NCIL2' })
    expect(await within(dialog).findByText('ANCIEN COLLABORATEUR')).toBeTruthy()
    expect(within(dialog).getByText(/aucun collaborateur n’a été désactivé ni supprimé/i)).toBeTruthy()
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain('/api/rh/staff/alignment-preview/?month=2026-10')
  })

  it('liste les enseignants de l’école mémorisée avec leurs indicateurs', async () => {
    render(<TeachersView language="fr" />)
    expect(await screen.findByText('NGANTCHA ALAIN')).toBeTruthy()
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain('/api/rh/teachers/?school=NCIL&personnelType=collaborator')
    const kpi = document.querySelector('.tc-kpi')
    expect(kpi.querySelector('strong').textContent).toBe('3') // personnes listées
    // Chiffres qui s'additionnent : 2 sur la pointeuse (1 a pointé, 1 jamais) ;
    // 2 dans l'EDT et la pointeuse, 0 hors EDT, 1 dans l'EDT sans badge (MASANGO).
    expect([...kpi.querySelectorAll('small')].map((line) => line.textContent)).toEqual([
      '2 sur la pointeuse : 1 ont pointé, 1 jamais',
      '2 dans l’EDT et la pointeuse · 0 pointent hors EDT · 1 dans l’EDT sans badge',
    ])
    expect(screen.getByText(/évalué jusqu’au/).textContent).toContain('10/10/2026')
    expect(screen.getByText('Emploi du temps uniquement')).toBeTruthy()
  })

  it('filtre, recherche et tri', async () => {
    render(<TeachersView language="fr" />)
    await screen.findByText('NGANTCHA ALAIN')
    fireEvent.click(screen.getByRole('button', { name: 'Avec absences · 1' }))
    expect(screen.queryByText('MANKA NCHU SYNTHIA')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Tous · 3' }))
    const names = () => screen.getAllByRole('button', { name: /Ouvrir la fiche/ }).map((b) => b.getAttribute('aria-label').replace('Ouvrir la fiche de ', ''))
    // Recherche par nom de l'enseignant.
    fireEvent.change(screen.getByLabelText('Rechercher par nom ou code'), { target: { value: 'manka' } })
    expect(names()).toEqual(['MANKA NCHU SYNTHIA'])
    fireEvent.change(screen.getByLabelText('Rechercher par nom ou code'), { target: { value: '' } })
    // Filtre par classe (1A : NGANTCHA et MASANGO), combinable avec le nom.
    const classSelect = screen.getByLabelText('Filtrer par classe')
    expect([...classSelect.options].map((o) => o.value)).toEqual(['', '1A', '1B', '3B'])
    fireEvent.change(classSelect, { target: { value: '1A' } })
    expect(names().sort()).toEqual(['MASANGO', 'NGANTCHA ALAIN'])
    fireEvent.change(screen.getByLabelText('Rechercher par nom ou code'), { target: { value: 'masan' } })
    expect(names()).toEqual(['MASANGO'])
    fireEvent.change(screen.getByLabelText('Rechercher par nom ou code'), { target: { value: '' } })
    fireEvent.change(classSelect, { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Trier le personnel'), { target: { value: 'punctuality' } })
    expect(screen.getAllByRole('button', { name: /Ouvrir la fiche/ })[0].getAttribute('aria-label')).toContain('MANKA')
  })

  it('changer d’école recharge et mémorise le choix', async () => {
    render(<TeachersView language="fr" />)
    await screen.findByText('NGANTCHA ALAIN')
    fireEvent.click(screen.getByRole('radio', { name: 'NCILII' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/teachers/?school=NCILII&personnelType=collaborator')).toBe(true))
    expect(window.localStorage.getItem('ncil-school')).toBe('NCILII')
  })

  it('ouvre la fiche 360° avec KPI, calendrier, filtre croisé et détail du jour', async () => {
    render(<TeachersView language="fr" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Ouvrir la fiche de NGANTCHA ALAIN' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByRole('heading', { name: 'Heure d’arrivée (premier pointage)' })).toBeNull()
    await within(dialog).findByText('Taux de présence')
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/teachers/detail/?school=NCIL&teacher=ngantcha+alain&personnelType=collaborator&month=2026-10')).toBe(true)
    expect(dialog.querySelector('.t360-kpi-hero .t360-kpi-value').textContent).toBe('75 %')
    expect(within(dialog).getByText('Rang 2 / 2')).toBeTruthy()
    // Calendrier : 31 jours, case du 5 absente.
    expect(within(dialog).getByRole('gridcell', { name: /05\/10 : Absent/ })).toBeTruthy()
    // Filtre croise : le tableau ne garde que les retards.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retard · 1' }))
    const table = within(dialog).getByRole('table')
    expect(within(table).getAllByRole('row')).toHaveLength(2) // en-tete + 1 jour
    expect(within(table).getByText('25 min')).toBeTruthy()
    // Detail d'un jour au clic dans le calendrier.
    fireEvent.click(within(dialog).getByRole('gridcell', { name: /12\/10 : Retard/ }))
    const detail = within(dialog).getByRole('region', { name: 'Détail du jour' })
    expect(within(detail).getByText('08:25')).toBeTruthy()
    expect(within(detail).getByText('55 min après le début du 1er cours')).toBeTruthy()
  })

  it('se ferme avec Échap', async () => {
    render(<TeachersView language="fr" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Ouvrir la fiche de NGANTCHA ALAIN' }))
    await screen.findByRole('dialog')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('enseignant sans pointage : emploi du temps uniquement', async () => {
    fetchMock.mockImplementation(async (url) => new Response(JSON.stringify(url.includes('/detail/')
      ? { ...DETAIL, teacher: LIST.teachers[2], days: [], timetable: { jeudi: [{ time: '7:30 - 8:15', class: '1A', subject: 'SPORT' }] } }
      : LIST)))
    render(<TeachersView language="fr" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Ouvrir la fiche de MASANGO' }))
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText(/n’a pas été retrouvé dans le fichier de pointage/)).toBeTruthy()
    expect(within(dialog).getByText('SPORT', { selector: 'li' })).toBeTruthy()
    expect(within(dialog).queryByText('Taux de présence')).toBeNull()
  })
})

describe('Module Collaborateurs : statut permanent / vacataire', () => {
  const withStatus = {
    ...LIST,
    teachers: [
      { ...LIST.teachers[0], employment: 'permanent' },
      { ...LIST.teachers[1], employment: 'vacataire' },
      { ...LIST.teachers[2], employment: '' },
    ],
  }
  beforeEach(() => {
    fetchMock.mockImplementation(async (url) => new Response(JSON.stringify(url.startsWith('/api/rh/teachers/') ? withStatus : {})))
  })

  it('badge sur les cartes des enseignants pointés, filtres par statut', async () => {
    render(<TeachersView language="fr" />)
    await screen.findByText('NGANTCHA ALAIN')
    const cards = screen.getByRole('list', { name: 'Collaborateur' })
    expect(within(cards).getByText('Permanent')).toBeTruthy()
    expect(within(cards).getByText('Vacataire')).toBeTruthy()
    // Enseignant de l'EDT sans pointage : pas de badge.
    expect(within(cards).queryByText('Non renseigné')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Vacataires · 1' }))
    expect(screen.queryByText('NGANTCHA ALAIN')).toBeNull()
    expect(screen.getByText('MANKA NCHU SYNTHIA')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Permanents · 1' }))
    expect(screen.getByText('NGANTCHA ALAIN')).toBeTruthy()
  })

  it('le panneau de statut est présent et les actions réservées à la DRH', async () => {
    render(<TeachersView language="fr" canManage={false} />)
    await screen.findByText('NGANTCHA ALAIN')
    // La catégorie se choisit en haut du module ; le panneau suit (replié).
    expect(screen.getByRole('radiogroup', { name: 'Catégorie du personnel' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Changer le statut du collaborateur · Vacataire ↔ Permanent/ }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Présence moyenne')).toBeNull()
    expect(screen.queryByText('Ponctualité moyenne')).toBeNull()
    expect(screen.queryByText('Absences / retards')).toBeNull()
    expect(screen.queryByRole('button', { name: /Modifier le statut/ })).toBeNull()
  })
})

describe('Fiche 360° : modifier le statut', () => {
  const teacher = { ...LIST.teachers[0], staffId: 41, employment: 'vacataire', workDays: [] }
  beforeEach(() => {
    fetchMock.mockImplementation(async (url, init) => {
      if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
      if (url === '/api/rh/staff/41/employment/' && init?.method === 'POST') return new Response(JSON.stringify({ staff: { id: 41, employment: 'permanent', workDays: ['lundi'] } }))
      if (url.startsWith('/api/rh/teachers/detail/')) return new Response(JSON.stringify({ ...DETAIL, teacher }))
      if (url.startsWith('/api/rh/teachers/')) return new Response(JSON.stringify({ ...LIST, teachers: [teacher, ...LIST.teachers.slice(1)] }))
      return new Response('{}', { status: 404 })
    })
  })

  async function openSheet(canManage) {
    render(<TeachersView language="fr" canManage={canManage} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Ouvrir la fiche de NGANTCHA ALAIN' }))
    return screen.findByRole('dialog', { name: 'NGANTCHA ALAIN' })
  }

  it('la DRH ouvre la fenêtre depuis la fiche ; Échap ne ferme que la fenêtre', async () => {
    const sheet = await openSheet(true)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Modifier le statut' }))
    const dialog = screen.getByRole('dialog', { name: 'Statut de NGANTCHA ALAIN' })
    // Jours de cours repris de l'emploi du temps de la fiche.
    expect(within(dialog).getByText(/cours à l’emploi du temps : Lun/)).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Statut de NGANTCHA ALAIN' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'NGANTCHA ALAIN' })).toBeTruthy()
  })

  it('enregistrer recharge la fiche', async () => {
    const sheet = await openSheet(true)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Modifier le statut' }))
    const dialog = screen.getByRole('dialog', { name: 'Statut de NGANTCHA ALAIN' })
    fireEvent.click(within(dialog).getByRole('radio', { name: /Permanent/ }))
    fireEvent.click(within(dialog).getByLabelText('lundi'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }))
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url.startsWith('/api/rh/teachers/detail/')).length).toBe(2))
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(post[1].body)).toMatchObject({ employment: 'permanent', workDays: ['lundi'] })
  })

  it('pas de bouton sans le droit de gérer le personnel', async () => {
    const sheet = await openSheet(false)
    expect(within(sheet).queryByRole('button', { name: 'Modifier le statut' })).toBeNull()
  })
})

describe('Module Collaborateurs : noms de l’emploi du temps à vérifier', () => {
  it('un nom sans titulaire propose les collaborateurs possibles', async () => {
    const list = { ...LIST, teachers: [...LIST.teachers.slice(0, 2), { ...LIST.teachers[2], id: 'tabe colins', name: 'TABE COLINS', suggestions: ['TABE OTTO Akem', 'TABI COLLINS ASHU'] }] }
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(list)))
    render(<TeachersView language="fr" />)
    expect(await screen.findByText('Peut-être : TABE OTTO Akem / TABI COLLINS ASHU')).toBeTruthy()
  })
})

describe('Module Collaborateurs : une catégorie à la fois', () => {
  const ADMIN = {
    ...LIST, personnelType: 'administration', mode: 'daily', dailyStart: '08:00', rankedTotal: 1,
    teachers: [{ id: 'AD-01', name: 'AGENT ADMINISTRATIF', staffCode: 'AD-01', matched: true, inTimetable: false, personnelType: 'administration', employment: '', workDays: [], suggestions: [], timetableNames: [], subjects: [], classes: [], weeklyLessons: 0, weeklyHours: 0, teachingDays: [], stats: stats(), rank: 1 }],
  }
  const ADMIN_DETAIL = { ...ADMIN, teacher: ADMIN.teachers[0], timetable: {}, days: DAYS }
  const OUTSIDE = {
    ...LIST,
    teachers: [...LIST.teachers, { id: 'NC3-099', name: 'PEPA FOMEKONG JUSMICK', staffCode: 'NC3-099', matched: true, inTimetable: false, suggestions: ['klara pepa'], timetableNames: [], subjects: [], classes: [], weeklyLessons: 0, weeklyHours: 0, teachingDays: [], stats: stats({ absences: 0, lateDays: 0, attendanceRate: null, punctualityRate: null }), rank: null }],
  }

  beforeEach(() => {
    fetchMock.mockImplementation(async (url) => {
      const params = new URL(url, 'http://localhost').searchParams
      const admin = params.get('personnelType') === 'administration'
      if (url.startsWith('/api/rh/teachers/detail/')) return new Response(JSON.stringify(admin ? ADMIN_DETAIL : DETAIL))
      if (url.startsWith('/api/rh/teachers/')) return new Response(JSON.stringify(admin ? ADMIN : OUTSIDE))
      if (url.startsWith('/api/rh/staff/employment/')) return new Response(JSON.stringify({ staff: [], counts: {}, categoryCounts: {} }))
      return new Response('{}', { status: 404 })
    })
  })

  it('Administration : seules les personnes de l’administration, sans EDT ni statut', async () => {
    render(<TeachersView language="fr" canManage />)
    await screen.findByText('NGANTCHA ALAIN')
    fireEvent.click(screen.getByRole('radio', { name: /Administration/ }))
    expect(await screen.findByText('AGENT ADMINISTRATIF')).toBeTruthy()
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/teachers/?school=NCIL&personnelType=administration')).toBe(true)
    // Aucune carte d'une autre catégorie, même pendant le chargement.
    expect(screen.queryByText('NGANTCHA ALAIN')).toBeNull()
    const cards = screen.getByRole('list', { name: 'Administration' })
    expect(within(cards).getByText('Présence attendue du lundi au vendredi · arrivée 08:00')).toBeTruthy()
    expect(screen.queryByLabelText('Filtrer par classe')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Filtrer par statut' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Hors emploi du temps/ })).toBeNull()
    expect(window.localStorage.getItem('ncil-personnel-type')).toBeNull()
  })

  it('Administration : la fiche 360° s’ouvre avec la règle quotidienne', async () => {
    window.localStorage.setItem('ncil-personnel-type', 'administration')
    render(<TeachersView language="fr" canManage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Ouvrir la fiche de AGENT ADMINISTRATIF' }))
    const sheet = await screen.findByRole('dialog', { name: 'AGENT ADMINISTRATIF' })
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/teachers/detail/?school=NCIL&teacher=AD-01&personnelType=administration&month=2026-10')).toBe(true)
    expect(within(sheet).getByText(/Vue 360°/).textContent).toContain('Administration')
    expect(await within(sheet).findByText(/Présence attendue du lundi au vendredi/)).toBeTruthy()
    expect(within(sheet).getByText(/jours ouvrés/)).toBeTruthy()
    expect(within(sheet).queryByRole('button', { name: 'Modifier le statut' })).toBeNull()
    expect(within(sheet).queryByText('Emploi du temps hebdomadaire')).toBeNull()
  })

  it('Collaborateur pointé hors EDT : fiche, filtre dédié et nom EDT possible', async () => {
    render(<TeachersView language="fr" />)
    expect(await screen.findByText('PEPA FOMEKONG JUSMICK')).toBeTruthy()
    expect(screen.getByText(/peut-être dans l’EDT : klara pepa/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hors emploi du temps · 1' }))
    const cards = screen.getByRole('list', { name: 'Collaborateur' })
    expect(within(cards).getAllByRole('button').map((card) => card.getAttribute('aria-label'))).toEqual(['Ouvrir la fiche de PEPA FOMEKONG JUSMICK'])
    expect(within(cards).getByText('Hors EDT')).toBeTruthy()
  })
})
