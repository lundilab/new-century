import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FollowUpView } from '../FollowUp.jsx'
import { aggregateIrregularities } from '../utils/irregularities'

const printedReports = vi.hoisted(() => [])
vi.mock('../utils/timetablePrint', async (importOriginal) => ({
  ...(await importOriginal()),
  printHtml: vi.fn((html) => printedReports.push(html)),
}))

const rates = (counts) => ({
  ...counts,
  presenceRate: counts.expected ? Math.round(counts.present / counts.expected * 1000) / 10 : null,
  absenceRate: counts.expected ? Math.round(counts.absent / counts.expected * 1000) / 10 : null,
  lateRate: counts.expected ? Math.round(counts.late / counts.expected * 1000) / 10 : null,
})
const DOE = {
  staffCode: 'T-02', name: 'JOHN DOE', employment: 'vacataire', workDays: [],
  ...rates({ expected: 8, present: 7, late: 1, absent: 1, justified: 0, lateMinutes: 20 }),
  absences: [{ date: '2026-10-06', expectedAt: '07:30' }],
  lates: [{ date: '2026-10-05', minutes: 20, arrival: '07:50', expectedAt: '07:30' }],
  justifiedDays: [],
  buckets: { S2: rates({ expected: 2, present: 1, late: 1, absent: 1, justified: 0, lateMinutes: 20 }) },
}
const CURIE = { ...DOE, staffCode: 'T-03', name: 'MARIE CURIE', ...rates({ expected: 4, present: 4, late: 0, absent: 0, justified: 0, lateMinutes: 0 }), absences: [], lates: [], buckets: {} }
const payload = (lateMinutes) => ({
  school: { code: 'NCIL', name: 'NCIL' }, personnelType: 'collaborator', mode: 'timetable', period: 'month', month: '2026-10', year: 2026,
  months: ['2026-10'], years: [2026], lateMinutes, defaultLateMinutes: 10,
  imports: [{ month: '2026-10', version: 1, evaluatedUntil: '2026-10-31' }],
  buckets: [{ key: 'S2', label: 'S2', start: '2026-10-05', end: '2026-10-11', ...rates({ expected: 6, present: 5, late: 1, absent: 1, justified: 0, lateMinutes: 20 }) }],
  totals: { ...rates({ expected: 12, present: 11, late: lateMinutes > 20 ? 0 : 1, absent: 1, justified: 0, lateMinutes: 20 }), staff: 2, absentStaff: 1, lateStaff: 1 },
  staff: lateMinutes > 20 ? [{ ...DOE, late: 0, lates: [] }, CURIE] : [DOE, CURIE],
})

const PERSON = {
  school: { code: 'NCIL', name: 'New Conception International' }, personnelType: 'collaborator', mode: 'timetable', months: ['2026-10', '2026-11'], month: '2026-10', lateMinutes: 10,
  import: { id: 1, month: '2026-10', evaluatedUntil: '2026-10-31' },
  person: { staffCode: 'T-02', name: 'JOHN DOE', employment: 'vacataire', workDays: [], subjects: ['PHYSICS', 'CHEMISTRY'], classes: ['1B', '2A'], weeklyLessons: 2, weeklyHours: 1.8, teachingDays: ['lundi', 'mardi'], inTimetable: true },
  rates: rates({ expected: 8, present: 7, late: 1, absent: 0, justified: 1, lateMinutes: 20 }),
  timetable: { lundi: [{ time: '07:30-08:25', class: '1B', subject: 'PHYSICS' }] },
  specialDays: [],
  days: [
    { date: '2026-10-05', weekday: 0, status: 'LATE', employment: 'vacataire', expected: true, special: false, scans: ['07:50', '15:00'], firstScan: '07:50', lastScan: '15:00', expectedAt: '07:30', lateMinutes: 20, lessons: [{}], observations: [{ type: 'LATE', time: '07:50', detail: 'Retard de 20 min.' }], decision: null },
    { date: '2026-10-06', weekday: 1, status: 'JUSTIFIED', employment: 'vacataire', expected: true, special: false, scans: [], firstScan: null, lastScan: null, expectedAt: '07:30', lateMinutes: 0, lessons: [{}], observations: [{ type: 'ABSENT', time: '07:30', detail: 'Absent.' }], decision: { status: 'JUSTIFIED', reason: 'Certificat médical' } },
  ],
}

