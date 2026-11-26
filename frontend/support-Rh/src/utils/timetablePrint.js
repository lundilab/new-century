import schoolLogoUrl from '../assets/ncil-logo.png'

/**
 * Document imprimable de l'emploi du temps (un jour par page, A4 paysage).
 * Fonctions pures : testables sans navigateur. printHtml() seul touche au DOM.
 */

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function cellHtml(text) {
  const lines = String(text || '').split('\n').map((line) => line.trim()).filter(Boolean)
  if (!lines.length) return ''
  const [subject, ...rest] = lines
  const teacher = rest.join(' ')
  return `<strong>${escapeHtml(subject)}</strong>${teacher ? `<small>${escapeHtml(teacher)}</small>` : ''}`
}

function pageHeaderHtml({ title, subtitle, printed, logoUrl }) {
  return `<header><img src="${escapeHtml(logoUrl)}" alt="Logo de l’établissement"><div class="heading"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(subtitle)}${subtitle ? ' · ' : ''}${escapeHtml(printed)}</p></div></header>`
}

function signatureHtml(principalName = '') {
  const name = String(principalName || '').trim()
  return `<footer class="signature"><strong>LE PRINCIPAL</strong>${name ? `<strong>${escapeHtml(name)}</strong>` : ''}<strong>PLEG H.E</strong></footer>`
}

function pageHtml({ heading, grid }, classFilter, labels, branding, includeSignature, principalName) {
  const header = pageHeaderHtml(branding)
  const signature = includeSignature ? signatureHtml(principalName) : ''
  const columns = classFilter ? grid.columns.filter((col) => col === classFilter) : grid.columns
  if (!columns.length) {
    return `<section class="page">${header}<h2>${escapeHtml(heading)}</h2><p class="empty">${escapeHtml(labels.noClass)}</p>${signature}</section>`
  }
  const head = `<tr><th class="time">${escapeHtml(labels.time)}</th>${columns.map((col) => `<th>${escapeHtml(col)}</th>`).join('')}</tr>`
  const body = grid.slots.map((slot) => {
    const time = `<td class="time">${escapeHtml(slot.time)}</td>`
    if (slot.kind !== 'course') {
      const label = slot.kind === 'break' ? escapeHtml(slot.label) : ''
      return `<tr class="${slot.kind}">${time}<td colspan="${columns.length}">${label}</td></tr>`
    }
    return `<tr>${time}${columns.map((col) => `<td>${cellHtml(slot.cells[col])}</td>`).join('')}</tr>`
  }).join('')
  return `<section class="page">${header}<h2>${escapeHtml(heading)}</h2><table><thead>${head}</thead><tbody>${body}</tbody></table>${signature}</section>`
}

/* Tableau jours-en-colonnes pour des jours partageant la meme grille horaire. */
function classTableHtml(days, classFilter, labels, signature) {
  const times = days[0].grid.slots.map((slot) => slot.time)
  const head = `<tr><th class="time">${escapeHtml(labels.time)}</th>${days.map((page) => `<th>${escapeHtml(page.heading)}</th>`).join('')}</tr>`
  const body = times.map((time, index) => {
    const slots = days.map((page) => page.grid.slots[index])
    const timeCell = `<td class="time">${escapeHtml(time)}</td>`
    const breakLabels = new Set(slots.map((slot) => (slot.kind === 'break' ? slot.label : null)))
    // Meme pause tous les jours : bandeau sur toute la ligne.
    if (breakLabels.size === 1 && !breakLabels.has(null)) {
      return `<tr class="break">${timeCell}<td colspan="${days.length}">${escapeHtml([...breakLabels][0])}</td></tr>`
    }
    const cells = slots.map((slot) => {
      if (slot.kind === 'break') return `<td class="break-cell">${escapeHtml(slot.label)}</td>`
      if (slot.kind !== 'course') return '<td></td>'
      return `<td>${cellHtml(slot.cells[classFilter])}</td>`
    }).join('')
    return `<tr>${timeCell}${cells}</tr>`
  }).join('')
  return `<table><thead>${head}</thead><tbody>${body}</tbody></table>${signature}`
}

/* Une classe sur toute la semaine : une seule page, jours en colonnes.
   Les jours sont regroupes par grille horaire identique (le samedi a
   souvent ses propres creneaux) ; un jour sans cours pour la classe est omis. */
function classWeekHtml(pages, classFilter, labels, branding, principalName) {
  const hasCourse = (page) => page.grid.slots.some((slot) => slot.kind === 'course' && String(slot.cells[classFilter] || '').trim())
  const withClass = pages.filter((page) => page.grid.columns.includes(classFilter))
  const days = withClass.filter(hasCourse)
  const skipped = pages.filter((page) => !days.includes(page)).map((page) => page.heading)
  const header = pageHeaderHtml(branding)
  const title = `<h2>${escapeHtml(labels.classTitle)} ${escapeHtml(classFilter)}</h2>`
  if (!days.length) {
    return `<section class="page">${header}${title}<p class="empty">${escapeHtml(labels.noClass)}</p>${signatureHtml(principalName)}</section>`
  }
  const groups = new Map()
  days.forEach((page) => {
    const key = page.grid.slots.map((slot) => slot.time).join('|')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(page)
  })
  const groupList = [...groups.values()]
  const tables = groupList.map((group, index) => classTableHtml(group, classFilter, labels, index === groupList.length - 1 ? signatureHtml(principalName) : '')).join('<div class="gap"></div>')
  const note = skipped.length ? `<p class="note">${escapeHtml(labels.noCourse)} ${escapeHtml(skipped.join(', '))}</p>` : ''
  return `<section class="page">${header}${title}${note}${tables}</section>`
}

