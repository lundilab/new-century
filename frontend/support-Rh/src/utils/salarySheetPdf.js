import { employmentLabel } from './employment'
import { personnelTypeLabel } from './personnelTypes'
import { escapeHtml } from './timetablePrint'
import { schoolLogoUrl } from './schoolLogo'
import { formatRate } from './salaryDeduction'

const formatMoney = (value, fr) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 2 }).format(Number(value) || 0)} FCFA`
const formatHours = (value, fr) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 2 }).format(Number(value) || 0)} h`
const formatMonth = (value, fr) => new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { month: 'long', year: 'numeric' }).format(new Date(`${value}-01T12:00:00`))

const DAY_STATUS = {
  PRESENT: ['Présent', 'Present'],
  LATE: ['Retard', 'Late'],
  ABSENT: ['Absent', 'Absent'],
  JUSTIFIED: ['Justifié', 'Justified'],
  EXCUSED: ['Justifié', 'Justified'],
  EXTRA: ['Pointé hors cours', 'Punched, no lesson'],
  EARLY_LEAVE: ['Départ anticipé', 'Early leave'],
  MISSING_PUNCH: ['Pointage manquant', 'Missing punch'],
  UPCOMING: ['À venir', 'Upcoming'],
}

function dayRows(sheet, { detailed, hourly, fr }) {
  const columns = [
    `<th>${fr ? 'Date' : 'Date'}</th>`,
    `<th>${fr ? 'Pointages' : 'Punches'}</th>`,
    `<th>${fr ? 'Statut' : 'Status'}</th>`,
    ...(sheet.timetableMode ? [`<th>${fr ? 'Cours prévus' : 'Scheduled lessons'}</th>`] : []),
    ...(hourly ? [`<th>${fr ? 'Heures payées' : 'Paid hours'}</th>`] : []),
    ...(detailed ? [`<th>${fr ? 'Temps sur site' : 'Time on site'}</th>`, `<th>${fr ? 'Observations' : 'Notes'}</th>`] : []),
  ]
  const rows = (sheet.days || []).map((day) => {
    const status = day.status === 'OFF' ? (fr ? '—' : '—') : (DAY_STATUS[day.status]?.[fr ? 0 : 1] || day.status)
    const scans = (detailed ? day.scans : day.scans?.slice(0, 1)) || []
    return `<tr>
      <td>${escapeHtml(day.date.split('-').reverse().join('/'))}</td>
      <td>${scans.length ? scans.map(escapeHtml).join('<br>') : '—'}</td>
      <td>${escapeHtml(status)}</td>
      ${sheet.timetableMode ? `<td>${escapeHtml(day.lessons || '—')}</td>` : ''}
      ${hourly ? `<td>${escapeHtml(day.lessons || day.paidHours ? day.paidHours : '—')}</td>` : ''}
      ${detailed ? `<td>${day.workedMinutes ? `${Math.floor(day.workedMinutes / 60)}h${String(day.workedMinutes % 60).padStart(2, '0')}` : '—'}</td><td>${escapeHtml((day.notes || []).join(' ; ') || '—')}</td>` : ''}
    </tr>`
  }).join('')
  return `<table><thead><tr>${columns.join('')}</tr></thead><tbody>${rows}</tbody></table>`
}

