/**
 * Document PDF du module Rapports (A4 paysage), imprimé par le navigateur
 * (« Enregistrer en PDF »). Fonction pure : testable sans navigateur ;
 * l'impression elle-même passe par printHtml (utils/timetablePrint).
 */
import { escapeHtml } from './timetablePrint'
import { schoolLogoUrl } from './schoolLogo'
import { workDaysLabel } from './employment'
import { availableColumns, columnLabel, columnValue, selectedColumns } from './reportColumns'
import { END_OF_DAY, OBSERVATION_TYPES, observationLabel, observationSummary } from './reportObservations'

// Teintes des pastilles (mêmes familles que l'écran : absence rouge, retard ambre, pointage bleu).
const TYPE_TONE = {
  ABSENT: ['#fde8e8', '#9b1c1c'], MISSED_LESSON: ['#fde8e8', '#9b1c1c'],
  LATE: ['#fff3dc', '#8a5300'], EARLY_LEAVE: ['#fff3dc', '#8a5300'],
  SINGLE_PUNCH: ['#e8effd', '#1e3a8a'], NO_END: ['#e8effd', '#1e3a8a'],
  NEVER: ['#fde8e8', '#9b1c1c'],
}
const typeText = observationLabel
const shortDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
const fullDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '—')
const MONTHS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export function monthName(month, fr = true) {
  if (Array.isArray(month)) return month.map((item) => monthName(item, fr)).join(' + ')
  if (!/^\d{4}-\d{2}$/.test(month || '')) return month || '—'
  const index = Number(month.slice(5)) - 1
  return `${(fr ? MONTHS_FR : MONTHS_EN)[index]} ${month.slice(0, 4)}`
}

/* Texte d'une chaîne CSS (content: "…" du pied de page) : les entités HTML
   n'y sont pas décodées, on échappe donc pour CSS et non pour HTML. */
export function cssString(value) {
  return `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ').replace(/</g, '\\3c ')}"`
}

/* Cellule d'une personne (fusionnée sur ses lignes de dates). */
function personCellHtml(column, group, fr, rowSpan) {
  const value = columnValue(column.key, group, fr)
  const span = rowSpan > 1 ? ` rowspan="${rowSpan}"` : ''
  if (column.key === 'name') {
    const summary = observationSummary(group, fr)
    return `<th scope="rowgroup" class="name"${span}><strong>${escapeHtml(value)}</strong>${summary ? `<small>${escapeHtml(summary)}</small>` : ''}</th>`
  }
  if (column.key === 'status') {
    return `<td class="status"${span}>${escapeHtml(value)}${group.workDays?.length ? `<small>${escapeHtml(workDaysLabel(group.workDays, fr))}</small>` : ''}</td>`
  }
  return `<td class="${column.key}"${span}>${escapeHtml(value)}</td>`
}

/* Cellule datée : une ligne du tableau par date, donc toujours alignée. */
function dateCellHtml(column, group, fr, line) {
  const value = columnValue(column.key, group, fr)
  const text = (Array.isArray(value) ? value[line] : value) || '—'
  if (column.key === 'observation') {
    const type = group.entries[line]?.events[0]?.type || (group.neverPunched ? 'NEVER' : '')
    const [background, ink] = TYPE_TONE[type] || ['#eef1f4', '#39424e']
    return `<td class="observation"><span class="pill" style="background:${background};color:${ink}">${escapeHtml(text)}</span></td>`
  }
  const toReview = column.key === 'regularization' && group.entries[line] && !group.entries[line].followUp?.status
  return `<td class="${column.key}${toReview ? ' to-review' : ''}">${escapeHtml(text)}</td>`
}

function personHtml(group, shown, fr, index) {
  const lines = Math.max(group.entries.length, 1)
  const rows = Array.from({ length: lines }, (_, line) => {
    const cells = shown.map((column) => {
      if (column.perDate) return dateCellHtml(column, group, fr, line)
      return line ? '' : personCellHtml(column, group, fr, lines)
    }).join('')
    return `<tr${line ? ' class="next"' : ''}>${cells}</tr>`
  }).join('')
  // Bloc court : gardé sur une page ; bloc long : peut continuer page suivante.
  return `<tbody class="person${index % 2 ? ' odd' : ''}${lines <= 8 ? ' keep' : ''}">${rows}</tbody>`
}

const SCOPE_LABELS = {
  irregular: ['Personnes avec irrégularités', 'Staff with irregularities'],
  'punched-irregular': ['Irrégularités avec pointage dans le mois', 'Irregularities and punched this month'],
  all: ['Tout le personnel', 'All personnel'],
  never: ['Jamais pointé depuis le début du mois', 'Never punched this month'],
}

/**
 * groups : personnes affichées (aggregateObservations) — le PDF contient
 * exactement l'aperçu : mêmes personnes, mêmes colonnes cochées.
 */
