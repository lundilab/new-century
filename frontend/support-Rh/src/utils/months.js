/* Mois proposés par le sélecteur d'un module : les mois qui ont un relevé,
   plus le mois demandé (mois global choisi dans la Vue d'ensemble, ou mois
   en cours) même s'il n'a pas encore de relevé. Du plus récent au plus ancien. */
export function monthOptions(requested, months = []) {
  return [...new Set([requested, ...months].filter(Boolean))].sort().reverse()
}

/* « 2026-10 » -> « octobre 2026 » (sélecteur du mois global de l'en-tête). */
export function monthLabel(month, fr = true) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) return month || ''
  const [year, index] = month.split('-').map(Number)
  return new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { month: 'long', year: 'numeric' }).format(new Date(year, index - 1, 1))
}

/* Les `count` derniers mois jusqu'à `fromMonth` inclus (« 2026-12 », « 2026-11 »…) :
   le mois global reste choisissable dans tous les modules, même avant que
   la liste des relevés soit chargée. */
export function recentMonths(fromMonth, count = 12) {
  if (!/^\d{4}-\d{2}$/.test(fromMonth || '')) return []
  const [year, month] = fromMonth.split('-').map(Number)
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1 - index, 1))
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
  })
}

/* Année scolaire (septembre -> août), même règle que le backend
   (followup.school_year_of) : « 2026-10 » -> 2026 (année 2026–2027). */
export function schoolYearOf(month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) return null
  const [year, number] = month.split('-').map(Number)
  return number >= 9 ? year : year - 1
}

export function schoolYearLabel(startYear, fr = true) {
  return `${fr ? 'Année scolaire' : 'School year'} ${startYear}–${startYear + 1}`
}

/* Mois regroupés par année scolaire, la plus récente d'abord :
   [{ year: 2026, label: 'Année scolaire 2026–2027', months: ['2026-12', …] }]. */
export function groupBySchoolYear(months, fr = true) {
  const groups = new Map()
  for (const month of [...new Set(months.filter(Boolean))].sort().reverse()) {
    const year = schoolYearOf(month)
    if (year === null) continue
    if (!groups.has(year)) groups.set(year, [])
    groups.get(year).push(month)
  }
  return [...groups.entries()].sort((a, b) => b[0] - a[0]).map(([year, items]) => ({ year, label: schoolYearLabel(year, fr), months: items }))
}
