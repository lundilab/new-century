import { canonicalSchoolCode, schoolHasTimetable } from './school'

export const PERSONNEL_TYPES = [
  { value: 'collaborator', label: { fr: 'Collaborateur', en: 'Staff' } },
  { value: 'aide', label: { fr: 'Aide', en: 'Assistant' } },
  { value: 'administration', label: { fr: 'Administration', en: 'Administration' } },
  { value: 'driver', label: { fr: 'Personnel chauffeur', en: 'Drivers' } },
  { value: 'cleaning', label: { fr: 'Service d’entretien', en: 'Maintenance staff' } },
]

export function personnelTypesForSchool(school = '') {
  const code = canonicalSchoolCode(school)
  return PERSONNEL_TYPES.filter((item) => item.value !== 'aide' || ['NCBS', 'NCIIBS'].includes(code))
}

const PERSONNEL_TYPE_STORAGE_KEY = 'ncil-personnel-type'

/* Statut permanent / vacataire (vacant pour l'entretien), même règle que le
   backend (employment.has_employment_status, décision du 2026-12-01) :
   enseignants des écoles avec emploi du temps (NCIL, NCILII) et service
   d'entretien. NCBS / NCIIBS, Administration et chauffeurs : sans statut.
   Sans école précisée, un collaborateur est supposé avoir un statut. */
export function hasEmploymentStatus(personnelType, school = '') {
  // NCBS / NCIIBS : ni permanent ni vacataire, quelle que soit la catégorie.
  if (school && !schoolHasTimetable(school)) return false
  return personnelType === 'collaborator' || personnelType === 'cleaning'
}

export function readStoredPersonnelType() {
  try {
    const stored = window.localStorage.getItem(PERSONNEL_TYPE_STORAGE_KEY)
    return PERSONNEL_TYPES.some((item) => item.value === stored) ? stored : 'collaborator'
  } catch {
    return 'collaborator'
  }
}

export function storePersonnelType(value) {
  if (!PERSONNEL_TYPES.some((item) => item.value === value)) return
  try {
    window.localStorage.setItem(PERSONNEL_TYPE_STORAGE_KEY, value)
  } catch {
    // Category selection still works for the current page when storage is disabled.
  }
}

export function personnelTypeLabel(value, fr = true) {
  const type = PERSONNEL_TYPES.find((item) => item.value === value) || PERSONNEL_TYPES[0]
  return type.label[fr ? 'fr' : 'en']
}

/* Personnes d'une catégorie, pour les compteurs (« 3 collaborateur(s) irrégulier(s) »). */
const STAFF_NOUNS = {
  collaborator: ['collaborateur(s)', 'staff member(s)'],
  aide: ['aide(s)', 'assistant(s)'],
  administration: ['agent(s) administratif(s)', 'administrative staff'],
  driver: ['chauffeur(s)', 'driver(s)'],
  cleaning: ['agent(s) d’entretien', 'maintenance staff'],
}
export function staffNoun(personnelType, fr = true) {
  return (STAFF_NOUNS[personnelType] || STAFF_NOUNS.collaborator)[fr ? 0 : 1]
}
