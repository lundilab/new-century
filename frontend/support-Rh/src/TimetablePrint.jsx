import { useMemo, useState } from 'react'
import { Eye, Printer, X } from 'lucide-react'
import { buildTimetablePrintHtml, collectClasses, printHtml } from './utils/timetablePrint'
import { apiGet } from './api/client'
import { Modal } from './components/Modal'

const DAY_FALLBACK = [
  { day: 'lundi', label: 'Lundi', english: 'MONDAY' },
  { day: 'mardi', label: 'Mardi', english: 'TUESDAY' },
  { day: 'mercredi', label: 'Mercredi', english: 'WEDNESDAY' },
  { day: 'jeudi', label: 'Jeudi', english: 'THURSDAY' },
  { day: 'vendredi', label: 'Vendredi', english: 'FRIDAY' },
  { day: 'samedi', label: 'Samedi', english: 'SATURDAY' },
]

function dayHeading(meta, fr) {
  const label = meta.label || meta.day
  return fr ? `${label}${meta.english ? ` (${meta.english})` : ''}` : (meta.english || label)
}

/* Impression / visualisation : jour affiche ou semaine complete (6 fichiers). */
export function TimetablePrintDialog({ fr, school = '', activeDay, days, currentGrid, principalName = '', dirty, onClose }) {
  const dayList = days.length ? days : DAY_FALLBACK
  const [scope, setScope] = useState('day')
  const [classFilter, setClassFilter] = useState('')
  const [weekGrids, setWeekGrids] = useState(null)
  // Nom du proviseur lu dans une grille ; sinon celui transmis par le module.
  const [gridPrincipalName, setResolvedPrincipalName] = useState(null)
  const resolvedPrincipalName = gridPrincipalName ?? principalName
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [previewHtml, setPreviewHtml] = useState('')


  // Grilles de la semaine, chargees une fois : le jour affiche reprend la
  // grille a l'ecran (modifications non enregistrees comprises).
  async function loadWeek() {
    setLoading(true)
    setError('')
    try {
      const result = await Promise.all(dayList.map(async (meta) => {
        if (meta.day === activeDay && currentGrid) return { meta, grid: currentGrid, principalName }
        try {
          const data = await apiGet(`/api/rh/timetable/${meta.day}/${school ? `?school=${encodeURIComponent(school)}` : ''}`)
          return { meta, grid: { columns: data.columns, slots: data.slots }, principalName: data.principalName || '' }
        } catch (err) {
          if (err.status === 404) return { meta, grid: null, principalName: '' } // jour sans fichier
          throw err
        }
      }))
      setWeekGrids(result)
      const namedGrid = result.find((item) => item.principalName)
      if (namedGrid) setResolvedPrincipalName(namedGrid.principalName)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const pages = useMemo(() => {
    if (scope === 'day') {
      const meta = dayList.find((d) => d.day === activeDay) || { day: activeDay }
      return currentGrid ? [{ heading: dayHeading(meta, fr), grid: currentGrid }] : []
    }
    return (weekGrids || []).filter((item) => item.grid).map((item) => ({ heading: dayHeading(item.meta, fr), grid: item.grid }))
  }, [scope, dayList, activeDay, currentGrid, weekGrids, fr])

  const classes = useMemo(() => collectClasses(pages.map((page) => page.grid)), [pages])
  const missingDays = scope === 'week' && weekGrids ? weekGrids.filter((item) => !item.grid).map((item) => item.meta.label || item.meta.day) : []
  const ready = pages.length > 0 && !loading

  function buildHtml() {
    const scopeLabel = scope === 'day'
      ? (fr ? 'Emploi du temps du jour' : 'Daily timetable')
      : (fr ? 'Emploi du temps de la semaine' : 'Weekly timetable')
    return buildTimetablePrintHtml({
      title: `${school || 'NCIL'} — ${scopeLabel}`,
      subtitle: classFilter ? `${fr ? 'Classe' : 'Class'} ${classFilter}` : (fr ? 'Toutes les classes' : 'All classes'),
      pages,
      classFilter,
      fr,
      principalName: resolvedPrincipalName,
    })
  }

  // Tout changement d'option invalide l'apercu affiche.
  function changeScope(value) {
    setScope(value)
    setClassFilter('')
    setPreviewHtml('')
    if (value === 'week' && !weekGrids && !loading) loadWeek()
  }
  function changeClass(value) { setClassFilter(value); setPreviewHtml('') }

  return (
    <Modal onClose={onClose} labelledBy="timetable-print-title" className={`dialog-panel ${previewHtml ? 'timetable-print-panel-wide' : ''}`}>
        <div className="dialog-heading">
          <span className="dialog-icon"><Printer size={18} /></span>
          <div><h2 id="timetable-print-title">{fr ? 'Imprimer / visualiser' : 'Print / preview'}</h2><p>{fr ? 'A4 paysage · un jour par page' : 'A4 landscape · one day per page'}</p></div>
          <button className="icon-button dialog-close" type="button" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}><X size={18} /></button>
        </div>
        <div className="account-form dialog-form">
          <fieldset className="timetable-print-scope">
            <legend>{fr ? 'Contenu' : 'Content'}</legend>
            <label className="timetable-check">
              <input type="radio" name="print-scope" value="day" checked={scope === 'day'} onChange={() => changeScope('day')} />
              <span>{fr ? `Jour affiché (${dayList.find((d) => d.day === activeDay)?.label || activeDay})` : `Current day (${activeDay})`}</span>
            </label>
            <label className="timetable-check">
              <input type="radio" name="print-scope" value="week" checked={scope === 'week'} onChange={() => changeScope('week')} />
              <span>{fr ? 'Emploi du temps global (lundi → samedi)' : 'Full week (Monday → Saturday)'}</span>
            </label>
          </fieldset>
          <label>
            <span>{fr ? 'Classe' : 'Class'}</span>
            <select value={classFilter} onChange={(event) => changeClass(event.target.value)} disabled={!classes.length}>
              <option value="">{fr ? 'Toutes les classes' : 'All classes'}</option>
              {classes.map((col) => <option key={col} value={col}>{col}</option>)}
            </select>
          </label>
          {dirty && <p className="timetable-hint">{fr ? 'Le jour affiché contient des modifications non enregistrées : elles figureront sur le document.' : 'Unsaved changes on the current day will be printed.'}</p>}
          {loading && <p className="timetable-status" role="status">{fr ? 'Chargement des 6 jours…' : 'Loading the 6 days…'}</p>}
          {missingDays.length > 0 && <p className="timetable-hint">{fr ? 'Fichiers absents, ignorés :' : 'Missing files, skipped:'} {missingDays.join(', ')}</p>}
          {error && <p className="app-error" role="alert">{error}</p>}
          {previewHtml && (
            <iframe className="timetable-print-preview" title={fr ? 'Aperçu avant impression' : 'Print preview'} srcDoc={previewHtml} />
          )}
          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={onClose}>{fr ? 'Fermer' : 'Close'}</button>
            <button className="secondary-button" type="button" disabled={!ready} onClick={() => setPreviewHtml(buildHtml())}><Eye size={15} />{fr ? 'Visualiser' : 'Preview'}</button>
            <button className="primary-button" type="button" disabled={!ready} onClick={() => printHtml(previewHtml || buildHtml())}><Printer size={15} />{fr ? 'Imprimer' : 'Print'}</button>
          </div>
        </div>
    </Modal>
  )
}
