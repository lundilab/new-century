/**
 * Export du releve a jour, dans le meme format que le fichier importe.
 *
 * Feuille 1 « Punch Record » : Staff Code | Name | MM-JJ… (pointages),
 *   structure identique au fichier de la pointeuse, donc reimportable ;
 * Feuille 2 « Statuts » : statut effectif de chaque jour (justifications comprises) ;
 * Feuille 3 « Irrégularités » : cas detectes, decision, motif, auteur.
 * Un CSV n'a qu'une feuille : les irregularites partent dans un second fichier.
 */
export const BOOK_TYPES = { xls: 'biff8', xlsx: 'xlsx', xlsm: 'xlsx', ods: 'ods', csv: 'csv' }

const TYPE_LABELS = { ABSENT: 'Absence', MISSED_LESSON: 'Cours manqué', LATE: 'Retard', EARLY_LEAVE: 'Départ anticipé', MISSING_PUNCH: 'Oubli de pointage' }
const STATUS_LABELS = {
  PENDING: 'À traiter', JUSTIFIED: 'Justifiée', EXCUSED: 'Excusée', PRESENT: 'Annulée (présent)',
  ABSENT: 'Absence confirmée', LATE: 'Non justifiée (confirmée)', MISSED: 'Cours manqué (confirmé)',
}
const LEGEND = { P: 'Présent', R: 'Retard', A: 'Absent', J: 'Absence justifiée', E: 'Retard excusé', S: 'Pointage sans cours', '…': 'À venir' }

/* CSV ouvert dans un tableur : un texte commencant par = + - @ serait execute
   comme formule (injection). On le neutralise par une apostrophe. */
export function csvSafe(value) {
  return typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
}

export function exportExtension(data) {
  const extension = String(data.extension || '').toLowerCase()
  return BOOK_TYPES[extension] ? extension : 'xlsx'
}

/* « ncil-111026-Punch+Record.xls » -> « ncil-111026-Punch+Record-a-jour-v2.xls » */
export function exportFileName(data, suffix = '') {
  const extension = exportExtension(data)
  const base = String(data.filename || `releve-${data.school}-${data.month}`).replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_')
  return `${base}-a-jour-v${data.version}${suffix}.${extension}`
}

export function irregularityRows(data) {
  const header = ['Staff Code', 'Name', 'Date', 'Type', 'Minutes', 'Détail', 'Statut final', 'Motif', 'Décidé par', 'Décidé le']
  return [header, ...data.irregularities.map((item) => [
    item.staffCode, item.staffName, item.date, TYPE_LABELS[item.type] || item.type, item.minutes || '',
    item.detail, STATUS_LABELS[item.status] || item.status, item.reason, item.decidedBy, item.decidedAt ? item.decidedAt.slice(0, 16).replace('T', ' ') : '',
  ])]
}

/* Classeur complet (formats multi-feuilles). */
export function buildWorkbook(XLSX, data) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([data.header, ...data.punches]), 'Punch Record')
  const legend = Object.entries(LEGEND).map(([code, label]) => `${code} = ${label}`).join(' · ')
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([data.header, ...data.statuses, [], [`Légende : ${legend}`], [`Évalué jusqu’au ${data.evaluatedUntil || '—'} · version ${data.version}`]]), 'Statuts')
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(irregularityRows(data)), 'Irrégularités')
  return book
}

/* Telecharge le releve a jour (deux fichiers pour un CSV). Retourne les noms produits. */
export async function exportUpdatedReleve(data) {
  const XLSX = await import('xlsx')
  const extension = exportExtension(data)
  const bookType = BOOK_TYPES[extension]
  if (bookType === 'csv') {
    const main = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(main, XLSX.utils.aoa_to_sheet([data.header, ...data.punches]), 'Punch Record')
    const extra = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(extra, XLSX.utils.aoa_to_sheet(irregularityRows(data).map((row) => row.map(csvSafe))), 'Irrégularités')
    const names = [exportFileName(data), exportFileName(data, '-irregularites')]
    XLSX.writeFile(main, names[0], { bookType: 'csv' })
    XLSX.writeFile(extra, names[1], { bookType: 'csv' })
    return names
  }
  const name = exportFileName(data)
  XLSX.writeFile(buildWorkbook(XLSX, data), name, { bookType })
  return [name]
}
