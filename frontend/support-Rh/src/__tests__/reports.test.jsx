import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReportsView } from '../Reports.jsx'
import { buildQuickReportsHtml, groupQuickReportsBySchool } from '../utils/quickReports'

const ev = (type, time, detail = `${type} détail`) => [{ type, time, detail }]
const ROWS = [
  { staffCode: 'T-01', name: 'NGANTCHA ALAIN', employment: 'permanent', workDays: ['lundi', 'mercredi'], date: '2026-10-05', weekday: 0, types: ['ABSENT'], events: ev('ABSENT', '07:30', 'Absent : aucun pointage ce jour.'), observation: 'Absent : aucun pointage ce jour.', scans: [], lessons: 1, followUp: { status: 'JUSTIFIED', reason: 'Formation', decidedBy: { name: 'M Minyem', role: 'DRH', at: '2026-10-06T09:00:00Z' } } },
  { staffCode: 'T-01', name: 'NGANTCHA ALAIN', employment: 'permanent', workDays: ['lundi', 'mercredi'], date: '2026-10-07', weekday: 2, types: ['SINGLE_PUNCH'], events: ev('SINGLE_PUNCH', '12:00'), observation: 'Pointé une seule fois à 12:00.', scans: ['12:00'], lessons: 0, followUp: null },
  { staffCode: 'T-01', name: 'NGANTCHA ALAIN', employment: 'permanent', workDays: ['lundi', 'mercredi'], date: '2026-10-12', weekday: 0, types: ['ABSENT'], events: ev('ABSENT', '07:30'), observation: 'Absent.', scans: [], lessons: 1, followUp: null },
  { staffCode: 'T-02', name: 'JOHN DOE', employment: 'vacataire', workDays: [], date: '2026-10-14', weekday: 2, types: ['LATE', 'MISSED_LESSON'], events: [...ev('MISSED_LESSON', '07:30'), ...ev('LATE', '08:40')], observation: 'Cours manqué. Retard.', scans: ['08:40', '15:30'], lessons: 2, followUp: null },
]
let selectedSpecialDays
const payload = (params) => {
  const personnelType = params.get('personnelType')
  const employment = params.get('employment') || ''
  const quickReportData = params.has('month')
  if (personnelType === 'cleaning') return {
    personnelType, mode: 'timetable', months: ['2026-10'], month: '2026-10',
    import: { id: 8, month: '2026-10', evaluatedUntil: '2026-10-30' },
    imports: [{ id: 8, month: '2026-10', evaluatedUntil: '2026-10-30' }],
    rows: quickReportData ? [
      { staffCode: 'CL-01', name: 'NETTOYEUR UN', employment: 'permanent', workDays: ['lundi'], date: '2026-10-05', types: ['LATE'], events: ev('LATE', '08:30'), scans: ['08:30'], followUp: null },
      { staffCode: 'CL-02', name: 'NETTOYEUR DEUX', employment: 'vacataire', workDays: [], date: '2026-10-06', types: ['SINGLE_PUNCH'], events: ev('SINGLE_PUNCH', '12:00'), scans: ['12:00'], followUp: null },
    ] : [], staff: [
      { staffCode: 'CL-01', name: 'NETTOYEUR UN', employment: 'permanent', workDays: ['lundi'], hasPunch: true },
      { staffCode: 'CL-02', name: 'NETTOYEUR DEUX', employment: 'vacataire', workDays: [], hasPunch: true },
    ], counts: { rows: 2, people: 2, byType: {} }, specialDays: [],
  }
  const selectedMonths = params.get('months')?.split(',') ?? [params.get('month') || '2026-10']
  const rows = selectedMonths.flatMap((month) => {
    const monthRows = personnelType === 'administration'
      ? [{ ...ROWS[1], staffCode: 'AD-01', name: 'AGENT ADMIN', employment: '', workDays: [] }]
      : personnelType === 'driver'
        ? (quickReportData ? [{ ...ROWS[1], staffCode: 'CH-01', name: 'CHAUFFEUR UN', employment: '', workDays: [] }] : [])
        : ROWS.filter((row) => !employment || row.employment === employment)
    return monthRows.map((row) => ({
      ...row,
      date: `${month}-${row.date.slice(8)}`,
      events: row.events.map((event) => ({ ...event })),
    }))
  })
  const filteredRows = rows.filter((row) => !selectedSpecialDays.includes(row.date))
  const byType = {}
  filteredRows.forEach((row) => row.types.forEach((type) => { byType[type] = (byType[type] || 0) + 1 }))
  const staff = personnelType === 'administration'
    ? [
    { staffCode: 'AD-01', name: 'AGENT ADMIN', employment: '', workDays: [], hasPunch: true },
    { staffCode: 'AD-02', name: 'AGENT ADMIN SANS IRREGULARITE', employment: '', workDays: [], hasPunch: true },
    ]
    : personnelType === 'driver'
      ? [
        { staffCode: 'CH-01', name: 'CHAUFFEUR UN', employment: '', workDays: [], hasPunch: true },
        { staffCode: 'CH-02', name: 'CHAUFFEUR DEUX', employment: '', workDays: [], hasPunch: true },
      ]
      : [
        { staffCode: 'T-01', name: 'NGANTCHA ALAIN', employment: 'permanent', workDays: ['lundi', 'mercredi'], hasPunch: true },
        { staffCode: 'T-02', name: 'JOHN DOE', employment: 'vacataire', workDays: [], hasPunch: true },
        { staffCode: 'T-03', name: 'COMPTABLE TEST', employment: 'vacataire', workDays: [], hasPunch: true },
        { staffCode: 'T-04', name: 'SANS POINTAGE', employment: 'vacataire', workDays: [], hasPunch: false },
      ].filter((person) => !employment || person.employment === employment)
  return {
    personnelType, mode: personnelType === 'administration' ? 'daily' : 'timetable', months: ['2026-10', '2026-09'], selectedMonths,
    month: params.get('month') || selectedMonths.at(-1), import: selectedMonths.length === 1 ? { id: 3, month: selectedMonths[0], version: 5, evaluatedUntil: `${selectedMonths[0]}-30` } : null,
    imports: selectedMonths.map((month) => ({ id: month, month, version: 5, evaluatedUntil: `${month}-30` })), timetableAvailable: true,
    rows: filteredRows, staff, counts: { rows: filteredRows.length, people: new Set(filteredRows.map((row) => row.staffCode)).size, byType },
    specialDays: selectedSpecialDays,
  }
}