function monthHtml(sheet, { detailed, hourly, fr, unitBasedFixedSalary }) {
  const approved = Boolean(sheet.salary?.approved)
  const formula = sheet.formula || {}
  const amount = sheet.amount !== null && sheet.amount !== undefined ? formatMoney(sheet.amount, fr) : (fr ? 'Non renseigné' : 'Not entered')
  const calculation = hourly && formula.rate != null && formula.hours != null
    ? `${formatHours(formula.hours, fr)} × ${formatMoney(formula.rate, fr)} = ${formatMoney(sheet.amount, fr)}${formula.basis === 'presence'
      ? (fr ? ' (temps de présence pointé)' : ' (time on site)') + (formula.singlePunchDays ? (fr ? ` · ${formula.singlePunchDays} jour(s) à un seul pointage non compté(s)` : ` · ${formula.singlePunchDays} single-punch day(s) not counted`) : '')
      : (fr ? ' (séances de cours faites)' : ' (lessons taught)')}`
    : formula.prorataApplied
      ? `${formatMoney(formula.baseAmount, fr)} × ${formula.payableDays}/${formula.denominatorDays} = ${formatMoney(sheet.amount, fr)}${unitBasedFixedSalary ? (fr ? ` (${formula.denominatorDays} unités maximum, diminuées des absences non régularisées)` : ` (maximum ${formula.denominatorDays} units, reduced by unregularized absences)`) : ''}`
      : (fr ? 'Salaire fixe mensuel' : 'Fixed monthly salary')
  const bonuses = (sheet.bonuses || []).map((bonus) => `${escapeHtml(bonus.title)} : ${escapeHtml(formatMoney(bonus.amount, fr))}`).join(' · ')

  return `<section class="month">
    <div class="month-heading"><h2>${escapeHtml(formatMonth(sheet.month, fr))}</h2><strong>${escapeHtml(approved ? (fr ? 'Validé' : 'Approved') : (fr ? 'À valider' : 'Pending approval'))}</strong></div>
    ${!sheet.attendanceAvailable ? `<p class="notice">${fr ? 'Aucun relevé de pointeuse pour ce mois.' : 'No punch clock report for this month.'}</p>` : ''}
    <div class="metrics">
      <div><span>${fr ? 'Jours pointés' : 'Days punched'}</span><b>${escapeHtml(sheet.totals.punchedDays)}</b></div>
      ${(hourly || formula.prorataEnabled) ? `<div><span>${fr ? 'Absences' : 'Absences'}</span><b>${escapeHtml(sheet.totals.absentDays)} ${fr ? 'jour(s)' : 'day(s)'}</b></div>` : ''}
      ${sheet.timetableMode ? `<div><span>${fr ? 'Heures prévues' : 'Scheduled hours'}</span><b>${escapeHtml(formatHours(sheet.totals.scheduledHours, fr))}</b></div>` : ''}
      ${hourly ? `<div><span>${fr ? 'Heures payées' : 'Paid hours'}</span><b>${escapeHtml(formatHours(sheet.totals.paidHours, fr))}</b></div>` : ''}
      <div><span>${fr ? 'Temps sur site' : 'Time on site'}</span><b>${escapeHtml(formatHours(sheet.totals.hoursOnSite, fr))}</b></div>
      <div><span>${fr ? 'Salaire du mois' : 'Monthly salary'}</span><b>${escapeHtml(amount)}</b></div>
      ${sheet.deduction ? `<div><span>${escapeHtml(fr ? `Retenue ${formatRate(sheet.deduction.rate, fr)}` : `Deduction ${formatRate(sheet.deduction.rate, fr)}`)}</span><b>- ${escapeHtml(formatMoney(sheet.deduction.amount, fr))}</b></div>` : ''}
      ${sheet.arrearsEnabled && sheet.arrears ? `<div><span>${fr ? 'Arriérés' : 'Arrears'}</span><b>+ ${escapeHtml(formatMoney(sheet.arrears.amount, fr))}</b></div>` : ''}
      <div><span>${fr ? 'Total à payer' : 'Total to pay'}</span><b>${escapeHtml(sheet.totalAmount !== null && sheet.totalAmount !== undefined ? formatMoney(sheet.totalAmount, fr) : '—')}</b></div>
    </div>
    <p class="calculation"><b>${escapeHtml(fr ? 'Calcul du salaire' : 'Salary calculation')} :</b> ${escapeHtml(calculation)}${sheet.deduction ? escapeHtml(` - ${fr ? 'retenue' : 'deduction'} ${formatRate(sheet.deduction.rate, fr)} ${formatMoney(sheet.deduction.amount, fr)}`) : ''}${sheet.arrearsEnabled && sheet.arrears ? escapeHtml(` + ${fr ? 'arriérés' : 'arrears'}${sheet.arrears.reason ? ` (${sheet.arrears.reason})` : ''} ${formatMoney(sheet.arrears.amount, fr)}`) : ''} = ${escapeHtml(formatMoney(sheet.totalAmount, fr))}</p>
    ${sheet.prorata?.warning ? `<p class="notice">${escapeHtml(sheet.prorata.warning === 'missing_attendance' ? (fr ? 'Aucun relevé : prorata non appliqué.' : 'No report: prorating not applied.') : (fr ? 'Collaborateur absent du relevé : jours attendus comptés comme absences non régularisées.' : 'Staff member missing from report: expected days count as unregularized absences.'))}</p>` : ''}
    ${bonuses ? `<p class="bonuses"><b>${fr ? 'Primes versées à part' : 'Bonuses paid separately'} :</b> ${bonuses}</p>` : ''}
    ${dayRows(sheet, { detailed, hourly, fr })}
  </section>`
}

