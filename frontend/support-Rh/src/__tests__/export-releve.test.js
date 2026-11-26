import { describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'

// Le telechargement reel (writeFile) est simule ; l'ecriture/lecture du classeur reste reelle.
vi.mock('xlsx', async (importOriginal) => ({ ...(await importOriginal()), writeFile: vi.fn() }))
import { BOOK_TYPES, buildWorkbook, csvSafe, exportExtension, exportFileName, exportUpdatedReleve, irregularityRows } from '../utils/exportReleve'

const DATA = {
  filename: 'ncil-111026-Punch+Record.xls', extension: 'xls', school: 'NCIL', month: '2026-10', version: 2, evaluatedUntil: '2026-10-10',
  header: ['Staff Code', 'Name', '10-05', '10-06'],
  punches: [['NC3-000', 'NGANTCHA ALAIN', '', '07:50\n15:00'], ['NC1-46', 'LUKONG STEPHEN', '07:13\n15:57', '07:08\n16:21']],
  statuses: [['NC3-000', 'NGANTCHA ALAIN', 'J', 'R'], ['NC1-46', 'LUKONG STEPHEN', 'P', 'P']],
  statusLegend: { J: 'JUSTIFIED' },
  irregularities: [
    { staffCode: 'NC3-000', staffName: 'NGANTCHA ALAIN', date: '2026-10-05', type: 'ABSENT', minutes: 0, detail: 'Absent — cours attendu.', status: 'JUSTIFIED', reason: 'Certificat médical', decidedBy: 'Awa Diop', decidedAt: '2026-10-07T09:30:00+00:00' },
    { staffCode: 'NC3-000', staffName: 'NGANTCHA ALAIN', date: '2026-10-06', type: 'LATE', minutes: 20, detail: 'Retard de 20 min.', status: 'PENDING', reason: '', decidedBy: '', decidedAt: '' },
  ],
}

describe('export du relevé à jour', () => {
  it('même extension que le fichier importé (repli xlsx)', () => {
    expect(exportExtension(DATA)).toBe('xls')
    expect(exportExtension({ extension: 'CSV' })).toBe('csv')
    expect(exportExtension({ extension: 'exe' })).toBe('xlsx')
    expect(BOOK_TYPES.xls).toBe('biff8')
  })

  it('nom : nom d’origine + « a-jour » + version, caractères interdits retirés', () => {
    expect(exportFileName(DATA)).toBe('ncil-111026-Punch+Record-a-jour-v2.xls')
    expect(exportFileName({ ...DATA, filename: 'a/b:c.xlsx', extension: 'xlsx' }, '-irregularites')).toBe('a_b_c-a-jour-v2-irregularites.xlsx')
  })

  it('feuille des irrégularités avec décision et auteur', () => {
    const rows = irregularityRows(DATA)
    expect(rows[0]).toEqual(['Staff Code', 'Name', 'Date', 'Type', 'Minutes', 'Détail', 'Statut final', 'Motif', 'Décidé par', 'Décidé le'])
    expect(rows[1].slice(3, 10)).toEqual(['Absence', '', 'Absent — cours attendu.', 'Justifiée', 'Certificat médical', 'Awa Diop', '2026-10-07 09:30'])
    expect(rows[2][6]).toBe('À traiter')
  })

  it('classeur .xls réel : 3 feuilles, la 1re identique au format de la pointeuse', () => {
    const bytes = XLSX.write(buildWorkbook(XLSX, DATA), { bookType: 'biff8', type: 'array' })
    const book = XLSX.read(bytes, { type: 'array' })
    expect(book.SheetNames).toEqual(['Punch Record', 'Statuts', 'Irrégularités'])
    const punch = XLSX.utils.sheet_to_json(book.Sheets['Punch Record'], { header: 1, raw: false, defval: '' })
    expect(punch).toEqual([DATA.header, ...DATA.punches])
    const statuses = XLSX.utils.sheet_to_json(book.Sheets.Statuts, { header: 1, raw: false, defval: '' })
    expect(statuses[1]).toEqual(['NC3-000', 'NGANTCHA ALAIN', 'J', 'R'])
  })

  it('CSV : un texte commençant par = + - @ ne peut pas devenir une formule', () => {
    expect(['=HYPERLINK("x")', '+1', '-2', '@SUM(A1)', 'Certificat', 3].map(csvSafe)).toEqual(["'=HYPERLINK(\"x\")", "'+1", "'-2", "'@SUM(A1)", 'Certificat', 3])
  })

  it('télécharge un fichier (deux pour un CSV)', async () => {
    expect(await exportUpdatedReleve(DATA)).toEqual(['ncil-111026-Punch+Record-a-jour-v2.xls'])
    expect(XLSX.writeFile.mock.calls[0].slice(1)).toEqual(['ncil-111026-Punch+Record-a-jour-v2.xls', { bookType: 'biff8' }])
    expect(XLSX.writeFile.mock.calls[0][0].SheetNames).toHaveLength(3)
    const names = await exportUpdatedReleve({ ...DATA, filename: 'releve.csv', extension: 'csv' })
    expect(names).toEqual(['releve-a-jour-v2.csv', 'releve-a-jour-v2-irregularites.csv'])
    expect(XLSX.writeFile.mock.calls.slice(1).map((call) => call[2])).toEqual([{ bookType: 'csv' }, { bookType: 'csv' }])
  })
})
