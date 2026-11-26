/* Colonnes du rapport, partagées par le tableau, l'aperçu et le PDF : une case
   décochée dans l'aperçu retire la colonne de l'aperçu et du PDF.
   Une ligne par personne ; les colonnes « perDate » ont une sous-ligne par date. */
import { employmentLabel } from './employment'
import { entryObservation, entryTime, punchFollowUp, regularizationLabel, regularizedByLabel } from './reportObservations'

export const REPORT_COLUMNS = [
  { key: 'name', label: ['Nom et prénom', 'Name'] },
  { key: 'code', label: ['Code', 'Code'] },
  { key: 'status', label: ['Statut', 'Status'], needsStatus: true },
  { key: 'count', label: ['Nombre', 'Count'] },
  { key: 'observation', label: ['Observation', 'Observation'], perDate: true },
  { key: 'dates', label: ['Dates', 'Dates'], perDate: true },
  { key: 'time', label: ['Heure', 'Time'], perDate: true },
  { key: 'punches', label: ['Pointages', 'Punches'], perDate: true },
  { key: 'followUp', label: ['Suivi', 'Follow-up'], perDate: true },
  // Décision du module Irrégularités et son auteur, date par date.
  { key: 'regularization', label: ['Régularisation', 'Regularization'], perDate: true },
  { key: 'regularizedBy', label: ['Régularisé par', 'Regularized by'], perDate: true },
]

const shortDate = (iso, includeYear = false) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}${includeYear ? `/${iso.slice(0, 4)}` : ''}`
const fullDate = (iso) => iso.split('-').reverse().join('/')

export const columnLabel = (column, fr = true) => column.label[fr ? 0 : 1]

/* Colonnes proposées : « Statut » seulement pour les collaborateurs. */
export function availableColumns(withStatus) {
  return REPORT_COLUMNS.filter((column) => withStatus || !column.needsStatus)
}

/* Colonnes choisies, dans l'ordre du tableau (clés inconnues ignorées). */
export function selectedColumns(keys, withStatus) {
  return availableColumns(withStatus).filter((column) => keys.includes(column.key))
}

/* Ligne sans date (filtres « Tout le personnel » et « Jamais pointé »). */
function noObservationValue(key, group, fr) {
  if (key === 'observation') {
    if (group.neverPunched) return fr ? 'Jamais pointé' : 'Never punched'
    if (group.present) return fr ? 'Présent' : 'Present'
    return fr ? 'Aucune irrégularité retenue' : 'No irregularity selected'
  }
  if (key === 'count') return '0'
  if (key === 'dates' && group.neverPunched && group.since) {
    return fr
      ? `Du ${fullDate(group.since)}${group.until ? ` au ${fullDate(group.until)}` : ''}`
      : `From ${fullDate(group.since)}${group.until ? ` to ${fullDate(group.until)}` : ''}`
  }
  if (key === 'punches' && group.neverPunched) return fr ? 'Aucun' : 'None'
  return '—'
}

/* Valeur d'une personne pour une colonne : une chaîne, ou une liste (une
   valeur par date) pour les colonnes datées. */
export function columnValue(key, group, fr = true) {
  if (group.noObservation && !['name', 'code', 'status'].includes(key)) return noObservationValue(key, group, fr)
  switch (key) {
    case 'name': return group.name
    case 'code': return group.staffCode
    case 'status': return employmentLabel(group.employment, fr, group.personnelType)
    case 'count': return String(group.entries.length)
    case 'observation': return group.entries.map((entry) => entryObservation(entry, fr))
    case 'dates': return group.entries.map((entry) => shortDate(entry.date, group.includeYear))
    case 'time': return group.entries.map((entry) => entryTime(entry, fr))
    case 'punches': return group.entries.map((entry) => entry.scans.join(' – ') || '—')
    case 'followUp': return group.entries.map((entry) => punchFollowUp(entry.scans, fr, group.employment))
    case 'regularization': return group.entries.map((entry) => regularizationLabel(entry.followUp, fr))
    case 'regularizedBy': return group.entries.map((entry) => regularizedByLabel(entry.followUp, fr))
    default: return ''
  }
}