let fetchMock
beforeEach(() => {
  window.localStorage.setItem('ncil-personnel-type', 'collaborator')
  fetchMock = vi.fn(async (url) => {
    const params = new URL(url, 'http://test').searchParams
    if (url.startsWith('/api/rh/followup/person/')) {
      const selectedMonth = params.get('month') || '2026-10'
      const person = {
        ...PERSON,
        month: selectedMonth,
        days: PERSON.days.map((day) => {
          const date = `${selectedMonth}-${day.date.slice(8)}`
          const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
          return { ...day, date, weekday }
        }),
      }
      return new Response(JSON.stringify(person))
    }
    const late = params.get('lateMinutes')
    const body = payload(late ? Number(late) : 10)
    if (params.get('period') === 'year') {
      Object.assign(body, { period: 'year', month: null, buckets: ['2026-09', '2026-10'].map((key) => ({ ...body.buckets[0], key, label: key, start: `${key}-01`, end: `${key}-31`, available: key === '2026-10' })) })
    }
    // Réponse lente : la vue « Année » doit supporter l'affichage des semaines pendant le chargement.
    await new Promise((resolve) => setTimeout(resolve, 20))
    return new Response(JSON.stringify(body))
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(cleanup)

describe('Module Suivi', () => {
  it('génère le tableau des absences ou des retards et affiche les pourcentages d’une personne', async () => {
    render(<FollowUpView language="fr" school="NCIL" onSchool={() => {}} initialMonth="2026-10" />)
    await screen.findByText('Évolution · NCIL · Collaborateur')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/rh/followup/?school=NCIL&personnelType=collaborator&period=month&month=2026-10')
    const table = screen.getByRole('region', { name: 'Tableau du suivi' })
    // « Absences » par défaut : seules les personnes absentes.
    expect(within(table).getByText('JOHN DOE')).toBeTruthy()
    expect(within(table).queryByText('MARIE CURIE')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /Retards · 1/ }))
    expect(within(table).getByText('05/10 (+20 min)')).toBeTruthy()
    fireEvent.click(within(table).getByRole('button', { name: /JOHN DOE/ }))
    const panel = screen.getByRole('complementary', { name: 'Suivi de JOHN DOE' })
    expect(within(panel).getByText('87,5 %')).toBeTruthy()
    expect(within(panel).getAllByText('12,5 %')).toHaveLength(2)
  })

  it('recherche un enseignant : sa vue globale remplace toute la page, puis retour au suivi général', async () => {
    render(<FollowUpView language="fr" school="NCIL" onSchool={() => {}} initialMonth="2026-10" />)
    await screen.findByText('Évolution · NCIL · Collaborateur')
    fireEvent.change(screen.getByRole('combobox', { name: 'Rechercher un enseignant' }), { target: { value: 'doe' } })
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('button', { name: /JOHN DOE/ }))
    const overview = await screen.findByRole('region', { name: 'Vue globale de la personne' })
    // Page entière : le graphique et le tableau du Suivi ne sont plus affichés.
    expect(screen.queryByText('Évolution · NCIL · Collaborateur')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Tableau du suivi' })).toBeNull()
    expect((await within(overview).findAllByText('PHYSICS')).length).toBe(2)
    expect(within(overview).getByText('2A')).toBeTruthy()
    expect(within(overview).getAllByText('87,5 %').length).toBeGreaterThan(0)
    expect(within(overview).getByText('07:50 → 15:00')).toBeTruthy()
    expect(within(overview).getByText('Pointé 2 fois (07:50, 15:00)')).toBeTruthy()
    expect(within(overview).getAllByText('Absence justifiée').length).toBeGreaterThan(0)
    expect(within(overview).getByText('Certificat médical')).toBeTruthy()
    fireEvent.click(within(overview).getByRole('button', { name: 'Retour au suivi général' }))
    expect(await screen.findByText('Évolution · NCIL · Collaborateur')).toBeTruthy()
  })

  it('prépare, filtre et imprime le PDF d’un collaborateur sur plusieurs mois et semaines', async () => {
    printedReports.length = 0
    render(<FollowUpView language="fr" school="NCIL" onSchool={() => {}} initialMonth="2026-10" />)
    await screen.findByText('Évolution · NCIL · Collaborateur')
    fireEvent.change(screen.getByRole('combobox', { name: 'Rechercher un enseignant' }), { target: { value: 'doe' } })
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('button', { name: /JOHN DOE/ }))
    const overview = await screen.findByRole('region', { name: 'Vue globale de la personne' })
    fireEvent.click(within(overview).getByRole('button', { name: 'Rapport PDF' }))
    const dialog = screen.getByRole('dialog', { name: 'Rapport PDF · JOHN DOE' })
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '2026-11' }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '05/10/2026 – 11/10/2026' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Visualiser' }))
    const preview = await within(dialog).findByRole('region', { name: 'Aperçu du rapport de suivi' })
    expect(within(preview).getByText('05/10/2026')).toBeTruthy()
    expect(within(preview).queryByText('06/10/2026')).toBeNull()
    expect(within(preview).queryByText('05/11/2026')).toBeNull()
    const personQueries = fetchMock.mock.calls.map(([url]) => url).filter((url) => url.startsWith('/api/rh/followup/person/'))
    expect(personQueries).toContain('/api/rh/followup/person/?school=NCIL&personnelType=collaborator&staffCode=T-02&month=2026-10')
    expect(personQueries).toContain('/api/rh/followup/person/?school=NCIL&personnelType=collaborator&staffCode=T-02&month=2026-11')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Imprimer / enregistrer en PDF' }))
    expect(printedReports[0]).toContain('<title>Suivi de JOHN DOE · 2026-10_2026-11</title>')
    expect(printedReports[0]).toContain('Retard de 20 min.')
    expect(printedReports[0]).toMatch(/<img class="logo" src="[^"]*ncil-logo/)
    expect(printedReports[0]).not.toContain('06/10/2026')
    expect(printedReports[0]).not.toContain('05/11/2026')
  })

  it('applique le délai de retard choisi', async () => {
    render(<FollowUpView language="fr" school="NCIL" onSchool={() => {}} initialMonth="2026-10" />)
    await screen.findByText('Évolution · NCIL · Collaborateur')
    fireEvent.change(screen.getByLabelText('Retard au-delà de (minutes)'), { target: { value: '30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Appliquer' }))
    await waitFor(() => expect(fetchMock.mock.calls.at(-1)[0]).toContain('lateMinutes=30'))
    expect(await screen.findByRole('radio', { name: /Retards · 0/ })).toBeTruthy()
  })
})

