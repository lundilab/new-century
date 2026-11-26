import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SalaryView } from '../Salary.jsx'
import { buildSalaryReportHtml } from '../utils/salaryReport.js'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const initialPayroll = {
  department: 'NCIL',
  departmentName: 'NCIL',
  month: '2026-10',
  total: 2,
  rows: [
    {
      id: 1,
      code: 'P-01',
      name: 'Permanent Test',
      department: 'NCIL',
      personnelType: 'collaborator',
      employment: 'permanent',
      active: true,
      salary: { amount: '325000.00', approved: false },
      revisions: [],
      bonuses: [],
      bonusTotal: '0',
    },
    {
      id: 2,
      code: 'V-01',
      name: 'Vacataire Test',
      department: 'NCIL',
      personnelType: 'collaborator',
      employment: 'vacataire',
      active: true,
      salary: null,
      revisions: [],
      bonuses: [],
      bonusTotal: '0',
    },
  ],
}

const withSessionCalculation = () => ({
  ...initialPayroll,
  rows: initialPayroll.rows.map((row) => row.code === 'V-01' ? {
    ...row,
    payRate: { amount: '1700.00', effectiveFrom: '2026-10-01' },
    calculation: {
      status: 'ready',
      amount: '3400.00',
      scheduledHours: 4,
      workedHours: 2,
      justifiedHours: 1,
      unpaidHours: 2,
    },
  } : row),
})