export function buildSalarySheetHtml({ data, school, detailed = false, fr = true, printedAt = new Date(), logoUrl = schoolLogoUrl(school) }) {
  const staff = data.staff
  const showEmploymentStatus = staff.personnelType !== 'cleaning'
  const employment = staff.employment === 'vacant'
    ? employmentLabel('vacataire', fr, 'cleaning')
    : employmentLabel(staff.employment, fr, staff.personnelType)
  const printed = new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'Africa/Dakar',
  }).format(printedAt)
  const hourly = Boolean(staff.hourly)
  const showAbsentDays = hourly || data.months.some((sheet) => sheet.prorataEnabled)
  const total = data.months.length > 1
    ? `<section class="total"><h2>${fr ? `Total sur ${data.months.length} mois` : `Total over ${data.months.length} months`}</h2><b>${escapeHtml(formatMoney(data.total.amount, fr))}</b><span>${hourly ? `${escapeHtml(formatHours(data.total.paidHours, fr))} · ` : ''}${showAbsentDays ? `${escapeHtml(data.total.absentDays)} ${fr ? 'jour(s) d’absence' : 'days absent'} · ` : ''}${escapeHtml(formatHours(data.total.hoursOnSite, fr))}</span></section>`
    : ''

  return `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><title>${escapeHtml(fr ? 'Fiche de paie' : 'Pay statement')} - ${escapeHtml(staff.name)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; @bottom-left { content: "${escapeHtml(fr ? 'Fiche de paie' : 'Pay statement')}"; font: 8pt Arial; color: #627068; } @bottom-right { content: "${escapeHtml(fr ? 'Page' : 'Page')} " counter(page) " / " counter(pages); font: 8pt Arial; color: #627068; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; color: #17251f; font: 9pt Arial, Helvetica, sans-serif; }
  header { display: flex; align-items: center; gap: 5mm; padding-bottom: 4mm; border-bottom: 2px solid #1b5749; }
  header img { width: 18mm; height: 18mm; object-fit: contain; }
  h1, h2, p { margin-top: 0; }
  h1 { margin-bottom: 1mm; color: #1b5749; font-size: 18pt; }
  .subtitle, .identity span, .metrics span { color: #627068; }
  .identity { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 3mm; margin: 5mm 0; }
  .identity div, .metrics div { padding: 2.5mm; border: 1px solid #d8e2dc; border-radius: 2mm; }
  .identity span, .metrics span { display: block; font-size: 7pt; }
  .identity b, .metrics b { display: block; margin-top: 1mm; color: #1b5749; }
  .total { display: flex; align-items: baseline; gap: 5mm; margin: 4mm 0; padding: 3mm; background: #edf5f0; }
  .total h2 { margin: 0; font-size: 11pt; }
  .total b { color: #1b5749; font-size: 13pt; }
  .total span { margin-left: auto; color: #627068; font-size: 8pt; }
  .month { margin-top: 7mm; break-inside: avoid-page; }
  .month-heading { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #9ab3a5; }
  .month-heading h2 { margin: 0 0 2mm; color: #1b5749; font-size: 13pt; text-transform: capitalize; }
  .month-heading strong { color: #1b5749; }
  .metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(28mm, 1fr)); gap: 2mm; margin: 3mm 0; }
  .calculation, .bonuses, .notice { margin: 2mm 0; padding: 2mm; background: #f4f8f5; }
  .notice { background: #fff8e8; color: #654d1d; }
  table { width: 100%; margin-top: 3mm; border-collapse: collapse; font-size: 8pt; }
  th, td { padding: 1.5mm; border: 1px solid #d8e0dc; text-align: left; vertical-align: top; }
  th { background: #e8f0ec; color: #1b5749; }
  tbody tr:nth-child(even) { background: #f8faf9; }
  .notes { margin: 2mm 0; padding-left: 5mm; font-size: 8pt; }
</style></head><body>
  <header><img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(fr ? 'Logo de l’établissement' : 'School logo')}"><div><h1>${escapeHtml(fr ? 'Fiche de paie' : 'Pay statement')}</h1><p class="subtitle">${escapeHtml(school)} · ${escapeHtml(printed)}</p></div></header>
  <section class="identity">
    <div><span>${fr ? 'Collaborateur' : 'Staff member'}</span><b>${escapeHtml(staff.name)}</b></div>
    <div><span>${fr ? 'Matricule' : 'Staff code'}</span><b>${escapeHtml(staff.code)}</b></div>
    ${showEmploymentStatus ? `<div><span>${fr ? 'Statut' : 'Status'}</span><b>${escapeHtml(employment || '—')}</b></div>` : ''}
    <div><span>${fr ? 'Catégorie' : 'Category'}</span><b>${escapeHtml(personnelTypeLabel(staff.personnelType, fr))}</b></div>
  </section>
  ${total}
  ${(data.months || []).map((sheet) => monthHtml(sheet, {
    detailed, hourly, fr,
    unitBasedFixedSalary: staff.personnelType === 'administration'
      || (staff.personnelType === 'collaborator' && staff.employment === 'permanent'),
  })).join('')}
</body></html>`
}
