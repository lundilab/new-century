/* Lecture locale du fichier de pointeuse (xlsx, xls, csv, ods…) -> lignes brutes. */
export async function readPunchFile(file) {
  const XLSX = await import('xlsx')
  const buffer = await file.arrayBuffer()
  const workbook = XLSX.read(buffer, { type: 'array' })
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' })
  return rows.map((row) => row.map((cell) => String(cell ?? '').trim()))
}

export function sniffPunchRows(rows) {
  if (!rows.length) return { header: [], dayColumns: [], staffCount: 0 }
  const header = rows[0]
  const dayColumns = header.slice(2).filter((cell) => /^\d{1,2}-\d{1,2}/.test(cell.trim()))
  return { header, dayColumns, staffCount: Math.max(rows.length - 1, 0) }
}

/**
 * Mois du releve (YYYY-MM) deduit des en-tetes « MM-JJ » (sans annee).
 * Un mois posterieur au mois courant appartient a l'annee precedente :
 * un releve de decembre importe en janvier reste date de decembre N-1.
 */
export function monthOfRows(rows, now = new Date()) {
  const { dayColumns } = sniffPunchRows(rows)
  if (!dayColumns.length) return ''
  const match = dayColumns[0].trim().match(/^(\d{1,2})-(\d{1,2})/)
  if (!match) return ''
  const month = Number(match[1])
  if (month < 1 || month > 12) return ''
  const year = month > now.getMonth() + 1 ? now.getFullYear() - 1 : now.getFullYear()
  return `${year}-${String(month).padStart(2, '0')}`
}

/* 2026-10-10 -> 10/10/2026 */
export function formatIsoDate(value) {
  if (!value) return ''
  const [year, month, day] = value.split('-')
  return `${day}/${month}/${year}`
}
