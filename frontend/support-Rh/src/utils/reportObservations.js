/* Types d'observation du module Rapports, dans l'ordre d'affichage. */
export const OBSERVATION_TYPES = ['ABSENT', 'MISSED_LESSON', 'LATE', 'EARLY_LEAVE', 'SINGLE_PUNCH', 'NO_END']

/* Une ligne par personne, une sous-ligne par date : toutes ses observations
   regroupées (« TANG TANG · Retard ×1 · Pointé 1 seule fois ×2 »). Seules
   les observations sélectionnées (toutes si aucune) sont retenues ; un jour
   peut en porter plusieurs (ex. cours manqué + retard). */
export function aggregateObservations(rows, selected, includeYear = false, personnelType = '') {
  const people = new Map()
  rows.forEach((row) => {
    const events = (row.events || [])
      .filter((event) => !selected.size || selected.has(event.type))
      .sort((a, b) => OBSERVATION_TYPES.indexOf(a.type) - OBSERVATION_TYPES.indexOf(b.type))
    if (!events.length) return
    if (!people.has(row.staffCode)) {
      people.set(row.staffCode, { key: row.staffCode, staffCode: row.staffCode, name: row.name, employment: row.employment, workDays: row.workDays, personnelType, includeYear, entries: [] })
    }
    people.get(row.staffCode).entries.push({ date: row.date, events, scans: row.scans, followUp: row.followUp })
  })
  return [...people.values()]
    .map((group) => {
      const entries = group.entries.sort((a, b) => a.date.localeCompare(b.date))
      // Nombre de dates par observation, dans l'ordre des types.
      const typeCounts = OBSERVATION_TYPES
        .map((type) => [type, entries.filter((entry) => entry.events.some((event) => event.type === type)).length])
        .filter(([, count]) => count)
      return { ...group, entries, typeCounts }
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'fr') || a.staffCode.localeCompare(b.staffCode, 'fr'))
}

/* Résumé d'une personne : « Retard ×1 · Pointé 1 seule fois ×2 ». */
export function observationSummary(group, fr = true) {
  return (group.typeCounts || []).map(([type, count]) => `${observationLabel(type, fr)} ×${count}`).join(' · ')
}

/* Observations d'une date (« Cours manqué + Retard ») et heures associées. */
export function entryObservation(entry, fr = true) {
  return entry.events.map((event) => observationLabel(event.type, fr)).join(' + ')
}
export function entryTime(entry, fr = true) {
  return entry.events.map((event) => timeLabel(event.type, event.time, fr)).join(' · ')
}

/* Colonne « Heure » : l'heure qui explique l'observation, avec son sens. */
const TIME_WORDS = {
  ABSENT: ['attendu', 'expected'],
  MISSED_LESSON: ['cours', 'lesson'],
  LATE: ['arrivé', 'arrived'],
  EARLY_LEAVE: ['parti', 'left'],
  SINGLE_PUNCH: ['pointé', 'punched'],
  NO_END: ['pointé', 'punched'],
}
export function timeLabel(type, time, fr = true) {
  // Absence un jour de présence d'un permanent sans cours : pas d'heure fixe.
  if (!time) return type === 'ABSENT' ? (fr ? 'attendu (jour de présence)' : 'expected (work day)') : '—'
  return `${(TIME_WORDS[type] || ['', ''])[fr ? 0 : 1]} ${time}`.trim()
}

// Fin de journée : un pointage à partir de 15:10 est un pointage de sortie.
export const END_OF_DAY = '15:10'
// Deux badges à moins de 5 min = un seul passage (même règle que le serveur).
const SAME_PASSAGE_MINUTES = 5
const toMinutes = (clock) => {
  const [hours, minutes] = String(clock).split(':').map(Number)
  return hours * 60 + minutes
}

/* Colonne « Suivi » : comment la personne a pointé ce jour-là.
   Libellés brefs : Absence · Pointé au début (07:25), pas d’heure de fin ·
   Pointé en fin (≥ 15:10) · Pointé 2 fois (07:10, 07:12), pas d’heure de fin ·
   Pointé au début et en fin. */