let fetchMock
beforeEach(() => {
  selectedSpecialDays = []
  fetchMock = vi.fn(async (url, init) => {
    if (url.startsWith('/api/rh/reports/special-days/')) {
      if (init?.method === 'PUT') selectedSpecialDays = JSON.parse(init.body).dates
      return new Response(JSON.stringify({ dates: selectedSpecialDays }))
    }
    const params = new URL(url, 'http://localhost').searchParams
    const data = payload(params)
    if (params.get('school') === 'NCILII' && params.get('personnelType') === 'collaborator') {
      data.rows = [...data.rows, {
        staffCode: 'T-04', name: 'SANS POINTAGE', employment: 'vacataire', workDays: [],
        date: `${params.get('month')}-15`, types: ['LATE'], events: ev('LATE', '08:30'),
        scans: [], followUp: null,
      }]
      data.staff = [...data.staff, { staffCode: 'T-04', name: 'SANS POINTAGE', employment: 'vacataire', workDays: [], hasPunch: false }]
    }
    data.staff = (data.staff ?? []).map((person) => ({
      ...person,
      inLatestRoster: true,
      punchedDates: person.staffCode === 'T-03'
        ? ['2026-09-30']
        : person.staffCode === 'T-01'
          ? ['2026-10-07']
          : person.hasPunch ? ['2026-10-14'] : [],
    }))
    if (params.get('school') === 'NCIL' && params.get('personnelType') === 'collaborator') {
      data.staff = [...data.staff, {
        staffCode: 'T-05', name: 'HONBA JOSPIN', employment: 'vacataire', workDays: [],
        hasPunch: false, punchedDates: [], inLatestRoster: false,
      }]
    }
    return new Response(JSON.stringify(data))
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { cleanup(); window.localStorage.clear() })

const urls = () => fetchMock.mock.calls.map(([url]) => url)
const table = () => screen.getByRole('region', { name: 'Observations de la pointeuse' })
const validateTitle = (title = 'Rapport des irrégularités') => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Titre du document' }), { target: { value: title } })
  fireEvent.click(screen.getByRole('button', { name: 'Valider le titre' }))
}

// Une personne = un bloc (tbody) ; une ligne par date ; cellules fusionnées sur la 1re ligne.
const people = (root = table()) => [...root.querySelectorAll('tbody.rp-person')]
const linesOf = (block) => [...block.rows].map((row) => [...row.cells].map((cell) => cell.textContent))
const names = (root) => people(root).map((block) => block.querySelector('th strong').textContent)

describe('Module Rapports : observations de la pointeuse', () => {
  it('filtre les irrégularités du mois pour ne garder que les personnes ayant pointé', async () => {
    render(<ReportsView language="fr" school="NCILII" initialMonth="2026-10" />)
    expect(await screen.findByText('SANS POINTAGE')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Irrégularités + pointage' }))
    expect(screen.queryByText('SANS POINTAGE')).toBeNull()
    expect(screen.getAllByText('NGANTCHA ALAIN').length).toBeGreaterThan(0)
  })

  it('rapports rapides : PDF mensuels des quatre écoles et catégories, avec entretien séparé selon les données', async () => {
    const schools = [
      { code: 'NCIL', name: 'NCIL' }, { code: 'NCILII', name: 'NCILII' },
      { code: 'NCBS', name: 'NCBS' }, { code: 'NCIIBS', name: 'NCIIBS' },
    ]
    render(<ReportsView language="fr" school="NCIL" schools={schools} initialMonth="2026-10" />)
    await screen.findAllByText('JOHN DOE')
    fireEvent.click(screen.getByRole('button', { name: 'Rapport rapide · toutes les écoles : Irrégularité' }))
    const dialog = await screen.findByRole('dialog', { name: 'Rapports PDF · irrégularités · toutes les écoles' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Générer l’aperçu' }))
    const picker = await within(dialog).findByRole('combobox', { name: /Rapport à visualiser/ })
    const quickUrls = urls().filter((url) => url.startsWith('/api/rh/reports/observations/?school='))
    expect(quickUrls).toHaveLength(17)
    expect(quickUrls).toContain('/api/rh/reports/observations/?school=NCIL&personnelType=collaborator&month=2026-10')
    expect(quickUrls).toContain('/api/rh/reports/observations/?school=NCILII&personnelType=administration&month=2026-10')
    expect(quickUrls).toContain('/api/rh/reports/observations/?school=NCBS&personnelType=driver&month=2026-10')
    expect(quickUrls).toContain('/api/rh/reports/observations/?school=NCIIBS&personnelType=cleaning&month=2026-10')
    expect(picker.options).toContainEqual(expect.objectContaining({ textContent: expect.stringMatching(/NCIL2 ·/) }))
    expect(picker.options).toContainEqual(expect.objectContaining({ textContent: expect.stringMatching(/NC2BS ·/) }))
    expect(picker.options).toHaveLength(20)
    const pdfButtons = within(dialog).getAllByRole('button', { name: /PDF séparé ·/ })
    expect(pdfButtons).toHaveLength(4)
    expect(pdfButtons.map((button) => button.textContent)).toEqual([
      'PDF séparé · NCIL (5 rapport(s))',
      'PDF séparé · NCIL2 (5 rapport(s))',
      'PDF séparé · NCBS (5 rapport(s))',
      'PDF séparé · NC2BS (5 rapport(s))',
    ])
    fireEvent.change(picker, { target: { value: '5' } })
    expect(within(dialog).queryByText('SANS POINTAGE')).toBeNull()
    expect(within(dialog).getAllByRole('button', { name: /PDF séparé ·/ })).toHaveLength(4)
  })

  it('rapports rapides jamais venu : sélectionne plusieurs mois et semaines et imprime un PDF', async () => {
    render(<ReportsView
      language="fr"
      school="NCIL"
      schools={[{ code: 'NCIL', name: 'NCIL' }]}
      initialMonth="2026-10"
    />)
    await screen.findAllByText('JOHN DOE')
    fireEvent.click(screen.getByRole('button', { name: 'Rapport rapide · toutes les écoles : jamais venu' }))
    const dialog = await screen.findByRole('dialog', { name: 'Rapports PDF · jamais venu · toutes les écoles' })
    const september = await within(dialog).findByRole('checkbox', { name: 'septembre 2026' })
    fireEvent.click(september)
    const week = within(dialog).getByRole('checkbox', { name: '28/09/2026 – 04/10/2026' })
    fireEvent.click(week)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Générer l’aperçu' }))
    await within(dialog).findByRole('button', { name: 'Imprimer / enregistrer en PDF' })
    expect(urls()).toContain('/api/rh/reports/observations/?school=NCIL&personnelType=collaborator&months=2026-09%2C2026-10')
    expect(within(dialog).getByRole('checkbox', { name: '28/09/2026 – 04/10/2026' }).checked).toBe(true)
    expect(within(dialog).queryByText('COMPTABLE TEST')).toBeNull()
    expect(within(dialog).queryByText('HONBA JOSPIN')).toBeNull()
    expect(within(dialog).getAllByText('NGANTCHA ALAIN').length).toBeGreaterThan(0)
    printed.length = 0
    fireEvent.click(within(dialog).getByRole('button', { name: 'Imprimer / enregistrer en PDF' }))
    expect(printed[0]).toContain('Rapports jamais venu')
    expect(printed[0]).toContain('AGENT ADMIN')
    expect(printed[0]).toMatch(/<img class="logo" src="[^"]*ncil-logo/)
    expect(printed[0]).toContain('quick-report-next')
  })

  it('produit un document PDF distinct par école avec ses rapports de catégories', () => {
    const html = buildQuickReportsHtml([
      {
        school: 'NCIL', schoolName: 'NCIL', personnelType: 'collaborator', employment: 'permanent',
        evaluatedUntil: [{ month: '2026-10', evaluatedUntil: '2026-10-30' }],
        groups: [{
          staffCode: 'T-01', name: 'NOM PERMANENT', employment: 'permanent',
          entries: [{ date: '2026-10-05', events: [{ type: 'LATE' }], scans: ['08:00'], followUp: null }],
        }],
      },
      {
        school: 'NCIL', schoolName: 'NCIL', personnelType: 'cleaning', employment: 'vacataire',
        evaluatedUntil: [{ month: '2026-10', evaluatedUntil: '2026-10-30' }],
        groups: [{
          staffCode: 'CL-01', name: 'AGENT ENTRETIEN', employment: 'vacataire',
          entries: [{ date: '2026-10-06', events: [{ type: 'LATE' }], scans: ['08:10'], followUp: null }],
        }],
      },
    ], '2026-10')
    expect(html.match(/class="quick-report-next"/g)).toHaveLength(1)
    expect(html).toContain('NOM PERMANENT')
    expect(html).toContain('AGENT ENTRETIEN')
    expect(html).toContain('NCIL · octobre 2026')
    expect(html).toContain('Permanents')
    expect(html).toContain('Vacants')
    expect(html).toContain('octobre 2026')
    expect(html).toContain('font-family')
    expect(html).not.toContain('.csv')
    expect(() => buildQuickReportsHtml([
      { school: 'NCIL', personnelType: 'collaborator', groups: [] },
      { school: 'NCILII', personnelType: 'collaborator', groups: [] },
    ], '2026-10')).toThrow('Un PDF distinct doit contenir les rapports d’une seule école.')
    expect(groupQuickReportsBySchool([
      { school: 'NCIL', personnelType: 'collaborator' },
      { school: 'NCILII', personnelType: 'collaborator' },
      { school: 'NCIL', personnelType: 'cleaning' },
    ])).toEqual([
      { school: 'NCIL', reports: [{ school: 'NCIL', personnelType: 'collaborator' }, { school: 'NCIL', personnelType: 'cleaning' }] },
      { school: 'NCILII', reports: [{ school: 'NCILII', personnelType: 'collaborator' }] },
    ])
  })

  it('une ligne par personne : toutes ses observations, une sous-ligne par date', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    expect(urls()).toContain('/api/rh/reports/observations/?school=NCIL&personnelType=collaborator')
    expect(within(table()).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Nom et prénom', 'Statut', 'Observation', 'Dates', 'Heure', 'Pointages', 'Suivi', 'Régularisation', 'Régularisé par'])
    expect(people().map(linesOf)).toEqual([
      // Un même jour : cours manqué + retard sur une seule ligne.
      [['JOHN DOET-02Cours manqué ×1 · Retard ×1', 'Vacataire', 'Cours manqué + Retard', '14/10', 'cours 07:30 · arrivé 08:40', '08:40 – 15:30', 'Pointé 2 fois (08:40, 15:30)', 'À traiter', '—']],
      // NGANTCHA ALAIN : une seule personne, ses 3 dates ; le 05/10 régularisé par la DRH.
      [
        ['NGANTCHA ALAINT-01Absence ×2 · Pointé 1 seule fois ×1', 'Permanent · Lun, Mer', 'Absence', '05/10', 'attendu 07:30', '—', 'Absence (aucun pointage)', 'Justifiée — Formation', 'M Minyem (DRH) · 06/10/2026'],
        ['Pointé 1 seule fois', '07/10', 'pointé 12:00', '12:00', 'Pointé au début (12:00), pas d’heure de fin', 'À traiter', '—'],
        ['Absence', '12/10', 'attendu 07:30', '—', 'Absence (aucun pointage)', 'À traiter', '—'],
      ],
    ])
    // Nom, statut fusionnés sur les 3 lignes de la personne.
    expect(people()[1].querySelector('th').getAttribute('rowspan')).toBe('3')
    expect(screen.getByText('2 personne(s) · 4 date(s)')).toBeTruthy()
  })

  it('sélection multiple des observations', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    // Nombre de personnes concernées : NGANTCHA ALAIN a 2 absences, compté 1 fois.
    expect(screen.getAllByRole('button', { name: /· \d+$/ }).map((button) => button.textContent)).toEqual([
      'Absence · 1', 'Cours manqué · 1', 'Retard · 1', 'Pointé 1 seule fois · 1',
    ])
    expect(screen.getByRole('button', { name: 'Absence · 1' }).title).toBe('1 personne(s) concernée(s)')
    fireEvent.click(screen.getByRole('button', { name: 'Absence · 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Retard · 1' }))
    expect(screen.getByRole('button', { name: 'Absence · 1' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Toutes' }).getAttribute('aria-pressed')).toBe('false')
    expect(people().map((block) => linesOf(block).map((line) => line.at(-7)))).toEqual([['Retard'], ['Absence', 'Absence']])
    // Désélectionner l'absence ; « Toutes » efface la sélection.
    fireEvent.click(screen.getByRole('button', { name: 'Absence · 1' }))
    expect(names()).toEqual(['JOHN DOE'])
    fireEvent.click(screen.getByRole('button', { name: 'Toutes' }))
    expect(names()).toEqual(['JOHN DOE', 'NGANTCHA ALAIN'])
  })

  it('collaborateurs : choisir permanents ou vacataires', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    fireEvent.click(screen.getByRole('radio', { name: 'Vacataires' }))
    await waitFor(() => expect(urls()).toContain('/api/rh/reports/observations/?school=NCIL&personnelType=collaborator&employment=vacataire'))
    await waitFor(() => expect(screen.queryByText('NGANTCHA ALAIN')).toBeNull())
    fireEvent.click(screen.getByRole('radio', { name: 'Permanents' }))
    await screen.findAllByText('NGANTCHA ALAIN')
    expect(screen.queryByText('JOHN DOE')).toBeNull()
  })

  it('filtre global : tous les collaborateurs, y compris sans irrégularité', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    validateTitle()
    fireEvent.click(screen.getByRole('radio', { name: 'Tout le personnel' }))
    expect(await screen.findByText('COMPTABLE TEST')).toBeTruthy()
    expect(screen.queryByText('SANS POINTAGE')).toBeNull()
    expect(within(table()).getAllByRole('row')).toHaveLength(6)
    expect(screen.getByText('Présent')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Visualiser' }).disabled).toBe(true)
    validateTitle()
    expect(screen.getByRole('button', { name: 'Visualiser' }).disabled).toBe(false)
  })

  it.each([
    ['administration', 'AGENT ADMIN SANS IRREGULARITE', 1],
    ['driver', 'CHAUFFEUR DEUX', 2],
    ['cleaning', 'NETTOYEUR DEUX', 2],
  ])('filtre global actif pour la catégorie %s', async (personnelType, staffName, noObservationRows) => {
    window.localStorage.setItem('ncil-personnel-type', personnelType)
    render(<ReportsView language="fr" school="NCIL" />)
    fireEvent.click(await screen.findByRole('radio', { name: 'Tout le personnel' }))
    expect(await screen.findByText(staffName)).toBeTruthy()
    expect(await screen.findAllByText('Aucune irrégularité retenue')).toHaveLength(noObservationRows)
  })

  it('recherche et mois', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    fireEvent.change(screen.getByLabelText('Rechercher par nom ou code'), { target: { value: 't-01' } })
    expect(within(table()).queryByText('JOHN DOE')).toBeNull()
    expect(names()).toEqual(['NGANTCHA ALAIN'])
    expect(people()[0].rows).toHaveLength(3)
    validateTitle()
    fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))
    const preview = screen.getByRole('dialog', { name: 'Aperçu du rapport' })
    expect(within(preview).getByRole('group', { name: 'Période du rapport' })).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Mois à analyser' })).toBeNull()
    fireEvent.click(within(preview).getByRole('checkbox', { name: '2026-09' }))
    await waitFor(() => {
      const request = urls().find((url) => url.includes('months='))
      expect(new URL(request, 'http://localhost').searchParams.get('months')).toBe('2026-09,2026-10')
    })
  })

  it('sélectionne plusieurs mois et regroupe les absences avec des dates complètes', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    validateTitle()
    fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '2026-09' }))
    await waitFor(() => {
      const request = urls().find((url) => url.includes('months='))
      expect(request).toBeTruthy()
      expect(new URL(request, 'http://localhost').searchParams.get('months')).toBe('2026-09,2026-10')
    })
    await waitFor(() => expect(people()[1].rows).toHaveLength(6))
    const ngantcha = people()[1]
    expect([...ngantcha.querySelectorAll('td.rp-col-dates')].map((cell) => cell.textContent)).toEqual([
      '05/09/2026', '07/09/2026', '12/09/2026', '05/10/2026', '07/10/2026', '12/10/2026',
    ])
    expect(ngantcha.querySelector('.rp-summary-line').textContent).toBe('Absence ×4 · Pointé 1 seule fois ×2')
  })

  it('filtre par semaines dans la visualisation', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    validateTitle()
    fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))
    const preview = screen.getByRole('dialog', { name: 'Aperçu du rapport' })
    fireEvent.click(within(preview).getByRole('checkbox', { name: '05/10/2026 – 11/10/2026' }))
    expect(table().textContent).not.toContain('12/10')
    expect(within(preview).getByRole('checkbox', { name: '2026-10' })).toBeTruthy()
    expect(within(preview).getByRole('heading', { name: 'Jours spéciaux · 2026-10' })).toBeTruthy()
  })

  it('sélectionne plusieurs jours spéciaux et exclut leurs irrégularités du rapport', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    validateTitle()
    fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))
    fireEvent.click(screen.getByRole('button', { name: '05/10/2026' }))
    await waitFor(() => expect(selectedSpecialDays).toEqual(['2026-10-05']))
    await waitFor(() => expect(table().textContent).not.toContain('05/10'))
    fireEvent.click(screen.getByRole('button', { name: '14/10/2026' }))
    await waitFor(() => expect(selectedSpecialDays).toEqual(['2026-10-05', '2026-10-14']))
    await waitFor(() => expect(table().textContent).not.toContain('14/10'))
    expect(screen.getByText(/2 jour\(s\) spécial/)).toBeTruthy()
    expect(fetchMock.mock.calls.some(([url, init]) => url.startsWith('/api/rh/reports/special-days/?school=NCIL&month=2026-10') && init?.method === 'PUT')).toBe(true)
  })

  it('administration : pas de statut permanent / vacataire', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    fireEvent.click(screen.getByRole('radio', { name: /Administration/ }))
    expect(await screen.findByText('AGENT ADMIN')).toBeTruthy()
    expect(urls()).toContain('/api/rh/reports/observations/?school=NCIL&personnelType=administration')
    expect(screen.queryByRole('radiogroup', { name: 'Statut' })).toBeNull()
    expect(within(table()).queryByRole('columnheader', { name: 'Statut' })).toBeNull()
    expect(screen.queryByText('JOHN DOE')).toBeNull()
  })

  it('le service d’entretien est aussi disponible avec le filtre global', async () => {
    window.localStorage.setItem('ncil-personnel-type', 'cleaning')
    render(<ReportsView language="fr" school="NCIL" />)
    expect(await screen.findByRole('radio', { name: 'Tout le personnel' })).toBeTruthy()
  })

  it('plus d’export CSV : seul le PDF est proposé', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    expect(screen.queryByRole('button', { name: /CSV/ })).toBeNull()
    validateTitle()
    fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))
    const preview = screen.getByRole('dialog', { name: 'Aperçu du rapport' })
    expect(within(preview).queryByRole('button', { name: /CSV/ })).toBeNull()
    expect(within(preview).getByRole('button', { name: 'Télécharger le PDF' })).toBeTruthy()
    expect(within(preview).getByRole('group', { name: 'Colonnes à afficher dans le PDF' })).toBeTruthy()
  })

  it('filtre « Jamais pointé depuis le début du mois »', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    fireEvent.click(screen.getByRole('radio', { name: 'Jamais pointé depuis le début du mois' }))
    expect(names()).toEqual(['SANS POINTAGE'])
    expect(screen.queryByText('HONBA JOSPIN')).toBeNull()
    expect(linesOf(people()[0])).toEqual([['SANS POINTAGET-04', 'Vacataire', 'Jamais pointé', 'Du 01/10/2026 au 30/10/2026', '—', 'Aucun', '—', '—', '—']])
    // Les filtres d'observation ne s'appliquent pas ici.
    expect(screen.queryByRole('button', { name: 'Absence · 1' })).toBeNull()
    expect(screen.getByText(/Personnes sans aucun pointage depuis le début du mois \(jusqu’au 30\/10\/2026\)/)).toBeTruthy()
    // Le PDF reprend cette liste.
    printed.length = 0
    validateTitle('Jamais pointé en octobre')
    fireEvent.click(screen.getByRole('button', { name: 'PDF' }))
    expect(printed[0]).toContain('Jamais pointé depuis le début du mois')
    expect(printed[0]).toContain('SANS POINTAGE')
    expect(printed[0]).not.toContain('JOHN DOE')
    fireEvent.click(screen.getByRole('radio', { name: 'Irrégularités uniquement' }))
    expect(names()).toEqual(['JOHN DOE', 'NGANTCHA ALAIN'])
  })

  it('prévisualise le rapport filtré avant le téléchargement du PDF', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    validateTitle('Absences des permanents')
    fireEvent.click(screen.getByRole('button', { name: 'Absence · 1' }))
    expect(screen.getByRole('button', { name: 'Visualiser' }).disabled).toBe(true)
    validateTitle('Absences des permanents')
    fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))

    const preview = screen.getByRole('dialog', { name: 'Aperçu du rapport' })
    expect(within(preview).getByRole('heading', { name: 'Absences des permanents', level: 3 })).toBeTruthy()
    const document = within(preview).getByRole('region', { name: 'Aperçu du document' })
    expect(within(document).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Nom et prénom', 'Code', 'Statut', 'Nombre', 'Observation', 'Dates', 'Heure', 'Pointages', 'Suivi', 'Régularisation', 'Régularisé par',
    ])
    expect(names(document)).toEqual(['NGANTCHA ALAIN'])
    expect(linesOf(people(document)[0]).map((line) => line.at(-7))).toEqual(['Absence', 'Absence'])
    const previewExport = within(preview).getByRole('button', { name: 'Télécharger le PDF' })
    expect(previewExport.disabled).toBe(false)
    fireEvent.change(screen.getByRole('textbox', { name: 'Titre du document' }), { target: { value: 'Autre titre' } })
    expect(previewExport.disabled).toBe(true)
  })
})