describe('Module Suivi · année', () => {
  it('coche un jour spécial à côté de l’évolution et recalcule le suivi', async () => {
    render(<FollowUpView language="fr" school="NCIL" onSchool={() => {}} initialMonth="2026-10" />)
    await screen.findByText('Évolution · NCIL · Collaborateur')
    const calendar = screen.getByRole('group', { name: 'Jours spéciaux de 2026-10' })
    const calls = fetchMock.mock.calls.length
    fireEvent.click(within(calendar).getByRole('button', { name: '06/10/2026' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/rh/reports/special-days/?school=NCIL&month=2026-10' && init?.method === 'PUT' && JSON.parse(init.body).dates[0] === '2026-10-06')).toBe(true))
    await waitFor(() => expect(fetchMock.mock.calls.slice(calls).some(([url]) => url.startsWith('/api/rh/followup/'))).toBe(true))
  })

  it('passe en année scolaire sans erreur et affiche les mois', async () => {
    render(<FollowUpView language="fr" school="NCIL" onSchool={() => {}} initialMonth="2026-10" />)
    await screen.findByText('Évolution · NCIL · Collaborateur')
    fireEvent.click(screen.getByRole('radio', { name: 'Année scolaire' }))
    expect(await screen.findByText('Mois par mois sur l’année scolaire (septembre → août).')).toBeTruthy()
    expect(screen.getAllByText('sept. 26').length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { name: 'Jours spéciaux · 2026-10' })).toBeTruthy()
  })
})

describe('Irrégularités agrégées', () => {
  it('regroupe les dates par personne et observation, et réunit les cours manqués d’un même jour', () => {
    const base = { staffCode: 'T-01', staffName: 'NGANTCHA', employment: '', workDays: [], status: 'PENDING', scans: ['07:20'] }
    const groups = aggregateIrregularities([
      { ...base, type: 'ABSENT', date: '2026-10-12', firstLesson: '7:30 - 8:25', scans: [] },
      { ...base, type: 'ABSENT', date: '2026-10-05', firstLesson: '7:30 - 8:25', scans: [] },
      { ...base, type: 'MISSED_LESSON', date: '2026-10-06', lessonTime: '10:00-10:45' },
      { ...base, type: 'MISSED_LESSON', date: '2026-10-06', lessonTime: '11:00-11:45' },
    ])
    expect(groups.map((group) => [group.type, group.entries.map((entry) => `${entry.date} ${entry.time}`)])).toEqual([
      ['ABSENT', ['2026-10-05 07:30', '2026-10-12 07:30']],
      ['MISSED_LESSON', ['2026-10-06 10:00, 11:00']],
    ])
  })
})
