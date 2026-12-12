import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SalaryView } from '../Salary.jsx'
import { buildSalaryReportHtml } from '../utils/salaryReport.js'
import { buildSalarySheetHtml } from '../utils/salarySheetPdf.js'
import * as printUtils from '../utils/timetablePrint.js'
import * as XLSX from 'xlsx'

vi.mock('xlsx', async (importOriginal) => ({
  ...(await importOriginal()),
  writeFile: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const initialPayroll = {
  department: 'NCIL',
  departmentName: 'NCIL',
  month: '2026-10',
  total: 2,
  deductionEnabled: false,
  prorataEnabled: true,
  arrearsEnabled: true,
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
  let defaults

  beforeEach(() => {
    defaults = [
      ['collaborator', 'permanent', 'monthly'], ['collaborator', 'vacataire', 'hourly'], ['administration', '', 'monthly'],
      ['driver', '', 'monthly'], ['cleaning', 'permanent', 'monthly'], ['cleaning', 'vacataire', 'monthly'],
    ].map(([personnelType, employment, kind]) => ({ personnelType, employment, kind, amount: null, staffCount: 1 }))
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
      if (url === '/api/rh/salary/account/') {
        const body = JSON.parse(init.body)
        payroll = { ...payroll, rows: payroll.rows.map((row) => row.code === body.staffCode ? { ...row, bankAccount: body.account } : row) }
        return json({ bankAccount: body.account })
      }
      if (url === '/api/rh/salary/policy/' && init?.method === 'POST') {
        const body = JSON.parse(init.body)
        payroll = { ...payroll, ...body }
        payroll.deductionRate = payroll.deductionEnabled ? '5.5' : null
        return json({
          deductionEnabled: payroll.deductionEnabled,
          deductionRate: payroll.deductionRate,
          prorataEnabled: payroll.prorataEnabled,
          arrearsEnabled: payroll.arrearsEnabled,
          absenceDivisor: payroll.absenceDivisor,
        })
      }
      if (url === '/api/rh/salary/arrears/') {
        const body = JSON.parse(init.body)
        payroll = { ...payroll, rows: payroll.rows.map((row) => row.code === body.staffCode ? { ...row, arrears: { amount: body.amount, reason: '' } } : row) }
        return json({ arrears: { amount: body.amount } })
      }
      if (url.startsWith('/api/rh/salary/defaults/')) {
        if (init?.method === 'POST') {
          const body = JSON.parse(init.body)
          defaults = defaults.map((item) => item.personnelType === body.personnelType && item.employment === body.employment ? { ...item, amount: body.amount } : item)
        }
        return json({ department: 'NCIL', defaults })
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
    expect(within(casualRow).getByText('2 h')).toBeTruthy()
    expect(within(casualRow).getByText(/4 prévues · 1 justifiée/)).toBeTruthy()
    // Salaire du mois et total à payer (sans arriérés : même montant).
    expect(within(casualRow).getAllByText(/3.400 FCFA/)).toHaveLength(2)
    expect(screen.queryByText(/Collaborateurs à analyser/)).toBeNull()
    expect(screen.queryByLabelText(/Justification/)).toBeNull()
    expect(screen.getByLabelText('Mois de paie').value).toBe('2026-10')
  })

  it('met à jour le salaire permanent en déduisant les absences de la base de 12 unités', async () => {
    payroll = {
      ...initialPayroll,
      rows: initialPayroll.rows.map((row) => row.code === 'P-01' ? {
        ...row,
        salary: { amount: '220000.00', baseAmount: '220000.00', approved: true },
        fixedAmount: '220000.00',
        outdated: true,
        prorata: {
          applicable: true,
          applied: true,
          expectedDays: 13,
          absentDays: 1,
          payableDays: 11,
          denominatorDays: 12,
          factor: '0.9166666666666666666666666667',
        },
      } : row),
    }
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    const row = await screen.findByRole('row', { name: /Permanent Test/ })

    expect(within(row).getByLabelText('Salaire de Permanent Test').value).toBe('220000.00')
    expect(within(row).getByText(/payer après prorata/).textContent).toMatch(/201[\s\u202f]666,67 FCFA/)
    expect(within(row).getAllByText(/201[\s\u202f]666,67 FCFA/)).toHaveLength(2)
    expect(within(row).getByText(/11\/12 unité\(s\) salariale\(s\) retenue\(s\)/)).toBeTruthy()
  })

  it('affiche le salaire mensuel de base séparément du salaire à payer', async () => {
    payroll = {
      ...initialPayroll,
      rows: initialPayroll.rows.map((row) => row.code === 'P-01' ? {
        ...row,
        salary: { amount: '183333.33', baseAmount: '200000.00', approved: true },
        fixedAmount: '200000.00',
        payableAmount: '183333.33',
        prorata: { applicable: true, applied: true, absentDays: 1, expectedDays: 13, payableDays: 11, denominatorDays: 12 },
      } : row),
    }
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" />)
    const row = await screen.findByRole('row', { name: /Permanent Test/ })

    expect(row.cells[5].textContent).toContain('200\u202f000 FCFA')
    expect(row.cells[5].textContent).toContain('183\u202f333,33 FCFA')
    expect(row.cells[7].textContent).toContain('183\u202f333,33 FCFA')
  })

  it('affiche le prorata administratif sur une base de 20 unités', async () => {
    payroll = {
      ...initialPayroll,
      rows: initialPayroll.rows.map((row) => row.code === 'P-01' ? {
        ...row,
        personnelType: 'administration',
        employment: 'permanent',
        salary: { amount: '209000.00', baseAmount: '220000.00', approved: true },
        fixedAmount: '220000.00',
        payableAmount: '209000.00',
        prorata: { applicable: true, applied: true, absentDays: 1, expectedDays: 22, payableDays: 19, denominatorDays: 20 },
      } : row),
    }
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" />)
    const row = await screen.findByRole('row', { name: /Permanent Test/ })

    expect(row.cells[5].textContent).toContain('220\u202f000 FCFA')
    expect(row.cells[5].textContent).toContain('209\u202f000 FCFA')
    expect(within(row).getByText(/19\/20 unité\(s\) salariale\(s\) retenue\(s\)/)).toBeTruthy()
  })

  it('imprime le salaire mensuel inchangé et distingue le salaire à payer après prorata', () => {
    const report = buildSalaryReportHtml({
      fr: true,
      school: 'NCIL',
      personnelType: 'collaborator',
      month: '2026-10',
      rows: [{
        ...initialPayroll.rows[0],
        salary: { amount: '183333.33', baseAmount: '200000.00', approved: true },
        fixedAmount: '200000.00',
        payableAmount: '183333.33',
        prorata: { applicable: true, applied: true, absentDays: 1, expectedDays: 13, payableDays: 11, denominatorDays: 12 },
      }],
    })

    expect(report).toContain('<td class="amount">200\u202f000 FCFA<small>Salaire à payer après prorata : 183\u202f333,33 FCFA</small>')
    expect(report).toContain('Salaires à payer 183\u202f333,33 FCFA')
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
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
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

  it('masque les jours absents à l’impression sans désactiver le prorata', async () => {
    const printSpy = vi.spyOn(printUtils, 'printHtml').mockImplementation(() => null)
    payroll = {
      ...initialPayroll,
      prorataEnabled: false,
      rows: initialPayroll.rows.map((row) => row.code === 'P-01'
        ? { ...row, prorata: { applicable: true, absentDays: 4, expectedDays: 22 } }
        : row),
    }
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    await screen.findByRole('row', { name: /Permanent Test/ })

    const checkbox = screen.getByRole('checkbox', { name: 'Afficher le nombre de jours absents dans le relevé imprimé' })
    expect(checkbox.checked).toBe(true)
    expect(screen.getByRole('checkbox', { name: 'Déduire les absences non régularisées du salaire à payer' }).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Imprimer le global' }))
    expect(printSpy.mock.calls[0][0]).toContain('Abs. non rég.')
    expect(printSpy.mock.calls[0][0]).toContain('>4<')

    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: 'Imprimer le global' }))

    expect(printSpy).toHaveBeenCalledTimes(2)
    expect(printSpy.mock.calls[1][0]).not.toContain('Abs. non rég.')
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

  it('permet de télécharger en PDF la visualisation du collaborateur', async () => {
    payroll = withSessionCalculation()
    const printSpy = vi.spyOn(printUtils, 'printHtml').mockImplementation(() => null)
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" />)
    const row = await screen.findByRole('row', { name: /Vacataire Test/ })
    fireEvent.click(within(row).getByRole('button', { name: 'Ouvrir la fiche de paie de Vacataire Test' }))
    const dialog = await screen.findByRole('dialog', { name: 'Vacataire Test' })
    await within(dialog).findByRole('article', { name: 'octobre 2026' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Télécharger le PDF' }))

    expect(printSpy).toHaveBeenCalledOnce()
    expect(printSpy.mock.calls[0][0]).toContain('Vacataire Test')
    expect(printSpy.mock.calls[0][0]).toContain('octobre 2026')
    expect(printSpy.mock.calls[0][1]).toBe(document)
  })

  it('exporte la fiche de paie en Excel avec le résumé et les pointages journaliers', async () => {
    payroll = withSessionCalculation()
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" />)
    const row = await screen.findByRole('row', { name: /Vacataire Test/ })
    fireEvent.click(within(row).getByRole('button', { name: 'Ouvrir la fiche de paie de Vacataire Test' }))
    const dialog = await screen.findByRole('dialog', { name: 'Vacataire Test' })
    await within(dialog).findByRole('article', { name: 'octobre 2026' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Télécharger Excel' }))

    await waitFor(() => expect(XLSX.writeFile).toHaveBeenCalledOnce())
    const [workbook, filename] = XLSX.writeFile.mock.calls[0]
    expect(filename).toBe('salaire-V-01-2026-10-2026-10.xlsx')
    expect(workbook.SheetNames).toEqual(['Résumé', '2026-10'])
    expect(XLSX.utils.sheet_to_json(workbook.Sheets['Résumé'], { header: 1 })[7][0]).toBe('2026-10')
    const dailyRows = XLSX.utils.sheet_to_json(workbook.Sheets['2026-10'], { header: 1 })
    expect(dailyRows[1]).toEqual(['2026-10-05', '07:20', 'Présent', 2, 2, expect.any(Number), ''])
    expect(dailyRows[1][5]).toBeCloseTo(8.4167, 3)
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

  it('retire le statut des rapports imprimés du service d’entretien', () => {
    const row = {
      name: 'Agent entretien',
      code: 'NC3-241',
      personnelType: 'cleaning',
      employment: 'vacant',
      hourly: true,
      bankAccount: '123456789',
      payableAmount: '1000',
      calculation: { status: 'ready', amount: '1000', workedHours: 1, basis: 'presence' },
    }
    const report = buildSalaryReportHtml({
      school: 'NCIL',
      personnelType: 'cleaning',
      employment: 'vacant',
      month: '2026-10',
      rows: [row],
      includeAbsentDays: false,
      includeDeduction: false,
      includeArrears: false,
    })
    const individualReport = buildSalaryReportHtml({
      school: 'NCIL',
      personnelType: 'cleaning',
      employment: 'vacant',
      month: '2026-10',
      rows: [row],
      individual: true,
      includeAbsentDays: false,
      includeDeduction: false,
      includeArrears: false,
    })
    const salarySheet = buildSalarySheetHtml({
      school: 'NCIL',
      data: {
        staff: { name: row.name, code: row.code, personnelType: 'cleaning', employment: 'vacant', hourly: true },
        months: [],
        total: { amount: '0', paidHours: 0, absentDays: 0, hoursOnSite: 0 },
      },
    })

    for (const html of [report, individualReport, salarySheet]) {
      expect(html).not.toContain('Statut</th>')
      expect(html).not.toContain('<span>Statut</span>')
      expect(html).not.toContain('Vacant')
    }
    expect(report).toContain('N° de compte')
    expect(salarySheet).toContain('Service d’entretien')
  })

  it('génère le PDF de visualisation avec les mois et le niveau de détail sélectionnés', () => {
    const data = sheetFor(['2026-10', '2026-11'])
    data.staff.name = 'Vacataire <Test>'
    const report = buildSalarySheetHtml({
      data,
      school: 'NCIL',
      detailed: true,
      printedAt: new Date('2026-11-01T10:00:00Z'),
    })

    expect(report).toContain('<title>Fiche de paie - Vacataire &lt;Test&gt;</title>')
    expect(report).toContain('Total sur 2 mois')
    expect(report).toContain('octobre 2026')
    expect(report).toContain('novembre 2026')
    expect(report).toContain('15:45')
    expect(report).toContain('Temps sur site')
    expect(report).toContain('Absent — cours attendu.')
  })

  it('imprime la règle de calcul du permanent avec déduction des absences', () => {
    const report = buildSalarySheetHtml({
      school: 'NCIL',
      data: {
        staff: { code: 'P-01', name: 'Permanent Test', department: 'NCIL', personnelType: 'collaborator', employment: 'permanent', hourly: false },
        months: [{
          month: '2026-10',
          attendanceAvailable: true,
          evaluatedUntil: '2026-10-31',
          timetableMode: false,
          days: [],
          totals: { punchedDays: 26, expectedDays: 13, absentDays: 1, lateDays: 0, hoursOnSite: 0 },
          formula: { type: 'fixed', baseAmount: '200000.00', prorataEnabled: true, prorataApplied: true, payableDays: 11, denominatorDays: 12 },
          prorata: { applicable: true, absentDays: 1, expectedDays: 13, payableDays: 11, denominatorDays: 12 },
          amount: '183333.33',
          totalAmount: '183333.33',
          arrearsEnabled: true,
          bonuses: [],
        }],
        total: { amount: '183333.33', monthsWithAmount: 1, paidHours: 0, absentDays: 1, hoursOnSite: 0 },
      },
    })

    expect(report).toContain('200 000 FCFA × 11/12 = 183 333,33 FCFA (12 unités maximum, diminuées des absences non régularisées)')
  })

  it('imprime le prorata de l’administration sur une base de 20 unités', () => {
    const report = buildSalarySheetHtml({
      school: 'NCIL',
      data: {
        staff: { code: 'A-01', name: 'Administration Test', department: 'NCIL', personnelType: 'administration', employment: 'permanent', hourly: false },
        months: [{
          month: '2026-10',
          attendanceAvailable: true,
          evaluatedUntil: '2026-10-31',
          timetableMode: false,
          days: [],
          totals: { punchedDays: 21, expectedDays: 22, absentDays: 1, lateDays: 0, hoursOnSite: 0 },
          formula: { type: 'fixed', baseAmount: '220000.00', prorataEnabled: true, prorataApplied: true, payableDays: 19, denominatorDays: 20 },
          prorata: { applicable: true, absentDays: 1, expectedDays: 22, payableDays: 19, denominatorDays: 20 },
          amount: '209000.00',
          totalAmount: '209000.00',
          arrearsEnabled: true,
          bonuses: [],
        }],
        total: { amount: '209000.00', monthsWithAmount: 1, paidHours: 0, absentDays: 1, hoursOnSite: 0 },
      },
    })

    expect(report).toContain('220 000 FCFA × 19/20 = 209 000 FCFA (20 unités maximum, diminuées des absences non régularisées)')
  })

  it('salaire par défaut par catégorie : enregistré, puis pré-remplit le salaire fixe', async () => {
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    await screen.findByRole('row', { name: /Permanent Test/ })
    expect(screen.queryByText(/grade/i)).toBeNull()
    // Une ligne par catégorie ET statut, salaire mensuel ou taux horaire.
    expect(screen.getByLabelText('Montant par défaut Collaborateur · Permanent')).toBeTruthy()
    expect(screen.getByLabelText('Montant par défaut Collaborateur · Vacataire').closest('tr').textContent).toContain('Taux horaire')
    expect(screen.getByLabelText('Montant par défaut Service d’entretien · Vacant')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Montant par défaut Administration'), { target: { value: '150000' } })
    const adminRow = screen.getByLabelText('Montant par défaut Administration').closest('tr')
    fireEvent.click(within(adminRow).getByRole('button', { name: 'Enregistrer Administration' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/rh/salary/defaults/' && init?.method === 'POST')).toBe(true))
    const post = fetchMock.mock.calls.find(([url, init]) => url === '/api/rh/salary/defaults/' && init?.method === 'POST')
    expect(JSON.parse(post[1].body)).toEqual({ department: 'NCIL', personnelType: 'administration', employment: '', amount: '150000' })
  })

  it('le salaire fixe du mois est pré-rempli avec le salaire par défaut', async () => {
    payroll = { ...initialPayroll, rows: initialPayroll.rows.map((row) => row.code === 'P-01' ? { ...row, salary: null, defaultAmount: '300000.00' } : row) }
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    const row = await screen.findByRole('row', { name: /Permanent Test/ })
    expect(within(row).getByLabelText('Salaire de Permanent Test').value).toBe('300000.00')
    expect(within(row).getByText('Salaire par défaut de la catégorie, modifiable')).toBeTruthy()
  })

  it('enregistre globalement les règles de prorata et d’arriérés pour l’établissement', async () => {
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    await screen.findByRole('row', { name: /Permanent Test/ })

    const prorata = screen.getByRole('checkbox', { name: 'Déduire les absences non régularisées du salaire à payer' })
    fireEvent.click(prorata)
    await waitFor(() => expect(prorata.checked).toBe(false))
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/salary/policy/')).toBe(false)

    const arrears = screen.getByRole('checkbox', { name: 'Inclure les arriérés dans le salaire' })
    fireEvent.click(arrears)
    await waitFor(() => expect(arrears.checked).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer les règles pour NCIL' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => (
      url === '/api/rh/salary/policy/' && JSON.parse(init.body).prorataEnabled === false
        && JSON.parse(init.body).arrearsEnabled === false
    ))).toBe(true))
    expect((await screen.findByText('Règles de paie enregistrées pour NCIL.')).textContent).toBe('Règles de paie enregistrées pour NCIL.')
  })

  it('permet d’enregistrer la règle globale même si aucun salaire ne peut être validé', async () => {
    payroll = {
      ...initialPayroll,
      rows: initialPayroll.rows.map((row) => row.code === 'P-01'
        ? { ...row, salary: { amount: '0.00', baseAmount: '0.00', approved: false }, fixedAmount: '0.00' }
        : row),
    }
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    await screen.findByRole('row', { name: /Permanent Test/ })

    expect(screen.getByRole('button', { name: 'Valider les 0 salaires affichés' }).disabled).toBe(true)
    const prorata = screen.getByRole('checkbox', { name: 'Déduire les absences non régularisées du salaire à payer' })
    fireEvent.click(prorata)
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer les règles pour NCIL' }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => (
      url === '/api/rh/salary/policy/' && JSON.parse(init.body).prorataEnabled === false
    ))).toBe(true))
    expect(await screen.findByText('Règles de paie enregistrées pour NCIL.')).toBeTruthy()
  })

  it('NCBS : saisit un salaire fixe et enregistre le diviseur d’absence de l’école', async () => {
    payroll = {
      department: 'NCBS',
      departmentName: 'NCBS',
      month: '2026-10',
      deductionEnabled: false,
      prorataEnabled: true,
      arrearsEnabled: true,
      absenceDivisor: 20,
      rows: [{
        id: 3, code: 'B-01', name: 'Collaborateur NCBS', department: 'NCBS',
        personnelType: 'collaborator', employment: '', hourly: false, separateFixedSalary: true,
        legacyHourlySalary: false, active: true, salary: null, fixedAmount: '200000.00',
        payableAmount: '190000.00', defaultRate: '1000.00',
        prorata: {
          applicable: true, applied: true, absentDays: 1, expectedDays: 22,
          payableDays: 19, denominatorDays: 20, factor: '0.95',
        },
        revisions: [], bonuses: [], bonusTotal: '0',
      }],
    }
    defaults = [{ personnelType: 'collaborator', employment: '', kind: 'hourly', amount: '1000.00', staffCount: 1 }]
    render(<SalaryView language="fr" school="NCBS" initialMonth="2026-10" canManage />)

    const row = await screen.findByRole('row', { name: /Collaborateur NCBS/ })
    expect(within(row).getByLabelText('Salaire de Collaborateur NCBS').value).toBe('200000.00')
    expect(within(row).getByText(/19\/20 jours retenus selon le diviseur de l’école/)).toBeTruthy()
    const divisor = screen.getByRole('spinbutton', { name: 'Diviseur d’absence mensuel' })
    expect(divisor.value).toBe('20')
    fireEvent.change(divisor, { target: { value: '18' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer les règles pour NCBS' }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => (
      url === '/api/rh/salary/policy/' && JSON.parse(init.body).absenceDivisor === 18
    ))).toBe(true))
    const policyRequest = fetchMock.mock.calls.find(([url, init]) => (
      url === '/api/rh/salary/policy/' && init?.method === 'POST'
    ))
    expect(JSON.parse(policyRequest[1].body).personnelType).toBe('collaborator')
    await waitFor(() => expect(divisor.value).toBe('18'))
  })

  it('conserve le diviseur d’absence après validation des salaires NCBS', async () => {
    payroll = {
      ...initialPayroll,
      department: 'NCBS',
      absenceDivisor: 4,
      rows: [{
        id: 3, code: 'B-01', name: 'Collaborateur NCBS', department: 'NCBS',
        personnelType: 'collaborator', employment: '', hourly: false, separateFixedSalary: true,
        legacyHourlySalary: false, active: true, salary: null, fixedAmount: '30000.00',
        defaultAmount: '30000.00', prorata: {
          applicable: true, applied: true, absentDays: 1, expectedDays: 20,
          payableDays: 3, denominatorDays: 4, factor: '0.75',
        },
        revisions: [], bonuses: [], bonusTotal: '0',
      }],
    }
    render(<SalaryView language="fr" school="NCBS" initialMonth="2026-10" canManage />)
    await screen.findByRole('row', { name: /Collaborateur NCBS/ })

    const divisor = screen.getByRole('spinbutton', { name: 'Diviseur d’absence mensuel' })
    expect(divisor.value).toBe('4')
    fireEvent.click(screen.getByRole('button', { name: 'Valider les 1 salaires affichés' }))

    expect(await screen.findByText('1 salaire(s) enregistré(s) et validé(s) pour 2026-10.')).toBeTruthy()
    await waitFor(() => expect(divisor.value).toBe('4'))
  })

  it('ne reprend pas un ancien salaire horaire comme montant fixe NCBS', async () => {
    payroll = {
      ...initialPayroll,
      department: 'NCBS',
      rows: [{
        ...initialPayroll.rows[0],
        code: 'B-01',
        name: 'Collaborateur NCBS',
        department: 'NCBS',
        personnelType: 'collaborator',
        employment: '',
        hourly: false,
        separateFixedSalary: true,
        legacyHourlySalary: true,
        salary: { amount: '5000.00', workedHours: 5, approved: true },
        fixedAmount: null,
        defaultAmount: null,
        outdated: true,
      }],
    }
    render(<SalaryView language="fr" school="NCBS" initialMonth="2026-10" canManage />)
    const row = await screen.findByRole('row', { name: /Collaborateur NCBS/ })

    expect(within(row).getByLabelText('Salaire de Collaborateur NCBS').value).toBe('')
    expect(within(row).getByText(/Salaire à payer validé à 5.000 FCFA/)).toBeTruthy()
  })
})

describe('Compte bancaire et arriérés', () => {
  let fetchMock
  let payroll
  beforeEach(() => {
    payroll = {
      ...initialPayroll,
      rows: initialPayroll.rows.map((row) => row.code === 'P-01'
        ? { ...row, hourly: false, salary: null, fixedAmount: '300000.00', bankAccount: '' }
        : { ...row, bankAccount: 'CM21 1000 2000 3000' }),
    }
    fetchMock = vi.fn(async (url, init) => {
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
      if (url === '/api/auth/csrf/') return json({ csrfToken: 'token' })
      if (url === '/api/rh/salary/account/') {
        const body = JSON.parse(init.body)
        payroll = { ...payroll, rows: payroll.rows.map((row) => row.code === body.staffCode ? { ...row, bankAccount: body.account } : row) }
        return json({ bankAccount: body.account })
      }
      if (url === '/api/rh/salary/arrears/') {
        const body = JSON.parse(init.body)
        payroll = { ...payroll, rows: payroll.rows.map((row) => row.code === body.staffCode ? { ...row, arrears: { amount: body.amount, reason: '' } } : row) }
        return json({ arrears: { amount: body.amount } })
      }
      if (url.startsWith('/api/rh/salary/defaults/')) return json({ defaults: [] })
      if (url.startsWith('/api/rh/salary/')) return json(payroll)
      return json({ error: 'Endpoint inconnu' }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  it('le numéro de compte se verrouille après enregistrement ; « Modifier » le déverrouille', async () => {
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    const row = await screen.findByRole('row', { name: /Permanent Test/ })
    const input = within(row).getByLabelText('Numéro de compte de Permanent Test')
    expect(input.disabled).toBe(false)
    fireEvent.change(input, { target: { value: 'CM21 5555 6666' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Enregistrer le numéro de compte de Permanent Test' }))
    await waitFor(() => expect(within(screen.getByRole('row', { name: /Permanent Test/ })).getByLabelText('Numéro de compte de Permanent Test').disabled).toBe(true))
    const post = fetchMock.mock.calls.find(([url]) => url === '/api/rh/salary/account/')
    expect(JSON.parse(post[1].body)).toEqual({ staffCode: 'P-01', department: 'NCIL', account: 'CM21 5555 6666', unlock: false })
    // Compte existant : verrouillé, « Modifier » le rend éditable et envoie unlock.
    const other = await screen.findByRole('row', { name: /Vacataire Test/ })
    expect(within(other).getByLabelText('Numéro de compte de Vacataire Test').disabled).toBe(true)
    fireEvent.click(within(other).getByRole('button', { name: 'Modifier le numéro de compte de Vacataire Test' }))
    expect(within(other).getByLabelText('Numéro de compte de Vacataire Test').disabled).toBe(false)
  })

  it('NCIL : retenue et arriérés restent indépendants, dans le tableau et le PDF', async () => {
    payroll = { ...payroll, deductionEnabled: true, deductionRate: '5.5' }
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    const row = await screen.findByRole('row', { name: /Permanent Test/ })
    expect(within(row).getByLabelText('Arriérés de Permanent Test')).toBeTruthy()
    // 300 000 - 5,5 % (16 500) = 283 500, sans arriéré saisi.
    expect(within(row).getByLabelText('Retenue de Permanent Test').textContent).toMatch(/16.500 FCFA/)
    expect(within(row).getByText(/283.500 FCFA/)).toBeTruthy()
    expect(screen.getByText(/Total à payer · retenue 5,5 % · arriérés/)).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'Retenue 5,5 % / Arriérés' })).toBeTruthy()
    const rows = payroll.rows.filter((item) => item.code === 'P-01').map((item) => ({ ...item, deduction: { rate: '5.5', amount: '16500' } }))
    const html = buildSalaryReportHtml({ fr: true, school: 'NCIL', personnelType: 'collaborator', month: '2026-10', rows })
    expect(html).toContain('<th class="amount">Retenue 5,5 %</th>')
    expect(html).toContain('<th class="amount">Arriérés</th>')
    expect(html).toMatch(/283.500 FCFA/)
    const slip = buildSalaryReportHtml({ fr: true, school: 'NCIL', personnelType: 'collaborator', month: '2026-10', rows, individual: true })
    expect(slip).toContain('Total à payer')
  })

  it('enregistre le choix de retenue pour toute l’école et recharge le calcul', async () => {
    payroll = { ...payroll, deductionEnabled: true, deductionRate: '5.5' }
    render(<SalaryView language="fr" school="NCIL" initialMonth="2026-10" canManage />)
    const checkbox = await screen.findByRole('checkbox', { name: 'Appliquer la retenue de 5,5 % à toute l’école' })
    expect(checkbox.checked).toBe(true)
    const salaryRequestCount = () => fetchMock.mock.calls.filter(([url, init]) => url.startsWith('/api/rh/salary/?') && init?.method !== 'POST').length
    const initialRequestCount = salaryRequestCount()
    fireEvent.click(checkbox)
    await waitFor(() => expect(checkbox.checked).toBe(false))
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/salary/policy/')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer les règles pour NCIL' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/salary/policy/')).toBe(true))
    const post = fetchMock.mock.calls.find(([url]) => url === '/api/rh/salary/policy/')
    expect(JSON.parse(post[1].body)).toEqual({
      department: 'NCIL', deductionEnabled: false, prorataEnabled: true, arrearsEnabled: true,
    })
    await waitFor(() => expect(salaryRequestCount()).toBeGreaterThan(initialRequestCount))
  })

  it('arriérés : total mis à jour dès la saisie, enregistrés en quittant le champ, inclus dans les totaux', async () => {
    render(<SalaryView language="fr" school="NCILII" initialMonth="2026-10" canManage />)
    const row = await screen.findByRole('row', { name: /Permanent Test/ })
    fireEvent.change(within(row).getByLabelText('Arriérés de Permanent Test'), { target: { value: '25000' } })
    // Avant tout enregistrement : total de la ligne et total général incluent déjà les arriérés.
    expect(within(row).getByText(/325.000 FCFA/)).toBeTruthy()
    expect(screen.getByText(/Total à payer · arriérés/)).toBeTruthy()
    expect(screen.getAllByText(/arriérés 25.000 FCFA/).length).toBeGreaterThan(0)
    fireEvent.blur(within(row).getByLabelText('Arriérés de Permanent Test'))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/rh/salary/arrears/')).toBe(true))
    const post = fetchMock.mock.calls.find(([url]) => url === '/api/rh/salary/arrears/')
    expect(JSON.parse(post[1].body)).toEqual({ staffCode: 'P-01', department: 'NCILII', month: '2026-10', amount: '25000' })
  })

  it('arriérés ajoutés au total à payer, dans le tableau et dans le PDF', async () => {
    render(<SalaryView language="fr" school="NCILII" initialMonth="2026-10" canManage />)
    const row = await screen.findByRole('row', { name: /Permanent Test/ })
    fireEvent.change(within(row).getByLabelText('Arriérés de Permanent Test'), { target: { value: '25000' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Enregistrer les arriérés de Permanent Test' }))
    await waitFor(() => expect(within(screen.getByRole('row', { name: /Permanent Test/ })).getByText(/325.000 FCFA/)).toBeTruthy())
    const html = buildSalaryReportHtml({ fr: true, school: 'NCIL', personnelType: 'collaborator', month: '2026-10', rows: payroll.rows })
    expect(html).toContain('<th class="amount">Arriérés</th>')
    expect(html).toContain('<th class="">N° de compte</th>')
    expect(html).toContain('<th class="amount">Total à payer</th>')
    expect(html).toContain('<th class="amount">Abs. non rég.</th>')
    expect(html).toContain('<col style="width:21%">')
    expect(html).toContain('<col style="width:6%">')
    expect(html).not.toContain('Heures et taux')
    // Catégorie dans l'en-tête seulement : pas de colonne, plus de place pour le compte.
    expect(html).not.toContain('<th>Catégorie</th>')
    // Après le statut : heures et taux ; plus de colonne des primes.
    expect(html).toMatch(/<th class="">Statut<\/th><th class="">Heures travaillées<\/th><th class="">Taux horaire \/ fixe<\/th>/)
    expect(html).not.toContain('Primes à part')
    expect(html).toContain('CM21 1000 2000 3000')
    expect(html).toMatch(/325.000 FCFA/)
  })

  it('imprime le diviseur et précise que 2/4 désigne les salaires renseignés', () => {
    const html = buildSalaryReportHtml({
      fr: true,
      school: 'NCBS',
      personnelType: 'administration',
      month: '2026-11',
      absenceDivisor: 4,
      prorataEnabled: true,
      rows: [
        { code: 'A-01', name: 'Sans salaire 1', personnelType: 'administration', fixedAmount: null },
        { code: 'A-02', name: 'Sans salaire 2', personnelType: 'administration', fixedAmount: null },
        {
          code: 'A-03', name: 'Olga', personnelType: 'administration', fixedAmount: '200000.00',
          payableAmount: '0.00', salary: { approved: true, amount: '0.00' }, separateFixedSalary: true,
          prorata: { applicable: true, applied: true, absentDays: 8, payableDays: 0, denominatorDays: 4 },
        },
        {
          code: 'A-04', name: 'Shulika', personnelType: 'administration', fixedAmount: '30000.00',
          payableAmount: '22500.00', salary: { approved: true, amount: '22500.00' }, separateFixedSalary: true,
          prorata: { applicable: true, applied: true, absentDays: 1, payableDays: 3, denominatorDays: 4 },
        },
      ],
    })

    expect(html).toContain('Diviseur d’absence de l’école : 4 (règle appliquée).')
    expect(html).toContain('2/4 collaborateurs avec salaire renseigné')
    expect(html).toContain('0/4 jours retenus selon le diviseur de l’école.')
    expect(html).toContain('3/4 jours retenus selon le diviseur de l’école.')
  })
})

describe('Barre de chargement', () => {
  it('progression simulée : avance, ralentit, ne dépasse jamais 95 %', async () => {
    const { simulatedProgress } = await import('../utils/loadingProgress.js')
    expect(simulatedProgress(0, 30)).toBe(0)
    expect(simulatedProgress(15, 30)).toBeGreaterThan(50)
    expect(simulatedProgress(30, 30)).toBe(90)
    expect(simulatedProgress(600, 30)).toBe(95)
  })
})
