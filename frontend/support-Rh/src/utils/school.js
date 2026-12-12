/* Ecole choisie, partagee entre la Vue d'ensemble et le module Collaborateurs. */
export const OFFICIAL_DEPARTMENTS = [
  { code: 'NCBS', name: 'NCBS' },
  { code: 'NCIIBS', name: 'NCIIBS' },
  { code: 'NCILII', name: 'NCILII' },
  { code: 'NCIL', name: 'NCIL — Secondaire anglophone' },
]
// NCIL2 : nom des dossiers et des exports « (ncil2) » de la seconde école NCIL.
const SCHOOL_CODE_ALIASES = {
  NCIL2: 'NCILII',
  NCILBS: 'NCBS',
  NC2BS: 'NCIIBS',
  NCILBS2: 'NCIIBS',
  NCILBSII: 'NCIIBS',
}
const SCHOOL_STORAGE_KEY = 'ncil-school'

export function canonicalSchoolCode(code) {
  const normalized = String(code || '').trim().toUpperCase()
  return SCHOOL_CODE_ALIASES[normalized] || normalized
}

export function readStoredSchool() {
  try {
    const code = canonicalSchoolCode(window.localStorage.getItem(SCHOOL_STORAGE_KEY))
    return OFFICIAL_DEPARTMENTS.some((school) => school.code === code) ? code : ''
  } catch { return '' }
}

export function storeSchool(code) {
  try {
    const canonicalCode = canonicalSchoolCode(code)
    if (OFFICIAL_DEPARTMENTS.some((school) => school.code === canonicalCode)) {
      window.localStorage.setItem(SCHOOL_STORAGE_KEY, canonicalCode)
    } else {
      window.localStorage.removeItem(SCHOOL_STORAGE_KEY)
    }
  } catch { /* stockage indisponible */ }
}

/* Reconnaît le code d'école entre parenthèses dans le nom de l'export. */
export function schoolFromFileName(name, schools) {
  const match = String(name || '').match(/\(\s*([a-z0-9]+)\s*\)/i)
  const code = match ? canonicalSchoolCode(match[1]) : ''
  return schools.some((item) => item.code === code) ? code : ''
}

/* Mois en cours à l'heure de l'école (Africa/Dakar), « AAAA-MM ».
   Chaque début de mois, l'analyse repart de ce mois (compteurs à zéro
   tant qu'aucun relevé n'est importé ou synchronisé). */
export function currentMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Dakar', year: 'numeric', month: '2-digit' }).formatToParts(now)
  const pick = (type) => parts.find((part) => part.type === type)?.value
  return `${pick('year')}-${pick('month')}`
}

// Écoles avec emploi du temps (décision du 2026-12-01) : seuls leurs
// enseignants sont permanents ou vacataires et payés à l'heure (vacataires).
// NCBS et NCIIBS (NC2BS) : pas d'EDT, pas de statut, salaire fixe par grade.
export const TIMETABLE_SCHOOLS = new Set(['NCIL', 'NCILII'])

export function schoolHasTimetable(code) {
  return TIMETABLE_SCHOOLS.has(canonicalSchoolCode(code))
}
