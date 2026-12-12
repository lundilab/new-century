/* Statut permanent / vacataire d'un collaborateur et jours contractuels. */
export const EMPLOYMENT_TYPES = ['permanent', 'vacataire']
export const WORK_DAYS = [
  ['lundi', 'Lun', 'Mon'], ['mardi', 'Mar', 'Tue'], ['mercredi', 'Mer', 'Wed'],
  ['jeudi', 'Jeu', 'Thu'], ['vendredi', 'Ven', 'Fri'], ['samedi', 'Sam', 'Sat'],
]

/* Service d'entretien : le « vacataire » s'appelle « vacant » (pas de jours
   imposés, jamais absent ; règle du 17/11/2026). */
const VACANT_TYPES = new Set(['cleaning'])
export const isVacantCategory = (personnelType) => VACANT_TYPES.has(personnelType)

/* Statut affiché. Une personne SANS statut (valeur vide : administration et
   chauffeurs hors NCIL / NCIL2, personnel de NCBS / NC2BS) n'est jamais
   étiquetée « Vacataire » (correction du 2026-12-01) ; le défaut « vacataire »
   du 23/10/2026 ne vaut que pour les catégories qui ont un statut. */
export function employmentLabel(value, fr = true, personnelType = '') {
  if (!value) return ''
  if (value === 'permanent') return 'Permanent'
  if (isVacantCategory(personnelType)) return fr ? 'Vacant' : 'Casual'
  return fr ? 'Vacataire' : 'Part-time'
}

/* Libellé d'un groupe : « Permanents », « Vacataires » ou « Vacants ». */
export function employmentPluralLabel(value, fr = true, personnelType = '') {
  if (value === 'permanent') return fr ? 'Permanents' : 'Permanent'
  if (isVacantCategory(personnelType)) return fr ? 'Vacants' : 'Casual'
  return fr ? 'Vacataires' : 'Part-time'
}

/* ['lundi', 'jeudi'] -> « Lun, Jeu » (ordre de la semaine). */
export function workDaysLabel(days, fr = true) {
  const set = new Set(days || [])
  return WORK_DAYS.filter(([key]) => set.has(key)).map(([, short, shortEn]) => (fr ? short : shortEn)).join(', ')
}

export function employmentHint(value, fr = true, days = [], personnelType = '') {
  if (value === 'permanent') {
    return days?.length
      ? (fr ? `Vient ${workDaysLabel(days, fr)} (arrivée et départ). Hors de ces jours : cours validés, reste du temps en heures supplémentaires.` : `Works ${workDaysLabel(days, fr)}; other days: lessons validated, extra time = overtime.`)
      : (fr ? `Jours de présence à cocher : jugé comme un ${isVacantCategory(personnelType) ? 'vacant' : 'vacataire'} en attendant.` : 'Work days to set: judged as part-time meanwhile.')
  }
  if (isVacantCategory(personnelType)) return fr ? 'Pas de jours imposés : jamais absent, ses pointages sont contrôlés les jours où il vient.' : 'No fixed days: never absent, punches checked when present.'
  return fr ? 'Présent ou absent à chacun de ses cours (sans emploi du temps : attendu du lundi au vendredi).' : 'Present or absent for each lesson (no timetable: Monday to Friday).'
}

/* Sans emploi du temps (pointeuse seule) : quand la personne est attendue. */
export function dailyPresenceText(person, personnelType, start, fr = true) {
  if (person?.employment === 'permanent' && person.workDays?.length) {
    return fr ? `Présence attendue ${workDaysLabel(person.workDays, fr)} · arrivée ${start}` : `Expected ${workDaysLabel(person.workDays, fr)} · arrival ${start}`
  }
  if (isVacantCategory(personnelType) && person?.employment !== 'permanent') {
    return fr ? 'Vacant : pas de jours imposés, pointages contrôlés s’il vient' : 'Casual: no fixed days, punches checked when present'
  }
  return fr ? `Présence attendue du lundi au vendredi · arrivée ${start}` : `Expected Monday to Friday · arrival ${start}`
}

/* 125 -> « 2 h 05 » ; 0 -> « — ». */
export function overtimeLabel(minutes) {
  if (!minutes) return '—'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`
}

/* Vacataire par defaut : une ligne sans statut compte comme vacataire. */
export function matchesEmployment(item, value) {
  return value === 'ALL' || (item?.employment || 'vacataire') === value
}

/* Tri « Statut » : permanents d'abord, puis vacataires. */
export function employmentRank(item) {
  return item?.employment === 'permanent' ? 0 : 1
}
