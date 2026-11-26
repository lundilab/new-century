import { escapeHtml } from './timetablePrint'
import { schoolLogoUrl } from './schoolLogo'

const money = (value, fr) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 0 }).format(Number(value) || 0)} FCFA`
const BONUS_LABELS = {
  PUNCTUALITY: ['Ponctualité', 'Punctuality'],
  ATTENDANCE: ['Assiduité', 'Attendance'],
  PERFORMANCE: ['Performance', 'Performance'],
  RESPONSIBILITY: ['Charges supplémentaires', 'Additional duties'],
  DEVELOPMENT: ['Développement professionnel', 'Professional development'],
  TEAMWORK: ['Esprit d’équipe', 'Teamwork'],
  SPECIAL: ['Prime exceptionnelle', 'Special bonus'],
}

export function buildBonusReportHtml({ fr = true, school, schoolName = '', month, bonuses = [], periodLabel = '', filtersLabel = '', printedAt = new Date(), logoUrl = schoolLogoUrl(school) }) {
  const total = bonuses.reduce((sum, bonus) => sum + (Number(bonus.amount) || 0), 0)
  const beneficiaries = new Set(bonuses.map((bonus) => bonus.staffCode)).size
  const printed = new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'Africa/Dakar',
  }).format(printedAt)
  const rows = bonuses.map((bonus) => `
    <tr>
      <td><strong>${escapeHtml(bonus.staffName)}</strong><small>${escapeHtml(bonus.staffCode)}</small></td>
      <td>${escapeHtml(BONUS_LABELS[bonus.bonusType]?.[fr ? 0 : 1] || bonus.bonusType)}</td>
      <td><strong>${escapeHtml(bonus.title)}</strong>${bonus.note ? `<small>${escapeHtml(bonus.note)}</small>` : ''}</td>
      <td class="amount">${escapeHtml(money(bonus.amount, fr))}</td>
      <td>${escapeHtml(bonus.awardedOn?.split('-').reverse().join('/') || '—')}</td>
    </tr>`).join('')

  return `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><title>${escapeHtml(fr ? 'Rapport des primes' : 'Bonus report')}</title>
<style>
  @page { size: A4 landscape; margin: 10mm 11mm 14mm;
    @bottom-left { content: "${escapeHtml(fr ? 'Rapport des primes' : 'Bonus report')}"; font: 7pt Arial; color: #718078; }
    @bottom-right { content: "${escapeHtml(fr ? 'Page' : 'Page')} " counter(page) " / " counter(pages); font: 7pt Arial; color: #718078; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #17251f; font-size: 9pt; background: #fff; }
  header { display: grid; grid-template-columns: 22mm 1fr 22mm; align-items: center; margin-bottom: 5mm; padding-bottom: 3mm; border-bottom: 2px solid #1b5749; }
  header img { width: 20mm; height: 20mm; object-fit: contain; }
  h1 { margin: 0; color: #1b5749; font-size: 18pt; }
  .sub { margin: 1mm 0 0; color: #627068; font-size: 8pt; }
  .summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3mm; margin-bottom: 4mm; }
  .metric { padding: 3mm; border: 1px solid #d8e2dc; border-radius: 2mm; background: #f4f8f5; }
  .metric span { display: block; color: #627068; font-size: 7pt; text-transform: uppercase; }
  .metric strong { display: block; margin-top: 1mm; color: #1b5749; font-size: 12pt; }
  .filters { margin: 0 0 4mm; color: #52635a; font-size: 8pt; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th { background: #e8f0ec; color: #1b5749; }
  th, td { border: 1px solid #ccd8d1; padding: 2mm 1.8mm; text-align: left; vertical-align: top; }
  th:nth-child(1), td:nth-child(1) { width: 25%; }
  th:nth-child(2), td:nth-child(2) { width: 17%; }
  th:nth-child(3), td:nth-child(3) { width: 31%; }
  th:nth-child(4), td:nth-child(4) { width: 16%; }
  th:nth-child(5), td:nth-child(5) { width: 11%; }
  tbody tr { break-inside: avoid; page-break-inside: avoid; }
  tbody tr:nth-child(even) { background: #f8faf9; }
  td strong, td small { display: block; }
  td small { margin-top: 1mm; color: #627068; font-size: 8pt; }
  td.amount { text-align: right; font-weight: 700; white-space: nowrap; }
  .empty { margin-top: 8mm; padding: 6mm; border: 1px dashed #ccd8d1; text-align: center; color: #627068; }
</style></head><body>
  <header>
    <img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(fr ? 'Logo de l’école' : 'School logo')}">
    <div><h1>${escapeHtml(fr ? 'Rapport des primes' : 'Bonus report')}</h1><p class="sub">${escapeHtml(schoolName && schoolName !== school ? `${school} — ${schoolName}` : school)} · ${escapeHtml(periodLabel || month)} · ${escapeHtml(printed)}</p></div>
  </header>
  <div class="summary">
    <div class="metric"><span>${escapeHtml(fr ? 'Montant total' : 'Total amount')}</span><strong>${escapeHtml(money(total, fr))}</strong></div>
    <div class="metric"><span>${escapeHtml(fr ? 'Primes' : 'Bonuses')}</span><strong>${bonuses.length}</strong></div>
    <div class="metric"><span>${escapeHtml(fr ? 'Bénéficiaires' : 'Beneficiaries')}</span><strong>${beneficiaries}</strong></div>
  </div>
  ${filtersLabel ? `<p class="filters">${escapeHtml(fr ? 'Filtres' : 'Filters')} : ${escapeHtml(filtersLabel)}</p>` : ''}
  ${bonuses.length
    ? `<table><thead><tr><th>${escapeHtml(fr ? 'Collaborateur' : 'Staff')}</th><th>${escapeHtml(fr ? 'Type' : 'Type')}</th><th>${escapeHtml(fr ? 'Intitulé / motif' : 'Title / reason')}</th><th>${escapeHtml(fr ? 'Montant' : 'Amount')}</th><th>${escapeHtml(fr ? 'Date' : 'Date')}</th></tr></thead><tbody>${rows}</tbody></table>`
    : `<p class="empty">${escapeHtml(fr ? 'Aucune prime pour cette sélection.' : 'No bonus for this selection.')}</p>`}
</body></html>`
}
