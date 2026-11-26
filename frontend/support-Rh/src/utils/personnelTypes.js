export const PERSONNEL_TYPES = [
  { value: 'collaborator', label: { fr: 'Collaborateur', en: 'Staff' } },
  { value: 'administration', label: { fr: 'Administration', en: 'Administration' } },
  { value: 'driver', label: { fr: 'Personnel chauffeur', en: 'Drivers' } },
  { value: 'cleaning', label: { fr: 'Service d’entretien', en: 'Maintenance staff' } },
]

const PERSONNEL_TYPE_STORAGE_KEY = 'ncil-personnel-type'

/* Statut permanent / vacataire (vacant pour l'entretien) : collaborateurs et
   service d'entretien (même règle que le backend, EMPLOYMENT_PERSONNEL_TYPES).
   Administration et chauffeurs : attendus chaque jour ouvré, sans statut. */
export function hasEmploymentStatus(personnelType) {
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
  administration: ['agent(s) administratif(s)', 'administrative staff'],
  driver: ['chauffeur(s)', 'driver(s)'],
  cleaning: ['agent(s) d’entretien', 'maintenance staff'],
}
export function staffNoun(personnelType, fr = true) {
  return (STAFF_NOUNS[personnelType] || STAFF_NOUNS.collaborator)[fr ? 0 : 1]
}
