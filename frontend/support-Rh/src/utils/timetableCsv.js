/* Export CSV d'une journee (separateur « ; », BOM UTF-8 pour Excel). */
export function exportDayCsv(grid, dayLabel) {
  const header = ['Heure', ...grid.columns]
  const lines = [header.join(';')]
  grid.slots.forEach((slot) => {
    if (slot.kind !== 'course') {
      lines.push([slot.time, slot.kind === 'break' ? slot.label : ''].join(';'))
      return
    }
    const row = [slot.time, ...grid.columns.map((col) => `"${String(slot.cells[col] || '').replace(/"/g, '""').replace(/\n/g, ' / ')}"`)]
    lines.push(row.join(';'))
  })
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `emploi-du-temps-${dayLabel}.csv`
  link.click()
  URL.revokeObjectURL(url)
}
