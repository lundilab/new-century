import { Bus, Check, ShieldCheck, Sparkles, UsersRound } from 'lucide-react'
import { personnelTypesForSchool, personnelTypeLabel } from '../utils/personnelTypes'

const ICONS = { collaborator: Check, aide: UsersRound, administration: ShieldCheck, driver: Bus, cleaning: Sparkles }

/* Choix de la catégorie de personnel (tuiles, avec effectif si counts est fourni). */
export function PersonnelTypePicker({ fr, school, value, counts, onChange, label }) {
  return (
    <div className="overview-type-grid emp-category-grid" role="radiogroup" aria-label={label || (fr ? 'Catégorie du personnel' : 'Personnel category')}>
      {personnelTypesForSchool(school).map(({ value: type }) => {
        const Icon = ICONS[type]
        const selected = value === type
        const count = counts ? counts[type] || 0 : null
        return (
          <button
            key={type}
            type="button"
            role="radio"
            aria-checked={selected}
            className={`overview-type-card overview-type-${type} ${selected ? 'overview-type-active' : ''}`}
            onClick={() => onChange(type)}
          >
            <span className="overview-type-icon"><Icon size={18} /></span>
            <strong>{personnelTypeLabel(type, fr)}</strong>
            {count !== null && <>
              <span className="overview-type-count" aria-label={fr ? `${count} personnes` : `${count} people`}>{count}</span>
              <small>{fr ? (count === 1 ? 'personne' : 'personnes') : (count === 1 ? 'person' : 'people')}</small>
            </>}
          </button>
        )
      })}
    </div>
  )
}
