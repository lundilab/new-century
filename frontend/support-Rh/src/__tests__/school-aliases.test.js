import { afterEach, describe, expect, it } from 'vitest'
import { OFFICIAL_DEPARTMENTS, canonicalSchoolCode, readStoredSchool, schoolFromFileName, storeSchool } from '../utils/school'

afterEach(() => window.localStorage.clear())

describe('codes d’école : quatre codes canoniques et alias partagés avec le backend', () => {
  it('n’expose que les quatre écoles canoniques', () => {
    expect(OFFICIAL_DEPARTMENTS.map(({ code }) => code)).toEqual(['NCBS', 'NCIIBS', 'NCILII', 'NCIL'])
  })

  it('normalise les anciens codes', () => {
    expect(['ncil2', ' NCIL2 ', 'NCILII', 'ncilbs', 'NCILBS2', 'NC2BS', 'NCIL'].map(canonicalSchoolCode))
      .toEqual(['NCILII', 'NCILII', 'NCILII', 'NCBS', 'NCIIBS', 'NCIIBS', 'NCIL'])
  })

  it('reconnaît l’école dans le nom d’export de la pointeuse', () => {
    expect(schoolFromFileName('Enregistrement+de+pointage (ncil2).xls', OFFICIAL_DEPARTMENTS)).toBe('NCILII')
    expect(schoolFromFileName('Enregistrement+de+pointage (nc2bs).xls', OFFICIAL_DEPARTMENTS)).toBe('NCIIBS')
    expect(schoolFromFileName('Enregistrement+de+pointage (ncil).xls', OFFICIAL_DEPARTMENTS)).toBe('NCIL')
    // « (5) » : numéro de copie du navigateur, pas une école.
    expect(schoolFromFileName('Enregistrement+de+pointage (5).xls', OFFICIAL_DEPARTMENTS)).toBe('')
  })

  it('mémorise le code canonique et ignore un code inconnu', () => {
    storeSchool('ncil2')
    expect(window.localStorage.getItem('ncil-school')).toBe('NCILII')
    expect(readStoredSchool()).toBe('NCILII')
    storeSchool('NCIL3')
    expect(readStoredSchool()).toBe('')
  })
})