describe('Titre du document : obligatoire et validé avant l’aperçu ou l’export', () => {
  const exportButtons = () => [screen.getByRole('button', { name: 'Visualiser' }), screen.getByRole('button', { name: 'PDF' })]
  const blocked = () => exportButtons().every((button) => button.disabled)

  it('un titre vide ou fait d’espaces ne peut pas être validé', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    const validate = screen.getByRole('button', { name: 'Valider le titre' })
    expect(validate.disabled).toBe(true)
    fireEvent.change(screen.getByRole('textbox', { name: 'Titre du document' }), { target: { value: '   ' } })
    expect(validate.disabled).toBe(true)
    expect(blocked()).toBe(true)
    expect(screen.getByRole('status').textContent).toContain('Saisissez un titre puis validez-le')
  })

  it('changer le titre ou un filtre (statut, recherche, mois, jour spécial) oblige à revalider', async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    const steps = [
      () => fireEvent.change(screen.getByRole('textbox', { name: 'Titre du document' }), { target: { value: 'Titre modifié' } }),
      () => fireEvent.click(screen.getByRole('radio', { name: 'Permanents' })),
      () => fireEvent.change(screen.getByLabelText('Rechercher par nom ou code'), { target: { value: 't-01' } }),
      () => {
        fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))
        fireEvent.click(screen.getByRole('checkbox', { name: '2026-09' }))
      },
      () => {
        fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))
        fireEvent.click(screen.getByRole('button', { name: /^05\/10\/2026|^05\/09\/2026/ }))
      },
    ]
    for (const change of steps) {
      validateTitle(screen.getByRole('textbox', { name: 'Titre du document' }).value.trim() || 'Rapport')
      await waitFor(() => expect(blocked()).toBe(false))
      expect(screen.getByRole('button', { name: 'Titre validé' })).toBeTruthy()
      change()
      const dialog = screen.queryByRole('dialog', { name: 'Aperçu du rapport' })
      if (dialog) fireEvent.click(within(dialog).getByRole('button', { name: /Fermer l’aperçu/ }))
      await waitFor(() => expect(blocked()).toBe(true))
      expect(screen.getByRole('button', { name: 'Valider le titre' })).toBeTruthy()
      await screen.findAllByRole('row')
    }
  })

  it('le titre apparaît dans l’aperçu et dans le PDF (titre du document et du fichier)', async () => {
    printed.length = 0
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    validateTitle('  Collaborateurs permanents irréguliers  ')
    fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))
    const preview = screen.getByRole('dialog', { name: 'Aperçu du rapport' })
    expect(within(preview).getByRole('heading', { level: 3 }).textContent).toBe('Collaborateurs permanents irréguliers')
    fireEvent.click(within(preview).getByRole('button', { name: 'Télécharger le PDF' }))
    expect(printed[0]).toContain('<title>Collaborateurs permanents irréguliers</title>')
    expect(printed[0]).toContain('<h1>Collaborateurs permanents irréguliers</h1>')
  })
})