export function buildReportHtml({
  fr = true, title, school, schoolName = '', typeLabel, statusLabel = '', month, evaluatedUntil,
  selectedWeeks = [], specialDays = [], selectedTypes = [], groups = [], withStatus = false, scope = 'irregular', printedAt = new Date(), logoUrl = schoolLogoUrl(school),
  columns = availableColumns(withStatus).map((column) => column.key),
}) {
  const reportLogo = logoUrl || schoolLogoUrl(school)
  const shown = selectedColumns(columns, withStatus)
  const t = (frText, enText) => (fr ? frText : enText)
  const people = new Set(groups.map((group) => group.staffCode)).size
  const dates = groups.reduce((total, group) => total + group.entries.length, 0)
  // Chiffres clés par observation : nombre de personnes concernées (comme les boutons du module).
  const byType = OBSERVATION_TYPES
    .map((type) => [type, groups.filter((group) => group.entries.some((entry) => entry.events.some((event) => event.type === type))).length])
    .filter(([, count]) => count)
  const printed = new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Africa/Dakar' }).format(printedAt)
  const observationScope = selectedTypes.length ? selectedTypes.map((type) => typeText(type, fr)).join(', ') : t('Toutes', 'All')
  const evaluatedLabel = Array.isArray(evaluatedUntil)
    ? evaluatedUntil.map((item) => `${monthName(item.month, fr)} : ${fullDate(item.evaluatedUntil)}`).join(' · ')
    : fullDate(evaluatedUntil)
  const meta = [
    [t('École', 'School'), schoolName && schoolName !== school ? `${school} — ${schoolName}` : school],
    [t('Catégorie', 'Category'), typeLabel],
    ...(statusLabel ? [[t('Statut', 'Status'), statusLabel]] : []),
    [t('Personnel', 'Staff'), (SCOPE_LABELS[scope] || SCOPE_LABELS.irregular)[fr ? 0 : 1]],
    [t('Mois', 'Month'), monthName(month, fr)],
    ...(selectedWeeks.length ? [[t('Semaines retenues', 'Selected weeks'), selectedWeeks.map((week) => week.label).join(', ')]] : []),
    [t('Évalué jusqu’au', 'Evaluated until'), evaluatedLabel],
    [t('Observations retenues', 'Observations'), observationScope],
    [t('Jours spéciaux exclus', 'Special days excluded'), specialDays.length
      ? specialDays.map((item) => (Array.isArray(month) && month.length > 1 ? fullDate(item) : shortDate(item))).join(', ')
      : t('Aucun', 'None')],
  ]
  const body = groups.map((group, index) => personHtml(group, shown, fr, index)).join('')
  const table = groups.length
    ? `<table><thead><tr>${shown.map((column) => `<th scope="col" class="col-${column.key}">${escapeHtml(columnLabel(column, fr))}</th>`).join('')}</tr></thead>${body}</table>`
    : `<p class="empty">${t('Aucune personne pour cette sélection.', 'Nobody for this selection.')}</p>`

  return `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  @page { size: A4 landscape; margin: 12mm 11mm 14mm;
    @bottom-left { content: ${cssString(`TABULAR · ${title}`)}; font: 7pt Arial, sans-serif; color: #7b8a82; }
    @bottom-right { content: ${cssString(`${t('Page', 'Page')} `)} counter(page) " / " counter(pages); font: 7pt Arial, sans-serif; color: #7b8a82; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font-family: Arial, Helvetica, sans-serif; font-size: 8.5pt; color: #17251f; background: #fff; }
  .top { display: flex; align-items: center; gap: 14px; padding-bottom: 8px; border-bottom: 3px solid #1b5749; }
  .top .logo { flex: none; width: 22mm; height: 22mm; object-fit: contain; }
  .top .heading { flex: 1; min-width: 0; }
  .brand { font-size: 8pt; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; color: #1b5749; }
  h1 { margin: 2px 0 0; font-size: 18pt; line-height: 1.15; color: #10241c; }
  .subtitle { margin: 3px 0 0; font-size: 9pt; color: #52635a; }
  .school { align-self: flex-end; text-align: right; font-size: 9pt; color: #52635a; }
  .school strong { display: block; font-size: 14pt; color: #1b5749; }
  .meta { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px 18px; margin: 10px 0; padding: 8px 10px; background: #f3f7f4; border: 1px solid #d6e2da; border-radius: 6px; }
  .meta div { min-width: 0; }
  .meta span { display: block; font-size: 6.5pt; text-transform: uppercase; letter-spacing: .6px; color: #6b7c73; }
  .meta b { font-size: 8.5pt; overflow-wrap: anywhere; }
  .kpis { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 10px; }
  .kpi { padding: 5px 10px; border: 1px solid #d6e2da; border-radius: 6px; min-width: 88px; }
  .kpi strong { display: block; font-size: 13pt; color: #10241c; }
  .kpi span { font-size: 7pt; color: #6b7c73; }
  .kpi.type { border-left-width: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 8pt; }
  thead { display: table-header-group; }
  th { text-align: left; vertical-align: top; }
  thead th { background: #1b5749; color: #fff; font-size: 7pt; font-weight: 700; padding: 6px 7px; text-transform: uppercase; letter-spacing: .4px; }
  td, tbody th { padding: 4px 7px; vertical-align: top; overflow-wrap: anywhere; }
  tbody.person tr:first-child > * { border-top: 1.5px solid #9fb5a9; }
  tbody.person tr.next td { border-top: 1px dotted #d2ddd6; }
  tbody.odd td, tbody.odd th { background: #f6faf7; }
  tbody.keep { break-inside: avoid; page-break-inside: avoid; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  tbody th.name { font-weight: normal; min-width: 30mm; }
  tbody th.name strong { display: block; font-size: 8.5pt; }
  td small, th small { display: block; margin-top: 2px; font-size: 6.8pt; color: #6b7c73; }
  td.code, td.dates, td.time, td.punches { white-space: nowrap; }
  td.code { color: #52635a; }
  td.count, th.col-count { text-align: center; font-weight: 700; }
  td.to-review { color: #8a5300; font-weight: 700; }
  .pill { display: inline-block; padding: 1px 6px; border-radius: 999px; font-weight: bold; font-size: 7pt; white-space: nowrap; }
  .empty { padding: 18px; text-align: center; color: #52635a; border: 1px dashed #c6d3cb; border-radius: 6px; }
  .legend { margin-top: 10px; font-size: 7pt; color: #52635a; line-height: 1.5; break-inside: avoid; }
  .sign { display: flex; justify-content: flex-end; gap: 24px; margin-top: 14px; break-inside: avoid; }
  .sign div { width: 210px; height: 58px; border: 1px solid #c6d3cb; border-radius: 6px; padding: 5px 8px; font-size: 7pt; color: #6b7c73; }
  .printed { margin-top: 6px; font-size: 7pt; color: #7b8a82; text-align: right; }
</style></head>
<body>
  <div class="top">
    <img class="logo" src="${escapeHtml(reportLogo)}" alt="${escapeHtml(t('Logo de l’école', 'School logo'))}">
    <div class="heading">
      <div class="brand">TABULAR · ${escapeHtml(t('Rapport des observations de la pointeuse', 'Punch clock observations report'))}</div>
      <h1>${escapeHtml(title)}</h1>
      <p class="subtitle">${escapeHtml(`${typeLabel}${statusLabel ? ` · ${statusLabel}` : ''} · ${monthName(month, fr)}`)}</p>
    </div>
    <div class="school"><strong>${escapeHtml(school)}</strong>${escapeHtml(schoolName && schoolName !== school ? schoolName : '')}</div>
  </div>
  <div class="meta">${meta.map(([label, value]) => `<div><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`).join('')}<div><span>${escapeHtml(t('Généré le', 'Generated'))}</span><b>${escapeHtml(printed)}</b></div></div>
  <div class="kpis">
    <div class="kpi"><strong>${people}</strong><span>${escapeHtml(t('personne(s)', 'people'))}</span></div>
    <div class="kpi"><strong>${dates}</strong><span>${escapeHtml(t('date(s)', 'date(s)'))}</span></div>
    ${byType.map(([type, count]) => `<div class="kpi type" style="border-left-color:${TYPE_TONE[type][1]}"><strong>${count}</strong><span>${escapeHtml(`${typeText(type, fr)} · ${t('personne(s)', 'people')}`)}</span></div>`).join('')}
  </div>
  ${table}
  <p class="legend">${escapeHtml(t(
    `Heure : attendu (absence), cours (cours manqué), arrivé (retard), parti (départ anticipé), pointé (pointage unique ou sans fin). Suivi : un pointage à partir de ${END_OF_DAY} compte comme fin de journée pour les permanents ; les vacataires sont évalués selon leurs cours et n’ont pas à pointer en fin de journée. Les jours spéciaux listés ci-dessus sont exclus du rapport.`,
    `Time: expected (absence), lesson (missed lesson), arrived (late), left (early leave), punched (single punch or no end). Follow-up: a punch from ${END_OF_DAY} counts as end of day for permanent staff; substitutes are assessed by their lessons and do not need an end-of-day punch. Special days above are excluded.`,
  ))}</p>
  <div class="sign"><div>${escapeHtml(t('Établi par', 'Prepared by'))}</div><div>${escapeHtml(t('Visa de la direction', 'Management approval'))}</div></div>
  <p class="printed">${escapeHtml(t('Généré le', 'Generated'))} ${escapeHtml(printed)}</p>
</body></html>`
}
