import { describe, expect, it } from 'vitest'
import { formatIsoDate, monthOfRows, sniffPunchRows } from '../utils/punchFile'

// Complemente import-and-timetable.test.js : uniquement les cas non couverts.
describe('sniffPunchRows — cas limites', () => {
  it('en-tête sans colonne de jour : aucune colonne, aucun collaborateur', () => {
    expect(sniffPunchRows([['Staff Code', 'Name']])).toEqual({ header: ['Staff Code', 'Name'], dayColumns: [], staffCount: 0 })
  })

  it('compte les collaborateurs à partir des lignes de données', () => {
    const rows = [['Staff Code', 'Name', '10-01'], ['A', 'Alpha', ''], ['B', 'Beta', ''], ['C', 'Gamma', '']]
    expect(sniffPunchRows(rows).staffCount).toBe(3)
  })

  it('renvoie les colonnes telles quelles (le trim ne sert qu’au test)', () => {
    expect(sniffPunchRows([['a', 'b', ' 10-01 ']]).dayColumns).toEqual([' 10-01 '])
  })
})

describe('monthOfRows — colonnes multiples et bornes', () => {
  const now = new Date('2026-10-17T10:00:00Z')

  it('se fie à la première colonne de jour détectée', () => {
    // Première colonne 11 (supérieure au mois courant 10) → année précédente.
    expect(monthOfRows([['Staff Code', 'Name', '11-01', '10-05']], now)).toBe('2025-11')
    // Première colonne dans le mois courant → même année.
    expect(monthOfRows([['Staff Code', 'Name', '10-05', '11-01']], now)).toBe('2026-10')
  })

  it('rejette un mois hors bornes 1-12 même si l’en-tête ressemble à une date', () => {
    // « 99-01 » passe le filtre d’en-tête (\d{1,2}-\d{1,2}) mais le mois est invalide.
    expect(monthOfRows([['Staff Code', 'Name', '99-01']], now)).toBe('')
  })

  it('renvoie une chaîne vide sans ligne du tout', () => {
    expect(monthOfRows([], now)).toBe('')
  })
})

describe('formatIsoDate — contrat réel (texte ISO uniquement)', () => {
  it('inverse année/mois/jour sans re-padded', () => {
    expect(formatIsoDate('2026-10-05')).toBe('05/10/2026')
    expect(formatIsoDate('2026-1-5')).toBe('5/1/2026')
  })

  it('renvoie une chaîne vide pour toute valeur falsy', () => {
    expect(formatIsoDate('')).toBe('')
    expect(formatIsoDate(undefined)).toBe('')
    expect(formatIsoDate(0)).toBe('')
  })
})

describe('schoolFromFileName', () => {
  const schools = [{ code: 'NCIL' }, { code: 'NCILII' }]
  it('reconnait l’école entre parenthèses dans le nom exporté par la pointeuse', async () => {
    const { canonicalSchoolCode, schoolFromFileName, storeSchool } = await import('../utils/school')
    expect(schoolFromFileName('Enregistrement+de+pointage (ncil).xls', schools)).toBe('NCIL')
    // NCIL2 : ancien nom de NCILII (dossiers « Emploi de temps NCIL2 »).
    expect(schoolFromFileName('Enregistrement+de+pointage (ncil2).xls', schools)).toBe('NCILII')
    expect(schoolFromFileName('releve.xlsx', schools)).toBe('')
    expect(schoolFromFileName('export (copie).xls', schools)).toBe('')
    const canonicalSchools = [{ code: 'NCBS' }, { code: 'NCIIBS' }]
    expect(schoolFromFileName('export (ncilbs).xls', canonicalSchools)).toBe('NCBS')
    expect(schoolFromFileName('export (ncilbsii).xls', canonicalSchools)).toBe('NCIIBS')
    expect(canonicalSchoolCode('ncilbs2')).toBe('NCIIBS')
    storeSchool('NCILBS')
    expect(window.localStorage.getItem('ncil-school')).toBe('NCBS')
  })
})
