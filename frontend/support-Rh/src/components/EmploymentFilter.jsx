import { employmentPluralLabel, matchesEmployment } from '../utils/employment'

/* Filtre commun des modules qui listent des enseignants : Tous / Permanents / Vacataires. */
const OPTIONS = ['ALL', 'permanent', 'vacataire']

/* « Vacants » pour le service d'entretien, « Vacataires » ailleurs. */
export function EmploymentFilter({ value, onChange, items = [], fr = true, personnelType = '' }) {
  const count = (key) => (key === 'ALL' ? items.length : items.filter((item) => matchesEmployment(item, key)).length)
  return (
    <div className="tc-filters emp-filter" role="group" aria-label={fr ? 'Statut' : 'Status'}>
      {OPTIONS.map((key) => (
        <button key={key} type="button" aria-pressed={value === key} className={`tt-chip ${value === key ? 'tt-chip-active' : ''}`} onClick={() => onChange(key)}>
          {key === 'ALL' ? (fr ? 'Tous' : 'All') : employmentPluralLabel(key, fr, personnelType)} · {count(key)}
        </button>
      ))}
    </div>
  )
}
