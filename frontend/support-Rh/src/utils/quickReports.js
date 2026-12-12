import { buildReportHtml, monthName } from './reportPdf'
import { employmentPluralLabel } from './employment'
import { hasEmploymentStatus, personnelTypeLabel } from './personnelTypes'

export function quickReportHtml(report, month, fr = true) {
  const typeLabel = personnelTypeLabel(report.personnelType, fr)
  const statusLabel = report.employment ? employmentPluralLabel(report.employment, fr, report.personnelType) : ''
  const periodLabel = monthName(month, fr)
  const title = fr
    ? `Rapport d’irrégularités · ${report.school} · ${typeLabel}${statusLabel ? ` · ${statusLabel}` : ''} · ${periodLabel}`
    : `Irregularities report · ${report.school} · ${typeLabel}${statusLabel ? ` · ${statusLabel}` : ''} · ${periodLabel}`
  return buildReportHtml({
    fr,
    title,
    school: report.school,
    schoolName: report.schoolName,
    typeLabel,
    statusLabel,
    month,
    evaluatedUntil: report.evaluatedUntil,
    groups: report.groups,
    withStatus: hasEmploymentStatus(report.personnelType, report.school),
    scope: 'punched-irregular',
  })
}

export function groupQuickReportsBySchool(reports) {
  const groups = new Map()
  reports.forEach((report) => {
    if (!groups.has(report.school)) groups.set(report.school, [])
    groups.get(report.school).push(report)
  })
  return [...groups].map(([school, schoolReports]) => ({ school, reports: schoolReports }))
}

export function buildQuickReportsHtml(reports, month, fr = true) {
  if (!reports.length) throw new Error('Aucun rapport PDF à imprimer.')
  if (typeof DOMParser === 'undefined') throw new Error('La génération du PDF nécessite un navigateur.')

  const parser = new DOMParser()
  const documents = reports.map((report) => parser.parseFromString(quickReportHtml(report, month, fr), 'text/html'))
  const combined = documents[0]
  const reportBodies = documents.map((source) => [...source.body.childNodes].map((node) => node.cloneNode(true)))
  const school = reports[0].school
  if (reports.some((report) => report.school !== school)) {
    throw new Error('Un PDF distinct doit contenir les rapports d’une seule école.')
  }
  combined.title = fr ? `Rapports d’irrégularités · ${school} · ${monthName(month, fr)}` : `Irregularities reports · ${school} · ${monthName(month, fr)}`
  combined.body.replaceChildren()

  reportBodies.forEach((nodes, index) => {
    if (index > 0) {
      const pageBreak = combined.createElement('div')
      pageBreak.className = 'quick-report-next'
      combined.body.append(pageBreak)
    }
    nodes.forEach((node) => combined.body.append(node))
  })
  combined.head.querySelector('style')?.append(
    '\n@media print { .quick-report-next { break-before: page; page-break-before: always; } }\n',
  )

  return `<!doctype html>\n${combined.documentElement.outerHTML}`
}