/**
 * pages : [{ heading: 'Lundi (MONDAY)', grid: { columns, slots } }]
 * classFilter : '' = toutes les classes, sinon une seule colonne.
 */
export function buildTimetablePrintHtml({ title, subtitle = '', pages, classFilter = '', fr = true, generatedAt = new Date(), logoUrl = schoolLogoUrl, principalName = '' }) {
  const labels = fr
    ? { time: 'Heure', printed: 'Édité le', noClass: 'Classe absente de ce jour.', classTitle: 'Classe', noCourse: 'Pas de cours :' }
    : { time: 'Time', printed: 'Printed on', noClass: 'Class not present on this day.', classTitle: 'Class', noCourse: 'No lessons:' }
  const printed = new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', {
    dateStyle: 'long', timeStyle: 'short', timeZone: 'Africa/Dakar',
  }).format(generatedAt)
  // Une seule classe : colonnes larges, police plus grande, colonne Heure elargie.
  const fontSize = classFilter ? '10pt' : '7pt'
  const timeWidth = classFilter ? '30mm' : '17mm'
  const branding = { title, subtitle, printed: `${labels.printed} ${printed}`, logoUrl }
  const content = classFilter && pages.length > 1
    ? classWeekHtml(pages, classFilter, labels, branding, principalName)
    : pages.map((page, index) => pageHtml(page, classFilter, labels, branding, index === pages.length - 1, principalName)).join('\n')
  return `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  @page { size: A4 landscape; margin: 9mm; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 12px; font-family: Arial, Helvetica, sans-serif; color: #17251f; background: #fff; }
  header { display: grid; grid-template-columns: 24mm 1fr 24mm; align-items: center; border-bottom: 2px solid #1b5749; padding-bottom: 3mm; margin-bottom: 3mm; min-height: 23mm; }
  header img { grid-column: 1; grid-row: 1; width: 20mm; height: 23mm; object-fit: contain; }
  header .heading { grid-column: 2; grid-row: 1; text-align: center; }
  header h1 { margin: 0; font-size: 13pt; color: #1b5749; }
  header p { margin: 2px 0 0; font-size: 8pt; color: #52635a; }
  .page { page-break-after: always; break-after: page; margin-bottom: 18px; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  h2 { margin: 4px 0 6px; font-size: 11pt; text-transform: uppercase; letter-spacing: .5px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: ${fontSize}; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; break-inside: avoid; }
  th, td { border: 1px solid #8fa196; padding: 2px 3px; text-align: center; vertical-align: middle; overflow-wrap: anywhere; }
  th { background: #e4eee8; }
  th.time, td.time { width: ${timeWidth}; font-weight: bold; white-space: nowrap; background: #f3f7f4; }
  td strong { display: block; }
  td small { display: block; color: #52635a; }
  tr.break td { background: #e9ece9; font-weight: bold; letter-spacing: 1px; }
  tr.empty td { height: 12px; }
  td.break-cell { background: #e9ece9; font-weight: bold; }
  .gap { height: 8px; }
  .note { margin: 6px 0 0; font-size: 8pt; color: #52635a; }
  .empty { font-size: 9pt; color: #8a5a1e; }
  footer.signature { display: grid; justify-items: end; gap: 2px; margin: 6mm 8mm 0 0; font-size: 9pt; color: #17251f; page-break-inside: avoid; break-inside: avoid; }
  footer.signature strong:first-child { text-decoration: underline; margin-bottom: 8mm; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
</style></head>
<body>
${content}
</body></html>`
}

/** Classes presentes dans au moins un des jours (ordre de premiere apparition). */
export function collectClasses(grids) {
  const seen = []
  grids.forEach((grid) => grid?.columns?.forEach((col) => { if (!seen.includes(col)) seen.push(col) }))
  return seen
}

/** Imprime le document via une iframe hors écran (pas de popup à autoriser).

   - Taille réelle (A4 paysage) hors de l'écran : un cadre de 0 px ou masqué
     s'imprime vide dans certains navigateurs (Firefox, Safari).
   - Impression lancée quand polices et images (logo) sont prêtes.
   - Cadre retiré après l'impression (afterprint) ou au prochain envoi, jamais
     pendant que la boîte d'impression lit encore le document.
   - onError : impression refusée par le navigateur. */
export function printHtml(html, doc = document, { onError } = {}) {
  doc.querySelectorAll('iframe[data-print-frame]').forEach((old) => old.remove())
  const frame = doc.createElement('iframe')
  frame.setAttribute('data-print-frame', '')
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('tabindex', '-1')
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:297mm;height:210mm;border:0;opacity:0;pointer-events:none'
  frame.onload = () => {
    const win = frame.contentWindow
    if (!win) return
    win.addEventListener?.('afterprint', () => setTimeout(() => frame.remove(), 0), { once: true })
    const ready = win.document?.fonts?.ready ?? Promise.resolve()
    const start = () => {
      try {
        win.focus()
        win.print()
      } catch (error) {
        frame.remove()
        onError?.(error)
      }
    }
    // Images déjà chargées (événement load) ; on attend aussi les polices.
    if (win.document?.fonts?.ready) ready.then(start, start)
    else start()
  }
  frame.srcdoc = html
  doc.body.appendChild(frame)
  return frame
}
