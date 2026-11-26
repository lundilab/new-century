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
