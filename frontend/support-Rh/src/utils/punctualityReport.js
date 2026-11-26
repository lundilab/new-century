import { escapeHtml } from './timetablePrint'
import { employmentLabel } from './employment'
import { personnelTypeLabel } from './personnelTypes'
import { schoolLogoUrl } from './schoolLogo'

const percent = (value) => value == null ? '—' : `${String(value).replace('.', ',')} %`
const unjustifiedAbsences = (row) => Math.max(0, (row.absentDays || 0) - (row.justifiedDays || 0))

export function buildPunctualityReportHtml({
  fr = true, school, personnelType, period, rows = [], basis = 'days',
  filtersLabel = '', printedAt = new Date(), logoUrl = schoolLogoUrl(school),
}) {
  const printed = new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'Africa/Dakar',
  }).format(printedAt)
  const rate = (row) => basis === 'sessions' ? row.sessionPunctualityRate : basis === 'attendance' ? row.attendanceRate : row.punctualityRate
  const rateTitle = basis === 'sessions'
    ? (fr ? 'Ponctualité séances' : 'Lesson punctuality')
    : basis === 'attendance' ? (fr ? 'Présence attendue' : 'Scheduled attendance') : (fr ? 'Ponctualité jours' : 'Daily punctuality')
  const headers = fr
    ? ['Collaborateur', 'Statut', rateTitle, 'Présence', 'Retards', 'Min. retard', 'Abs. non just.', 'Abs. just.', 'Séances manquées', 'Départs anticipés', 'Pointages incomplets']
    : ['Staff member', 'Status', rateTitle, 'Attendance', 'Late days', 'Late min.', 'Unjust. abs.', 'Just. abs.', 'Missed lessons', 'Early departures', 'Incomplete punches']
  const bodyRows = rows.map((row) => `
    <tr>
      <td><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.code)}</small></td>
      <td>${escapeHtml(row.employment ? employmentLabel(row.employment, fr, row.personnelType || personnelType) : '—')}</td>
      <td>${escapeHtml(percent(rate(row)))}</td>
      <td>${escapeHtml(percent(row.attendanceRate))}<small>${row.attendedDays || 0}/${row.courseDays || 0}</small></td>
      <td>${row.lateDays || 0}</td>
      <td>${row.lateMinutesTotal || 0}</td>
      <td>${unjustifiedAbsences(row)}</td>
      <td>${row.justifiedDays || 0}</td>
      <td>${row.missedSessions || 0}</td>
      <td>${row.earlyLeaveDays || 0}</td>
      <td>${row.missingPunchDays || 0}</td>
    </tr>`).join('')

  return `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><title>${escapeHtml(fr ? 'Rapport de ponctualité' : 'Punctuality report')}</title>
<style>
  @page { size: A4 landscape; margin: 10mm 11mm 14mm;
    @bottom-left { content: "${escapeHtml(fr ? 'Rapport de ponctualité' : 'Punctuality report')}"; font: 7pt Arial; color: #718078; }
    @bottom-right { content: "${escapeHtml(fr ? 'Page' : 'Page')} " counter(page) " / " counter(pages); font: 7pt Arial; color: #718078; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font: 8pt Arial, Helvetica, sans-serif; color: #17251f; }
  header { display: grid; grid-template-columns: 19mm 1fr; align-items: center; gap: 5mm; margin-bottom: 4mm; padding-bottom: 3mm; border-bottom: 2px solid #1b5749; }
  .logo { width: 18mm; height: 18mm; object-fit: contain; }
  h1 { margin: 0; color: #1b5749; font-size: 17pt; }
  .sub { margin: 1mm 0 0; color: #627068; font-size: 8pt; }
  .meta { margin: 0 0 3mm; padding: 2.5mm; background: #f2f7f4; color: #52635a; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  th, td { border: 1px solid #d8e0dc; padding: 1.5mm 1.2mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
  th { background: #e8f0ec; color: #1b5749; font-size: 7pt; }
  tbody tr { break-inside: avoid; page-break-inside: avoid; }
  tbody tr:nth-child(even) { background: #f8faf9; }
  td strong, td small { display: block; }
  td small { margin-top: 1mm; color: #627068; font-size: 7pt; }
  .empty { margin-top: 8mm; padding: 6mm; border: 1px dashed #ccd8d1; text-align: center; color: #627068; }
</style></head><body>
  <header><img class="logo" src="${escapeHtml(logoUrl)}" alt="${escapeHtml(fr ? 'Logo de l’établissement' : 'School logo')}"><div><h1>${escapeHtml(fr ? 'Rapport de ponctualité' : 'Punctuality report')}</h1><p class="sub">${escapeHtml(school)} · ${escapeHtml(personnelTypeLabel(personnelType, fr))} · ${escapeHtml(period || (fr ? 'Toutes les périodes' : 'All periods'))} · ${escapeHtml(printed)}</p></div></header>
  ${filtersLabel ? `<p class="meta">${escapeHtml(fr ? 'Filtres et sélection' : 'Filters and selection')} : ${escapeHtml(filtersLabel)}</p>` : ''}
  <p class="meta">${rows.length} ${escapeHtml(fr ? 'collaborateur(s) dans le rapport' : 'staff member(s) in this report')}</p>
  ${rows.length
    ? `<table><thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join('')}</tr></thead><tbody>${bodyRows}</tbody></table>`
    : `<p class="empty">${escapeHtml(fr ? 'Aucun collaborateur pour cette sélection.' : 'No staff for this selection.')}</p>`}
</body></html>`
}
