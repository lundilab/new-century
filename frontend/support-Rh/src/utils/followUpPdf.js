import { observationLabel } from './reportObservations'
import { escapeHtml } from './timetablePrint'
import { schoolLogoUrl } from './schoolLogo'

export const FOLLOWUP_REPORT_FIELDS = [
  { key: 'status', fr: 'Statut', en: 'Status' },
  { key: 'expectedAt', fr: 'Heure attendue', en: 'Expected time' },
  { key: 'arrival', fr: 'Arrivée', en: 'Arrival' },
  { key: 'departure', fr: 'Départ', en: 'Departure' },
  { key: 'punches', fr: 'Pointages', en: 'Punches' },
  { key: 'lessons', fr: 'Cours', en: 'Lessons' },
  { key: 'observations', fr: 'Observations', en: 'Observations' },
  { key: 'decision', fr: 'Décision', en: 'Decision' },
  { key: 'reason', fr: 'Motif', en: 'Reason' },
]

const WEEKDAYS = [
  ['Lundi', 'Monday'], ['Mardi', 'Tuesday'], ['Mercredi', 'Wednesday'], ['Jeudi', 'Thursday'],
  ['Vendredi', 'Friday'], ['Samedi', 'Saturday'], ['Dimanche', 'Sunday'],
]
const STATUSES = {
  PRESENT: ['Présent', 'Present'], LATE: ['Retard', 'Late'], ABSENT: ['Absent', 'Absent'],
  MISSED: ['Cours manqué', 'Missed lesson'], JUSTIFIED: ['Absence justifiée', 'Justified absence'],
  EXCUSED: ['Retard excusé', 'Excused late arrival'], EXTRA: ['Pointé sans cours', 'Punched, no lesson'],
  OFF: ['Pas de cours', 'No lesson'], UPCOMING: ['À venir', 'Upcoming'],
}

function fieldValue(key, day, fr) {
  switch (key) {
    case 'status': return day.special ? (fr ? 'Jour spécial' : 'Special day') : (STATUSES[day.status]?.[fr ? 0 : 1] || day.status || '—')
    case 'expectedAt': return day.expectedAt || '—'
    case 'arrival': return day.firstScan || '—'
    case 'departure': return day.lastScan && day.lastScan !== day.firstScan ? day.lastScan : '—'
    case 'punches': return day.scans?.join(' · ') || '—'
    case 'lessons': return String(day.lessons?.length || '—')
    case 'observations': return day.observations?.map((item) => `${observationLabel(item.type, fr)}${item.detail ? ` — ${item.detail}` : ''}`).join('; ') || '—'
    case 'decision': return day.decision?.status || '—'
    case 'reason': return day.decision?.reason || '—'
    default: return ''
  }
}

const fullDate = (date) => date.split('-').reverse().join('/')

