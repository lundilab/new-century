import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatIsoDate, monthOfRows, readPunchFile, sniffPunchRows } from '../utils/punchFile'
import { exportDayCsv } from '../utils/timetableCsv'

const HEADER = ['Staff Code', 'Name', '10-01', '10-02', '10-03']

describe('sniffPunchRows', () => {
  it('détecte les colonnes de jours et compte les collaborateurs', () => {
    const rows = [HEADER, ['MI-01', 'Alpha', '07:45', '', ''], ['MI-02', 'Beta', '', '', '']]
    expect(sniffPunchRows(rows)).toMatchObject({ dayColumns: ['10-01', '10-02', '10-03'], staffCount: 2 })
  })

  it('ignore les colonnes qui ne sont pas des dates', () => {
    expect(sniffPunchRows([['Staff Code', 'Name', 'Total', '10-01']]).dayColumns).toEqual(['10-01'])
  })

  it('gère un classeur vide', () => {
    expect(sniffPunchRows([])).toEqual({ header: [], dayColumns: [], staffCount: 0 })
  })
})

describe('monthOfRows', () => {
  afterEach(() => vi.useRealTimers())

  it('déduit le mois (YYYY-MM) à partir des en-têtes', () => {
    const now = new Date('2026-10-17T10:00:00Z')
    expect(monthOfRows([HEADER], now)).toBe('2026-10')
    expect(monthOfRows([['Staff Code', 'Name', '9-01']], now)).toBe('2026-09')
    expect(monthOfRows([['Staff Code', 'Name', '13-01']], now)).toBe('')
  })

  it('renvoie une chaîne vide sans colonne de date', () => {
    expect(monthOfRows([['Staff Code', 'Name']])).toBe('')
  })

  // Regression : l'annee etait celle du jour, meme pour un mois posterieur.
  it('date un relevé de décembre importé en janvier sur l’année précédente', () => {
    expect(monthOfRows([['Staff Code', 'Name', '12-01', '12-31']], new Date('2027-01-05T10:00:00Z'))).toBe('2026-12')
  })

  it('formate une date ISO en jj/mm/aaaa', () => {
    expect(formatIsoDate('2026-10-10')).toBe('10/10/2026')
    expect(formatIsoDate(null)).toBe('')
  })
})

describe('readPunchFile', () => {
  it('lit un classeur xlsx et normalise les cellules en texte', async () => {
    const XLSX = await import('xlsx')
    const sheet = XLSX.utils.aoa_to_sheet([HEADER, ['MI-01', ' Alpha ', '07:45\n12:00', null, 8]])
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'Feuil1')
    const buffer = XLSX.write(book, { type: 'array', bookType: 'xlsx' })
    const file = { arrayBuffer: async () => buffer }
    const rows = await readPunchFile(file)
    expect(rows[0]).toEqual(HEADER)
    expect(rows[1]).toEqual(['MI-01', 'Alpha', '07:45\n12:00', '', '8'])
  })
})

describe('exportDayCsv', () => {
  it('produit un CSV ; avec BOM, pauses en bandeau et guillemets échappés', async () => {
    let blob
    // jsdom ne fournit pas createObjectURL : on le simule.
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b) => { blob = b; return 'blob:x' }, revokeObjectURL: () => {} }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    exportDayCsv({
      columns: ['1A', '1B'],
      slots: [
        { time: '07:30', kind: 'course', cells: { '1A': 'MATHS\n(NGANTCHA ALAIN)', '1B': 'Cours "spécial"' } },
        { time: '10:00', kind: 'break', label: 'SHORT BREAK', cells: {} },
        { time: '11:00', kind: 'empty', label: '', cells: {} },
      ],
    }, 'lundi')

    expect(click).toHaveBeenCalledOnce()
    // Le Blob de jsdom n'a pas arrayBuffer() : lecture via FileReader.
    const bytes = await new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(new Uint8Array(reader.result))
      reader.readAsArrayBuffer(blob)
    })
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const text = new TextDecoder().decode(bytes.slice(3))
    expect(text.split('\n')).toEqual([
      'Heure;1A;1B',
      '07:30;"MATHS / (NGANTCHA ALAIN)";"Cours ""spécial"""',
      '10:00;SHORT BREAK',
      '11:00;',
    ])
  })
})
