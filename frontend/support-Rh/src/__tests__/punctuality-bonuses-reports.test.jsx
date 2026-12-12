import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { printHtml } from '../utils/timetablePrint'
import { PunctualityView } from '../Punctuality.jsx'
import { BonusesView } from '../Bonuses.jsx'
import { punctualityEligibility } from '../utils/bonuses'

vi.mock('../utils/timetablePrint', async (importOriginal) => ({
  ...(await importOriginal()),
  printHtml: vi.fn(),
}))

vi.mock('../utils/exportReleve', async (importOriginal) => ({
  ...(await importOriginal()),
  exportUpdatedReleve: vi.fn(async (data) => [`${data.filename.replace(/\.[^.]+$/, '')}-a-jour-v${data.version}.${data.extension}`]),
}))

const row = (code, name, rate, extra = {}) => ({
  code, name, department: 'NCIL', teacherId: name.toLowerCase(), punctualityRate: rate, eligibleDays: 4, punctualDays: Math.round(rate / 25),
  courseDays: 4, lateDays: rate === 100 ? 0 : 1, lateMinutesTotal: rate === 100 ? 0 : 20, averageLateMinutes: rate === 100 ? 0 : 5, absentDays: 0, justifiedDays: 0, ...extra,
})
const RANKING = {
  year: null, month: '2026-10', months: ['2026-10'], standardStart: '08:00', graceMinutes: 10, total: 4, limit: 500, offset: 0,
  ranking: [
    row('A', 'ALPHA ONE', 100, { employment: 'permanent', attendanceRate: 100, attendedDays: 4, sessions: 20, onTimeSessions: 18, lateSessions: 0, missedSessions: 2, sessionPunctualityRate: 100 }),
    row('B', 'BETA TWO', 100, { attendanceRate: 75, attendedDays: 3, missingPunchDays: 1, sessions: 20, onTimeSessions: 15, lateSessions: 5, missedSessions: 0, sessionPunctualityRate: 75 }),
    row('C', 'GAMMA THREE', 92, { absentDays: 1, attendanceRate: 75, attendedDays: 3, earlyLeaveDays: 1, earlyLeaveMinutesTotal: 20, sessions: 20, onTimeSessions: 19, lateSessions: 1, missedSessions: 0, sessionPunctualityRate: 95 }),
    row('D', 'DELTA FOUR', 75, { attendanceRate: 50, attendedDays: 2, sessions: 20, onTimeSessions: 20, lateSessions: 0, missedSessions: 0, sessionPunctualityRate: 100 }),
  ],
}
const REPORT = {
  id: 7, school: 'NCIL', month: '2026-10', weekIndex: 2, weekStart: '2026-10-05', weekEnd: '2026-10-11', version: 1,
  generatedAt: '2026-10-12T08:00:00+00:00', generatedBy: null, automatic: true, outdated: true, newDecisions: 2,
  kpis: { staffPunched: 62, teachersExpected: 55, attendanceRate: 72.7, punctualityRate: 96.8, averageArrival: '08:23', averageDeparture: '15:22', hoursOnSite: 909.5, irregularities: {} },
  summary: { irregularities: 2, reviewed: 1, pending: 1, justified: 1, unjustified: 0, cancelled: 0, decisions: 1 },
  versions: [{ id: 7, version: 1, generatedAt: '2026-10-12T08:00:00+00:00' }],
}
const DETAIL = {
  ...REPORT,
  payload: {
    school: { code: 'NCIL', name: 'NCIL — Secondaire anglophone' }, import: { id: 9, month: '2026-10', version: 2, filename: 'ncil.xls' },
    week: { index: 2, start: '2026-10-05', end: '2026-10-11' }, graceMinutes: 10, kpis: REPORT.kpis, days: [], summary: REPORT.summary,
    decisions: [{ id: 1, staffCode: 'T-01', staffName: 'NGANTCHA ALAIN', date: '2026-10-05', previousStatus: 'PENDING', status: 'JUSTIFIED', reason: 'Certificat médical', decidedBy: 'Awa Diop', decidedAt: '2026-10-07T09:30:00+00:00' }],
    irregularities: [
      { type: 'ABSENT', staffCode: 'T-01', staffName: 'NGANTCHA ALAIN', date: '2026-10-05', detail: 'Absent — cours attendu.', status: 'JUSTIFIED', reason: 'Certificat médical' },
      { type: 'LATE', staffCode: 'T-02', staffName: 'JOHN DOE', date: '2026-10-06', detail: 'Retard de 20 min.', status: 'PENDING', reason: '' },
    ],
    staff: [{ code: 'T-01', name: 'NGANTCHA ALAIN', isTeacher: true, punchedDays: 4, courseDays: 1, attendedDays: 0, absentDays: 1, justifiedDays: 1, lateDays: 0, lateMinutes: 0, attendanceRate: 0, averageArrival: '07:20', averageDeparture: '15:00', hoursOnSite: 30.7 }],
  },
}

