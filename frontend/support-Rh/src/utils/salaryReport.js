import { employmentLabel } from './employment'
import { personnelTypeLabel } from './personnelTypes'
import { escapeHtml } from './timetablePrint'
import { schoolLogoUrl } from './schoolLogo'
import { formatRate } from './salaryDeduction'

const money = (value, fr) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 2 }).format(Number(value) || 0)} FCFA`
// Même règle que l'écran : payé à l'heure selon le serveur ; montant validé
// sauf s'il est à revalider ; sinon calcul (heures) ou salaire fixe calculé.
const isHourlyPaid = (row) => row.hourly ?? (row.personnelType === 'collaborator' && row.employment !== 'permanent')
const salaryAmount = (row) => {
  if (row.salary?.approved && !row.outdated) return row.salary.amount
  if (row.payableAmount !== undefined) return row.payableAmount
  return isHourlyPaid(row)
    ? (row.calculation?.status === 'ready' ? row.calculation.amount : null)
    : (row.fixedAmount ?? row.salary?.amount ?? null)
}
const monthlySalaryAmount = (row) => isHourlyPaid(row)
  ? salaryAmount(row)
  : (row.fixedAmount ?? row.salary?.baseAmount ?? row.salary?.amount ?? null)
const arrearsAmount = (row, included = true) => included ? Number(row.arrears?.amount || 0) : 0
const deductionAmount = (row) => Number(row.deduction?.amount || 0)
const hoursText = (value, fr) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 2 }).format(Number(value) || 0)} h`
// Heures payées : enregistrées à la validation (si à jour), sinon calculées.
const paidHours = (row) => (row.salary?.approved && !row.outdated && row.salary.workedHours !== null && row.salary.workedHours !== undefined)
  ? row.salary.workedHours
  : (row.calculation?.status === 'ready' ? row.calculation.workedHours : null)
// Taux de la personne, sinon taux horaire par défaut de sa catégorie / son statut.
const hourlyRate = (row) => row.payRate?.amount ?? row.calculation?.rate ?? row.defaultRate ?? null
const totalAmount = (row, { includeDeduction = true, includeArrears = true } = {}) => {
  const salary = salaryAmount(row)
  const arrears = arrearsAmount(row, includeArrears)
  const deduction = includeDeduction ? deductionAmount(row) : 0
  if ((salary === null || salary === undefined) && !arrears) return null
  return (Number(salary) || 0) + arrears - deduction
}
const workedHours = (row) => row.salary?.approved && row.salary.workedHours !== null
  ? row.salary.workedHours
  : row.calculation?.workedHours
const employmentName = (row, fr) => row.employment === 'vacant'
  ? employmentLabel('vacataire', fr, 'cleaning')
  : employmentLabel(row.employment, fr, row.personnelType)

