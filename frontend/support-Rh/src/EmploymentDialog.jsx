import { useEffect, useRef, useState } from 'react'
import { BookOpen, CalendarCheck, Check, Hourglass, X } from 'lucide-react'
import { WORK_DAYS, employmentLabel, isVacantCategory, workDaysLabel } from './utils/employment'
import { formatIsoDate } from './utils/punchFile'
import { notifyError, notifySuccess } from './utils/notify'
import { apiSend } from './api/client'

const DAY_LONG = { lundi: 'lundi', mardi: 'mardi', mercredi: 'mercredi', jeudi: 'jeudi', vendredi: 'vendredi', samedi: 'samedi' }

const postJson = (url, json) => apiSend(url, { json })

const today = () => new Date().toISOString().slice(0, 10)

/* « lundi, mercredi et jeudi » */
function joinDays(days) {
  const names = WORK_DAYS.filter(([key]) => days.includes(key)).map(([key]) => DAY_LONG[key])
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}` : (names[0] || '')
}

/* Resume en clair de ce que l'application fera, mis a jour a chaque clic. */
function Summary({ fr, employment, workDays }) {
  if (employment === 'vacataire') {
    return (
      <div className="ed-summary">
        <p><BookOpen size={14} aria-hidden="true" />{fr ? 'Vient pour ses cours de l’emploi du temps : présent ou absent à chaque cours, sans contrôle de retard.' : 'Comes for timetable lessons: present or absent for each lesson.'}</p>
      </div>
    )
  }
  if (!workDays.length) {
    return <div className="ed-summary ed-summary-warn"><p>{fr ? 'Cochez les jours où il doit venir.' : 'Tick the days they must come.'}</p></div>
  }
  return (
    <div className="ed-summary">
      <p><CalendarCheck size={14} aria-hidden="true" />{fr ? `Doit venir le ${joinDays(workDays)} : il pointe à l’arrivée et au départ, retard contrôlé au début de son 1er cours.` : `Must come ${workDaysLabel(workDays, false)}.`}</p>
      <p><Hourglass size={14} aria-hidden="true" />{fr ? 'Les autres jours, sa présence n’est pas exigée ; les pointages complets peuvent compter en heures supplémentaires.' : 'Presence is not required on other days; complete scans may count as overtime.'}</p>
    </div>
  )
}

/* Fenetre de modification du statut : vacataire / permanent + jours de presence. */
export function EmploymentDialog({ fr, person, onClose, onSaved, personnelType = '' }) {
  const [employment, setEmployment] = useState(person.employment === 'permanent' ? 'permanent' : 'vacataire')
  const [workDays, setWorkDays] = useState(person.workDays || [])
  // « correction » : les jours étaient faux, ils s'appliquent à tous les mois ;
  // « date » : vrai changement de contrat à partir d'une date.
  const [mode, setMode] = useState('correction')
  const [effectiveFrom, setEffectiveFrom] = useState(today())
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const firstRef = useRef(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])
  const lessons = person.lessonsByDay || {}
  const lessonDays = WORK_DAYS.map(([key]) => key).filter((key) => lessons[key])

  useEffect(() => {
    // Capture : Echap ferme cette fenetre seulement, pas la fiche 360° dessous.
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    firstRef.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const toggle = (key) => setWorkDays((days) => (days.includes(key) ? days.filter((day) => day !== key) : [...days, key]))
  const invalid = employment === 'permanent' && !workDays.length

  async function submit(event) {
    event.preventDefault()
    if (invalid) return
    setBusy(true)
    try {
      const days = employment === 'permanent' ? WORK_DAYS.map(([key]) => key).filter((key) => workDays.includes(key)) : []
      const data = await postJson(`/api/rh/staff/${person.id}/employment/`, { employment, workDays: days, effectiveFrom, comment, mode })
      const daysText = days.length ? ` (${workDaysLabel(days, fr)})` : ''
      const when = mode === 'correction'
        ? (fr ? 'pour tous les mois (correction)' : 'for every month (correction)')
        : (fr ? `à partir du ${formatIsoDate(effectiveFrom)}` : `from ${effectiveFrom}`)
      notifySuccess(fr ? `${person.name} : ${employmentLabel(employment, fr, personnelType).toLowerCase()}${daysText} ${when}.` : `${person.name}: ${employment}${daysText} ${when}.`)
      onSaved(data.staff)
    } catch (err) {
      notifyError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const options = [
    isVacantCategory(personnelType)
      ? ['vacataire', fr ? 'Vacant' : 'Casual', fr ? 'Pas de jours imposés, jamais absent' : 'No fixed days, never absent']
      : ['vacataire', fr ? 'Vacataire' : 'Part-time', fr ? 'Vient pour ses cours (sans EDT : lundi → vendredi)' : 'Comes for lessons'],
    ['permanent', 'Permanent', fr ? 'Vient des jours fixes' : 'Fixed work days'],
  ]

  return (
    <div className="modal-backdrop ed-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="dialog-panel ed-panel" role="dialog" aria-modal="true" aria-labelledby="ed-title">
        <div className="dialog-heading">
          <span className="dialog-icon"><CalendarCheck size={18} /></span>
          <div>
            <h2 id="ed-title">{fr ? `Statut de ${person.name}` : `${person.name}’s status`}</h2>
            <p>{person.code}{lessonDays.length ? ` · ${fr ? 'cours à l’emploi du temps' : 'timetable lessons'} : ${workDaysLabel(lessonDays, fr)}` : ` · ${fr ? 'aucun cours à l’emploi du temps' : 'no timetable lesson'}`}</p>
          </div>
          <button className="icon-button dialog-close" type="button" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}><X size={18} /></button>
        </div>

        <form className="ed-form" onSubmit={submit}>
          <div className="ed-choice" role="radiogroup" aria-label={fr ? 'Statut' : 'Status'}>
            {options.map(([value, label, hint], index) => (
              <button
                key={value}
                ref={index === 0 ? firstRef : null}
                type="button"
                role="radio"
                aria-checked={employment === value}
                className={`ed-option ${employment === value ? 'ed-option-on' : ''}`}
                onClick={() => setEmployment(value)}
              >
                <strong>{label}</strong>
                <small>{hint}</small>
              </button>
            ))}
          </div>

          {employment === 'permanent' && (
            <fieldset className="ed-days">
              <legend>
                <span>{fr ? 'Jours de présence' : 'Work days'}</span>
                {lessonDays.length > 0 && (
                  <button type="button" className="link-button" onClick={() => setWorkDays(lessonDays)}>{fr ? 'Ses jours de cours' : 'Lesson days'}</button>
                )}
                {workDays.length > 0 && <button type="button" className="link-button" onClick={() => setWorkDays([])}>{fr ? 'Effacer' : 'Clear'}</button>}
              </legend>
              <div className="ed-day-grid">
                {WORK_DAYS.map(([key, short, shortEn]) => {
                  const on = workDays.includes(key)
                  const count = lessons[key] || 0
                  return (
                    <label key={key} className={`ed-day ${on ? 'ed-day-on' : ''}`}>
                      <input type="checkbox" checked={on} onChange={() => toggle(key)} aria-label={DAY_LONG[key]} />
                      <span className="ed-day-check" aria-hidden="true">{on && <Check size={12} />}</span>
                      <strong>{fr ? short : shortEn}</strong>
                      <small>{count ? `${count} ${fr ? 'cours' : count > 1 ? 'lessons' : 'lesson'}` : (fr ? 'pas de cours' : 'no lesson')}</small>
                    </label>
                  )
                })}
              </div>
            </fieldset>
          )}

          <Summary fr={fr} employment={employment} workDays={workDays} />

          <fieldset className="ed-mode">
            <legend>{fr ? 'Appliquer' : 'Apply'}</legend>
            <label className="ed-mode-option">
              <input type="radio" name="ed-mode" value="correction" checked={mode === 'correction'} onChange={() => setMode('correction')} />
              <span><strong>{fr ? 'Corriger (tous les mois)' : 'Correct (every month)'}</strong><small>{fr ? 'Les jours enregistrés étaient faux : les nouveaux remplacent l’historique et les mois passés sont recalculés.' : 'The saved days were wrong: the new ones replace the history and past months are recalculated.'}</small></span>
            </label>
            <label className="ed-mode-option">
              <input type="radio" name="ed-mode" value="date" checked={mode === 'date'} onChange={() => setMode('date')} />
              <span><strong>{fr ? 'Changement à partir d’une date' : 'Change from a date'}</strong><small>{fr ? 'Nouveau contrat en cours d’année : les jours avant cette date gardent l’ancien statut.' : 'New contract during the year: earlier days keep the previous status.'}</small></span>
            </label>
          </fieldset>

          <div className="ed-row">
            {mode === 'date' && (
              <label><span>{fr ? 'À partir du' : 'From'}</span>
                <input type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} required />
              </label>
            )}
            <label className="ed-grow"><span>{fr ? 'Motif (facultatif)' : 'Reason (optional)'}</span>
              <input value={comment} maxLength={300} onChange={(event) => setComment(event.target.value)} placeholder={fr ? 'ex : contrat signé' : 'e.g. new contract'} />
            </label>
          </div>
          {mode === 'date' && <p className="ed-note">{fr ? 'Les jours avant cette date restent évalués avec l’ancien statut.' : 'Earlier days keep the previous status.'}</p>}

          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={onClose}>{fr ? 'Annuler' : 'Cancel'}</button>
            <button className="primary-button" type="submit" disabled={busy || invalid}>{busy ? '…' : (fr ? 'Enregistrer' : 'Save')}</button>
          </div>
        </form>
      </section>
    </div>
  )
}
