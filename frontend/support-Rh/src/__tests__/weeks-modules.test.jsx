import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttendanceWeeksView } from '../Attendance.jsx'
import { IrregularitiesWeeksView } from '../Irregularities.jsx'

const day = (date, weekday, extra = {}) => ({
  date, weekday, status: 'OFF', detectedStatus: 'OFF', scans: 0, lessons: 0, firstLesson: '', firstScan: null, lastScan: null,
  lateMinutes: 0, earlyLeaveMinutes: 0, missingPunch: false, missedLessons: 0, workedMinutes: null, irregularities: [], ...extra,
})
const stats = (extra = {}) => ({
  punchedDays: 1, courseDays: 1, attendedDays: 1, absentDays: 0, justifiedDays: 0, lateDays: 0, lateMinutes: 0, earlyLeaveDays: 0,
  missingPunchDays: 0, missedLessons: 0, attendanceRate: 100, punctualityRate: 100, averageArrival: '07:20', averageDeparture: '15:00',
  earliestArrival: '07:20', latestDeparture: '15:00', hoursOnSite: 7.7, ...extra,
})

function staffList(count) {
  return Array.from({ length: count }, (_, i) => ({
    code: `T-${String(i + 1).padStart(2, '0')}`, name: `Enseignant ${String(i + 1).padStart(2, '0')}`, isTeacher: i !== 0,
    days: [day('2026-10-05', 0, { status: 'PRESENT', lessons: 2, firstScan: '07:20', lastScan: '15:00', scans: 2 }), day('2026-10-06', 1)],
    stats: stats(i === 1 ? { lateDays: 1, lateMinutes: 20, averageArrival: '07:50' } : {}),
  }))
}

const ABSENCE = { type: 'ABSENT', minutes: 0, detail: 'Absent — cours attendu (7:30 - 8:15, lundi).', status: 'PENDING', reason: '', correctionId: null, staffCode: 'T-02', staffName: 'NGANTCHA ALAIN', date: '2026-10-05', weekday: 0, firstScan: null, lastScan: null, firstLesson: '7:30 - 8:15', lessons: 2 }
const LATE = { ...ABSENCE, type: 'LATE', minutes: 20, detail: 'Retard de 20 min (arrivée 07:50, 1er cours 7:30 - 8:15).', date: '2026-10-12', weekday: 0 }
const EARLY = { ...ABSENCE, type: 'EARLY_LEAVE', minutes: 25, detail: 'Départ 25 min avant la fin du dernier cours.', staffCode: 'T-03', staffName: 'JOHN DOE', status: 'JUSTIFIED', reason: 'Réunion parents', decidedBy: { name: 'Awa Diop', role: 'DRH', at: '2026-10-07T14:32:00' } }

const WEEKS = {
  school: { code: 'NCIL', name: 'NCIL' }, months: ['2026-10'], timetableAvailable: true, graceMinutes: 10,
  import: { id: 9, month: '2026-10', version: 2, filename: 'ncil.xls', evaluatedUntil: '2026-10-10' },
  weeks: [
    { index: 1, start: '2026-10-01', end: '2026-10-04', state: 'complete', evaluatedUntil: '2026-10-04', kpis: { staffPunched: 3, teachersExpected: 2, attendanceRate: 50, punctualityRate: 100, averageArrival: '07:10', averageDeparture: '15:00', hoursOnSite: 30, irregularities: { ABSENT: 1 } }, days: [], staff: staffList(3), irregularities: [] },
    {
      index: 2, start: '2026-10-05', end: '2026-10-11', state: 'partial', evaluatedUntil: '2026-10-10',
      kpis: { staffPunched: 20, teachersExpected: 18, attendanceRate: 94.4, punctualityRate: 88.2, averageArrival: '07:24', averageDeparture: '15:41', hoursOnSite: 512.5, irregularities: { ABSENT: 1, LATE: 1, JUSTIFIED: 1 } },
      days: [{ date: '2026-10-05', weekday: 0, upcoming: false, punched: 20, expected: 18, attended: 17, absent: 1, late: 2, averageArrival: '07:24' }, { date: '2026-10-11', weekday: 6, upcoming: true, punched: 0, expected: 0, attended: 0, absent: 0, late: 0, averageArrival: null }],
      staff: staffList(20),
      irregularities: [ABSENCE, LATE, EARLY],
    },
    { index: 3, start: '2026-10-12', end: '2026-10-18', state: 'upcoming', evaluatedUntil: null, kpis: { staffPunched: 0, teachersExpected: 0, attendanceRate: null, punctualityRate: null, averageArrival: null, averageDeparture: null, hoursOnSite: 0, irregularities: {} }, days: [], staff: [], irregularities: [] },
  ],
}
const IMPORT_DETAIL = {
  import: { id: 9, month: '2026-10', filename: 'ncil.xls' },
  rows: [
    { code: 'T-01', name: 'Enseignant 01', days: [
      { date: '2026-10-01', scans: ['07:05', '15:02'] },
      { date: '2026-10-05', scans: ['07:20', '15:00'] },
      { date: '2026-10-06', scans: [] },
      { date: '2026-10-12', scans: ['08:10', '15:20'] },
    ] },
    { code: 'T-02', name: 'NGANTCHA ALAIN', days: [
      { date: '2026-10-01', scans: [] },
      { date: '2026-10-05', scans: ['07:24', '15:41'] },
      { date: '2026-10-06', scans: ['07:30'] },
      { date: '2026-10-12', scans: [] },
    ] },
  ],
}