export function buildSalaryReportHtml({
  fr = true, school, personnelType, employment = '', month, rows = [],
  filtersLabel = '', individual = false, printedAt = new Date(), logoUrl = schoolLogoUrl(school),
  includeAbsentDays = true, includeDeduction = true, includeArrears = true,
  absenceDivisor = null, prorataEnabled = true,
}) {
  const salaryTotal = rows.reduce((sum, row) => sum + (Number(salaryAmount(row)) || 0), 0)
  const arrearsTotal = rows.reduce((sum, row) => sum + arrearsAmount(row, includeArrears), 0)
  const deductionTotal = rows.reduce((sum, row) => sum + (includeDeduction ? deductionAmount(row) : 0), 0)
  const payTotal = salaryTotal + arrearsTotal - deductionTotal
  const deductionRate = includeDeduction
    ? rows.find((row) => row.deduction)?.deduction.rate ?? rows.find((row) => row.deductionRate)?.deductionRate
    : null
  const rateLabel = deductionRate ? formatRate(deductionRate, fr) : ''
  const paidCount = rows.filter((row) => salaryAmount(row) !== null && salaryAmount(row) !== undefined).length
  const printed = new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'Africa/Dakar',
  }).format(printedAt)
  const showEmploymentStatus = personnelType !== 'cleaning'
  const statusLabel = showEmploymentStatus
    ? (employment
        ? employmentLabel(employment === 'vacant' ? 'vacataire' : employment, fr, personnelType)
        : (fr ? 'Tous les statuts' : 'All statuses'))
    : ''
  const subtitle = [
    school,
    personnelTypeLabel(personnelType, fr),
    statusLabel,
    month,
    printed,
  ].filter(Boolean).join(' · ')
  const headers = [
    fr ? 'Collaborateur' : 'Staff member',
    fr ? 'N° de compte' : 'Account no.',
    ...(showEmploymentStatus ? [fr ? 'Statut' : 'Status'] : []),
    fr ? 'Heures travaillées' : 'Hours worked',
    fr ? 'Taux horaire / fixe' : 'Hourly rate / fixed',
    fr ? 'Salaire du mois' : 'Monthly salary',
    ...(includeAbsentDays ? [fr ? 'Abs. non rég.' : 'Unreg. abs.'] : []),
    ...(includeDeduction ? [fr ? `Retenue ${rateLabel}` : `${rateLabel} deduction`] : []),
    ...(includeArrears ? [fr ? 'Arriérés' : 'Arrears'] : []),
    fr ? 'Total à payer' : 'Total to pay',
  ]
  const bodyRows = rows.map((row) => {
    const hourly = isHourlyPaid(row)
    const hours = hourly ? paidHours(row) : null
    const rate = hourly ? hourlyRate(row) : null
    const basis = row.calculation?.basis === 'presence' ? (fr ? 'temps pointé' : 'time on site') : (fr ? 'séances de cours' : 'lessons')
    const presenceProrata = !hourly && row.separateFixedSalary && row.prorata?.applied && row.prorata.denominatorDays
      ? `<small>${escapeHtml(fr
        ? `${row.prorata.payableDays}/${row.prorata.denominatorDays} jours retenus selon le diviseur de l’école.`
        : `${row.prorata.payableDays}/${row.prorata.denominatorDays} days counted using the school divisor.`)}</small>`
      : ''
    const cells = [
      `<td><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.code)}</small></td>`,
      `<td class="account">${escapeHtml(row.bankAccount || '—')}</td>`,
      ...(showEmploymentStatus ? [`<td>${escapeHtml(employmentName(row, fr) || '—')}</td>`] : []),
      `<td class="num">${hourly ? (hours !== null ? `${escapeHtml(hoursText(hours, fr))}<small>${escapeHtml(basis)}</small>` : `—${row.calculation?.message ? `<small>${escapeHtml(row.calculation.message)}</small>` : ''}`) : '—'}</td>`,
      `<td class="num">${hourly
        ? (rate !== null ? `${escapeHtml(money(rate, fr))} / h${!row.payRate && row.calculation?.rateFromDefault ? `<small>${escapeHtml(fr ? 'taux par défaut' : 'default rate')}</small>` : ''}` : '—')
        : escapeHtml(fr ? 'Fixe mensuel' : 'Fixed monthly')}</td>`,
      `<td class="amount">${monthlySalaryAmount(row) !== null && monthlySalaryAmount(row) !== undefined ? escapeHtml(money(monthlySalaryAmount(row), fr)) : '—'}${!hourly && row.prorata?.applied ? `<small>${escapeHtml(fr ? `Salaire à payer après prorata : ${money(salaryAmount(row), fr)}` : `Payable salary after prorating: ${money(salaryAmount(row), fr)}`)}</small>` : ''}${presenceProrata}${row.salary?.approved && !row.outdated ? `<small>${escapeHtml(fr ? 'Validé' : 'Approved')}</small>` : ''}</td>`,
    ]
    if (includeAbsentDays) {
      const absence = row.prorata?.applicable ? row.prorata.absentDays : null
      const warning = row.prorata?.warning === 'missing_attendance' ? (fr ? 'Relevé absent : prorata non appliqué' : 'Report missing: not prorated')
        : row.prorata?.warning === 'missing_attendance_row' ? (fr ? 'Absent du relevé' : 'Missing from report') : ''
      cells.push(`<td class="num absence">${absence !== null ? escapeHtml(absence) : '—'}${warning ? `<small>${escapeHtml(warning)}</small>` : ''}</td>`)
    }
    if (includeDeduction) {
      cells.push(`<td class="amount">${row.deduction && salaryAmount(row) !== null && salaryAmount(row) !== undefined
        ? `- ${escapeHtml(money(row.deduction.amount, fr))}` : '—'}</td>`)
    }
    if (includeArrears) {
      cells.push(`<td class="amount">${row.arrears ? escapeHtml(money(row.arrears.amount, fr)) : '—'}${row.arrears?.reason ? `<small>${escapeHtml(row.arrears.reason)}</small>` : ''}</td>`)
    }
    const total = totalAmount(row, { includeDeduction, includeArrears })
    cells.push(`<td class="amount total">${total !== null ? escapeHtml(money(total, fr)) : '—'}</td>`)
    return `<tr>${cells.join('')}</tr>`
  }).join('')
  const reportColumnWidths = [
    17, 21, ...(showEmploymentStatus ? [7] : []), 8, 9, 13,
    ...(includeAbsentDays ? [6] : []),
    ...(includeDeduction ? [5] : []),
    ...(includeArrears ? [5] : []),
  ]
  reportColumnWidths.push(100 - reportColumnWidths.reduce((total, width) => total + width, 0))
  const individualRow = individual ? rows[0] : null
  const calculation = individualRow?.calculation
  const individualSalary = individualRow ? salaryAmount(individualRow) : null
  const individualMonthlySalary = individualRow ? monthlySalaryAmount(individualRow) : null
  const divisorNumber = Number(absenceDivisor)
  const hasAbsenceDivisor = absenceDivisor !== null && absenceDivisor !== ''
    && Number.isInteger(divisorNumber) && divisorNumber > 0
  const absenceDivisorNote = hasAbsenceDivisor
    ? (fr
      ? `Diviseur d’absence de l’école : ${divisorNumber} (${prorataEnabled ? 'règle appliquée' : 'règle désactivée'}).`
      : `School absence divisor: ${divisorNumber} (${prorataEnabled ? 'rule applied' : 'rule disabled'}).`)
    : ''
  const explanatoryNote = fr
    ? `Total à payer = salaire après prorata${includeDeduction ? ` - retenue ${rateLabel}` : ''}${includeArrears ? ' + arriérés' : ''}. Les absences justifiées ou régularisées restent payées. Vacataires : heures calculées selon les pointages.`
    : 'Casual staff are paid for teaching hours worked; each lesson period counts as one hour. Permanent staff receive a fixed monthly amount.'
  const individualContent = individualRow ? `
    <section class="staff-card">
      <div><span>${escapeHtml(fr ? 'Collaborateur' : 'Staff member')}</span><strong>${escapeHtml(individualRow.name)}</strong></div>
      <div><span>${escapeHtml(fr ? 'Matricule' : 'Staff code')}</span><strong>${escapeHtml(individualRow.code)}</strong></div>
      <div><span>${escapeHtml(fr ? 'Catégorie' : 'Category')}</span><strong>${escapeHtml(personnelTypeLabel(individualRow.personnelType, fr))}</strong></div>
      ${showEmploymentStatus ? `<div><span>${escapeHtml(fr ? 'Statut' : 'Status')}</span><strong>${escapeHtml(employmentName(individualRow, fr) || '—')}</strong></div>` : ''}
      <div><span>${escapeHtml(fr ? 'N° de compte' : 'Account no.')}</span><strong class="account">${escapeHtml(individualRow.bankAccount || '—')}</strong></div>
    </section>
    <section class="slip-section">
      <h2>${escapeHtml(fr ? 'Détail de la rémunération' : 'Pay breakdown')}</h2>
      <table class="slip-table"><tbody>
        <tr><th>${escapeHtml(isHourlyPaid(individualRow) && calculation?.status === 'ready'
          ? (fr ? 'Salaire calculé selon les présences' : 'Attendance-based salary')
          : (fr ? 'Salaire fixe mensuel' : 'Fixed monthly salary'))}</th>
          <td class="amount">${individualMonthlySalary !== null && individualMonthlySalary !== undefined
            ? escapeHtml(money(individualMonthlySalary, fr))
            : '—'}</td></tr>
        ${!isHourlyPaid(individualRow) && individualRow.prorata?.applied
          ? `<tr><th>${escapeHtml(fr ? 'Salaire à payer après prorata' : 'Payable salary after prorating')}</th><td class="amount">${individualSalary !== null && individualSalary !== undefined ? escapeHtml(money(individualSalary, fr)) : '—'}</td></tr>`
          : ''}
        ${isHourlyPaid(individualRow) && (individualRow.payRate || calculation?.rate) && !individualRow.salary?.approved ? `<tr><th>${escapeHtml(fr ? 'Taux horaire' : 'Hourly rate')}</th><td class="amount">${escapeHtml(money((individualRow.payRate?.amount ?? calculation?.rate), fr))} / ${escapeHtml(fr ? 'h' : 'hour')}</td></tr>` : ''}
        ${individualRow.salary?.approved ? `<tr><th>${escapeHtml(fr ? 'État de la paie' : 'Payroll status')}</th><td>${escapeHtml(fr ? 'Validée' : 'Approved')}</td></tr>` : ''}
        ${includeAbsentDays && individualRow.prorata?.applicable
          ? `<tr><th>${escapeHtml(fr ? 'Absences non régularisées' : 'Unregularized absences')}</th><td class="amount">${escapeHtml(individualRow.prorata.absentDays)} / ${escapeHtml(individualRow.prorata.expectedDays)} ${escapeHtml(fr ? 'jours' : 'days')}</td></tr>` : ''}
        ${includeDeduction && individualRow.deduction
          ? `<tr><th>${escapeHtml(fr ? `Retenue ${formatRate(individualRow.deduction.rate, fr)} du salaire` : `${formatRate(individualRow.deduction.rate, fr)} salary deduction`)}</th><td class="amount">- ${escapeHtml(money(deductionAmount(individualRow), fr))}</td></tr>` : ''}
        ${includeArrears && individualRow.arrears
          ? `<tr><th>${escapeHtml(fr ? 'Arriérés' : 'Arrears')}${individualRow.arrears.reason ? ` · ${escapeHtml(individualRow.arrears.reason)}` : ''}</th><td class="amount">+ ${escapeHtml(money(arrearsAmount(individualRow), fr))}</td></tr>` : ''}
        <tr class="total-row"><th>${escapeHtml(fr ? 'Total à payer' : 'Total to pay')}</th><td class="amount">${totalAmount(individualRow, { includeDeduction, includeArrears }) !== null ? escapeHtml(money(totalAmount(individualRow, { includeDeduction, includeArrears }), fr)) : '—'}</td></tr>
        <tr><th>${escapeHtml(fr ? 'Primes (séparées du salaire)' : 'Bonuses (separate from salary)')}</th><td class="amount">${escapeHtml(money(individualRow.bonusTotal, fr))}</td></tr>
      </tbody></table>
    </section>
    ${isHourlyPaid(individualRow) && calculation ? `<section class="slip-section">
      <h2>${escapeHtml(fr ? 'Présences et absences' : 'Attendance and absences')}</h2>
      <div class="attendance-grid">
        <div><span>${escapeHtml(fr ? 'Heures prévues' : 'Scheduled hours')}</span><strong>${escapeHtml(calculation.scheduledHours)}</strong></div>
        <div><span>${escapeHtml(fr ? 'Heures travaillées' : 'Hours worked')}</span><strong>${escapeHtml(workedHours(individualRow))}</strong></div>
        <div><span>${escapeHtml(fr ? 'Heures justifiées' : 'Justified hours')}</span><strong>${escapeHtml(calculation.justifiedHours)}</strong></div>
        <div><span>${escapeHtml(fr ? 'Heures non payées' : 'Unpaid hours')}</span><strong>${escapeHtml(calculation.unpaidHours)}</strong></div>
      </div>
      ${calculation.status === 'ready' && !individualRow.salary?.approved
        ? `<p class="calculation-note">${escapeHtml(fr
          ? `${workedHours(individualRow)} h travaillée(s) × ${money((individualRow.payRate?.amount ?? calculation?.rate), fr)} / h`
          : `${workedHours(individualRow)} h worked × ${money((individualRow.payRate?.amount ?? calculation?.rate), fr)} / h`)}</p>`
        : (individualRow.salary?.approved ? `<p class="calculation-note">${escapeHtml(fr ? 'Montant et heures enregistrés lors de la validation.' : 'Amount and hours saved when approved.')}</p>` : `<p class="review-note">${escapeHtml(calculation.message)}</p>`)}
    </section>` : ''}
    ${!isHourlyPaid(individualRow) && includeAbsentDays && individualRow.prorata?.applicable ? `<section class="slip-section">
      <h2>${escapeHtml(fr ? 'Prorata du salaire fixe' : 'Fixed-salary prorating')}</h2>
      <p class="calculation-note">${escapeHtml(fr
        ? `${individualRow.prorata.absentDays} jour(s) d’absence non régularisée(s) sur ${individualRow.prorata.expectedDays} jour(s) attendus.`
        : `${individualRow.prorata.absentDays} unregularized absence(s) out of ${individualRow.prorata.expectedDays} expected days.`)}</p>
      ${individualRow.prorata.warning ? `<p class="review-note">${escapeHtml(individualRow.prorata.warning === 'missing_attendance' ? (fr ? 'Aucun relevé : prorata non appliqué.' : 'No report: prorating not applied.') : (fr ? 'Collaborateur absent du relevé de présence.' : 'Staff member missing from attendance report.'))}</p>` : ''}
    </section>` : ''}
    <p class="note">${escapeHtml(fr
      ? 'Les primes sont présentées séparément. Le salaire du mois reste le salaire fixe de base ; le salaire à payer tient compte du prorata et des retenues.'
      : 'Bonuses are shown separately. The monthly salary remains the fixed base; the payable salary reflects prorating and deductions.')}</p>
    <section class="signatures"><div>${escapeHtml(fr ? 'Signature du collaborateur' : 'Staff signature')}</div><div>${escapeHtml(fr ? 'Visa de la direction' : 'Management approval')}</div></section>
  ` : ''

  return `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><title>${escapeHtml(individual ? (fr ? 'Fiche de salaire' : 'Salary statement') : (fr ? 'Rapport des salaires' : 'Salary report'))}</title>
<style>
  @page { size: ${individual ? 'A4 portrait' : 'A4 landscape'}; margin: 10mm 11mm 14mm;
    @bottom-left { content: "${escapeHtml(individual ? (fr ? 'Fiche de salaire' : 'Salary statement') : (fr ? 'Rapport des salaires' : 'Salary report'))}"; font: 7pt Arial; color: #718078; }
    @bottom-right { content: "${escapeHtml(fr ? 'Page' : 'Page')} " counter(page) " / " counter(pages); font: 7pt Arial; color: #718078; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font: 8pt Arial, Helvetica, sans-serif; color: #17251f; }
  header { display: grid; grid-template-columns: 19mm 1fr; align-items: center; gap: 5mm; margin-bottom: 4mm; padding-bottom: 3mm; border-bottom: 2px solid #1b5749; }
  .logo { width: 18mm; height: 18mm; object-fit: contain; }
  h1 { margin: 0; color: #1b5749; font-size: 17pt; }
  .sub { margin: 1mm 0 0; color: #627068; font-size: 8pt; }
  .summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(42mm, 1fr)); gap: 3mm; margin-bottom: 3mm; }
  .metric { padding: 2.5mm; border: 1px solid #d8e2dc; border-radius: 2mm; background: #f4f8f5; }
  .metric span { display: block; color: #627068; font-size: 7pt; }
  .metric strong { display: block; margin-top: 1mm; color: #1b5749; font-size: 11pt; }
  .note { margin: 0 0 3mm; padding: 2mm 3mm; background: #fff8e8; color: #654d1d; font-size: 7.5pt; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  th, td { border: 1px solid #d8e0dc; padding: 1.6mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
  th { background: #e8f0ec; color: #1b5749; font-size: 7pt; }
  tbody tr { break-inside: avoid; page-break-inside: avoid; }
  tbody tr:nth-child(even) { background: #f8faf9; }
  td strong, td small { display: block; }
  td small { margin-top: 1mm; color: #627068; font-size: 6.5pt; }
  td.amount { text-align: right; white-space: normal; font-weight: 700; }
  /* Montants et nombres alignés à droite, en-têtes compris. */
  th.amount, th.num, td.num { text-align: right; }
  td.num { white-space: normal; }
  td.amount small, td.num small { font-weight: 400; }
  .account { font-family: "Courier New", monospace; font-size: 8pt; white-space: normal; overflow-wrap: anywhere; word-break: normal; }
  td.absence { font-size: 7pt; text-align: center; }
  td.total { color: #1b5749; }
  .slip-table tr.total-row th, .slip-table tr.total-row td { background: #e8f0ec; font-weight: 700; }
  .empty { margin-top: 8mm; padding: 6mm; border: 1px dashed #ccd8d1; text-align: center; color: #627068; }
  .staff-card { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr 2fr; gap: 3mm; margin: 8mm 0; }
  .staff-card > div, .attendance-grid > div { padding: 3mm; border: 1px solid #d8e2dc; border-radius: 2mm; }
  .staff-card span, .attendance-grid span { display: block; color: #627068; font-size: 7pt; }
  .staff-card strong, .attendance-grid strong { display: block; margin-top: 1.5mm; color: #1b5749; font-size: 10pt; }
  .slip-section { margin: 7mm 0; }
  h2 { margin: 0 0 2mm; color: #1b5749; font-size: 11pt; }
  .slip-table { table-layout: auto; }
  .slip-table th:nth-child(1) { width: 70%; }
  .slip-table td:nth-child(2) { width: 30%; }
  .attendance-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 3mm; }
  .calculation-note, .review-note { margin: 2mm 0 0; color: #627068; }
  .review-note { color: #654d1d; }
  .signatures { display: grid; grid-template-columns: 1fr 1fr; gap: 20mm; margin-top: 18mm; }
  .signatures div { min-height: 20mm; padding-top: 2mm; border-top: 1px solid #87958d; text-align: center; color: #627068; font-size: 8pt; }
  body.individual { font-size: 10pt; }
  body.individual header { margin-bottom: 8mm; }
  body.individual .summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  body.individual .summary .metric:nth-child(3) { display: none; }
  @media print { .staff-card, .attendance-grid, .signatures { break-inside: avoid; } }
</style></head><body class="${individual ? 'individual' : ''}">
  <header><img class="logo" src="${escapeHtml(logoUrl)}" alt="${escapeHtml(fr ? 'Logo de l’établissement' : 'School logo')}"><div><h1>${escapeHtml(individual ? (fr ? 'Fiche de salaire' : 'Salary statement') : (fr ? 'Rapport des salaires' : 'Salary report'))}</h1><p class="sub">${escapeHtml(subtitle)}</p></div></header>
  ${individual
    ? individualContent || `<p class="empty">${escapeHtml(fr ? 'Aucun collaborateur sélectionné.' : 'No staff member selected.')}</p>`
    : `
  <div class="summary">
    <div class="metric"><span>${escapeHtml(fr ? 'Total à payer' : 'Total to pay')}</span><strong>${escapeHtml(money(payTotal, fr))}</strong><span>${escapeHtml(fr ? `Salaires à payer ${money(salaryTotal, fr)} (${paidCount}/${rows.length} collaborateurs avec salaire renseigné)` : `Payable salaries ${money(salaryTotal, fr)} (${paidCount}/${rows.length} staff with a salary recorded)`)}${includeDeduction ? ` · ${escapeHtml(fr ? 'retenue' : 'deduction')} ${escapeHtml(money(deductionTotal, fr))}` : ''}${includeArrears ? ` · ${escapeHtml(fr ? 'arriérés' : 'arrears')} ${escapeHtml(money(arrearsTotal, fr))}` : ''}</span></div>
    ${includeDeduction ? `<div class="metric"><span>${escapeHtml(fr ? `Retenue ${rateLabel} du mois` : `${rateLabel} deduction this month`)}</span><strong>${escapeHtml(money(deductionTotal, fr))}</strong></div>` : ''}
    ${includeArrears ? `<div class="metric"><span>${escapeHtml(fr ? 'Arriérés du mois' : 'Arrears this month')}</span><strong>${escapeHtml(money(arrearsTotal, fr))}</strong></div>` : ''}
    ${includeAbsentDays ? `<div class="metric"><span>${escapeHtml(fr ? 'Absences non régularisées' : 'Unregularized absences')}</span><strong>${rows.reduce((sum, row) => sum + (row.prorata?.applicable ? Number(row.prorata.absentDays) || 0 : 0), 0)}</strong></div>` : ''}
    <div class="metric"><span>${escapeHtml(fr ? 'Collaborateurs' : 'Staff')}</span><strong>${rows.length}</strong></div>
  </div>
  <p class="note">${escapeHtml([explanatoryNote, absenceDivisorNote].filter(Boolean).join(' '))}</p>
  ${filtersLabel ? `<p>${escapeHtml(fr ? 'Recherche' : 'Search')} : ${escapeHtml(filtersLabel)}</p>` : ''}
  ${rows.length
    ? `<table><colgroup>${reportColumnWidths.map((width) => `<col style="width:${width}%">`).join('')}</colgroup><thead><tr>${headers.map((header, index) => `<th class="${index >= (showEmploymentStatus ? 5 : 4) ? 'amount' : ''}">${escapeHtml(header)}</th>`).join('')}</tr></thead><tbody>${bodyRows}</tbody></table>`
    : `<p class="empty">${escapeHtml(fr ? 'Aucun collaborateur pour cette sélection.' : 'No staff for this selection.')}</p>`}
  `}
</body></html>`
}
