/**
 * PDF du relevé mensuel (module Pointeuse) : A4 paysage, imprimé par le
 * navigateur (« Enregistrer en PDF ») via printHtml. Fonction pure, testable.
 */
import { escapeHtml } from './timetablePrint'
import { schoolLogoUrl } from './schoolLogo'
import { cssString, monthName } from './reportPdf'

/* Pointages d'un jour : l'arrivée seule (vue compacte) ou tous les pointages
   du relevé synchronisé (vue détaillée : arrivée, départ…). */
export function dayScans(row, day, detailed = false) {
  const arrival = row.days?.[day]
  const all = row.pointages?.[day] || []
  if (detailed && all.length) return all
  return arrival && arrival !== '-' ? [arrival] : all.slice(0, 1)
}

export function buildMonthlyPointagesHtml({
  fr = true, school = '', department = '', search = '', month, rows = [], detailed = false, printedAt = new Date(),
}) {
  const t = (frText, enText) => (fr ? frText : enText)
  const [year, monthIndex] = (month || '').split('-').map(Number)
  const dayCount = year && monthIndex ? new Date(Date.UTC(year, monthIndex, 0)).getUTCDate() : 31
  const days = Array.from({ length: dayCount }, (_, index) => {
    const day = String(index + 1).padStart(2, '0')
    const weekday = year ? (new Date(Date.UTC(year, monthIndex - 1, index + 1)).getUTCDay() + 6) % 7 : null
    return { day, weekday }
  })
  const letters = fr ? 'LMMJVSD' : 'MTWTFSS'
  const dayClass = (weekday) => (weekday === 6 ? ' sun' : weekday === 5 ? ' sat' : '')
  const title = `${t('Relevé mensuel des pointages', 'Monthly attendance report')} — ${monthName(month, fr)}`
  const scopeLabel = school || t('Toutes les écoles', 'All schools')
  const printed = new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Africa/Dakar' }).format(printedAt)
  const meta = [
    [t('École', 'School'), scopeLabel],
    [t('Département', 'Department'), department || t('Tous', 'All')],
    [t('Mois', 'Month'), monthName(month, fr)],
    [t('Affichage', 'View'), detailed ? t('Détaillé (tous les pointages du jour)', 'Detailed (all punches of the day)') : t('Compact (heure d’arrivée)', 'Compact (arrival time)')],
    ...(search ? [[t('Recherche', 'Search'), search]] : []),
    [t('Généré le', 'Generated'), printed],
  ]

  const head = `<tr><th scope="col" class="who">${escapeHtml(t('Code / Nom', 'Code / Name'))}</th>${days.map(({ day, weekday }) => (
    `<th scope="col" class="day${dayClass(weekday)}">${weekday != null ? `<small>${letters[weekday]}</small>` : ''}${day}</th>`
  )).join('')}</tr>`
  const body = rows.map((row) => {
    const sub = [school ? '' : row.ecole, row.departement].filter(Boolean).join(' · ')
    const cells = days.map(({ day, weekday }) => {
      const scans = dayScans(row, day, detailed)
      return `<td class="day${dayClass(weekday)}${scans.length ? '' : ' empty'}">${scans.length ? scans.map(escapeHtml).join('<br>') : '-'}</td>`
    }).join('')
    return `<tr><th scope="row" class="who"><strong>${escapeHtml(row.code)}</strong> ${escapeHtml(row.nom)}${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</th>${cells}</tr>`
  }).join('')
  const table = rows.length
    ? `<table><thead>${head}</thead><tbody>${body}</tbody></table>`
    : `<p class="empty-list">${escapeHtml(t('Aucun pointage pour ces filtres.', 'No attendance for these filters.'))}</p>`

  return `<!doctype html>
<html class="${detailed ? 'detailed' : 'compact'}" lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  @page { size: A4 landscape; margin: 9mm 7mm 11mm;
    @bottom-left { content: ${cssString(`TABULAR · ${title}`)}; font: 7pt Arial, sans-serif; color: #7b8a82; }
    @bottom-right { content: ${cssString(`${t('Page', 'Page')} `)} counter(page) " / " counter(pages); font: 7pt Arial, sans-serif; color: #7b8a82; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font-family: Arial, Helvetica, sans-serif; font-size: 7pt; color: #17251f; background: #fff; }
  .top { display: flex; align-items: center; gap: 12px; padding-bottom: 6px; border-bottom: 3px solid #1b5749; }
  .top .logo { flex: none; width: 16mm; height: 16mm; object-fit: contain; }
  .top .heading { flex: 1; min-width: 0; }
  .brand { font-size: 7pt; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; color: #1b5749; }
  h1 { margin: 2px 0 0; font-size: 15pt; line-height: 1.15; color: #10241c; }
  .school { align-self: flex-end; text-align: right; font-size: 13pt; font-weight: bold; color: #1b5749; }
  .meta { display: flex; flex-wrap: wrap; gap: 4px 22px; margin: 7px 0; padding: 6px 9px; background: #f3f7f4; border: 1px solid #d6e2da; border-radius: 6px; }
  .meta span { display: block; font-size: 6pt; text-transform: uppercase; letter-spacing: .6px; color: #6b7c73; }
  .meta b { font-size: 8pt; }
  .kpis { display: flex; gap: 6px; margin: 0 0 7px; }
  .kpi { padding: 4px 10px; border: 1px solid #d6e2da; border-radius: 6px; min-width: 80px; }
  .kpi strong { display: block; font-size: 12pt; }
  .kpi span { font-size: 6.5pt; color: #6b7c73; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th, td { border: 1px solid #d2ddd6; }
  thead th { background: #1b5749; color: #fff; font-size: 6.5pt; padding: 3px 0; text-align: center; }
  thead th small { display: block; font-size: 5.5pt; font-weight: normal; opacity: .8; }
  thead th.sun { background: #12392f; }
  th.who { width: 44mm; text-align: left; padding: 2px 4px; font-weight: normal; font-size: 6.8pt; overflow-wrap: anywhere; }
  thead th.who { font-weight: bold; }
  th.who small { display: block; font-size: 5.8pt; color: #6b7c73; }
  td.day { padding: 2px 0; text-align: center; font-size: 6.2pt; font-variant-numeric: tabular-nums; }
  td.empty { color: #b5c2ba; }
  .detailed td.day { vertical-align: top; line-height: 1.35; }
  td.sat { background: #f5f7f6; }
  td.sun { background: #e6ebe8; }
  tbody tr:nth-child(even) th.who, tbody tr:nth-child(even) td.day:not(.sat):not(.sun) { background: #f8fbf9; }
  .empty-list { padding: 18px; text-align: center; color: #52635a; border: 1px dashed #c6d3cb; border-radius: 6px; }
  .sign { display: flex; justify-content: flex-end; gap: 24px; margin-top: 12px; break-inside: avoid; }
  .sign div { width: 200px; height: 52px; border: 1px solid #c6d3cb; border-radius: 6px; padding: 5px 8px; font-size: 7pt; color: #6b7c73; }
</style></head>
<body>
  <div class="top">
    <img class="logo" src="${escapeHtml(schoolLogoUrl(school))}" alt="${escapeHtml(t('Logo de l’école', 'School logo'))}">
    <div class="heading">
      <div class="brand">TABULAR · ${escapeHtml(t('Pointeuse', 'Punch clock'))}</div>
      <h1>${escapeHtml(title)}</h1>
    </div>
    <div class="school">${escapeHtml(scopeLabel)}</div>
  </div>
  <div class="meta">${meta.map(([label, value]) => `<div><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`).join('')}</div>
  <div class="kpis">
    <div class="kpi"><strong>${rows.length}</strong><span>${escapeHtml(t('personne(s)', 'people'))}</span></div>
  </div>
  ${table}
  <div class="sign"><div>${escapeHtml(t('Établi par', 'Prepared by'))}</div><div>${escapeHtml(t('Visa de la direction', 'Management approval'))}</div></div>
</body></html>`
}