let fetchMock
beforeEach(() => {
  window.localStorage.setItem('ncil-personnel-type', 'collaborator')
  fetchMock = vi.fn(async (url, init) => {
    if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
    if (url === '/api/rh/irregularities/' && init?.method === 'POST') return new Response(JSON.stringify({ id: 1, status: 'JUSTIFIED' }))
    if (url.includes('/api/rh/weekly-imports/?')) return new Response(JSON.stringify({ imports: [] }))
    if (url === '/api/rh/weekly-imports/9/') return new Response(JSON.stringify(IMPORT_DETAIL))
    if (url.includes('/weeks/')) return new Response(JSON.stringify(WEEKS))
    return new Response('{}', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(cleanup)

const findSourceCell = (value) => screen.getByText((_, element) => element?.tagName === 'TD' && element.textContent.includes(value))

describe('Module Pointeuses (semaines)', () => {
  it('ouvre la dernière semaine évaluée de l’école choisie', async () => {
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    const tab = await screen.findByRole('tab', { name: /Semaine 2/ })
    expect(tab.getAttribute('aria-selected')).toBe('true')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/rh/attendance/weeks/?school=NCIL')
    await screen.findByRole('region', { name: 'Relevé de pointage importé' })
    expect(screen.getByText((_, element) => element?.tagName === 'TD' && element.textContent.includes('07:24')).textContent).toBe('07:2415:41')
    expect(screen.getByText('T-02')).toBeTruthy()
    expect(screen.queryByText('Jour par jour')).toBeNull()
  })

  it('affiche le relevé source et filtre les lignes par nom ou code', async () => {
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    const tableRegion = await screen.findByRole('region', { name: 'Relevé de pointage importé' })
    expect(screen.getByText(/Faites défiler horizontalement/)).toBeTruthy()
    // Bilan par personne : jours pointés sur les jours ouvrés affichés.
    expect(within(tableRegion).getByRole('columnheader', { name: 'Bilan' })).toBeTruthy()
    expect(screen.getAllByRole('rowheader')).toHaveLength(2)
    const search = screen.getByLabelText('Rechercher dans les pointeuses')
    fireEvent.change(search, { target: { value: 'ngàntcha' } })
    expect(screen.getAllByRole('rowheader')).toHaveLength(1)
    expect(within(screen.getAllByRole('rowheader')[0]).getByText('T-02')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('1 résultat sur 2')
    fireEvent.click(screen.getByRole('button', { name: 'Effacer la recherche' }))
    expect(search.value).toBe('')
    expect(screen.getAllByRole('rowheader')).toHaveLength(2)
  })

  it('navigue vers le relevé mensuel source', async () => {
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    await screen.findByRole('region', { name: 'Relevé de pointage importé' })
    fireEvent.click(screen.getByRole('button', { name: 'Mois' }))
    expect(screen.getByText('Relevé mensuel · 4 jours')).toBeTruthy()
    expect(findSourceCell('07:05').textContent).toBe('07:0515:02parti tôt') // sortie avant 15:10
    expect(screen.getByRole('columnheader', { name: /Jeu 01/ })).toBeTruthy()
  })

  it('navigue de la semaine sélectionnée vers un jour précis', async () => {
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    await screen.findByRole('region', { name: 'Relevé de pointage importé' })
    fireEvent.click(screen.getByRole('button', { name: 'Jour' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mar 06' }))
    expect(screen.getByRole('columnheader', { name: 'Mar 06' })).toBeTruthy()
    expect(screen.getByText('07:30')).toBeTruthy()
    expect(screen.queryByText((_, element) => element?.tagName === 'TD' && element.textContent.includes('07:24'))).toBeNull()
  })

  it('filtre « Arrivée sans fin », ouvre un jour par son en-tête et passe en compact', async () => {
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    await screen.findByRole('region', { name: 'Relevé de pointage importé' })
    fireEvent.click(screen.getByRole('button', { name: 'Arrivée sans fin · 1' }))
    expect(screen.getAllByRole('rowheader').map((cell) => within(cell).getByText(/^T-/).textContent)).toEqual(['T-02'])
    fireEvent.click(screen.getByRole('button', { name: 'Tous · 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Compact' }))
    expect(findSourceCell('07:24').textContent).toBe('07:24')
    fireEvent.click(screen.getByRole('button', { name: /Lun 05/ }))
    expect(screen.getByRole('button', { name: 'Jour' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('columnheader', { name: 'Lun 05' })).toBeTruthy()
  })

  it('filtre « Sans pointage » : personne n’ayant pointé aucun jour affiché', async () => {
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    await screen.findByRole('region', { name: 'Relevé de pointage importé' })
    fireEvent.click(screen.getByRole('button', { name: 'Jour' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mar 06' }))
    // Mardi 06 : T-01 n'a pas pointé, T-02 a pointé une fois.
    fireEvent.click(screen.getByRole('button', { name: 'Sans pointage · 1' }))
    expect(screen.getAllByRole('rowheader').map((cell) => within(cell).getByText(/^T-/).textContent)).toEqual(['T-01'])
  })

  it('lit chaque journée : fin sans arrivée, parti avant 15:10, arrivée après 08:00, plusieurs passages', async () => {
    const days = (scansByDate) => Object.entries(scansByDate).map(([date, scans]) => ({ date, scans }))
    const detail = {
      ...IMPORT_DETAIL,
      rows: [
        { code: 'E-01', name: 'Fin seulement', days: days({ '2026-10-05': ['16:02'], '2026-10-06': ['07:10', '15:20'] }) },
        { code: 'E-02', name: 'Parti tôt', days: days({ '2026-10-05': ['07:10', '12:00'], '2026-10-06': ['07:10', '15:20'] }) },
        { code: 'E-03', name: 'En retard', days: days({ '2026-10-05': ['08:30', '15:30'], '2026-10-06': ['07:10', '07:12', '15:20'] }) },
        { code: 'E-04', name: 'Sorties', days: days({ '2026-10-05': ['07:10', '10:00', '11:00', '15:30'], '2026-10-06': ['07:10', '15:20'] }) },
      ],
    }
    fetchMock.mockImplementation(async (url) => {
      if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
      if (url.includes('/weekly-imports/')) return new Response(JSON.stringify(detail))
      if (url.includes('/weeks/')) return new Response(JSON.stringify(WEEKS))
      return new Response('{}', { status: 404 })
    })
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    await screen.findByRole('region', { name: 'Relevé de pointage importé' })
    const codes = () => screen.getAllByRole('rowheader').map((cell) => within(cell).getByText(/^E-/).textContent)
    fireEvent.click(screen.getByRole('button', { name: 'Fin sans arrivée · 1' }))
    expect(codes()).toEqual(['E-01'])
    expect(findSourceCell('16:02').textContent).toBe('16:02sans arrivée')
    fireEvent.click(screen.getByRole('button', { name: 'Parti avant 15:10 · 1' }))
    expect(codes()).toEqual(['E-02'])
    fireEvent.click(screen.getByRole('button', { name: 'Arrivée après 08:00 · 1' }))
    expect(codes()).toEqual(['E-03'])
    // Double badge à 2 min d'intervalle : un seul passage, pas « plusieurs passages ».
    fireEvent.click(screen.getByRole('button', { name: 'Plusieurs passages · 1' }))
    expect(codes()).toEqual(['E-04'])
    expect(screen.getByRole('button', { name: 'Sans pointage · 0' }).disabled).toBe(true)
  })

  it('filtres « Pointé 1 fois après 15:15 » et « 2 pointages en 20 min »', async () => {
    const days = (scansByDate) => Object.entries(scansByDate).map(([date, scans]) => ({ date, scans }))
    const detail = {
      ...IMPORT_DETAIL,
      rows: [
        { code: 'F-01', name: 'Fin tardive', days: days({ '2026-10-05': ['15:40'] }) },
        { code: 'F-02', name: 'Fin à 15:12', days: days({ '2026-10-05': ['15:12'] }) },
        { code: 'F-03', name: 'Deux badges proches', days: days({ '2026-10-05': ['07:30', '07:40'] }) },
        { code: 'F-04', name: 'Journée normale', days: days({ '2026-10-05': ['07:30', '15:30'] }) },
      ],
    }
    fetchMock.mockImplementation(async (url) => {
      if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
      if (url.includes('/weekly-imports/')) return new Response(JSON.stringify(detail))
      if (url.includes('/weeks/')) return new Response(JSON.stringify(WEEKS))
      return new Response('{}', { status: 404 })
    })
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    await screen.findByRole('region', { name: 'Relevé de pointage importé' })
    const codes = () => screen.getAllByRole('rowheader').map((cell) => within(cell).getByText(/^F-/).textContent)
    // 15:12 : fin de journée sans arrivée, mais pas « après 15:15 ».
    fireEvent.click(screen.getByRole('button', { name: 'Pointé 1 fois après 15:15 · 1' }))
    expect(codes()).toEqual(['F-01'])
    fireEvent.click(screen.getByRole('button', { name: '2 pointages en 20 min · 1' }))
    expect(codes()).toEqual(['F-03'])
    expect(findSourceCell('07:30').textContent).toContain('≤ 20 min')
  })

  it('semaine à venir signalée', async () => {
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    fireEvent.click(await screen.findByRole('tab', { name: /Semaine 3/ }))
    expect(screen.getByText(/Semaine à venir/)).toBeTruthy()
  })

  it('charge la catégorie Administration et son relevé', async () => {
    const categoryTypes = ['collaborator', 'administration', 'driver', 'cleaning']
    fetchMock.mockImplementation(async (url) => {
      if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
      if (url.includes('/weekly-imports/')) return new Response(JSON.stringify({
        ...IMPORT_DETAIL,
        import: { ...IMPORT_DETAIL.import, personnelType: 'administration' },
        rows: [{ code: 'A-01', name: 'Agent administratif', days: [{ date: '2026-10-05', scans: ['06:55', '17:05'] }] }],
      }))
      if (url.includes('/weeks/')) return new Response(JSON.stringify({
        ...WEEKS,
        import: { ...WEEKS.import, personnelType: 'administration' },
      }))
      return new Response('{}', { status: 404 })
    })
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    await screen.findByRole('region', { name: 'Relevé de pointage importé' })
    const category = screen.getByLabelText('Catégorie')
    expect([...category.options].map((option) => option.value)).toEqual(categoryTypes)
    fireEvent.change(category, { target: { value: 'administration' } })
    expect(await screen.findByText('A-01')).toBeTruthy()
    expect(findSourceCell('06:55').textContent).toBe('06:5517:05')
    expect(fetchMock.mock.calls.some(([url]) => url.includes('personnelType=administration'))).toBe(true)
  })
})

describe('Module Irrégularités (semaines)', () => {
  it('initialise la catégorie depuis celle choisie dans la Vue d’ensemble', async () => {
    render(<IrregularitiesWeeksView
      language="fr"
      school="NCIL"
      canResolve
      initialPersonnelType="administration"
    />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    expect(screen.getByRole('radio', { name: /Administration/ }).getAttribute('aria-checked')).toBe('true')
    expect(fetchMock.mock.calls.some(([url]) => url.includes('personnelType=administration'))).toBe(true)
  })

  it('initialise le mois choisi dans Vue d’ensemble et limite les compteurs à ce mois', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
      if (url.includes('pendingCounts=1')) {
        return new Response(JSON.stringify({ month: '2026-09', pendingCounts: { collaborator: 3, administration: 1, driver: 0, cleaning: 0 } }))
      }
      if (url.includes('/weeks/')) return new Response(JSON.stringify({
        ...WEEKS,
        import: { ...WEEKS.import, month: '2026-09' },
        months: ['2026-10', '2026-09'],
      }))
      return new Response('{}', { status: 404 })
    })
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve initialMonth="2026-09" />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/irregularities/?department=NCIL&pendingCounts=1&month=2026-09')).toBe(true)
    })
    expect(screen.getByRole('combobox', { name: 'Mois' }).value).toBe('2026-09')
    const collaborator = screen.getByRole('radio', { name: /Collaborateur/ })
    expect(within(collaborator).getByText('3')).toBeTruthy()
  })

  it('affiche toutes les irrégularités lorsque la Vue d’ensemble ouvre le mois', async () => {
    render(<IrregularitiesWeeksView
      language="fr"
      school="NCIL"
      canResolve
      initialMonth="2026-10"
      initialStateFilter="all"
    />)
    await screen.findByRole('tab', { name: /Semaine 2/ })

    expect(screen.getByRole('button', { name: 'Toutes · 2' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('JOHN DOE')).toBeTruthy()
  })

  it('affiche les irrégularités en tableau et compte les enseignants, pas les cas', async () => {
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/irregularities/weeks/?school=NCIL')).toBe(true)
    const table = screen.getByRole('region', { name: 'Tableau des irrégularités' })
    // Mêmes colonnes que le module Rapports, plus Traitement et Action.
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Nom et prénom', 'Statut', 'Observation', 'Dates', 'Heure', 'Pointages', 'Suivi', 'Traitement', 'Action'])
    // Une ligne par personne et par observation, dates regroupées.
    expect(within(table).getAllByText('NGANTCHA ALAIN')).toHaveLength(2)
    expect(within(table).getByText('Absence')).toBeTruthy()
    expect(within(table).getByText('Retard')).toBeTruthy()
    expect(within(table).getByText('05/10')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'À traiter · 1' })).toBeTruthy()
    expect(screen.getByText('Mois · 2026-10 · toutes les semaines du mois')).toBeTruthy()
    expect(screen.getByRole('heading', { name: /^Semaine 2 · du \d{2}\/\d{2} au \d{2}\/\d{2}$/ })).toBeTruthy()
    // Le depart anticipe deja justifie n'apparait pas dans « À traiter ».
    expect(screen.queryByText('JOHN DOE')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Traitées · 1' }))
    expect(screen.getByText('JOHN DOE')).toBeTruthy()
    expect(screen.getByText('Motif : Réunion parents')).toBeTruthy()
  })

  it('indique qui a traité une irrégularité (rôle et nom, date au survol)', async () => {
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    fireEvent.click(screen.getByRole('button', { name: 'Traitées · 1' }))
    const author = screen.getByLabelText(/^Décision de Awa Diop \(DRH\) le 07\/10\/2026/)
    expect(author.textContent).toBe('DRH·Awa Diop')
  })

  it('ne montre que les irrégularités de la catégorie choisie et mémorise le choix', async () => {
    const adminCase = { ...ABSENCE, staffCode: 'AD-01', staffName: 'AGENT ADMINISTRATIF' }
    fetchMock.mockImplementation(async (url) => {
      if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
      if (url.includes('/api/rh/weekly-imports/?')) return new Response(JSON.stringify({ imports: [] }))
      if (url.includes('/weeks/') && url.includes('personnelType=administration')) {
        return new Response(JSON.stringify({
          ...WEEKS,
          import: { ...WEEKS.import, personnelType: 'administration' },
          weeks: WEEKS.weeks.map((week) => ({
            ...week,
            irregularities: week.index === 2 ? [adminCase] : [],
          })),
        }))
      }
      if (url.includes('/weeks/')) return new Response(JSON.stringify(WEEKS))
      return new Response('{}', { status: 404 })
    })
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    fireEvent.click(screen.getByRole('radio', { name: /Administration/ }))
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/irregularities/weeks/?school=NCIL&personnelType=administration')).toBe(true)
    })
    expect(window.localStorage.getItem('ncil-personnel-type')).toBe('administration')
    expect(screen.queryByText('NGANTCHA ALAIN')).toBeNull()
    expect(await screen.findByText('AGENT ADMINISTRATIF')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Absence 1 agent\(s\) administratif\(s\)/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: /Semaine 1/ }))
    expect(await screen.findByText('Aucune irrégularité à traiter cette semaine.')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Absence 0 agent\(s\) administratif\(s\)/ })).toBeTruthy()
  })

  it('filtre par type depuis les indicateurs', async () => {
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    fireEvent.click(screen.getByRole('button', { name: /Retard 1 collaborateur/ }))
    const table = screen.getByRole('region', { name: 'Tableau des irrégularités' })
    expect(within(table).getByText('Retard')).toBeTruthy()
    expect(within(table).queryByText('Absence')).toBeNull()
  })

  it('justifie une absence (statut JUSTIFIED pour une absence)', async () => {
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    fireEvent.click(screen.getAllByRole('button', { name: 'Traiter' })[0])
    // Fenêtre entière à l'écran (plus de formulaire coupé sous une ligne du tableau large).
    const dialog = screen.getByRole('dialog', { name: 'Traiter l’irrégularité' })
    expect(within(dialog).getByText(/NGANTCHA ALAIN · T-02 · .* · 05\/10\/2026/)).toBeTruthy()
    expect(within(dialog).getByText(/Votre nom et votre rôle sont enregistrés avec la décision/)).toBeTruthy()
    expect(within(dialog).getByRole('combobox', { name: 'Décision' })).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('Motif / pièce justificative'), { target: { value: 'Certificat médical' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }))
    await screen.findByText(/Décision enregistrée pour NGANTCHA ALAIN/)
    expect(screen.queryByRole('dialog', { name: 'Traiter l’irrégularité' })).toBeNull()
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(post[1].body)).toEqual({ importId: 9, staffCode: 'T-02', date: '2026-10-05', status: 'JUSTIFIED', reason: 'Certificat médical' })
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url.includes('/weeks/')).length).toBe(2))
  })

  it('la décision s’applique immédiatement, avant le rechargement, avec une notification', async () => {
    let weeksCalls = 0
    fetchMock.mockImplementation(async (url, init) => {
      if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
      if (url === '/api/rh/irregularities/' && init?.method === 'POST') return new Response(JSON.stringify({ id: 1, status: 'JUSTIFIED' }))
      if (url === '/api/rh/irregularities/' && init?.method === 'DELETE') return new Response(JSON.stringify({ deleted: { id: 1 } }))
      if (url.includes('/weeks/')) {
        weeksCalls += 1
        // Le rechargement ne repond pas : seul l'etat local peut afficher la decision.
        return weeksCalls === 1 ? new Response(JSON.stringify(WEEKS)) : new Promise(() => {})
      }
      return new Response('{}', { status: 404 })
    })
    const notices = []
    const listener = (event) => notices.push(event.detail)
    window.addEventListener('ncil-notify', listener)
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    expect(screen.getByRole('button', { name: 'Traitées · 1' })).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Traiter' })[0])
    fireEvent.change(screen.getByLabelText('Motif / pièce justificative'), { target: { value: 'Certificat médical' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))
    expect(await screen.findByRole('button', { name: 'Traitées · 2' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Traitées · 2' }))
    expect(screen.getByText('Motif : Certificat médical')).toBeTruthy()
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ tone: 'success', text: 'Décision enregistrée pour NGANTCHA ALAIN (05/10/2026) : justifiée.', undoLabel: 'Annuler' })
    // « Annuler » : le cas etait a traiter, la decision est retiree (DELETE) et il y revient.
    await act(async () => { notices[0].undo() })
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/rh/irregularities/' && init?.method === 'DELETE')).toBe(true))
    const removal = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE')
    expect(JSON.parse(removal[1].body)).toEqual({ id: 1 })
    expect(await screen.findByRole('button', { name: 'Traitées · 1' })).toBeTruthy()
    await waitFor(() => expect(notices.at(-1)).toMatchObject({ tone: 'info', text: 'Retour en arrière : décision précédente rétablie pour NGANTCHA ALAIN.' }))
    window.removeEventListener('ncil-notify', listener)
  })

  it('actualise le compteur de cas à traiter après une décision', async () => {
    let pending = 2
    fetchMock.mockImplementation(async (url, init) => {
      if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
      if (url.includes('pendingCounts=1')) return new Response(JSON.stringify({ pendingCounts: { collaborator: pending, administration: 0, driver: 0, cleaning: 0 } }))
      if (url === '/api/rh/irregularities/' && init?.method === 'POST') {
        pending = 1
        return new Response(JSON.stringify({ id: 1, status: 'JUSTIFIED' }))
      }
      if (url.includes('/weeks/')) return new Response(JSON.stringify(WEEKS))
      return new Response('{}', { status: 404 })
    })

    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    const collaborator = await screen.findByRole('radio', { name: /Collaborateur/ })
    await waitFor(() => expect(within(collaborator).getByText('2')).toBeTruthy())
    await screen.findByRole('tab', { name: /Semaine 2/ })
    fireEvent.click(screen.getAllByRole('button', { name: 'Traiter' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))
    await waitFor(() => expect(within(collaborator).getByText('1')).toBeTruthy())
  })

  it('confirmer un retard non justifié envoie LATE', async () => {
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    fireEvent.click(screen.getAllByRole('button', { name: 'Traiter' })[1])
    fireEvent.change(screen.getByLabelText('Décision'), { target: { value: 'unjustified' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))
    await screen.findByText(/Décision enregistrée/)
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(post[1].body).status).toBe('LATE')
  })

  it('filtre les cas par absences ou retards', async () => {
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    const filter = screen.getByRole('combobox', { name: 'Filtrer les cas par type' })
    const visibleTypes = () => [...document.querySelectorAll('.ir-agg-table .rp-type')].map((element) => element.textContent).sort()

    fireEvent.change(filter, { target: { value: 'absence' } })
    expect(visibleTypes()).toEqual(['Absence'])
    fireEvent.change(filter, { target: { value: 'late' } })
    expect(visibleTypes()).toEqual(['Retard'])
    fireEvent.change(filter, { target: { value: 'all' } })
    expect(visibleTypes()).toEqual(['Absence', 'Retard'])
  })

  it('lecture seule sans droit de traitement', async () => {
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve={false} />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    expect(screen.queryByRole('button', { name: 'Traiter' })).toBeNull()
  })
})

describe('Statut permanent / vacataire dans Pointeuses et Irrégularités', () => {
  const missed = (lessonTime) => ({
    ...ABSENCE, type: 'MISSED_LESSON', minutes: 45, lessonTime, staffCode: 'V-01', staffName: 'AJANG NGIDE',
    employment: 'vacataire', workDays: [], detail: `Vacataire : absent au cours de ${lessonTime}.`, firstScan: '07:20',
  })
  const permanent = {
    code: 'P-01', name: 'NGANTCHA ALAIN', isTeacher: true, employment: 'permanent', workDays: ['lundi', 'mercredi', 'jeudi'],
    days: [day('2026-10-05', 0, { status: 'PRESENT', lessons: 2, expected: true, contractDay: true, firstScan: '07:20', lastScan: '15:00' }),
      day('2026-10-06', 1, { status: 'EXTRA', expected: false, contractDay: false, overtimeMinutes: 125, firstScan: '08:00', lastScan: '10:05' })],
    stats: stats({ overtimeMinutes: 125, overtimeDays: 1 }),
  }
  const data = () => {
    const copy = structuredClone(WEEKS)
    const week = copy.weeks[1]
    week.kpis.overtimeMinutes = 125
    week.staff = [permanent, ...week.staff.slice(0, 2)]
    week.irregularities = [
      missed('10:00-10:45'),
      { ...missed('11:00-11:45'), staffCode: 'P-01', staffName: permanent.name, employment: 'permanent', workDays: permanent.workDays },
    ]
    return copy
  }
  beforeEach(() => {
    fetchMock.mockImplementation(async (url, init) => {
      if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
      if (url === '/api/rh/irregularities/' && init?.method === 'POST') return new Response(JSON.stringify({ id: 1, status: 'MISSED' }))
      if (url === '/api/rh/weekly-imports/9/') return new Response(JSON.stringify({
        ...IMPORT_DETAIL,
        rows: [{ code: 'T-02', name: 'NGANTCHA ALAIN', days: [{ date: '2026-10-05', scans: ['07:24', '15:41'] }] }],
      }))
      return new Response(JSON.stringify(data()))
    })
  })

  it('Pointeuses : affiche le relevé source au lieu des statistiques calculées par personne', async () => {
    render(<AttendanceWeeksView language="fr" school="NCIL" />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    await screen.findByRole('region', { name: 'Relevé de pointage importé' })
    expect(screen.getByText('NGANTCHA ALAIN')).toBeTruthy()
    expect(screen.getByText('T-02')).toBeTruthy()
    expect(findSourceCell('07:24').textContent).toBe('07:2415:41')
    expect(screen.queryByText('Heures supplémentaires')).toBeNull()
  })

  it('Irrégularités : un cas par cours manqué, statut vacataire affiché', async () => {
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    const table = screen.getByRole('region', { name: 'Tableau des irrégularités' })
    expect(within(table).getByText('Vacataire')).toBeTruthy()
    expect(within(table).getByText('Permanent')).toBeTruthy()
    expect(within(table).getByRole('columnheader', { name: 'Statut' })).toBeTruthy()
    expect(screen.getAllByText('Cours manqué').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByRole('button', { name: 'Traiter' })).toHaveLength(2)
  })

  it('distingue le pointage unique de l’oubli de pointage dans l’observation', async () => {
    const copy = data()
    copy.weeks[1].irregularities = [
      { ...missed('10:00-10:45'), type: 'MISSING_PUNCH', detail: 'Un seul pointage (07:20) : heure de départ inconnue.' },
      { ...missed('11:00-11:45'), staffCode: 'P-01', staffName: permanent.name, type: 'MISSING_PUNCH', employment: 'permanent', workDays: permanent.workDays, detail: 'Hors jours contractuels : une sortie manque.' },
    ]
    fetchMock.mockImplementation(async (url) => {
      if (url === '/api/auth/csrf/') return new Response(JSON.stringify({ csrfToken: 'tok' }))
      if (url.includes('/weeks/')) return new Response(JSON.stringify(copy))
      return new Response('{}', { status: 404 })
    })
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })

    const table = screen.getByRole('region', { name: 'Tableau des irrégularités' })
    expect(within(table).getByText('Pointé 1 seule fois')).toBeTruthy()
    expect(within(table).getByText('Sans heure de fin')).toBeTruthy()
  })

  it('confirmer un cours manqué envoie MISSED (la journée reste une présence)', async () => {
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    fireEvent.click(screen.getAllByRole('button', { name: 'Traiter' })[0])
    fireEvent.change(screen.getByLabelText('Décision'), { target: { value: 'unjustified' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))
    await screen.findByText(/Décision enregistrée/)
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(post[1].body).status).toBe('MISSED')
  })

  it('justifier un cours manqué envoie JUSTIFIED', async () => {
    render(<IrregularitiesWeeksView language="fr" school="NCIL" canResolve />)
    await screen.findByRole('tab', { name: /Semaine 2/ })
    fireEvent.click(screen.getAllByRole('button', { name: 'Traiter' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }))
    await screen.findByText(/Décision enregistrée/)
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(post[1].body).status).toBe('JUSTIFIED')
  })
})