describe('colonnes Heure et Suivi', () => {
  it('Heure : le sens de l’heure selon l’observation', async () => {
    const { timeLabel } = await import('../utils/reportObservations')
    expect(['ABSENT', 'MISSED_LESSON', 'LATE', 'EARLY_LEAVE', 'SINGLE_PUNCH'].map((type) => timeLabel(type, '07:30')))
      .toEqual(['attendu 07:30', 'cours 07:30', 'arrivé 07:30', 'parti 07:30', 'pointé 07:30'])
    expect(timeLabel('ABSENT', '')).toBe('attendu (jour de présence)')
    expect(timeLabel('LATE', '')).toBe('—')
  })

  it('Suivi : comment la personne a pointé (fin de journée à partir de 15:10)', async () => {
    const { punchFollowUp } = await import('../utils/reportObservations')
    expect(punchFollowUp([])).toBe('Absence (aucun pointage)')
    // Libellés brefs : « Pointé au début (06:55), pas d’heure de fin ».
    expect(punchFollowUp(['06:55'])).toBe('Pointé au début (06:55), pas d’heure de fin')
    // Cas AKWA TAMUKONG NELSON : un seul pointage à 15:59.
    expect(punchFollowUp(['15:59'])).toBe('Pointé en fin (15:59), pas d’heure d’arrivée')
    expect(punchFollowUp(['15:10'])).toBe('Pointé en fin (15:10), pas d’heure d’arrivée')
    expect(punchFollowUp(['15:09'])).toBe('Pointé au début (15:09), pas d’heure de fin')
    expect(punchFollowUp(['07:10', '07:12'])).toBe('Pointé 2 fois (07:10, 07:12), pas d’heure de fin')
    expect(punchFollowUp(['15:20', '15:22'])).toBe('Pointé 2 fois en fin (15:20, 15:22), pas d’heure d’arrivée')
    expect(punchFollowUp(['07:20', '15:30'])).toBe('Pointé au début et en fin (07:20 – 15:30)')
    expect(punchFollowUp(['07:20', '12:55'])).toBe('Pointé 2 fois (07:20, 12:55), pas en fin (avant 15:10)')
    expect(punchFollowUp(['15:20', '16:30'])).toBe('Pointé en fin seulement (15:20, 16:30)')
    expect(punchFollowUp(['11:21', '13:07'], true, 'vacataire'))
      .toBe('Pointé 2 fois (11:21, 13:07)')
    expect(punchFollowUp(['11:21', '13:07'], false, 'vacataire'))
      .toBe('Punched 2 times (11:21, 13:07)')
  })
})

