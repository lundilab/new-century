import { School } from 'lucide-react'
import { OFFICIAL_DEPARTMENTS } from '../utils/school'

/* Puces d'ecole : chaque module n'affiche que les donnees de l'ecole choisie. */
export function SchoolPicker({ school, schools, onChange, fr = true }) {
  const list = schools?.length ? schools : OFFICIAL_DEPARTMENTS
  return (
    <div className="tc-schools" role="radiogroup" aria-label={fr ? 'École' : 'School'}>
      {list.map((item) => (
        <button key={item.code} type="button" role="radio" aria-checked={item.code === school} className={`tt-chip ${item.code === school ? 'tt-chip-active' : ''}`} onClick={() => onChange(item.code)} title={item.name}>{item.code}</button>
      ))}
    </div>
  )
}

/* Ecran d'attente tant qu'aucune ecole n'est choisie. */
export function SchoolGate({ fr = true, schools, onChange }) {
  return (
    <section className="panel school-gate">
      <span className="metric-icon icon-green"><School size={17} /></span>
      <div>
        <h2>{fr ? 'Choisissez d’abord une école' : 'Choose a school first'}</h2>
        <p>{fr ? 'Chaque enseignant appartient à une école : les données affichées ne concernent que l’école choisie.' : 'Each teacher belongs to one school: only the chosen school’s data is shown.'}</p>
        <SchoolPicker school="" schools={schools} onChange={onChange} fr={fr} />
      </div>
    </section>
  )
}