const CHANGES = {
  import: { id: 9, school: 'NCIL', month: '2026-10', version: 2 }, total: 2,
  versions: [{ version: 1, importedAt: '2026-10-06T08:00:00+00:00', importedBy: 'drh' }, { version: 2, importedAt: '2026-10-12T08:00:00+00:00', importedBy: 'drh' }],
  people: [{
    code: 'T-01', name: 'NGANTCHA ALAIN', employment: 'vacataire', isTeacher: true, changeCount: 2,
    months: [{ month: '2026-10', weeks: [{ index: 2, start: '2026-10-05', end: '2026-10-11', days: [{
      date: '2026-10-05', weekday: 0, scans: ['07:20', '15:00'], detectedStatus: 'PRESENT', status: 'PRESENT',
      lessons: [{ time: '07:30-08:25', subject: 'MATHS', class: '1A', result: 'ok' }],
      changes: [
        { kind: 'punches', version: 2, at: '2026-10-12T08:00:00+00:00', by: 'drh', before: [], after: ['07:20', '15:00'], statusBefore: 'ABSENT', statusAfter: 'PRESENT', addedStaff: false },
        { kind: 'decision', version: 2, at: '2026-10-12T09:00:00+00:00', by: 'drh', before: 'PENDING', after: 'JUSTIFIED', reason: 'Certificat' },
      ],
    }] }] }],
  }],
}
const NAMES = { A: 'ALPHA ONE', B: 'BETA TWO', C: 'GAMMA THREE', D: 'DELTA FOUR', E: 'EPSILON AGENT' }
const bonus = (id, code, bonusType, title, amount, awardedOn, note = '') => ({ id, staffCode: code, staffName: NAMES[code], department: 'NCIL', bonusType, title, amount, awardedOn, note, awardedBy: 'drh' })
let bonusDb
let nextBonusId
/* Serveur simule des primes : filtres, catalogue, ajout et retrait. */
function bonusApi(url, init, json) {
  const params = new URL(url, 'http://test').searchParams
  if (init?.method === 'POST') {
    const body = JSON.parse(init.body)
    const created = body.items.map((item) => bonus(nextBonusId++, item.staffCode, item.bonusType, item.title, item.amount, item.awardedOn, item.note))
    bonusDb.push(...created)
    return json({ created, skipped: [] }, 201)
  }
  if (init?.method === 'DELETE') {
    const ids = params.get('ids').split(',').map(Number)
    const deleted = bonusDb.filter((item) => ids.includes(item.id))
    bonusDb = bonusDb.filter((item) => !ids.includes(item.id))
    return json({ deleted })
  }
  const catalog = {}
  bonusDb.forEach((item) => { catalog[item.title] = { title: item.title, bonusType: item.bonusType, count: (catalog[item.title]?.count || 0) + 1 } })
  const q = (params.get('q') || '').toLowerCase()
  const rows = bonusDb
    .filter((item) => !params.get('month') || item.awardedOn.startsWith(params.get('month')))
    .filter((item) => !params.get('year') || item.awardedOn.startsWith(params.get('year')))
    .filter((item) => !params.get('type') || item.bonusType === params.get('type'))
    .filter((item) => !params.get('title') || item.title === params.get('title'))
    .filter((item) => !params.get('staff') || item.staffCode === params.get('staff'))
    .filter((item) => !q || `${item.staffName} ${item.title}`.toLowerCase().includes(q))
  return json({ bonuses: rows, titles: Object.values(catalog), months: [...new Set(bonusDb.map((item) => item.awardedOn.slice(0, 7)))].sort().reverse(), total: rows.length })
}

