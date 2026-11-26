import { useState } from 'react'
import { CalendarDays, Check } from 'lucide-react'
import { apiSend } from '../api/client'

const shortDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
const fullDate = (iso) => iso.split('-').reverse().join('/')

function calendarDates(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return []
  const [year, monthNumber] = month.split('-').map(Number)
  const dayCount = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const leadingDays = (new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay() + 6) % 7
  return [...Array(leadingDays).fill(null), ...Array.from({ length: dayCount }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`)]
}

/* Jours spéciaux d'un mois (enregistrés par utilisateur et par école, partagés
   par les modules Rapports et Suivi) : leurs irrégularités ne sont pas comptées.
   onChange(dates) est appelé une fois l'enregistrement réussi. */
export function SpecialDaysCalendar({ fr, school, month, dates, onChange, description, headingId = 'rp-special-title', className = '', monthPicker = null }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function toggle(isoDate) {
    const next = dates.includes(isoDate) ? dates.filter((item) => item !== isoDate) : [...dates, isoDate].sort()
    setSaving(true)
    setError('')
    try {
      await apiSend(`/api/rh/reports/special-days/?${new URLSearchParams({ school, month })}`, {
        method: 'PUT',
        json: { dates: next },
        fr,
        fallback: fr ? 'Impossible d’enregistrer les jours spéciaux.' : 'Could not save special days.',
      })
      onChange(next)
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className={`rp-special-days ${className}`} aria-labelledby={headingId}>
      <div className="panel-heading">
        <div>
          <h2 id={headingId}>{fr ? 'Jours spéciaux · ' : 'Special days · '}{month}</h2>
          <p>{description}</p>
        </div>
        <span className="metric-icon icon-green"><CalendarDays size={17} /></span>
      </div>
      {monthPicker}
      <div className="rp-calendar" role="group" aria-label={fr ? `Jours spéciaux de ${month}` : `Special days in ${month}`}>
        {(fr ? ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'] : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']).map((day) => <span className="rp-calendar-weekday" key={day}>{day}</span>)}
        {calendarDates(month).map((isoDate, index) => isoDate
          ? <button
            key={isoDate}
            type="button"
            className={`rp-calendar-day ${dates.includes(isoDate) ? 'rp-calendar-day-special' : ''}`}
            aria-pressed={dates.includes(isoDate)}
            aria-label={`${fullDate(isoDate)}${dates.includes(isoDate) ? (fr ? ', jour spécial sélectionné' : ', selected special day') : ''}`}
            disabled={saving}
            onClick={() => toggle(isoDate)}
          >{dates.includes(isoDate) && <Check size={12} aria-hidden="true" />}{Number(isoDate.slice(-2))}</button>
          : <span className="rp-calendar-empty" key={`empty-${index}`} aria-hidden="true" />)}
      </div>
      <p className="rp-special-note">{dates.length
        ? (fr ? `${dates.length} jour(s) spécial(aux) sélectionné(s) : ${dates.map(shortDate).join(', ')}. Toutes leurs irrégularités sont exclues.` : `${dates.length} special day(s) selected. All irregularities on these dates are excluded.`)
        : (fr ? 'Aucun jour spécial sélectionné.' : 'No special days selected.')}</p>
      {error && <p className="app-error" role="alert">{error}</p>}
    </section>
  )
}
