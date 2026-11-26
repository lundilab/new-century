import { employmentLabel } from './employment'
import { personnelTypeLabel } from './personnelTypes'
import { escapeHtml } from './timetablePrint'
import { schoolLogoUrl } from './schoolLogo'

const money = (value, fr) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 2 }).format(Number(value) || 0)} FCFA`
const isHourlyPaid = (row) => row.personnelType === 'collaborator' && row.employment !== 'permanent'
const salaryAmount = (row) => row.salary?.approved
  ? row.salary.amount
  : isHourlyPaid(row)
    ? (row.calculation?.status === 'ready' ? row.calculation.amount : null)
    : row.salary?.amount
const workedHours = (row) => row.salary?.approved && row.salary.workedHours !== null
  ? row.salary.workedHours
  : row.calculation?.workedHours
const employmentName = (row, fr) => row.employment === 'vacant'
  ? employmentLabel('vacataire', fr, 'cleaning')
  : employmentLabel(row.employment, fr, row.personnelType)

export function buildSalaryReportHtml({
  fr = true, school, personnelType, employment = '', month, rows = [],
  filtersLabel = '', individual = false, printedAt = new Date(), logoUrl = schoolLogoUrl(school),
}) {
  const salaryTotal = rows.reduce((sum, row) => sum + (Number(salaryAmount(row)) || 0), 0)
  const bonusTotal = rows.reduce((sum, row) => sum + (Number(row.bonusTotal) || 0), 0)
  const paidCount = rows.filter((row) => salaryAmount(row) !== null && salaryAmount(row) !== undefined).length
  const printed = new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'Africa/Dakar',
  }).format(printedAt)
  const statusLabel = employment
    ? employmentLabel(employment === 'vacant' ? 'vacataire' : employment, fr, personnelType)
    : (fr ? 'Tous les statuts' : 'All statuses')
  const bodyRows = rows.map((row) => `
    <tr>
      <td><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.code)}</small></td>
      <td>${escapeHtml(personnelTypeLabel(row.personnelType, fr))}</td>
      <td>${escapeHtml(employmentName(row, fr))}</td>
      <td class="amount">${salaryAmount(row) !== null && salaryAmount(row) !== undefined ? escapeHtml(money(salaryAmount(row), fr)) : escapeHtml(fr ? '—' : '—')}${row.salary?.approved ? `<small>${escapeHtml(fr ? 'Validé' : 'Approved')}</small>` : ''}</td>
      <td>${isHourlyPaid(row) && row.payRate && !row.salary?.approved ? `${escapeHtml(money(row.payRate.amount, fr))} / ${escapeHtml(fr ? 'heure' : 'hour')}` : (row.salary?.approved ? escapeHtml(fr ? 'Paie validée' : 'Approved payroll') : '—')}${isHourlyPaid(row) && row.calculation ? `<small>${row.calculation.status === 'ready'
        ? `${escapeHtml(workedHours(row))} ${escapeHtml(fr ? 'h travaillée(s)' : 'h worked')} · ${escapeHtml(row.calculation.scheduledHours)} ${escapeHtml(fr ? 'h prévues' : 'h scheduled')} · ${escapeHtml(row.calculation.justifiedHours)} ${escapeHtml(fr ? 'h justifiée(s), non payée(s)' : 'h justified, unpaid')}`
        : escapeHtml(row.calculation.message)}</small>` : ''}</td>
      <td class="amount">${escapeHtml(money(row.bonusTotal, fr))}${row.bonuses?.length ? `<small>${row.bonuses.map((bonus) => `${escapeHtml(bonus.title)}: ${escapeHtml(money(bonus.amount, fr))}`).join('<br>')}</small>` : ''}</td>
    </tr>`).join('')
  const individualRow = individual ? rows[0] : null
  const calculation = individualRow?.calculation
  const individualSalary = individualRow ? salaryAmount(individualRow) : null
  const individualContent = individualRow ? `
    <section class="staff-card">
      <div><span>${escapeHtml(fr ? 'Collaborateur' : 'Staff member')}</span><strong>${escapeHtml(individualRow.name)}</strong></div>
      <div><span>${escapeHtml(fr ? 'Matricule' : 'Staff code')}</span><strong>${escapeHtml(individualRow.code)}</strong></div>
      <div><span>${escapeHtml(fr ? 'Catégorie' : 'Category')}</span><strong>${escapeHtml(personnelTypeLabel(individualRow.personnelType, fr))}</strong></div>
      <div><span>${escapeHtml(fr ? 'Statut' : 'Status')}</span><strong>${escapeHtml(employmentName(individualRow, fr))}</strong></div>
    </section>
    <section class="slip-section">
      <h2>${escapeHtml(fr ? 'Détail de la rémunération' : 'Pay breakdown')}</h2>
      <table class="slip-table"><tbody>
        <tr><th>${escapeHtml(isHourlyPaid(individualRow) && calculation?.status === 'ready'
          ? (fr ? 'Salaire calculé selon les présences' : 'Attendance-based salary')
          : (fr ? 'Salaire fixe mensuel' : 'Fixed monthly salary'))}</th>
          <td class="amount">${individualSalary !== null && individualSalary !== undefined
            ? escapeHtml(money(individualSalary, fr))
            : '—'}</td></tr>
        ${isHourlyPaid(individualRow) && individualRow.payRate && !individualRow.salary?.approved ? `<tr><th>${escapeHtml(fr ? 'Taux horaire' : 'Hourly rate')}</th><td class="amount">${escapeHtml(money(individualRow.payRate.amount, fr))} / ${escapeHtml(fr ? 'h' : 'hour')}</td></tr>` : ''}
        ${individualRow.salary?.approved ? `<tr><th>${escapeHtml(fr ? 'État de la paie' : 'Payroll status')}</th><td>${escapeHtml(fr ? 'Validée' : 'Approved')}</td></tr>` : ''}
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
          ? `${workedHours(individualRow)} h travaillée(s) × ${money(individualRow.payRate.amount, fr)} / h`
          : `${workedHours(individualRow)} h worked × ${money(individualRow.payRate.amount, fr)} / h`)}</p>`
        : (individualRow.salary?.approved ? `<p class="calculation-note">${escapeHtml(fr ? 'Montant et heures enregistrés lors de la validation.' : 'Amount and hours saved when approved.')}</p>` : `<p class="review-note">${escapeHtml(calculation.message)}</p>`)}
    </section>` : ''}
    <p class="note">${escapeHtml(fr
      ? 'Les primes sont présentées séparément du salaire. Cette fiche reprend le montant enregistré pour le mois sélectionné.'
      : 'Bonuses are shown separately from salary. This statement shows the amount saved for the selected month.')}</p>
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
  .summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3mm; margin-bottom: 3mm; }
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
  th:nth-child(1), td:nth-child(1) { width: 19%; }
  th:nth-child(2), td:nth-child(2) { width: 11%; }
  th:nth-child(3), td:nth-child(3) { width: 10%; }
  th:nth-child(4), td:nth-child(4) { width: 14%; }
  th:nth-child(5), td:nth-child(5) { width: 30%; }
  th:nth-child(6), td:nth-child(6) { width: 16%; }
  .empty { margin-top: 8mm; padding: 6mm; border: 1px dashed #ccd8d1; text-align: center; color: #627068; }
  .staff-card { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; gap: 3mm; margin: 8mm 0; }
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
  <header><img class="logo" src="${escapeHtml(logoUrl)}" alt="${escapeHtml(fr ? 'Logo de l’établissement' : 'School logo')}"><div><h1>${escapeHtml(individual ? (fr ? 'Fiche de salaire' : 'Salary statement') : (fr ? 'Rapport des salaires' : 'Salary report'))}</h1><p class="sub">${escapeHtml(school)} · ${escapeHtml(personnelTypeLabel(personnelType, fr))} · ${escapeHtml(statusLabel)} · ${escapeHtml(month)} · ${escapeHtml(printed)}</p></div></header>
  ${individual
    ? individualContent || `<p class="empty">${escapeHtml(fr ? 'Aucun collaborateur sélectionné.' : 'No staff member selected.')}</p>`
    : `
  <div class="summary">
    <div class="metric"><span>${escapeHtml(fr ? 'Salaires calculés ou fixes' : 'Calculated or fixed salaries')}</span><strong>${escapeHtml(money(salaryTotal, fr))} · ${paidCount}/${rows.length}</strong></div>
    <div class="metric"><span>${escapeHtml(fr ? 'Primes séparées (hors salaire)' : 'Separate bonuses (excluded from salary)')}</span><strong>${escapeHtml(money(bonusTotal, fr))}</strong></div>
    <div class="metric"><span>${escapeHtml(fr ? 'Collaborateurs' : 'Staff')}</span><strong>${rows.length}</strong></div>
  </div>
  <p class="note">${escapeHtml(fr
    ? 'Les vacataires sont payés selon les heures de cours travaillées ; une période de cours compte pour une heure. Les permanents sont rémunérés au montant mensuel fixe.'
    : 'Casual staff are paid for teaching hours worked; each lesson period counts as one hour. Permanent staff receive a fixed monthly amount.')}</p>
  ${filtersLabel ? `<p>${escapeHtml(fr ? 'Recherche' : 'Search')} : ${escapeHtml(filtersLabel)}</p>` : ''}
  ${rows.length
    ? `<table><thead><tr><th>${escapeHtml(fr ? 'Collaborateur' : 'Staff member')}</th><th>${escapeHtml(fr ? 'Catégorie' : 'Category')}</th><th>${escapeHtml(fr ? 'Statut' : 'Status')}</th><th>${escapeHtml(fr ? 'Salaire du mois' : 'Monthly salary')}</th><th>${escapeHtml(fr ? 'Heures et taux' : 'Hours and rate')}</th><th>${escapeHtml(fr ? 'Primes à part' : 'Separate bonuses')}</th></tr></thead><tbody>${bodyRows}</tbody></table>`
    : `<p class="empty">${escapeHtml(fr ? 'Aucun collaborateur pour cette sélection.' : 'No staff for this selection.')}</p>`}
  `}
</body></html>`
}