const sheetDay = (date, extra = {}) => ({
  date, weekday: (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7, scans: [], status: 'OFF', expected: false,
  firstLesson: '', lessons: 0, paidHours: 0, justifiedHours: 0, missedSessions: 0, lateMinutes: 0, workedMinutes: null, notes: [], ...extra,
})
const sheetFor = (months) => ({
  staff: { code: 'V-01', name: 'Vacataire Test', department: 'NCIL', personnelType: 'collaborator', employment: 'vacataire', hourly: true, active: true },
  months: months.map((month) => ({
    month, attendanceAvailable: true, evaluatedUntil: `${month}-19`, timetableMode: true,
    days: [
      sheetDay(`${month}-05`, { scans: ['07:20', '15:45'], status: 'PRESENT', expected: true, lessons: 2, paidHours: 2, workedMinutes: 505 }),
      sheetDay(`${month}-06`, { status: 'ABSENT', expected: true, lessons: 2, paidHours: 0, missedSessions: 2, notes: ['Absent — cours attendu.'] }),
    ],
    totals: { punchedDays: 1, expectedDays: 2, absentDays: 1, justifiedDays: 0, lateDays: 0, scheduledHours: 4, paidHours: 2, justifiedHours: 0, missedSessions: 2, hoursOnSite: 8.4 },
    payRate: { amount: '1700.00', effectiveFrom: '2026-10-01' },
    salary: null,
    calculation: { status: 'ready', amount: '3400.00', workedHours: 2 },
    formula: { type: 'hourly', hours: 2, rate: '1700.00' },
    amount: '3400.00',
    bonuses: [],
  })),
  total: { amount: String(3400 * months.length), monthsWithAmount: months.length, paidHours: 2 * months.length, absentDays: months.length, hoursOnSite: 8.4 * months.length },
})

describe('Module Salaire', () => {
  let fetchMock
  let payroll

  beforeEach(() => {
    payroll = initialPayroll
    fetchMock = vi.fn(async (url, init) => {
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
      if (url === '/api/auth/csrf/') return json({ csrfToken: 'token' })
      if (url === '/api/rh/salary/rates/' && init?.method === 'POST') {
        payroll = withSessionCalculation()
        return json({ payRate: { amount: '1700.00' } }, 201)
      }
      if (url === '/api/rh/salary/validate/' && init?.method === 'POST') {
        const { rows } = JSON.parse(init.body)
        payroll = {
          ...payroll,
          rows: payroll.rows.map((row) => {
            const validated = rows.find((item) => item.staffCode === row.code)
            return validated ? {
              ...row,
              salary: { amount: validated.amount, workedHours: validated.workedHours, approved: true },
            } : row
          }),
        }
        return json({ validated: rows.length })
      }
      if (url === '/api/rh/salary/' && init?.method === 'POST') {
        return json({ salary: { amount: '180000.00', approved: false } }, 201)
      }
      if (url.startsWith('/api/rh/salary/sheet/')) {
        const months = new URL(url, 'http://localhost').searchParams.get('months').split(',')
        return json(sheetFor(months))
      }
      if (url.startsWith('/api/rh/salary/')) return json(payroll)
      return json({ error: 'Endpoint inconnu' }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  it('présente les heures travaillées et le salaire fixe sans justification', async () => {
    payroll = withSessionCalculation()
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)

    const permanentRow = await screen.findByRole('row', { name: /Permanent Test/ })
    const casualRow = screen.getByRole('row', { name: /Vacataire Test/ })
    expect(within(permanentRow).getByLabelText('Salaire de Permanent Test')).toBeTruthy()
    expect(within(casualRow).getByText('2')).toBeTruthy()
    expect(within(casualRow).getByText(/4 prévues · 1 justifiée/)).toBeTruthy()
    expect(within(casualRow).getByText(/3.400 FCFA/)).toBeTruthy()
    expect(screen.queryByText(/Collaborateurs à analyser/)).toBeNull()
    expect(screen.queryByLabelText(/Justification/)).toBeNull()
    expect(screen.getByLabelText('Mois de paie').value).toBe('2026-10')
  })

  it('enregistre un salaire mensuel fixe sans demander de justification', async () => {
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    const row = await screen.findByRole('row', { name: /Permanent Test/ })

    fireEvent.change(within(row).getByLabelText('Salaire de Permanent Test'), { target: { value: '350000' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Enregistrer' }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/rh/salary/' && init?.method === 'POST')).toBe(true))
    const [, options] = fetchMock.mock.calls.find(([url, init]) => url === '/api/rh/salary/' && init?.method === 'POST')
    expect(JSON.parse(options.body)).toEqual({
      staffCode: 'P-01',
      department: 'NCIL',
      month: '2026-10',
      amount: '350000',
      workedHours: null,
    })
  })

  it('enregistre un taux horaire sans justification', async () => {
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    const row = await screen.findByRole('row', { name: /Vacataire Test/ })

    fireEvent.change(within(row).getByLabelText('Taux horaire de Vacataire Test'), { target: { value: '1700' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Enregistrer le taux' }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/rh/salary/rates/' && init?.method === 'POST')).toBe(true))
    const [, options] = fetchMock.mock.calls.find(([url, init]) => url === '/api/rh/salary/rates/' && init?.method === 'POST')
    expect(JSON.parse(options.body)).toEqual({
      staffCode: 'V-01',
      department: 'NCIL',
      effectiveFrom: '2026-10-01',
      amount: '1700',
    })
  })

  it('valide et enregistre globalement le fixe et les heures travaillées', async () => {
    payroll = withSessionCalculation()
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    await screen.findByRole('row', { name: /Vacataire Test/ })

    fireEvent.click(screen.getByRole('button', { name: 'Valider les 2 salaires affichés' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/rh/salary/validate/' && init?.method === 'POST')).toBe(true))

    const [, options] = fetchMock.mock.calls.find(([url, init]) => url === '/api/rh/salary/validate/' && init?.method === 'POST')
    expect(JSON.parse(options.body)).toEqual({
      department: 'NCIL',
      month: '2026-10',
      rows: [
        { staffCode: 'P-01', amount: '325000', workedHours: null },
        { staffCode: 'V-01', amount: '3400', workedHours: 2 },
      ],
    })
    expect(await screen.findByText('2 salaire(s) enregistré(s) et validé(s) pour 2026-10.')).toBeTruthy()
    await waitFor(() => expect(screen.getAllByText('Validé')).toHaveLength(2))
  })

  it('filtre les statuts et permet de choisir une fiche individuelle', async () => {
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" />)
    await screen.findByRole('row', { name: /Permanent Test/ })

    const statusGroup = screen.getByRole('group', { name: 'Filtrer par statut' })
    const permanentButton = screen.getByRole('button', { name: 'Permanent' })
    fireEvent.click(permanentButton)
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.includes('employment=permanent'))).toBe(true))
    expect(permanentButton.getAttribute('aria-pressed')).toBe('true')

    const selection = screen.getByRole('combobox', { name: 'Collaborateur à imprimer' })
    fireEvent.change(selection, { target: { value: 'P-01' } })
    expect(screen.getByRole('button', { name: 'Fiche individuelle' })).toBeTruthy()
    expect(statusGroup).toBeTruthy()
  })

  it('compare plusieurs mois et ouvre la fiche de paie au clic', async () => {
    payroll = withSessionCalculation()
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" />)
    await screen.findByRole('row', { name: /Vacataire Test/ })

    fireEvent.change(screen.getByLabelText('Mois à ajouter'), { target: { value: '2026-11' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter le mois' }))
    await waitFor(() => expect(screen.getAllByText('2 collaborateur(s) actif(s)')).toHaveLength(2))

    const row = screen.getByRole('row', { name: /Vacataire Test/ })
    fireEvent.click(within(row).getByRole('button', { name: 'Ouvrir la fiche de paie de Vacataire Test' }))
    const dialog = await screen.findByRole('dialog', { name: 'Vacataire Test' })
    await within(dialog).findByRole('article', { name: 'octobre 2026' })
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/api/rh/salary/sheet/') && url.includes('months=2026-10%2C2026-11'))).toBe(true)
    expect(within(dialog).getByRole('article', { name: 'novembre 2026' })).toBeTruthy()
    // Calcul expliqué : heures × taux = montant, et total des deux mois.
    expect(within(dialog).getAllByText((_, node) => node?.tagName === 'P' && /2 h × 1\s700 FCFA = 3\s400 FCFA/.test(node.textContent))).toHaveLength(2)
    expect(within(dialog).getByText('Total sur 2 mois')).toBeTruthy()
    expect(within(dialog).getAllByText('1 jour(s)').length).toBeGreaterThan(0)
  })

  it('fiche de paie : pointages compacts ou détaillés, ajout et retrait de mois', async () => {
    payroll = withSessionCalculation()
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" />)
    const row = await screen.findByRole('row', { name: /Vacataire Test/ })
    fireEvent.click(within(row).getByRole('button', { name: 'Ouvrir la fiche de paie de Vacataire Test' }))
    const dialog = await screen.findByRole('dialog', { name: 'Vacataire Test' })
    await within(dialog).findByRole('article', { name: 'octobre 2026' })
    expect(within(dialog).getByText('07:20')).toBeTruthy()
    expect(within(dialog).queryByText('15:45')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Détaillée' }))
    expect(within(dialog).getByText('15:45')).toBeTruthy()
    expect(within(dialog).getByText((_, node) => node?.tagName === 'LI' && node.textContent === '06/10/2026 : Absent — cours attendu.')).toBeTruthy()

    fireEvent.change(within(dialog).getByLabelText('Mois à associer'), { target: { value: '2026-09' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ajouter' }))
    await within(dialog).findByRole('article', { name: 'septembre 2026' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retirer 2026-09' }))
    await waitFor(() => expect(within(dialog).queryByRole('article', { name: 'septembre 2026' })).toBeNull())
  })

  it('génère une fiche individuelle avec le mois et les heures réellement travaillées', () => {
    const report = buildSalaryReportHtml({
      school: 'NCIL',
      personnelType: 'collaborator',
      month: '2026-10',
      individual: true,
      rows: [{
        ...initialPayroll.rows[1],
        payRate: { amount: '1700.00' },
        calculation: {
          status: 'ready',
          amount: '3400.00',
          scheduledHours: 4,
          workedHours: 2,
          justifiedHours: 1,
          unpaidHours: 2,
        },
      }],
      printedAt: new Date('2026-11-01T10:00:00Z'),
    })

    expect(report).toContain('<title>Fiche de salaire</title>')
    expect(report).toContain('A4 portrait')
    expect(report).toContain('2026-10')
    expect(report).toContain('Vacataire Test')
    expect(report).toContain('2 h travaillée(s) × 1 700 FCFA / h')
    expect(report).toContain('Heures non payées')
  })
})