let fetchMock
let policy
beforeEach(() => {
  vi.mocked(printHtml).mockClear()
  policy = { standardStart: '08:00', graceMinutes: 10, source: 'general', general: { standardStart: '08:00', graceMinutes: 10 }, rules: [] }
  nextBonusId = 100
  bonusDb = [
    bonus(50, 'B', 'PUNCTUALITY', 'Prime de ponctualité 2026-10', '15000.00', '2026-10-31'),
    bonus(51, 'A', 'PERFORMANCE', 'Projet sciences', '20000.00', '2026-10-31', 'Expo sciences'),
    bonus(52, 'D', 'PERFORMANCE', 'Projet sciences', '20000.00', '2026-10-31'),
    bonus(53, 'A', 'SPECIAL', 'Remplacement', '5000.00', '2026-09-30'),
  ]
  fetchMock = vi.fn(async (url, init) => {
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
    if (url === '/api/auth/csrf/') return json({ csrfToken: 'tok' })
    if (url.startsWith('/api/rh/punctuality-policy/')) {
      if (init?.method === 'PATCH') policy = { ...policy, ...JSON.parse(init.body) }
      return json(policy)
    }
    if (url.startsWith('/api/rh/punctuality/')) return json(RANKING)
    if (url.startsWith('/api/rh/bonuses/')) return bonusApi(url, init, json)
    if (url.startsWith('/api/rh/staff/')) return json({ staff: [{ code: 'A', name: 'ALPHA ONE', className: '6E', subject: 'MATHS' }, { code: 'B', name: 'BETA TWO' }, { code: 'E', name: 'EPSILON AGENT', subject: 'Secrétariat' }] })
    if (url.startsWith('/api/rh/reports/weekly/7/regenerate/')) return json({ ...DETAIL, id: 8, version: 2, outdated: false, newDecisions: 0, automatic: false, generatedBy: 'Awa Diop', versions: [{ id: 8, version: 2, generatedAt: '2026-10-13T08:00:00+00:00' }, ...DETAIL.versions] }, 201)
    if (url.startsWith('/api/rh/reports/weekly/8/')) return json({ ...DETAIL, id: 8, version: 2, outdated: false, newDecisions: 0, versions: [{ id: 8, version: 2, generatedAt: '2026-10-13T08:00:00+00:00' }, ...DETAIL.versions] })
    if (url.startsWith('/api/rh/reports/weekly/7/')) return json(DETAIL)
    if (url.startsWith('/api/rh/reports/weekly/')) return json({ school: { code: 'NCIL' }, months: ['2026-10'], reports: [REPORT] })
    if (url === '/api/rh/weekly-imports/9/report/') return json({ import: { id: 9, department: 'NCIL', month: '2026-10', version: 2, filename: 'ncil.xls', personnelType: 'collaborator', importedAt: '2026-10-12T08:00:00', importedBy: 'drh' }, summary: { dailySummary: [], irregularities: [] } })
    if (url === '/api/rh/weekly-imports/9/changes/') return json(CHANGES)
    if (url === '/api/rh/weekly-imports/9/export/') return json({ filename: 'ncil.xls', extension: 'xls', version: 2, header: [], punches: [], statuses: [], irregularities: [] })
    return json({ error: 'inconnu' }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(cleanup)

describe('règle de simulation des primes', () => {
  const rules = { fullAmount: 15000, partialAmount: 7500, partialThreshold: 90, minDays: 2, noAbsence: true }
  it('montant plein à 100 %, partiel au-dessus du seuil, exclusions', () => {
    const amounts = (ruleSet, rewarded = new Set()) => RANKING.ranking
      .map((row) => [row.code, punctualityEligibility(row, ruleSet, rewarded.has(row.code))])
      .filter(([, result]) => result.eligible)
      .map(([code, result]) => [code, result.amount])
    expect(amounts(rules, new Set(['B']))).toEqual([['A', 15000]])
    expect(amounts({ ...rules, noAbsence: false })).toEqual([['A', 15000], ['B', 15000], ['C', 7500]])
    expect(amounts({ ...rules, minDays: 5 })).toEqual([])
  })

  it('base « par séances » : le taux des séances décide du montant', () => {
    const amounts = RANKING.ranking
      .map((row) => [row.code, punctualityEligibility(row, { ...rules, noAbsence: false, basis: 'sessions' })])
      .filter(([, result]) => result.eligible)
      .map(([code, result]) => [code, result.amount])
    expect(amounts).toEqual([['A', 15000], ['C', 7500], ['D', 15000]])
  })
})

describe('Module Ponctualité', () => {
  it('charge les indicateurs de l’établissement et du mois', async () => {
    render(<PunctualityView language="fr" school="NCIL" canManagePolicy />)
    expect(await screen.findByLabelText('Indicateurs de ponctualité')).toBeTruthy()
    expect(fetchMock.mock.calls[0][0]).toBe('/api/rh/punctuality/?department=NCIL&limit=500&personnelType=collaborator')
    expect(screen.getByText('Présence attendue')).toBeTruthy()
    expect(screen.getAllByText('Départs anticipés').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Pointages incomplets').length).toBeGreaterThan(0)
  })

  it('classe par jours ou par séances', async () => {
    render(<PunctualityView language="fr" school="NCIL" canManagePolicy />)
    await screen.findByLabelText('Indicateurs de ponctualité')
    const order = () => [...document.querySelectorAll('.pq-table tbody tr')].map((row) => row.querySelector('.pq-person-link strong')?.textContent.trim()).filter(Boolean)
    expect(order()).toEqual(['ALPHA ONE', 'BETA TWO', 'GAMMA THREE', 'DELTA FOUR'])
    fireEvent.click(screen.getByRole('button', { name: 'Par séances' }))
    expect(order()).toEqual(['DELTA FOUR', 'ALPHA ONE', 'GAMMA THREE', 'BETA TWO'])
    expect(screen.getByRole('columnheader', { name: 'Ponctualité · séances' })).toBeTruthy()
  })

  it('filtre par niveau et recherche par nom', async () => {
    render(<PunctualityView language="fr" school="NCIL" canManagePolicy />)
    await screen.findByLabelText('Indicateurs de ponctualité')
    fireEvent.click(screen.getByRole('button', { name: /À surveiller/ }))
    expect(document.querySelectorAll('.pq-table tbody tr .pq-person-link')).toHaveLength(1)
    expect(screen.getByText('DELTA FOUR')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /À surveiller/ }))
    fireEvent.change(screen.getByLabelText('Rechercher un collaborateur'), { target: { value: 'gamma' } })
    expect(document.querySelectorAll('.pq-table tbody tr .pq-person-link')).toHaveLength(1)
    expect(screen.getByText('GAMMA THREE')).toBeTruthy()
  })

  it('filtre aussi les pointages incomplets et les départs anticipés', async () => {
    render(<PunctualityView language="fr" school="NCIL" canManagePolicy={false} />)
    await screen.findByText('BETA TWO')
    fireEvent.change(screen.getByLabelText('Filtrer par critère'), { target: { value: 'missingPunch' } })
    expect(screen.getAllByRole('row').filter((row) => row.textContent.includes('BETA TWO'))).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('Filtrer par critère'), { target: { value: 'earlyLeave' } })
    expect(screen.getAllByRole('row').filter((row) => row.textContent.includes('GAMMA THREE'))).toHaveLength(1)
  })

  it('évalue les niveaux de présence attendue séparément de la ponctualité', async () => {
    render(<PunctualityView language="fr" school="NCIL" canManagePolicy={false} />)
    await screen.findByLabelText('Indicateurs de ponctualité')
    fireEvent.click(screen.getByRole('button', { name: 'Présence' }))
    expect(screen.getByRole('columnheader', { name: 'Présence attendue' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Prioritaire/ }))
    expect(document.querySelectorAll('.pq-table tbody tr .pq-person-link')).toHaveLength(1)
    expect(screen.getByText('DELTA FOUR')).toBeTruthy()
  })

  it('les indicateurs ciblent la liste et impriment le rapport filtré', async () => {
    render(<PunctualityView language="fr" school="NCIL" canManagePolicy={false} />)
    await screen.findByLabelText('Indicateurs de ponctualité')
    fireEvent.click(screen.getByRole('button', { name: /Absences non justifiées/ }))
    expect(screen.getByRole('button', { name: /Absences non justifiées/ }).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelectorAll('.pq-table tbody tr .pq-person-link')).toHaveLength(1)
    expect(screen.getByText('GAMMA THREE')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Imprimer le rapport' }))
    expect(printHtml).toHaveBeenCalledOnce()
    const [html] = vi.mocked(printHtml).mock.calls[0]
    expect(html).toContain('Rapport de ponctualité')
    expect(html).toContain('Absences non justifiées')
    expect(html).toContain('GAMMA THREE')
    expect(html).not.toContain('ALPHA ONE')
  })

  it('filtre par statut permanent / vacataire', async () => {
    render(<PunctualityView language="fr" school="NCIL" canManagePolicy />)
    await screen.findByLabelText('Indicateurs de ponctualité')
    const status = screen.getByRole('group', { name: 'Filtrer par statut' })
    fireEvent.click(within(status).getByRole('button', { name: /Permanents/ }))
    expect(document.querySelectorAll('.pq-table tbody tr .pq-person-link')).toHaveLength(1)
    expect(screen.getByText('ALPHA ONE')).toBeTruthy()
    // Sans statut renvoyé : vacataire par défaut.
    fireEvent.click(within(status).getByRole('button', { name: /Vacataires/ }))
    expect(document.querySelectorAll('.pq-table tbody tr .pq-person-link')).toHaveLength(3)
  })

  it('règle le retard pour l’école et la catégorie choisies', async () => {
    render(<PunctualityView language="fr" school="NCBS" initialPersonnelType="administration" canManagePolicy />)
    await screen.findByLabelText('Indicateurs de ponctualité')
    expect((await screen.findByLabelText('Heure de début de journée')).value).toBe('08:00')
    fireEvent.change(screen.getByLabelText('Heure de début de journée'), { target: { value: '07:30' } })
    fireEvent.change(screen.getByLabelText('Délai de grâce en minutes'), { target: { value: '15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer pour NCBS · Administration' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true))
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(patch[1].body)).toEqual({ school: 'NCBS', personnelType: 'administration', standardStart: '07:30', graceMinutes: 15 })
  })

  it('enseignants de NCIL : heure fixe des permanents, minutes avant le cours des vacataires', async () => {
    render(<PunctualityView language="fr" school="NCIL" initialPersonnelType="collaborator" canManagePolicy />)
    await screen.findByLabelText('Délai de grâce en minutes')
    // Par défaut : permanents au début du cours, pas de champ d'heure.
    expect(screen.queryByLabelText('Heure d’arrivée des permanents')).toBeNull()
    expect(screen.getByText(/Permanents : début du cours · Vacataires : début du cours/)).toBeTruthy()
    // Permanents : heure fixe 07:10 ; vacataires : 10 min avant leur cours.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Heure d’arrivée fixe' }))
    fireEvent.change(screen.getByLabelText('Heure d’arrivée des permanents'), { target: { value: '07:10' } })
    fireEvent.change(screen.getByLabelText('Minutes de pointage avant le cours des vacataires'), { target: { value: '10' } })
    expect(screen.getByText(/permanents attendus à 07:10 ; un vacataire qui a cours à 10:00 doit pointer avant 09:50/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer pour NCIL · Collaborateur' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true))
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(patch[1].body)).toEqual(expect.objectContaining({
      school: 'NCIL', personnelType: 'collaborator', standardStart: '07:10', leadMinutes: 10, permanentFixedStart: true,
    }))
  })

  it('sans droit : pas de réglage', async () => {
    render(<PunctualityView language="fr" school="NCIL" canManagePolicy={false} />)
    await screen.findByLabelText('Indicateurs de ponctualité')
    expect(screen.queryByLabelText('Délai de grâce en minutes')).toBeNull()
  })
})

describe('Module Primes', () => {
  // Les montants sont formates avec une espace insecable fine (fr-FR).
  const text = (node) => node.textContent.replace(/[\u202f\u00a0]/g, ' ')
  const nextStep = () => fireEvent.click(screen.getByRole('button', { name: 'Choisir les enseignants' }))
  const pick = (name) => screen.getByRole('checkbox', { name: `${name} sera primé(e)` })
  const rowOf = (name) => pick(name).closest('li')
  const calls = (method) => fetchMock.mock.calls.filter(([url, init]) => url.startsWith('/api/rh/bonuses/') && init?.method === method)

  it('ponctualité : les éligibles sont cochés « Sera primé(e) », les autres expliqués', async () => {
    render(<BonusesView language="fr" school="NCIL" canManage />)
    await screen.findByRole('radio', { name: /Ponctualité/ })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choisir les enseignants' }).disabled).toBe(false))
    nextStep()
    expect(pick('ALPHA ONE').checked).toBe(true)
    expect(within(rowOf('ALPHA ONE')).getByText('Sera primé(e)')).toBeTruthy()
    expect(within(rowOf('ALPHA ONE')).getByText('Éligible : 100 % ponctuel')).toBeTruthy()
    // BETA a deja sa prime de ponctualite ce mois : case bloquee.
    expect(pick('BETA TWO').disabled).toBe(true)
    expect(within(rowOf('BETA TWO')).getByText('Déjà primé(e)')).toBeTruthy()
    expect(within(rowOf('GAMMA THREE')).getByText('Non éligible : 1 absence(s) non justifiée(s)')).toBeTruthy()
    expect(within(rowOf('DELTA FOUR')).getByText('Non éligible : 75 % (< 90 %)')).toBeTruthy()
    expect(pick('GAMMA THREE').checked).toBe(false)
    // Le personnel hors emploi du temps n'apparait qu'a la demande.
    expect(screen.queryByRole('checkbox', { name: 'EPSILON AGENT sera primé(e)' })).toBeNull()
    fireEvent.click(screen.getByLabelText('Inclure tout le personnel'))
    expect(pick('EPSILON AGENT')).toBeTruthy()
    expect(text(screen.getByRole('status'))).toContain('1 enseignant(s) seront primé(s) · 15 000 FCFA')
  })

  it('cocher un enseignant non éligible demande un montant, puis vérification et validation', async () => {
    render(<BonusesView language="fr" school="NCIL" canManage />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choisir les enseignants' }).disabled).toBe(false))
    nextStep()
    fireEvent.click(pick('GAMMA THREE'))
    expect(within(rowOf('GAMMA THREE')).getByText('Sera primé(e)')).toBeTruthy()
    expect(screen.getByText('1 montant(s) à compléter')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Vérifier' }).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Montant pour GAMMA THREE'), { target: { value: '7500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier' }))
    expect(screen.getByRole('columnheader', { name: 'Seront primés (2)' })).toBeTruthy()
    expect(screen.getByText('22 500 FCFA')).toBeTruthy()
    // Retour en arriere vers la selection, sans rien perdre.
    fireEvent.click(screen.getByRole('button', { name: 'Modifier la sélection' }))
    expect(pick('GAMMA THREE').checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier' }))
    fireEvent.click(screen.getByRole('button', { name: 'Valider 2 prime(s)' }))
    expect(await screen.findByRole('heading', { name: /^2 prime\(s\) enregistrée\(s\) · 22.500 FCFA$/ })).toBeTruthy()
    const items = JSON.parse(calls('POST')[0][1].body).items
    expect(items.map((item) => [item.staffCode, item.amount, item.bonusType, item.title, item.awardedOn])).toEqual([
      ['A', '15000', 'PUNCTUALITY', 'Prime de ponctualité 2026-10', '2026-10-31'],
      ['C', '7500', 'PUNCTUALITY', 'Prime de ponctualité 2026-10', '2026-10-31'],
    ])
    // Revenir en arriere : les primes creees sont retirees.
    fireEvent.click(screen.getByRole('button', { name: 'Annuler cette attribution' }))
    expect(await screen.findByRole('heading', { name: 'Attribution annulée' })).toBeTruthy()
    expect(calls('DELETE')[0][0]).toBe('/api/rh/bonuses/?ids=100,101')
  })

  it('prime de performance : rechercher un enseignant et le cocher', async () => {
    render(<BonusesView language="fr" school="NCIL" canManage />)
    fireEvent.click(await screen.findByRole('radio', { name: /Performance/ }))
    expect(screen.getByRole('button', { name: 'Choisir les enseignants' }).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Intitulé de la prime'), { target: { value: 'Projet pédagogique' } })
    fireEvent.change(screen.getByLabelText('Montant par enseignant (FCFA)'), { target: { value: '20000' } })
    nextStep()
    expect(text(screen.getByRole('status'))).toContain('0 enseignant(s) seront primé(s)')
    fireEvent.change(screen.getByLabelText('Rechercher un enseignant à primer'), { target: { value: 'gamma' } })
    expect(screen.queryByRole('checkbox', { name: 'ALPHA ONE sera primé(e)' })).toBeNull()
    fireEvent.click(pick('GAMMA THREE'))
    expect(screen.getByLabelText('Montant pour GAMMA THREE').value).toBe('20000')
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier' }))
    fireEvent.click(screen.getByRole('button', { name: 'Valider 1 prime(s)' }))
    await screen.findByRole('heading', { name: /^1 prime\(s\) enregistrée\(s\) · 20.000 FCFA$/ })
    expect(JSON.parse(calls('POST')[0][1].body).items).toEqual([expect.objectContaining({ staffCode: 'C', bonusType: 'PERFORMANCE', title: 'Projet pédagogique', amount: '20000' })])
    // « Voir dans l'historique » : la prime precise est deja filtree.
    fireEvent.click(screen.getByRole('button', { name: 'Voir dans l’historique' }))
    expect(await screen.findByRole('tab', { name: 'Historique et recherche', selected: true })).toBeTruthy()
    expect(await screen.findByText(/1 prime\(s\) · 1 bénéficiaire\(s\)/)).toBeTruthy()
  })

  it('historique : rechercher une prime particulière, puis un enseignant', async () => {
    render(<BonusesView language="fr" school="NCIL" canManage />)
    fireEvent.click(await screen.findByRole('tab', { name: 'Historique et recherche' }))
    expect(await screen.findByText('3 prime(s) · 3 bénéficiaire(s) · 55 000 FCFA')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Rechercher une prime particulière'), { target: { value: 'Projet sciences' } })
    expect(await screen.findByText('2 prime(s) · 2 bénéficiaire(s) · 40 000 FCFA')).toBeTruthy()
    expect(fetchMock.mock.calls.some(([url]) => url.includes('title=Projet+sciences'))).toBe(true)
    // Une seule prime : son detail est deplie (beneficiaires).
    expect(screen.getByText('Expo sciences')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Réinitialiser les filtres' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Période' }), { target: { value: 'year:2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Liste' }))
    fireEvent.click((await screen.findAllByRole('button', { name: /ALPHA ONE/ }))[0])
    expect(await screen.findByText('2 prime(s) · 1 bénéficiaire(s) · 25 000 FCFA')).toBeTruthy()
    expect(screen.getByText('Remplacement')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retirer le filtre enseignant' }))
    expect(await screen.findByText('4 prime(s) · 3 bénéficiaire(s) · 60 000 FCFA')).toBeTruthy()
  })

  it('retirer une prime de l’historique, puis revenir en arrière', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const notices = []
    const listener = (event) => notices.push(event.detail)
    window.addEventListener('ncil-notify', listener)
    render(<BonusesView language="fr" school="NCIL" canManage />)
    fireEvent.click(await screen.findByRole('tab', { name: 'Historique et recherche' }))
    await screen.findByText('3 prime(s) · 3 bénéficiaire(s) · 55 000 FCFA')
    fireEvent.click(screen.getByRole('button', { name: 'Liste' }))
    fireEvent.click(screen.getByRole('button', { name: 'Retirer la prime de DELTA FOUR' }))
    expect(await screen.findByText('2 prime(s) · 2 bénéficiaire(s) · 35 000 FCFA')).toBeTruthy()
    expect(calls('DELETE')[0][0]).toBe('/api/rh/bonuses/?ids=52')
    expect(notices.at(-1)).toMatchObject({ text: 'Prime retirée : DELTA FOUR · Projet sciences.', undoLabel: 'Annuler' })
    await act(async () => { notices.at(-1).undo() })
    await waitFor(() => expect(JSON.parse(calls('POST')[0][1].body).items[0]).toMatchObject({ staffCode: 'D', title: 'Projet sciences', amount: '20000.00' }))
    expect(await screen.findByText('3 prime(s) · 3 bénéficiaire(s) · 55 000 FCFA')).toBeTruthy()
    window.removeEventListener('ncil-notify', listener)
  })

  it('lecture seule sans droit : historique seulement, sans retrait', async () => {
    render(<BonusesView language="fr" school="NCIL" canManage={false} />)
    expect(await screen.findByText('3 prime(s) · 3 bénéficiaire(s) · 55 000 FCFA')).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'Attribuer des primes' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Retirer la prime/ })).toBeNull()
  })
})
