import { EmploymentBadge } from '../EmploymentPanel'
import { columnLabel, columnValue } from '../utils/reportColumns'
import { observationSummary } from '../utils/reportObservations'

/* Tableau du module Rapports : une personne = un bloc (tbody), une ligne par
   date. Nom, code, statut et nombre sont fusionnés sur les lignes de la
   personne : les colonnes datées restent alignées même si un texte passe à
   la ligne. Même structure que le PDF (utils/reportPdf). */
export function ReportTable({ groups, columns, fr, codeUnderName = false, emptyText = '', caption = '' }) {
  const showsCode = columns.some((column) => column.key === 'code')
  return (
    <table className="rp-striped-table rp-person-table">
      {caption && <caption className="sr-only">{caption}</caption>}
      <thead>
        <tr>{columns.map((column) => <th key={column.key} scope="col" className={`rp-col-${column.key}`}>{columnLabel(column, fr)}</th>)}</tr>
      </thead>
      {groups.map((group, index) => {
        const lines = Math.max(group.entries.length, 1)
        return (
          <tbody key={group.key} className={`rp-person ${index % 2 ? 'rp-person-odd' : ''}`}>
            {Array.from({ length: lines }, (_, line) => (
              <tr key={group.entries[line]?.date || 'none'} className={line ? 'rp-date-row' : 'rp-person-first'}>
                {columns.map((column) => {
                  if (!column.perDate) {
                    if (line) return null
                    return <PersonCell key={column.key} column={column} group={group} fr={fr} rowSpan={lines} codeUnderName={codeUnderName && !showsCode} />
                  }
                  const value = columnValue(column.key, group, fr)
                  const text = Array.isArray(value) ? value[line] : value
                  if (column.key === 'observation') {
                    const types = group.entries[line]?.events.map((event) => event.type) || []
                    return <td key={column.key} className="rp-col-observation"><span className={`rp-type rp-type-${(types[0] || (group.neverPunched ? 'never' : 'no_observation')).toLowerCase()}`}>{text}</span></td>
                  }
                  const toReview = column.key === 'regularization' && group.entries[line] && !group.entries[line].followUp?.status
                  return <td key={column.key} className={`rp-col-${column.key} ${toReview ? 'rp-to-review' : ''}`}>{text || '—'}</td>
                })}
              </tr>
            ))}
          </tbody>
        )
      })}
      {!groups.length && <tbody><tr><td colSpan={columns.length} className="accounts-empty">{emptyText}</td></tr></tbody>}
    </table>
  )
}

function PersonCell({ column, group, fr, rowSpan, codeUnderName }) {
  const value = columnValue(column.key, group, fr)
  if (column.key === 'name') {
    const summary = observationSummary(group, fr)
    return (
      <th scope="rowgroup" rowSpan={rowSpan} className="rp-col-name">
        <strong>{value}</strong>
        {codeUnderName && <small className="rp-code">{group.staffCode}</small>}
        {summary && <small className="rp-summary-line">{summary}</small>}
      </th>
    )
  }
  if (column.key === 'status') return <td rowSpan={rowSpan} className="rp-col-status"><EmploymentBadge value={group.employment} workDays={group.workDays} fr={fr} personnelType={group.personnelType} /></td>
  return <td rowSpan={rowSpan} className={`rp-col-${column.key}`}>{value}</td>
}