export function punchFollowUp(scans = [], fr = true, employment = '') {
  if (!scans.length) return fr ? 'Absence (aucun pointage)' : 'Absent (no punch)'
  const list = scans.join(', ')
  if (employment === 'vacataire') {
    return fr
      ? `Pointé ${scans.length} fois (${list})`
      : `Punched ${scans.length} ${scans.length === 1 ? 'time' : 'times'} (${list})`
  }
  const end = toMinutes(END_OF_DAY)
  const sameMoment = toMinutes(scans.at(-1)) - toMinutes(scans[0]) < SAME_PASSAGE_MINUTES
  if (scans.length === 1) {
    return toMinutes(scans[0]) >= end
      ? (fr ? `Pointé en fin (${scans[0]}), pas d’heure d’arrivée` : `Punched at the end (${scans[0]}), no arrival`)
      : (fr ? `Pointé au début (${scans[0]}), pas d’heure de fin` : `Punched at the start (${scans[0]}), no end time`)
  }
  if (sameMoment) {
    return toMinutes(scans[0]) >= end
      ? (fr ? `Pointé ${scans.length} fois en fin (${list}), pas d’heure d’arrivée` : `Punched ${scans.length} times at the end (${list}), no arrival`)
      : (fr ? `Pointé ${scans.length} fois (${list}), pas d’heure de fin` : `Punched ${scans.length} times (${list}), no end time`)
  }
  if (toMinutes(scans.at(-1)) >= end) {
    return toMinutes(scans[0]) >= end
      ? (fr ? `Pointé en fin seulement (${list})` : `Punched at the end only (${list})`)
      : (fr ? `Pointé au début et en fin (${scans[0]} – ${scans.at(-1)})` : `Punched at start and end (${scans[0]} – ${scans.at(-1)})`)
  }
  return fr ? `Pointé ${scans.length} fois (${list}), pas en fin (avant ${END_OF_DAY})` : `Punched ${scans.length} times (${list}), not at the end (before ${END_OF_DAY})`
}

/* Libellé bref d'une observation (tableau, aperçu, PDF, CSV). */
const OBSERVATION_LABELS = {
  ABSENT: ['Absence', 'Absence'],
  MISSED_LESSON: ['Cours manqué', 'Missed lesson'],
  LATE: ['Retard', 'Late'],
  EARLY_LEAVE: ['Départ anticipé', 'Early leave'],
  SINGLE_PUNCH: ['Pointé 1 seule fois', 'Single punch'],
  NO_END: ['Sans heure de fin', 'No end time'],
}
export function observationLabel(type, fr = true) {
  return (OBSERVATION_LABELS[type] || [type, type])[fr ? 0 : 1]
}

/* Régularisation d'un cas (décision prise dans le module Irrégularités),
   mêmes libellés que ce module. Sans décision : « À traiter ». */
const DECISION_WORDS = {
  JUSTIFIED: ['Justifiée', 'Justified'],
  EXCUSED: ['Justifiée', 'Justified'],
  PRESENT: ['Annulée (présent)', 'Cancelled (present)'],
}
export function regularizationLabel(followUp, fr = true) {
  if (!followUp?.status) return fr ? 'À traiter' : 'To review'
  const label = (DECISION_WORDS[followUp.status] || ['Non justifiée', 'Unjustified'])[fr ? 0 : 1]
  return followUp.reason ? `${label} — ${followUp.reason}` : label
}

/* Qui a régularisé : « M Minyem (DRH) · 12/11/2026 » ; « — » sans décision. */
export function regularizedByLabel(followUp, fr = true) {
  const author = followUp?.decidedBy
  if (!author?.name) return followUp?.status ? (fr ? 'Auteur non enregistré' : 'Author not recorded') : '—'
  const when = author.at ? new Date(author.at).toLocaleDateString(fr ? 'fr-FR' : 'en-GB', { timeZone: 'Africa/Dakar' }) : ''
  return `${author.name}${author.role ? ` (${author.role})` : ''}${when ? ` · ${when}` : ''}`
}