export function buildFollowUpSummaryHtml({ fr = true, title, school, schoolName = '', personnelType = '', period = '', people = [], view = 'all', lateMinutes = 10, withStatus = false, logoUrl = schoolLogoUrl(school) }) {
  const rows = people.map((person) => `
    <tr>
      <td><strong>${escapeHtml(person.name)}</strong><small>${escapeHtml(person.staffCode)}</small></td>
      ${withStatus ? `<td>${escapeHtml(person.employment === 'permanent' ? (fr ? 'Permanent' : 'Permanent') : (fr ? 'Vacataire' : 'Vacant'))}</td>` : ''}
      <td>${person.expected}</td>
      ${view !== 'lates' ? `<td><strong>${person.absent}</strong>${person.absences?.length ? `<small>${escapeHtml(person.absences.map((item) => fullDate(item.date)).join(', '))}</small>` : ''}</td>` : ''}
      ${view !== 'absences' ? `<td><strong>${person.late}</strong>${person.lates?.length ? `<small>${escapeHtml(person.lates.map((item) => `${fullDate(item.date)} (+${item.minutes} min)`).join(', '))}</small>` : ''}</td>` : ''}
      <td>${escapeHtml(person.presenceRate == null ? '—' : `${String(person.presenceRate).replace('.', ',')} %`)}</td>
    </tr>`).join('')
  const labels = [
    fr ? 'Nom et prénom' : 'Name',
    ...(withStatus ? [fr ? 'Statut' : 'Status'] : []),
    fr ? 'Jours attendus' : 'Expected days',
    ...(view !== 'lates' ? [fr ? 'Absences' : 'Absences'] : []),
    ...(view !== 'absences' ? [`${fr ? 'Retards' : 'Late'} (> ${lateMinutes} min)`] : []),
    fr ? 'Présence' : 'Attendance',
  ]
  const printed = new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { dateStyle: 'long', timeZone: 'Africa/Dakar' }).format(new Date())
  return `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  @page { size: A4 landscape; margin: 10mm 11mm 14mm;
    @bottom-left { content: "${escapeHtml(fr ? 'Suivi des collaborateurs' : 'Staff follow-up')}"; font: 7pt Arial; color: #718078; }
    @bottom-right { content: "${escapeHtml(fr ? 'Page' : 'Page')} " counter(page) " / " counter(pages); font: 7pt Arial; color: #718078; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font: 8.5pt Arial, Helvetica, sans-serif; color: #17251f; }
  header { display: grid; grid-template-columns: 20mm 1fr; align-items: center; gap: 5mm; margin-bottom: 4mm; padding-bottom: 3mm; border-bottom: 2px solid #1b5749; }
  .logo { width: 20mm; height: 20mm; object-fit: contain; }
  h1 { margin: 0; color: #1b5749; font-size: 17pt; }
  .sub { margin: 1mm 0 0; color: #627068; }
  .meta { margin-bottom: 4mm; padding: 3mm; background: #f2f7f4; color: #52635a; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  th, td { border: 1px solid #d8e0dc; padding: 1.8mm; vertical-align: top; overflow-wrap: anywhere; }
  th { background: #e8f0ec; color: #1b5749; font-size: 7.5pt; }
  tbody tr { break-inside: avoid; page-break-inside: avoid; }
  tbody tr:nth-child(even) { background: #f8faf9; }
  td strong, td small { display: block; }
  td small { margin-top: 1mm; color: #627068; font-size: 7.5pt; }
</style></head><body>
  <header><img class="logo" src="${escapeHtml(logoUrl)}" alt="Logo"><div><h1>${escapeHtml(title)}</h1><p class="sub">${escapeHtml(schoolName && schoolName !== school ? `${school} · ${schoolName}` : school)} · ${escapeHtml(personnelType)} · ${escapeHtml(period)} · ${escapeHtml(printed)}</p></div></header>
  <p class="meta">${escapeHtml(fr ? 'Vues retenues' : 'Selected view')} : ${people.length} ${escapeHtml(fr ? 'personne(s)' : 'people')}</p>
  ${people.length
    ? `<table><thead><tr>${labels.map((label) => `<th>${escapeHtml(label)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`
    : `<p>${escapeHtml(fr ? 'Aucune personne pour cette sélection.' : 'Nobody for this selection.')}</p>`}
</body></html>`
}

export function buildFollowUpReportHtml({ fr = true, title, school, schoolName = '', person, days, months, weeks, fields, logoUrl = schoolLogoUrl(school) }) {
  const reportLogo = logoUrl || schoolLogoUrl(school)
  const labels = fields.map((key) => FOLLOWUP_REPORT_FIELDS.find((field) => field.key === key)).filter(Boolean)
  const rows = [...days].sort((a, b) => a.date.localeCompare(b.date)).map((day, index) => `
    <tr class="${index % 2 ? 'odd' : ''}">
      <td>${escapeHtml(`${WEEKDAYS[day.weekday]?.[fr ? 0 : 1] || ''} ${fullDate(day.date)}`)}</td>
      ${labels.map((field) => `<td>${escapeHtml(fieldValue(field.key, day, fr))}</td>`).join('')}
    </tr>`).join('')
  const period = months.map((month) => month).join(', ')
  const weekText = weeks.length
    ? weeks.map((week) => week.label).join(', ')
    : (fr ? 'Toutes les semaines des mois sélectionnés' : 'All weeks in the selected months')
  const schoolLabel = schoolName && schoolName !== school ? `${school} · ${schoolName}` : school

  return `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  @page { size: A4 landscape; margin: 10mm 11mm 14mm;
    @bottom-left { content: "Suivi des collaborateurs"; font: 7pt Arial; color: #718078; }
    @bottom-right { content: "Page " counter(page) " / " counter(pages); font: 7pt Arial; color: #718078; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; color: #17251f; font: 8.5pt Arial, Helvetica, sans-serif; }
  .top { display: grid; grid-template-columns: 20mm 1fr; align-items: center; gap: 5mm; margin-bottom: 4mm; padding-bottom: 3mm; border-bottom: 2px solid #1b5749; }
  .logo { width: 20mm; height: 20mm; object-fit: contain; }
  h1 { margin: 0 0 1mm; color: #1b5749; font-size: 17pt; }
  .sub { margin: 0 0 7mm; color: #52615b; }
  .meta { display: flex; flex-wrap: wrap; gap: 3mm 9mm; margin-bottom: 7mm; padding: 4mm; background: #f1f6f3; }
  .meta b { display: block; margin-top: 1mm; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  th, td { padding: 1.7mm 1.8mm; border: 1px solid #d8e0dc; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
  th { background: #e8f0ec; color: #1b5749; font-size: 7.5pt; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  tbody tr:first-child td { break-before: avoid; }
  tr.odd { background: #f8faf9; }
  .empty { color: #68766f; }
</style></head><body>
  <header class="top">
    <img class="logo" src="${escapeHtml(reportLogo)}" alt="${escapeHtml(fr ? 'Logo de l’école' : 'School logo')}">
    <div><h1>${escapeHtml(title)}</h1><p class="sub">${escapeHtml(person.name)} · ${escapeHtml(person.staffCode)}</p></div>
  </header>
  <div class="meta">
    <div>${fr ? 'École' : 'School'}<b>${escapeHtml(schoolLabel)}</b></div>
    <div>${fr ? 'Périodes' : 'Periods'}<b>${escapeHtml(period)}</b></div>
    <div>${fr ? 'Semaines' : 'Weeks'}<b>${escapeHtml(weekText)}</b></div>
    <div>${fr ? 'Lignes' : 'Rows'}<b>${days.length}</b></div>
  </div>
  ${days.length
    ? `<table><thead><tr><th>${fr ? 'Date' : 'Date'}</th>${labels.map((field) => `<th>${escapeHtml(field[fr ? 'fr' : 'en'])}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`
    : `<p class="empty">${fr ? 'Aucune donnée pour cette sélection.' : 'No data for this selection.'}</p>`}
</body></html>`
}
