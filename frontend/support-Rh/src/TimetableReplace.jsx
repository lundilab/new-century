import { useState } from 'react'
import { AlertTriangle, CalendarDays, Eye, FileSpreadsheet, Replace, X } from 'lucide-react'
import { apiSend } from './api/client'
import { Modal } from './components/Modal'
import { personnelTypeLabel } from './utils/personnelTypes'

const DAY_ORDER = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const DAY_NAMES = { lundi: ['Lundi', 'Monday'], mardi: ['Mardi', 'Tuesday'], mercredi: ['Mercredi', 'Wednesday'], jeudi: ['Jeudi', 'Thursday'], vendredi: ['Vendredi', 'Friday'], samedi: ['Samedi', 'Saturday'] }

async function sendReplace(school, personnelType, { files, scope, day, dryRun }) {
  const form = new FormData()
  files.forEach((file) => form.append('files', file))
  form.append('scope', scope)
  if (scope === 'day') form.append('day', day)
  if (dryRun) form.append('dryRun', '1')
  const params = new URLSearchParams({ school, personnelType })
  return apiSend(`/api/rh/timetable/replace/?${params.toString()}`, { body: form })
}

/* Remplacement de l'emploi du temps d'une ecole : un jour precis ou les 6 jours.
   Etape 1 : apercu (rien n'est ecrit) ; etape 2 : remplacement (ancien archive). */
export function TimetableReplaceDialog({ fr, school, personnelType = 'collaborator', initialDay = 'lundi', onClose, onReplaced }) {
  const [scope, setScope] = useState('day')
  const [day, setDay] = useState(initialDay)
  const [files, setFiles] = useState([])
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dayName = (key) => DAY_NAMES[key]?.[fr ? 0 : 1] || key

  // Toute modification des choix invalide l'apercu : on revalide avant d'ecrire.
  function change(update) {
    update()
    setPreview(null)
    setError('')
  }

  async function run(dryRun) {
    setBusy(true)
    setError('')
    try {
      const result = await sendReplace(school, personnelType, { files, scope, day, dryRun })
      if (dryRun) setPreview(result)
      else onReplaced(result)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const target = scope === 'day' ? dayName(day) : (fr ? 'les 6 jours' : 'all 6 days')

  return (
    <Modal onClose={onClose} closable={!busy} labelledBy="ttr-title" className="dialog-panel ttr-dialog">
        <div className="dialog-heading">
          <span className="dialog-icon"><Replace size={18} /></span>
          <div>
            <h2 id="ttr-title">{fr ? `Remplacer l’emploi du temps · ${school} · ${personnelTypeLabel(personnelType, fr)}` : `Replace timetable · ${school} · ${personnelTypeLabel(personnelType, fr)}`}</h2>
            <p>{fr ? 'L’ancien emploi du temps est archivé avant d’être remplacé.' : 'The previous timetable is archived first.'}</p>
          </div>
          <button className="icon-button dialog-close" type="button" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose} disabled={busy}><X size={18} /></button>
        </div>

        <fieldset className="ttr-scope">
          <legend>{fr ? 'Que remplacer ?' : 'What to replace?'}</legend>
          <label className={`ttr-option ${scope === 'day' ? 'ttr-option-active' : ''}`}>
            <input type="radio" name="ttr-scope" value="day" checked={scope === 'day'} onChange={() => change(() => setScope('day'))} />
            <span><strong>{fr ? 'Un jour précis' : 'One day'}</strong><small>{fr ? 'Seul ce jour change, les autres restent intacts.' : 'Only this day changes.'}</small></span>
          </label>
          <label className={`ttr-option ${scope === 'all' ? 'ttr-option-active' : ''}`}>
            <input type="radio" name="ttr-scope" value="all" checked={scope === 'all'} onChange={() => change(() => setScope('all'))} />
            <span><strong>{fr ? 'Tout l’emploi du temps' : 'Whole timetable'}</strong><small>{fr ? 'Les 6 jours sont remplacés ; un jour absent du fichier n’aura plus de cours.' : 'All 6 days are replaced.'}</small></span>
          </label>
        </fieldset>

        {scope === 'day' && (
          <label className="filter-field">
            <span>{fr ? 'Jour à remplacer' : 'Day to replace'}</span>
            <select value={day} onChange={(event) => change(() => setDay(event.target.value))}>
              {DAY_ORDER.map((key) => <option key={key} value={key}>{dayName(key)}</option>)}
            </select>
          </label>
        )}

        <label className="ttr-files">
          <FileSpreadsheet size={20} aria-hidden="true" />
          <span>
            <strong>{files.length ? files.map((file) => file.name).join(', ') : (fr ? 'Choisir le ou les fichiers .xlsx…' : 'Choose .xlsx file(s)…')}</strong>
            <small>{fr
              ? 'Format « par classe » (une feuille par classe : ligne Périodes, puis matières et enseignants par jour) ou format de l’application (DAYS | TIME | classes). Plusieurs fichiers de classes sont fusionnés.'
              : 'Per-class workbook or the app day format. Several class files are merged.'}</small>
          </span>
          <input type="file" accept=".xlsx,.xlsm" multiple aria-label={fr ? 'Fichiers de l’emploi du temps' : 'Timetable files'} onChange={(event) => { const chosen = [...(event.target.files || [])]; change(() => setFiles(chosen)) }} disabled={busy} />
        </label>

        {preview && (
          <div className="ttr-preview" role="status">
            <p><Eye size={14} aria-hidden="true" />{fr
              ? `Aperçu : format ${preview.source === 'classes' ? '« par classe »' : '« par jour »'} · ${preview.classes.length} classe(s) (${preview.classes.join(', ')}) · ${preview.teachers.length} enseignant(s).`
              : `Preview: ${preview.classes.length} class(es), ${preview.teachers.length} teacher(s).`}</p>
            <div className="table-scroll" tabIndex={0} role="region" aria-label="Tableau défilant">
              <table className="ttr-table">
                <thead><tr><th>{fr ? 'Jour' : 'Day'}</th><th>{fr ? 'Créneaux' : 'Slots'}</th><th>{fr ? 'Cours' : 'Lessons'}</th></tr></thead>
                <tbody>{preview.days.map((item) => <tr key={item.day}><td><CalendarDays size={13} aria-hidden="true" /> {dayName(item.day)}</td><td>{item.slots}</td><td>{item.lessons}</td></tr>)}</tbody>
              </table>
            </div>
            {preview.teachers.length > 0 && <small className="ttr-teachers">{preview.teachers.join(' · ')}</small>}
            <p className="ttr-warning"><AlertTriangle size={14} aria-hidden="true" />{fr ? `Confirmer remplacera ${target} de ${school}. Les absences et retards seront recalculés avec ce nouvel emploi du temps.` : `Confirming replaces ${target}.`}</p>
          </div>
        )}
        {error && <p className="login-error" role="alert">{error}</p>}

        <div className="dialog-actions">
          <button className="secondary-button" type="button" onClick={onClose} disabled={busy}>{fr ? 'Annuler' : 'Cancel'}</button>
          {preview
            ? <button className="primary-button" type="button" onClick={() => run(false)} disabled={busy}><Replace size={15} />{busy ? '…' : (fr ? `Remplacer ${target}` : `Replace ${target}`)}</button>
            : <button className="primary-button" type="button" onClick={() => run(true)} disabled={busy || !files.length}><Eye size={15} />{busy ? '…' : (fr ? 'Vérifier le fichier' : 'Check file')}</button>}
        </div>
    </Modal>
  )
}
