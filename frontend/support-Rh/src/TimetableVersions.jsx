import { useEffect, useState } from 'react'
import { ArrowLeft, History, RotateCcw, X } from 'lucide-react'
import { apiGet } from './api/client'
import { Modal } from './components/Modal'
import { personnelTypeLabel } from './utils/personnelTypes'

const DAY_NAMES = { lundi: ['Lundi', 'Monday'], mardi: ['Mardi', 'Tuesday'], mercredi: ['Mercredi', 'Wednesday'], jeudi: ['Jeudi', 'Thursday'], vendredi: ['Vendredi', 'Friday'], samedi: ['Samedi', 'Saturday'] }

function dateTime(value, fr) {
  return new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

/* Versions archivees de l'EDT (avant chaque remplacement / enregistrement) : restauration. */
export function TimetableVersionsDialog({ fr, school, personnelType = 'collaborator', onClose, onRestore }) {
  const [state, setState] = useState({ loading: true, archives: [], error: '' })
  const [busy, setBusy] = useState('')

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams({ school, personnelType })
    apiGet(`/api/rh/timetable/archives/?${params.toString()}`)
      .then((data) => { if (!cancelled) setState({ loading: false, archives: data.archives || [], error: '' }) })
      .catch((err) => { if (!cancelled) setState({ loading: false, archives: [], error: err.message }) })
    return () => { cancelled = true }
  }, [school, personnelType])

  async function restore(archive) {
    const days = archive.days.map((key) => DAY_NAMES[key]?.[fr ? 0 : 1] || key).join(', ')
    if (!window.confirm(fr ? `Restaurer la version du ${dateTime(archive.createdAt, fr)} (${days}) ? L’emploi du temps actuel sera archivé : vous pourrez revenir en arrière.` : `Restore this version (${days})?`)) return
    setBusy(archive.name)
    try {
      await onRestore(archive)
    } catch (err) {
      setState((current) => ({ ...current, error: err.message }))
    } finally {
      setBusy('')
    }
  }

  return (
    <Modal onClose={onClose} closable={!busy} labelledBy="ttv-title" className="dialog-panel ttr-dialog">
        <div className="dialog-heading">
          <span className="dialog-icon"><History size={18} /></span>
          <div>
            <h2 id="ttv-title">{fr ? `Versions précédentes · ${school} · ${personnelTypeLabel(personnelType, fr)}` : `Previous versions · ${school} · ${personnelTypeLabel(personnelType, fr)}`}</h2>
            <p>{fr ? 'Une version est gardée avant chaque remplacement ou enregistrement d’un jour.' : 'A version is kept before each replacement or day save.'}</p>
          </div>
          <button className="icon-button dialog-close" type="button" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose} disabled={Boolean(busy)}><X size={18} /></button>
        </div>
        {state.loading && <p className="empty-preview">{fr ? 'Chargement…' : 'Loading…'}</p>}
        {!state.loading && !state.archives.length && !state.error && <p className="empty-preview">{fr ? 'Aucune version archivée pour l’instant.' : 'No archived version yet.'}</p>}
        {state.archives.length > 0 && (
          <ul className="ttv-list">
            {state.archives.map((archive) => (
              <li key={archive.name}>
                <span><strong>{dateTime(archive.createdAt, fr)}</strong><small>{archive.days.map((key) => DAY_NAMES[key]?.[fr ? 0 : 1] || key).join(' · ')}</small></span>
                <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => restore(archive)}><RotateCcw size={14} />{busy === archive.name ? '…' : (fr ? 'Restaurer' : 'Restore')}</button>
              </li>
            ))}
          </ul>
        )}
        {state.error && <p className="login-error" role="alert">{state.error}</p>}
        <div className="dialog-actions"><button className="back-button" type="button" onClick={onClose} disabled={Boolean(busy)}><ArrowLeft size={15} />{fr ? 'Retour à l’emploi du temps' : 'Back to timetable'}</button></div>
    </Modal>
  )
}
