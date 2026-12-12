/* Choix de plusieurs mois, une année scolaire à la fois (septembre -> août) :
   au lieu de dizaines de cases, on choisit l'année puis ses mois. Les mois
   cochés dans d'autres années restent sélectionnés et sont rappelés. */
import { useState } from 'react'
import { groupBySchoolYear, monthLabel, schoolYearOf } from '../utils/months'

export function MonthChecklist({ months = [], selected = [], onToggle, fr = true, disabled = false, isLocked = () => false, rawLabels = false }) {
  const groups = groupBySchoolYear(months, fr)
  const preferred = schoolYearOf([...selected].sort().at(-1)) ?? groups[0]?.year
  const [year, setYear] = useState(null)
  const shownYear = groups.some((group) => group.year === year) ? year : (groups.some((group) => group.year === preferred) ? preferred : groups[0]?.year)
  const group = groups.find((item) => item.year === shownYear)
  const elsewhere = selected.filter((month) => schoolYearOf(month) !== shownYear)
  const label = (month) => (rawLabels ? month : monthLabel(month, fr))
  return (
    <>
      {groups.length > 1 && (
        <label className="mb-1 flex items-center gap-2 text-[11px] font-semibold text-muted">
          <span>{fr ? 'Année scolaire' : 'School year'}</span>
          <select aria-label={fr ? 'Année scolaire des mois' : 'School year of months'} value={shownYear ?? ''} disabled={disabled} onChange={(event) => setYear(Number(event.target.value))} className="h-7 rounded-md border border-line bg-white px-1 text-xs text-ink">
            {groups.map((item) => <option key={item.year} value={item.year}>{item.label.replace(/^[^0-9]+/, '')}</option>)}
          </select>
        </label>
      )}
      <div>{(group?.months ?? []).map((month) => (
        <label key={month}>
          <input type="checkbox" checked={selected.includes(month)} disabled={disabled || isLocked(month)} onChange={() => onToggle(month)} />
          <span>{label(month)}</span>
        </label>
      ))}</div>
      {elsewhere.length > 0 && (
        <p className="m-0 mt-1 text-[11px] text-muted">{fr ? 'Aussi sélectionnés : ' : 'Also selected: '}{[...elsewhere].sort().map(label).join(', ')}</p>
      )}
    </>
  )
}
