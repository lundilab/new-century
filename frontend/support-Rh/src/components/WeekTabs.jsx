import { formatIsoDate } from '../utils/punchFile'

const STATE_LABEL = {
  complete: ['complète', 'complete'],
  partial: ['en cours', 'in progress'],
  upcoming: ['à venir', 'upcoming'],
}

/* Onglets des semaines du releve (S1 01/10 → 04/10 · complete). */
export function WeekTabs({ weeks, active, onChange, fr = true }) {
  return (
    <div className="week-tabs" role="tablist" aria-label={fr ? 'Semaine' : 'Week'}>
      {weeks.map((week) => (
        <button
          key={week.index}
          type="button"
          role="tab"
          aria-selected={week.index === active}
          className={`week-tab week-tab-${week.state} ${week.index === active ? 'week-tab-active' : ''}`}
          onClick={() => onChange(week.index)}
        >
          <strong>{fr ? 'Semaine' : 'Week'} {week.index}</strong>
          <span>{formatIsoDate(week.start).slice(0, 5)} → {formatIsoDate(week.end).slice(0, 5)}</span>
          <small>{STATE_LABEL[week.state]?.[fr ? 0 : 1]}</small>
        </button>
      ))}
    </div>
  )
}
