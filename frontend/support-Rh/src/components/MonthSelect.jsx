/* Sélecteur de mois groupé par année scolaire : reste lisible après des années
   d'utilisation (une longue liste à plat devient inutilisable). */
import { groupBySchoolYear, monthLabel } from '../utils/months'
import { currentMonth } from '../utils/school'

export function MonthSelect({ value, months = [], onChange, fr = true, className = '', ariaLabel, rawLabels = false, disabled = false }) {
  const groups = groupBySchoolYear([value, ...months], fr)
  const today = currentMonth()
  const text = (month) => `${rawLabels ? month : monthLabel(month, fr)}${month === today ? (fr ? ' · en cours' : ' · current') : ''}`
  return (
    <select className={className} value={value || ''} aria-label={ariaLabel} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      {groups.map((group) => (
        <optgroup key={group.year} label={group.label}>
          {group.months.map((month) => <option key={month} value={month}>{text(month)}</option>)}
        </optgroup>
      ))}
    </select>
  )
}

/* Options d'un <select> existant, groupées par année scolaire. */
export function MonthOptions({ months = [], fr = true }) {
  return groupBySchoolYear(months, fr).map((group) => (
    <optgroup key={group.year} label={group.label}>
      {group.months.map((month) => <option key={month} value={month}>{monthLabel(month, fr)}</option>)}
    </optgroup>
  ))
}
