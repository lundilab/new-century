/**
 * Donnees des visuels de la fiche 360° (fonctions pures).
 *
 * Couleurs de statut validees avec le validateur dataviz (fond blanc,
 * toutes paires) : bleu / ambre / rouge / turquoise passent les seuils
 * daltonisme et vision normale. Ambre et turquoise sont sous 3:1 de
 * contraste : chaque case porte donc une lettre, la legende et le tableau
 * detaille donnent la meme information sans la couleur.
 */
const STATUS_META = {
  PRESENT: { fr: 'Présent', en: 'Present', letter: 'P', color: '#2a78d6', ink: '#ffffff' },
  LATE: { fr: 'Retard', en: 'Late', letter: 'R', color: '#eda100', ink: '#1f1a0e' },
  ABSENT: { fr: 'Absent', en: 'Absent', letter: 'A', color: '#d03b3b', ink: '#ffffff' },
  JUSTIFIED: { fr: 'Absence justifiée', en: 'Justified absence', letter: 'J', color: '#1baf7a', ink: '#0d2a1f' },
  EXCUSED: { fr: 'Retard excusé', en: 'Excused late', letter: 'E', color: '#1baf7a', ink: '#0d2a1f' },
  // Present ce jour-la, mais un cours manque confirme (vacataire / hors contrat).
  MISSED: { fr: 'Cours manqué', en: 'Missed lesson', letter: 'M', color: '#eda100', ink: '#1f1a0e' },
  // Information secondaire (jour sans cours) : gris neutre + lettre, pas une teinte de plus.
  EXTRA: { fr: 'Pointage sans cours', en: 'Punched, no lesson', letter: 'S', color: '#d3d9d5', ink: '#2b3a35' },
  OFF: { fr: 'Sans cours', en: 'No lesson', letter: '', color: '#eef1ee', ink: '#898781' },
  UPCOMING: { fr: 'À venir', en: 'Upcoming', letter: '', color: '#ffffff', ink: '#898781' },
}
// Ordre de lecture : du plus favorable au neutre (legende, barre empilee).
const STATUS_ORDER = ['PRESENT', 'EXTRA', 'LATE', 'MISSED', 'EXCUSED', 'JUSTIFIED', 'ABSENT', 'OFF', 'UPCOMING']
// Corrections possibles depuis Irregularites (PRESENT/ABSENT/LATE deja couverts).
export function statusMeta(status) {
  return STATUS_META[status] || { fr: status, en: status, letter: '?', color: '#c3c2b7', ink: '#0b0b0b' }
}

export function statusLabel(status, fr = true) {
  const meta = statusMeta(status)
  return fr ? meta.fr : meta.en
}

/* Semaines du calendrier (lundi -> dimanche), cases vides avant le 1er. */
export function calendarWeeks(days) {
  if (!days.length) return []
  const byDate = Object.fromEntries(days.map((day) => [day.date, day]))
  const first = new Date(`${days[0].date}T12:00:00Z`)
  const year = first.getUTCFullYear()
  const month = first.getUTCMonth()
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  // Decalage calcule sur le 1er du mois, pas sur le premier jour fourni.
  const offset = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7 // lundi = 0
  const cells = Array.from({ length: offset }, () => null)
  for (let d = 1; d <= lastDay; d += 1) {
    const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    cells.push(byDate[iso] || { date: iso, status: 'UPCOMING', lessons: [], scans: [] })
  }
  while (cells.length % 7) cells.push(null)
  const weeks = []
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))
  return weeks
}

/* Repartition des statuts (ordre fixe, statuts absents omis). */
export function statusShares(days, keep = STATUS_ORDER) {
  const counts = {}
  days.forEach((day) => { counts[day.status] = (counts[day.status] || 0) + 1 })
  const total = keep.reduce((sum, status) => sum + (counts[status] || 0), 0)
  return keep
    .filter((status) => counts[status])
    .map((status) => ({ status, count: counts[status], share: total ? counts[status] / total : 0 }))
}

export function clockToMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})/.exec(value || '')
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

export function minutesToClock(minutes) {
  if (minutes == null) return ''
  const rounded = Math.round(minutes)
  return `${String(Math.floor(rounded / 60)).padStart(2, '0')}:${String(rounded % 60).padStart(2, '0')}`
}

/* Domaine vertical du graphique des arrivees : arrondi a l'heure, debuts du
   premier cours inclus (le retard se mesure par rapport a eux). */
export function arrivalDomain(days) {
  const values = days.map((day) => clockToMinutes(day.firstScan)).filter((value) => value != null)
  // Sans aucun pointage, pas de graphique.
  if (!values.length) return null
  days.forEach((day) => {
    const start = clockToMinutes(day.firstLessonStart)
    if (start != null && day.firstScan) values.push(start)
  })
  const min = Math.floor(Math.min(...values) / 60) * 60
  let max = Math.ceil(Math.max(...values) / 60) * 60
  if (max === min) max = min + 60
  const step = max - min > 360 ? 120 : 60
  const ticks = []
  for (let t = min; t <= max; t += step) ticks.push(t)
  return { min, max, ticks }
}

export function initials(name) {
  return String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase()
}

export function formatDayLabel(iso, fr = true) {
  return new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'Africa/Dakar' })
    .format(new Date(`${iso}T12:00:00Z`))
}

export function formatDuration(minutes) {
  if (minutes == null) return '—'
  const h = Math.floor(minutes / 60)
  const m = Math.round(minutes % 60)
  return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`
}