const printed = vi.hoisted(() => [])
const printCalls = vi.hoisted(() => [])
vi.mock('../utils/timetablePrint', async (importOriginal) => ({
  ...(await importOriginal()),
  printHtml: vi.fn((html, ...rest) => { printed.push(html); printCalls.push(rest) }),
}))

describe('Document PDF du rapport', () => {
  const group = (extra = {}) => ({
    key: 'T-01', staffCode: 'T-01', name: 'NGANTCHA <ALAIN>', employment: 'permanent', workDays: ['lundi', 'mercredi'], typeCounts: [['ABSENT', 2]],
    entries: [
      { date: '2026-10-05', events: [{ type: 'ABSENT', time: '07:30' }], scans: [], followUp: null },
      { date: '2026-10-12', events: [{ type: 'ABSENT', time: '' }], scans: ['15:59'], followUp: { status: 'JUSTIFIED', reason: 'Mission', decidedBy: { name: 'M Minyem', role: 'DRH', at: '2026-10-13T09:00:00Z' } } },
    ], ...extra,
  })

  it('en-tête, contexte, chiffres clés et lignes ; texte échappé', async () => {
    const { buildReportHtml } = await import('../utils/reportPdf')
    const html = buildReportHtml({
      title: 'Permanents & absences', school: 'NCIL', schoolName: 'NCIL — Secondaire', typeLabel: 'Collaborateur', statusLabel: 'Permanents',
      month: '2026-10', evaluatedUntil: '2026-10-31', specialDays: ['2026-10-05'], selectedTypes: ['ABSENT'], groups: [group()], withStatus: true,
      employmentLabel: (value) => (value === 'permanent' ? 'Permanent' : value), printedAt: new Date('2026-11-04T08:00:00Z'),
    })
    expect(html).toContain('<title>Permanents &amp; absences</title>')
    // Logo de l'école en tête du document.
    expect(html).toMatch(/<img class="logo" src="[^"]*ncil-logo[^"]*" alt="Logo de l’école">/)
    expect(html).toContain('size: A4 landscape')
    expect(html).toContain('octobre 2026')
    expect(html).toContain('31/10/2026')
    expect(html).toContain('<b>05/10</b>') // jours spéciaux exclus
    expect(html).toContain('NGANTCHA &lt;ALAIN&gt;')
    expect(html).not.toContain('NGANTCHA <ALAIN>')
    expect(html).toContain('Lun, Mer')
    expect(html).toContain('attendu 07:30')
    expect(html).toContain('attendu (jour de présence)')
    expect(html).toContain('Pointé en fin (15:59), pas d’heure d’arrivée')
    expect(html).toContain('Justifiée — Mission')
    expect(html).toContain('M Minyem (DRH) · 13/10/2026')
    expect(html).toContain('Absence ×2')
    // Chiffre clé : 1 personne absente (2 dates), comme les boutons du module.
    expect(html).toContain('<strong>1</strong><span>Absence · personne(s)</span>')
    expect(html).toContain('counter(pages)')
    expect(html).toContain('Visa de la direction')
    // Une personne = un bloc ; une ligne par date ; nom fusionné sur ses 2 lignes.
    const block = html.match(/<tbody class="person[^"]*">[\s\S]*?<\/tbody>/)[0]
    expect(block.match(/<tr/g)).toHaveLength(2)
    expect(block).toContain('<th scope="rowgroup" class="name" rowspan="2">')
  })

  it('pied de page : titre avec apostrophe ou guillemets lisible (échappement CSS, pas HTML)', async () => {
    const { buildReportHtml, cssString } = await import('../utils/reportPdf')
    expect(cssString('Rapport d’octobre "NCIL" \\ test')).toBe('"Rapport d’octobre \\"NCIL\\" \\\\ test"')
    const html = buildReportHtml({ title: "Rapport d'octobre", school: 'NCIL', typeLabel: 'Collaborateur', month: '2026-10', groups: [group()] })
    expect(html).toContain('content: "TABULAR · Rapport d\'octobre"')
    expect(html).not.toContain('d&#39;octobre"')
  })

  it('sans ligne : message clair, pas de tableau vide', async () => {
    const { buildReportHtml } = await import('../utils/reportPdf')
    const html = buildReportHtml({ title: 'Vide', school: 'NCIL', typeLabel: 'Administration', month: '2026-11', groups: [] })
    expect(html).toContain('Aucune personne pour cette sélection.')
    expect(html).not.toContain('<table>')
  })

  it('bouton PDF : titre validé obligatoire, puis exactement les lignes affichées', async () => {
    printed.length = 0
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    const pdf = screen.getByRole('button', { name: 'PDF' })
    expect(pdf.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Absence · 1' }))
    validateTitle('Absences du mois')
    fireEvent.click(pdf)
    expect(printed).toHaveLength(1)
    expect(printed[0]).toContain('<h1>Absences du mois</h1>')
    expect(printed[0]).toContain('NGANTCHA ALAIN')
    expect(printed[0]).not.toContain('JOHN DOE')
    expect(printed[0]).toContain('Observations retenues</span><b>Absence</b>')
    // Signature printHtml(html, document, { onError }) : un mauvais ordre empêchait l'impression.
    const [doc, options] = printCalls.at(-1)
    expect(doc).toBe(document)
    expect(typeof options.onError).toBe('function')
  })

  it('inclut le personnel sans irrégularité dans le PDF du filtre global', async () => {
    const { buildReportHtml } = await import('../utils/reportPdf')
    const { columnValue } = await import('../utils/reportColumns')
    const person = {
      key: 'T-03|no-observation', staffCode: 'T-03', name: 'COMPTABLE TEST', employment: 'vacataire',
      workDays: [], noObservation: true, present: true, entries: [], typeCounts: [],
    }
    const html = buildReportHtml({
      title: 'Tout le personnel', school: 'NCIL', typeLabel: 'Collaborateur',
      month: '2026-10', groups: [person], withStatus: true, scope: 'all',
    })
    expect(html).toContain('Tout le personnel')
    expect(html).toContain('COMPTABLE TEST')
    expect(html).toContain('Présent')
    expect(columnValue('observation', person)).toBe('Présent')
    expect(columnValue('dates', person)).toBe('—')
  })
})

describe('Aperçu : colonnes à afficher, puis « Actualiser la visualisation »', () => {
  const openPreview = async () => {
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findAllByText('JOHN DOE')
    validateTitle('Absences du mois')
    fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))
    return screen.getByRole('dialog', { name: 'Aperçu du rapport' })
  }
  const headers = (preview) => within(within(preview).getByRole('region', { name: 'Aperçu du document' })).getAllByRole('columnheader').map((cell) => cell.textContent)

  it('toutes les colonnes cochées au départ, titres du tableau affichés', async () => {
    const preview = await openPreview()
    const columns = within(preview).getByRole('group', { name: /Colonnes à afficher/ })
    const boxes = within(columns).getAllByRole('checkbox')
    expect(boxes.map((box) => box.closest('label').textContent)).toEqual(['Nom et prénom', 'Code', 'Statut', 'Nombre', 'Observation', 'Dates', 'Heure', 'Pointages', 'Suivi', 'Régularisation', 'Régularisé par'])
    expect(boxes.every((box) => box.checked)).toBe(true)
    expect(headers(preview)).toEqual(['Nom et prénom', 'Code', 'Statut', 'Nombre', 'Observation', 'Dates', 'Heure', 'Pointages', 'Suivi', 'Régularisation', 'Régularisé par'])
    expect(within(preview).getByRole('button', { name: 'Actualiser la visualisation' }).disabled).toBe(true)
  })

  it('décocher « Code » : visible après actualisation ; téléchargement bloqué tant que ce n’est pas fait', async () => {
    const preview = await openPreview()
    fireEvent.click(within(preview).getByRole('checkbox', { name: 'Code' }))
    // Pas encore appliqué : l'aperçu montre toujours Code, le PDF attend.
    expect(headers(preview)).toContain('Code')
    expect(within(preview).getByRole('status').textContent).toContain('cliquez sur « Actualiser la visualisation »')
    expect(within(preview).getByRole('button', { name: 'Télécharger le PDF' }).disabled).toBe(true)
    fireEvent.click(within(preview).getByRole('button', { name: 'Actualiser la visualisation' }))
    expect(headers(preview)).toEqual(['Nom et prénom', 'Statut', 'Nombre', 'Observation', 'Dates', 'Heure', 'Pointages', 'Suivi', 'Régularisation', 'Régularisé par'])
    expect(within(preview).getByRole('status').textContent).toBe('Aperçu à jour · 10 colonne(s).')
    expect(within(preview).getByRole('button', { name: 'Télécharger le PDF' }).disabled).toBe(false)
  })

  it('le PDF reprend exactement les colonnes de l’aperçu', async () => {
    printed.length = 0
    const preview = await openPreview()
    for (const name of ['Code', 'Statut', 'Pointages', 'Suivi', 'Régularisation', 'Régularisé par']) fireEvent.click(within(preview).getByRole('checkbox', { name }))
    fireEvent.click(within(preview).getByRole('button', { name: 'Actualiser la visualisation' }))
    expect(headers(preview)).toEqual(['Nom et prénom', 'Nombre', 'Observation', 'Dates', 'Heure'])

    fireEvent.click(within(preview).getByRole('button', { name: 'Télécharger le PDF' }))
    const pdfHeaders = [...printed[0].matchAll(/<th scope="col" class="col-[a-zA-Z]+">([^<]+)<\/th>/g)].map((match) => match[1])
    expect(pdfHeaders).toEqual(['Nom et prénom', 'Nombre', 'Observation', 'Dates', 'Heure'])
    expect(printed[0]).not.toContain('T-01')
    expect(printed[0]).toContain('attendu 07:30')
  })

  it('au moins une colonne : tout décocher bloque l’actualisation', async () => {
    const preview = await openPreview()
    within(preview).getAllByRole('checkbox').forEach((box) => fireEvent.click(box))
    expect(within(preview).getByRole('button', { name: 'Actualiser la visualisation' }).disabled).toBe(true)
    expect(within(preview).getByRole('status').textContent).toBe('Cochez au moins une colonne.')
  })

  it('administration : pas de case « Statut »', async () => {
    window.localStorage.setItem('ncil-personnel-type', 'administration')
    render(<ReportsView language="fr" school="NCIL" />)
    await screen.findByText('AGENT ADMIN')
    validateTitle('Administration')
    fireEvent.click(screen.getByRole('button', { name: 'Visualiser' }))
    const preview = screen.getByRole('dialog', { name: 'Aperçu du rapport' })
    expect(within(preview).queryByRole('checkbox', { name: 'Statut' })).toBeNull()
  })
})
