import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, Download, History, LayoutGrid, ListOrdered, Pencil, Plus, Printer, Replace, Save, Search, Target, Trash2, X } from 'lucide-react'
import { TimetablePrintDialog } from './TimetablePrint'
import { exportDayCsv } from './utils/timetableCsv'
import { TimetableReplaceDialog } from './TimetableReplace'
import { notifyError, notifySuccess, runUndo } from './utils/notify'
import { apiGet, apiSend } from './api/client'
import { TimetableVersionsDialog } from './TimetableVersions'
import { Modal } from './components/Modal'
import { personnelTypesForSchool, personnelTypeLabel, readStoredPersonnelType, storePersonnelType } from './utils/personnelTypes'

const DAY_ORDER = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const DAY_LABELS = {
  lundi: ['Lundi', 'Lun', 'Monday', 'Mon'],
  mardi: ['Mardi', 'Mar', 'Tuesday', 'Tue'],
  mercredi: ['Mercredi', 'Mer', 'Wednesday', 'Wed'],
  jeudi: ['Jeudi', 'Jeu', 'Thursday', 'Thu'],
  vendredi: ['Vendredi', 'Ven', 'Friday', 'Fri'],
  samedi: ['Samedi', 'Sam', 'Saturday', 'Sat'],
}
// Sur telephone, la grille (17 classes) est illisible : vue « par classe » par defaut.
const PHONE_QUERY = '(max-width: 640px)'

function isPhone() {
  try { return window.matchMedia(PHONE_QUERY).matches } catch { return false }
}

function cellLines(text) {
  return String(text || '').split('\n').map((line) => line.trim()).filter(Boolean)
}

function cellSubject(text) {
  return cellLines(text)[0] || ''
}

function cellTeacher(text) {
  const lines = cellLines(text)
  return lines.length > 1 ? lines.slice(1).join(' ') : ''
}


/* Recherche sans casse ni accents : « besong » trouve « BÉSONG ». */
function normalize(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

/* Case ciblée : son texte contient l'une des recherches en cours. */
function isTarget(text, targets) {
  if (!text || !targets.length) return false
  const value = normalize(text)
  return targets.some((needle) => value.includes(needle))
}

function CellContent({ text, emptyHint }) {
  if (!text) return <span className="tt-empty-hint">{emptyHint}</span>
  const teacher = cellTeacher(text)
  return <span className="tt-cell-content"><strong>{cellSubject(text)}</strong>{teacher && <small>{teacher}</small>}</span>
}

/* Grille d'un jour : lignes = creneaux, colonnes = classes. Colonne Heure et
   en-tetes figes ; les pauses sont un bandeau dont le libelle reste visible. */
function DayGrid({ fr, grid, canEdit, onEditCell, onEditBreak, onRemoveSlot, targets = [] }) {
  const [classFilter, setClassFilter] = useState('')
  const scrollRef = useRef(null)
  const visibleColumns = useMemo(() => {
    const needle = classFilter.trim().toLowerCase()
    if (!needle) return grid.columns
    return grid.columns.filter((col) => col.toLowerCase().includes(needle))
  }, [grid.columns, classFilter])
  const targetCount = useMemo(
    () => grid.slots.reduce((total, slot) => total + (slot.kind === 'course' ? visibleColumns.filter((col) => isTarget(slot.cells[col], targets)).length : 0), 0),
    [grid.slots, visibleColumns, targets],
  )
  const targetKey = targets.join('|')

  // Amène la première case ciblée dans la zone visible de la grille.
  useEffect(() => {
    if (!targetKey) return
    scrollRef.current?.querySelector('.tt-cell-target')?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
  }, [targetKey, grid])

  return (
    <div className="tt-grid">
      <div className="tt-grid-toolbar">
        <label className="search-box tt-search">
          <Search size={15} />
          <input value={classFilter} onChange={(event) => setClassFilter(event.target.value)} placeholder={fr ? 'Filtrer les classes (ex : 3B, LSS…)' : 'Filter classes (e.g. 3B)'} aria-label={fr ? 'Filtrer les classes' : 'Filter classes'} />
        </label>
        <span className="tt-count">{visibleColumns.length} / {grid.columns.length} {fr ? 'classes' : 'classes'} · {grid.slots.length} {fr ? 'créneaux' : 'slots'}</span>
        {targets.length > 0 && (
          <span className={`tt-target-count ${targetCount ? '' : 'tt-target-none'}`} role="status">
            <Target size={13} aria-hidden="true" />{targetCount ? (fr ? `${targetCount} case(s) ciblée(s) en rouge` : `${targetCount} highlighted cell(s)`) : (fr ? 'Aucune case ciblée ce jour' : 'No highlighted cell this day')}
          </span>
        )}
      </div>
      <div ref={scrollRef} className="tt-scroll" tabIndex={0} aria-label={fr ? 'Grille de l’emploi du temps' : 'Timetable grid'}>
        <table className="tt-table">
          <thead>
            <tr>
              <th className="tt-time-col" scope="col">{fr ? 'Heure' : 'Time'}</th>
              {visibleColumns.map((col) => <th key={col} scope="col">{col}</th>)}
            </tr>
          </thead>
          <tbody>
            {grid.slots.map((slot) => {
              const timeCell = (
                <th className="tt-time" scope="row">
                  <span>{slot.time}</span>
                  {canEdit && (
                    <button type="button" className="tt-row-delete" aria-label={fr ? `Supprimer le créneau ${slot.time}` : `Delete slot ${slot.time}`} title={fr ? 'Supprimer ce créneau' : 'Delete slot'} onClick={() => onRemoveSlot(slot.time)}>
                      <Trash2 size={13} />
                    </button>
                  )}
                </th>
              )
              if (slot.kind === 'break') {
                return (
                  <tr key={slot.time} className="tt-break-row">
                    {timeCell}
                    <td colSpan={Math.max(visibleColumns.length, 1)} className="tt-break">
                      {canEdit
                        ? <button type="button" className="tt-break-label" onClick={() => onEditBreak(slot)}>{slot.label}<Pencil size={12} /></button>
                        : <span className="tt-break-label">{slot.label}</span>}
                    </td>
                  </tr>
                )
              }
              return (
                <tr key={slot.time}>
                  {timeCell}
                  {visibleColumns.map((col) => {
                    const text = slot.cells[col] || ''
                    const target = isTarget(text, targets)
                    return (
                      <td key={col} className={`tt-cell ${text ? '' : 'tt-cell-empty'} ${target ? 'tt-cell-target' : ''}`} data-target={target || undefined}>
                        {canEdit ? (
                          <button type="button" className="tt-cell-button" title={`${col} · ${slot.time}`} onClick={() => onEditCell(slot, col, text)}>
                            <CellContent text={text} emptyHint="+" />
                          </button>
                        ) : <CellContent text={text} emptyHint="—" />}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/* Vue « par classe » : une colonne a la fois, en liste (lisible sur telephone). */
function ClassView({ fr, grid, classCode, onClassCode, canEdit, onEditCell, onEditBreak, targets = [] }) {
  const lessons = grid.slots.filter((slot) => slot.kind === 'course' && slot.cells[classCode]).length
  return (
    <div className="tt-class-view">
      <div className="tt-class-picker" role="tablist" aria-label={fr ? 'Classe' : 'Class'}>
        {grid.columns.map((col) => (
          <button key={col} type="button" role="tab" aria-selected={col === classCode} className={`tt-chip ${col === classCode ? 'tt-chip-active' : ''}`} onClick={() => onClassCode(col)}>{col}</button>
        ))}
      </div>
      <p className="tt-count">{fr ? `Classe ${classCode} · ${lessons} cours` : `Class ${classCode} · ${lessons} lessons`}</p>
      <ol className="tt-timeline">
        {grid.slots.map((slot) => {
          if (slot.kind === 'break') {
            return (
              <li key={slot.time} className="tt-timeline-break">
                <span className="tt-timeline-time">{slot.time}</span>
                {canEdit
                  ? <button type="button" className="tt-break-label" onClick={() => onEditBreak(slot)}>{slot.label}<Pencil size={12} /></button>
                  : <span className="tt-break-label">{slot.label}</span>}
              </li>
            )
          }
          const text = slot.cells[classCode] || ''
          const body = (
            <>
              <span className="tt-timeline-time">{slot.time}</span>
              <span className="tt-timeline-body">
                {text
                  ? <><strong>{cellSubject(text)}</strong>{cellTeacher(text) && <small>{cellTeacher(text)}</small>}</>
                  : <em>{canEdit ? (fr ? 'Libre — ajouter un cours' : 'Free — add a lesson') : (fr ? 'Libre' : 'Free')}</em>}
              </span>
              {canEdit && <Pencil size={14} className="tt-timeline-edit" />}
            </>
          )
          return (
            <li key={slot.time} className={`${text ? '' : 'tt-timeline-free'} ${isTarget(text, targets) ? 'tt-timeline-target' : ''}`}>
              {canEdit
                ? <button type="button" className="tt-timeline-item" onClick={() => onEditCell(slot, classCode, text)}>{body}</button>
                : <div className="tt-timeline-item">{body}</div>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function TimetableResults({ fr, search, results, canEdit, onEdit }) {
  if (!search.trim()) return null
  return (
    <section className="panel tt-results">
      <h3>{fr ? `Résultats pour « ${search.trim()} »` : `Results for "${search.trim()}"`} ({results.length})</h3>
      {results.length === 0 && <p>{fr ? 'Aucune case trouvée.' : 'No cell found.'}</p>}
      <ul>
        {results.map((hit, index) => (
          <li key={`${hit.slot.time}-${hit.col}-${index}`}>
            <strong>{cellSubject(hit.text)}</strong> <span>{cellTeacher(hit.text)}</span>
            <em>{hit.col} · {hit.slot.time}</em>
            {canEdit && <button type="button" className="link-button" onClick={() => onEdit(hit)}>{fr ? 'Modifier' : 'Edit'}</button>}
          </li>
        ))}
      </ul>
    </section>
  )
}

function TeacherLoad({ fr, name, groups }) {
  if (!name.trim()) return null
  const total = groups.reduce((sum, [, items]) => sum + items.length, 0)
  return (
    <section className="panel tt-results">
      <h3>{fr ? `Charge de « ${name.trim()} » : ${total} cours` : `Load of "${name.trim()}": ${total} lessons`}</h3>
      {groups.length === 0 && <p>{fr ? 'Aucun cours trouvé pour ce nom.' : 'No lesson found.'}</p>}
      <div className="tt-teacher-grid">
        {groups.map(([col, items]) => (
          <div key={col} className="tt-teacher-card">
            <strong>{col}</strong><span>{items.length} {fr ? 'cours' : 'lessons'}</span>
            <ul>{items.map((item, i) => <li key={i}>{item.time} — {cellSubject(item.text)}</li>)}</ul>
          </div>
        ))}
      </div>
    </section>
  )
}

/* Dialogue d'edition d'une case : matiere + enseignant, ou pause / vide.
   Le parent le monte avec une cle par case : l'etat initial vient de la cible. */
function CellEditor({ target, saving, onClose, onSave, onClearBreak }) {
  const isBreakSlot = target.slot.kind === 'break'
  const targetedCellCount = target.targetedCells?.length || 0
  const hasTargetedCells = targetedCellCount > 0
  const lines = cellLines(target.text)
  const [subject, setSubject] = useState(isBreakSlot ? target.slot.label : (lines[0] || ''))
  const [teacher, setTeacher] = useState(isBreakSlot ? '' : lines.slice(1).join(' ').replace(/[()]/g, '').trim())
  const [asBreak, setAsBreak] = useState(isBreakSlot)
  const [applyToTargets, setApplyToTargets] = useState(false)
  // Jamais cochee a l'ouverture : cliquer sur « + » doit permettre de saisir un cours directement.
  const [asEmpty, setAsEmpty] = useState(false)

  function handleSubmit(event) {
    event.preventDefault()
    if (asEmpty) return onSave('', { asBreak: false, applyToTargets: false })
    if (asBreak && !hasTargetedCells) return onSave(subject.trim() || 'PAUSE', { asBreak: true, applyToTargets: false })
    const cleanSubject = subject.trim()
    const cleanTeacher = teacher.trim()
    if (!cleanSubject) return onSave('', { asBreak: false, applyToTargets })
    return onSave(cleanTeacher ? `${cleanSubject}\n(${cleanTeacher})` : cleanSubject, { asBreak: false, applyToTargets })
  }

  return (
    <Modal onClose={onClose} labelledBy="timetable-cell-title">
        <div className="dialog-heading">
          <span className="dialog-icon"><Pencil size={18} /></span>
          <div><h2 id="timetable-cell-title">{isBreakSlot ? 'Modifier la pause' : 'Modifier la case'}</h2><p>{isBreakSlot ? 'Toutes les classes' : target.classCode} · {target.dayLabel} · {target.slot.time}</p></div>
          <button className="icon-button dialog-close" type="button" aria-label="Fermer" onClick={onClose}><X size={18} /></button>
        </div>
        <form className="account-form dialog-form" onSubmit={handleSubmit}>
          <label><span>{asBreak ? 'Libellé de la pause' : 'Matière / activité'}</span><input value={subject} onChange={(event) => setSubject(event.target.value)} placeholder={asBreak ? 'Ex : SHORT BREAK' : 'Ex : MATHS'} autoFocus disabled={asEmpty} /></label>
          {!asBreak && <label><span>Enseignant (facultatif)</span><input value={teacher} onChange={(event) => setTeacher(event.target.value)} placeholder="Ex : NGANTCHA ALAIN" disabled={asEmpty} /></label>}
          {hasTargetedCells ? (
            <div className="timetable-option">
              <label className="timetable-check"><input type="checkbox" checked={applyToTargets} aria-describedby="timetable-target-help" onChange={(event) => setApplyToTargets(event.target.checked)} /><span>Appliquer matière et enseignant aux {targetedCellCount} cases ciblées</span></label>
              <p className="timetable-option-help" id="timetable-target-help">La matière et l’enseignant seront mis à jour dans toutes les cases rouges de ce jour. Les autres cases restent inchangées ; cette option conserve les cours et ne crée pas de bandeau de pause.</p>
            </div>
          ) : (
            <div className="timetable-option">
              <label className="timetable-check"><input type="checkbox" checked={asBreak} aria-describedby="timetable-break-help" onChange={(event) => { setAsBreak(event.target.checked); if (event.target.checked) setAsEmpty(false) }} /><span>Pause pour toutes les classes (bandeau)</span></label>
              <p className="timetable-option-help" id="timetable-break-help">Le libellé remplace le contenu de toutes les classes sur ce créneau et s’affiche en bandeau.</p>
            </div>
          )}
          {!asBreak && (
            <div className="timetable-option">
              <label className="timetable-check"><input type="checkbox" checked={asEmpty} aria-describedby="timetable-empty-help" onChange={(event) => setAsEmpty(event.target.checked)} /><span>Case vide</span></label>
              <p className="timetable-option-help" id="timetable-empty-help">Efface uniquement cette classe sur ce créneau ; les autres classes et les autres créneaux restent inchangés.</p>
            </div>
          )}
          {isBreakSlot && !asBreak && (
            <p className="timetable-hint">Ce créneau est une pause. L’enregistrer comme cours de {target.classCode} défusionne la ligne dans le fichier Excel ; les autres classes gardent la pause.</p>
          )}
          <div className="dialog-actions">
            {onClearBreak && isBreakSlot && (
              <button className="secondary-button" type="button" onClick={onClearBreak}>Vider la ligne</button>
            )}
            <button className="secondary-button" type="button" onClick={onClose}>Annuler</button>
            <button className="primary-button" type="submit" disabled={saving}>{saving ? 'Enregistrement…' : 'Enregistrer'}</button>
          </div>
        </form>
    </Modal>
  )
}

/* Formulaire d'ajout d'un creneau (ligne) au jour courant. */
function SlotCreator({ columns, onClose, onCreate }) {
  const [time, setTime] = useState('')
  const [label, setLabel] = useState('')
  const [isBreak, setIsBreak] = useState(false)

  function handleSubmit(event) {
    event.preventDefault()
    if (!time.trim()) return
    const cells = {}
    columns.forEach((col) => { cells[col] = isBreak ? label.trim() || 'PAUSE' : '' })
    onCreate({
      time: time.trim(),
      kind: isBreak ? 'break' : 'course',
      label: isBreak ? label.trim() || 'PAUSE' : '',
      cells,
    })
    onClose()
  }

  return (
    <Modal onClose={onClose} labelledBy="timetable-slot-title">
        <div className="dialog-heading">
          <span className="dialog-icon"><Plus size={18} /></span>
          <div><h2 id="timetable-slot-title">Ajouter un créneau</h2><p>Nouvelle ligne dans le fichier du jour</p></div>
          <button className="icon-button dialog-close" type="button" aria-label="Fermer" onClick={onClose}><X size={18} /></button>
        </div>
        <form className="account-form dialog-form" onSubmit={handleSubmit}>
          <label><span>Horaire</span><input value={time} onChange={(event) => setTime(event.target.value)} placeholder="Ex : 15:15 - 16:00" required autoFocus /></label>
          <label className="timetable-check"><input type="checkbox" checked={isBreak} onChange={(event) => setIsBreak(event.target.checked)} /><span>Créneau de pause (bandeau)</span></label>
          {isBreak && <label><span>Libellé de la pause</span><input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Ex : SHORT BREAK" /></label>}
          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={onClose}>Annuler</button>
            <button className="primary-button" type="submit">Ajouter</button>
          </div>
        </form>
    </Modal>
  )
}

/* Page du module : onglets Lundi..Samedi, grille ou vue par classe,
   recherche, charge enseignant, creneaux, impression, CSV, sauvegarde. */
export function TimetableView({ language, canEdit, school = '', initialPersonnelType = '' }) {
  const fr = language !== 'en'
  const [personnelType, setPersonnelType] = useState(() => initialPersonnelType || readStoredPersonnelType())
  // Chaque catégorie utilise son propre dossier d'emploi du temps.
  const params = new URLSearchParams({ personnelType })
  if (school) params.set('school', school)
  const qs = `?${params.toString()}`
  const [directory, setDirectory] = useState('')
  const [days, setDays] = useState([])
  const [principalName, setPrincipalName] = useState('')
  const [activeDay, setActiveDay] = useState('lundi')
  // dayData.day !== activeDay => chargement en cours du jour demande.
  const [dayData, setDayData] = useState({ day: null, grid: null, error: '' })
  const [reloadKey, setReloadKey] = useState(0)
  const [view, setView] = useState(() => (isPhone() ? 'class' : 'grid'))
  const [classCode, setClassCode] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [search, setSearch] = useState('')
  const [teacherFocus, setTeacherFocus] = useState('')
  const [editing, setEditing] = useState(null)
  const [savingCell, setSavingCell] = useState(false)
  const [showSlotCreator, setShowSlotCreator] = useState(false)
  const [showPrint, setShowPrint] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [savingAll, setSavingAll] = useState(false)
  const [showReplace, setShowReplace] = useState(false)
  const [showVersions, setShowVersions] = useState(false)

  const loading = dayData.day !== activeDay
  const grid = loading ? null : dayData.grid
  const loadError = loading ? '' : dayData.error
  // Aucun fichier jour pour l'ecole : message d'aide plutot qu'une erreur.
  const noTimetable = days.length > 0 && days.every((entry) => !entry.exists)
  const currentClass = grid && grid.columns.includes(classCode) ? classCode : (grid?.columns[0] || '')

  function refreshDays() {
    apiGet(`/api/rh/timetable/${qs}`)
      .then((data) => { setDays(data.days || []); setPrincipalName(data.principalName || '') })
      .catch((err) => setError(err.message))
  }

  useEffect(() => {
    let cancelled = false
    apiGet(`/api/rh/timetable/${qs}`)
      .then((data) => { if (!cancelled) { setDays(data.days || []); setDirectory(data.directory || ''); setPrincipalName(data.principalName || '') } })
      .catch((err) => { if (!cancelled) setError(err.message) })
    return () => { cancelled = true }
  }, [qs])

  useEffect(() => {
    let cancelled = false
    apiGet(`/api/rh/timetable/${activeDay}/${qs}`)
      .then((data) => { if (!cancelled) setDayData({ day: activeDay, grid: { columns: data.columns, slots: data.slots }, principalName: data.principalName || '', error: '' }) })
      .catch((err) => { if (!cancelled) setDayData({ day: activeDay, grid: null, principalName: '', error: err.message }) })
    return () => { cancelled = true }
  }, [activeDay, reloadKey, qs])

  function setGrid(next) {
    setDayData((current) => ({ ...current, grid: next }))
  }

  function changeDay(day) {
    if (day === activeDay) return
    if (dirty && !window.confirm(fr ? 'Des modifications ne sont pas enregistrées. Changer de jour les annule. Continuer ?' : 'Unsaved changes will be lost. Continue?')) return
    setActiveDay(day)
    setDirty(false)
    setStatus('')
    setError('')
  }

  function changePersonnelType(value) {
    if (value === personnelType) return
    if (dirty && !window.confirm(fr ? 'Des modifications ne sont pas enregistrées. Changer de catégorie les annule. Continuer ?' : 'Unsaved changes will be lost. Continue?')) return
    storePersonnelType(value)
    setPersonnelType(value)
    setDirty(false)
    setStatus('')
    setError('')
    setDayData({ day: null, grid: null, error: '' })
  }

  async function patchCell(day, slot, classCode, value) {
    const data = await apiSend(`/api/rh/timetable/${day}/cell/${qs}`, { method: 'PATCH', json: { slot, classCode, value } })
    // Le jour affiche peut avoir change entre-temps : on ne met a jour que s'il s'agit du meme.
    setDayData((current) => (current.day === day ? { ...current, grid: { columns: data.columns, slots: data.slots } } : current))
    refreshDays()
    return data
  }

  // Restaure une version archivee ; l'EDT actuel est archive a son tour (restauration annulable).
  async function restoreArchive(archive) {
    const data = await apiSend(`/api/rh/timetable/archives/${qs}`, { json: { archive } })
    setDays(data.overview || [])
    setDirty(false)
    setReloadKey((key) => key + 1)
    return data
  }

  function restoredText(data) {
    return fr ? `Retour en arrière : version précédente rétablie (${data.restored.map((key) => dayName(key)).join(', ')}).` : 'Previous version restored.'
  }

  async function saveCell(value) {
    setSavingCell(true)
    setError('')
    const day = activeDay
    const { slot, classCode, text: previous } = editing
    try {
      await patchCell(day, slot.time, classCode, value)
      const where = `${dayName(day)} ${slot.time} · ${classCode}`
      setEditing(null)
      setStatus(fr ? `Case enregistrée (${where}).` : `Cell saved (${where}).`)
      notifySuccess(fr ? `Case enregistrée : ${where}.` : `Cell saved: ${where}.`, {
        undoLabel: fr ? 'Annuler' : 'Undo',
        undo: () => runUndo(async () => { await patchCell(day, slot.time, classCode, previous || ''); setStatus('') }, fr ? `Retour en arrière : case ${where} rétablie.` : 'Cell restored.'),
      })
    } catch (err) {
      setError(err.message)
      notifyError(err.message)
    } finally {
      setSavingCell(false)
    }
  }

  function setBreakRow(slot, label) {
    const cells = Object.fromEntries(grid.columns.map((col) => [col, label]))
    setGrid({ ...grid, slots: grid.slots.map((item) => (item.time === slot.time ? { ...item, kind: label ? 'break' : 'course', label, cells } : item)) })
    setDirty(true)
    setEditing(null)
    setStatus(fr ? 'Modification locale — cliquez sur « Enregistrer » pour écrire dans le fichier Excel.' : 'Local change — click Save.')
  }

  function setLessonCells(targetedCells, value) {
    const cellsBySlot = new Map()
    targetedCells.forEach(({ time, classCode }) => {
      if (!cellsBySlot.has(time)) cellsBySlot.set(time, new Set())
      cellsBySlot.get(time).add(classCode)
    })
    const slots = grid.slots.map((slot) => {
      const classes = cellsBySlot.get(slot.time)
      if (!classes || slot.kind !== 'course') return slot
      const cells = { ...slot.cells }
      classes.forEach((classCode) => { cells[classCode] = value })
      return { ...slot, kind: 'course', label: '', cells }
    })
    setGrid({ ...grid, slots })
    setDirty(true)
    setEditing(null)
    setStatus(fr
      ? `${targetedCells.length} case(s) ciblée(s) mise(s) à jour — cliquez sur « Enregistrer » pour écrire dans le fichier Excel.`
      : `${targetedCells.length} targeted cell(s) updated — click Save.`)
  }

  function handleSave(value, { asBreak, applyToTargets }) {
    if (applyToTargets && editing.targetedCells?.length) return setLessonCells(editing.targetedCells, value)
    // Pause sur toute la ligne : modification locale, ecrite par « Enregistrer ».
    if (asBreak) return setBreakRow(editing.slot, value)
    // Case de cours (y compris sur une pause : le backend defusionne la ligne).
    return saveCell(value)
  }

  async function saveAll() {
    setSavingAll(true)
    setError('')
    try {
      const saved = await apiSend(`/api/rh/timetable/${activeDay}/upload/${qs}`, { json: { columns: grid.columns, slots: grid.slots } })
      setDirty(false)
      setStatus(fr ? `Fichier ${activeDay}.xlsx enregistré.` : `File ${activeDay}.xlsx saved.`)
      notifySuccess(fr ? `Emploi du temps du ${dayName(activeDay).toLowerCase()} enregistré.` : `${dayName(activeDay)} timetable saved.`, saved.archive ? {
        undoLabel: fr ? 'Annuler' : 'Undo',
        undo: () => runUndo(async () => { const data = await restoreArchive(saved.archive); setStatus(restoredText(data)); return data }, fr ? `Retour en arrière : ${dayName(activeDay).toLowerCase()} rétabli.` : 'Day restored.'),
      } : undefined)
      refreshDays()
      setReloadKey((key) => key + 1)
    } catch (err) {
      setError(err.message)
      notifyError(err.message)
    } finally {
      setSavingAll(false)
    }
  }

  function openReplace() {
    if (dirty && !window.confirm(fr ? 'Des modifications ne sont pas enregistrées. Le remplacement les annule. Continuer ?' : 'Unsaved changes will be lost. Continue?')) return
    setShowReplace(true)
  }

  function handleReplaced(result) {
    setShowReplace(false)
    setDirty(false)
    setDays(result.overview || [])
    const replacedDays = result.scope === 'day' ? result.days.map((item) => item.day) : DAY_ORDER
    if (result.scope === 'day' && replacedDays[0]) setActiveDay(replacedDays[0])
    setReloadKey((key) => key + 1)
    const text = fr
      ? `Emploi du temps ${school} remplacé (${result.scope === 'day' ? dayName(replacedDays[0]) : 'les 6 jours'}) : ${result.classes.length} classe(s), ${result.teachers.length} enseignant(s).${result.archived ? ' Ancienne version archivée.' : ''}`
      : `${school} timetable replaced.`
    setStatus(text)
    notifySuccess(text, result.archive ? {
      undoLabel: fr ? 'Annuler' : 'Undo',
      undo: () => runUndo(async () => { const data = await restoreArchive(result.archive); setStatus(restoredText(data)) }, fr ? `Retour en arrière : emploi du temps ${school} précédent rétabli.` : 'Previous timetable restored.'),
    } : undefined)
  }

  function removeSlot(time) {
    setGrid({ ...grid, slots: grid.slots.filter((slot) => slot.time !== time) })
    setDirty(true)
    setStatus(fr ? `Créneau ${time} retiré localement — cliquez sur « Enregistrer ».` : `Slot ${time} removed locally — click Save.`)
  }

  // Recherches en cours (matière / enseignant, charge d'un enseignant) : cases en rouge.
  const targets = useMemo(
    () => [search, teacherFocus].map((value) => normalize(value.trim())).filter(Boolean),
    [search, teacherFocus],
  )

  const searchResults = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle || !grid) return []
    const hits = []
    grid.slots.forEach((slot) => {
      if (slot.kind !== 'course') return
      grid.columns.forEach((col) => {
        const text = slot.cells[col] || ''
        if (text.toLowerCase().includes(needle)) hits.push({ slot, col, text })
      })
    })
    return hits.slice(0, 60)
  }, [search, grid])

  const teacherHits = useMemo(() => {
    const needle = teacherFocus.trim().toLowerCase()
    if (!needle || !grid) return []
    const byClass = {}
    grid.slots.forEach((slot) => {
      if (slot.kind !== 'course') return
      grid.columns.forEach((col) => {
        const text = slot.cells[col] || ''
        if (text.toLowerCase().includes(needle)) (byClass[col] ||= []).push({ time: slot.time, text })
      })
    })
    return Object.entries(byClass)
  }, [teacherFocus, grid])

  const dayEntries = days.length ? days : DAY_ORDER.map((day) => ({ day, label: DAY_LABELS[day][0] }))
  const activeMeta = days.find((entry) => entry.day === activeDay)
  const dayName = (day, short) => DAY_LABELS[day]?.[(fr ? 0 : 2) + (short ? 1 : 0)] || day
  const openEditor = (slot, cellClass, text) => {
    const targeted = isTarget(text, targets)
    const targetedCells = targeted && grid
      ? grid.slots.flatMap((item) => item.kind === 'course'
        ? grid.columns.filter((col) => isTarget(item.cells[col], targets)).map((col) => ({ time: item.time, classCode: col }))
        : [])
      : []
    setEditing({ slot, classCode: cellClass, text, dayLabel: dayName(activeDay), targetedCells })
  }
  const openBreakEditor = (slot) => setEditing({ slot, classCode: currentClass, text: '', dayLabel: dayName(activeDay) })

  return (
    <div className="view-stack tt-module">
      <section className="panel tt-header">
        <div className="tt-days" role="tablist" aria-label={fr ? 'Jour' : 'Day'}>
          {dayEntries.map((entry) => (
            <button
              key={entry.day}
              type="button"
              role="tab"
              aria-selected={activeDay === entry.day}
              className={`tt-day ${activeDay === entry.day ? 'tt-day-active' : ''}`}
              onClick={() => changeDay(entry.day)}
            >
              <span className="tt-day-long">{dayName(entry.day)}</span>
              <span className="tt-day-short">{dayName(entry.day, true)}</span>
              {typeof entry.courses === 'number' && <small>{entry.courses} {fr ? 'cours' : 'lessons'}</small>}
            </button>
          ))}
        </div>
        <div className="tt-view-toggle" role="group" aria-label={fr ? 'Affichage' : 'Display'}>
          <button type="button" aria-pressed={view === 'grid'} className={view === 'grid' ? 'tt-toggle-active' : ''} onClick={() => setView('grid')}><LayoutGrid size={15} /><span>{fr ? 'Grille' : 'Grid'}</span></button>
          <button type="button" aria-pressed={view === 'class'} className={view === 'class' ? 'tt-toggle-active' : ''} onClick={() => setView('class')}><ListOrdered size={15} /><span>{fr ? 'Par classe' : 'By class'}</span></button>
        </div>
      </section>

      <section className="panel tt-toolbar">
        <label className="filter-field tt-category-field">
          <span>{fr ? 'Type de personnel' : 'Personnel type'}</span>
          <select value={personnelType} onChange={(event) => changePersonnelType(event.target.value)}>
            {personnelTypesForSchool(school).map(({ value }) => <option key={value} value={value}>{personnelTypeLabel(value, fr)}</option>)}
          </select>
        </label>
        <div className="tt-searches">
          <label className="search-box tt-search">
            <Search size={15} />
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={fr ? 'Rechercher une matière ou un enseignant…' : 'Search subject or teacher…'} aria-label={fr ? 'Rechercher une matière ou un enseignant' : 'Search subject or teacher'} />
          </label>
          <label className="search-box tt-search">
            <CalendarDays size={15} />
            <input value={teacherFocus} onChange={(event) => setTeacherFocus(event.target.value)} placeholder={fr ? 'Charge d’un enseignant : nom…' : 'Teacher load: name…'} aria-label={fr ? 'Charge d’un enseignant' : 'Teacher load'} />
          </label>
        </div>
        <div className="tt-actions">
          <span className="tt-file" title={fr ? 'Fichier source' : 'Source file'}>{activeMeta?.file || `${activeDay}.xlsx`}</span>
          {canEdit && <button className="secondary-button" type="button" onClick={() => setShowSlotCreator(true)} disabled={!grid}><Plus size={15} /><span>{fr ? 'Créneau' : 'Slot'}</span></button>}
          {canEdit && <button className="secondary-button" type="button" onClick={openReplace}><Replace size={15} /><span>{fr ? 'Remplacer l’EDT' : 'Replace timetable'}</span></button>}
          {canEdit && <button className="secondary-button" type="button" onClick={() => setShowVersions(true)}><History size={15} /><span>{fr ? 'Versions précédentes' : 'Previous versions'}</span></button>}
          <button className="secondary-button" type="button" onClick={() => setShowPrint(true)} disabled={!grid}><Printer size={15} /><span>{fr ? 'Imprimer / Visualiser' : 'Print / Preview'}</span></button>
          <button className="secondary-button" type="button" onClick={() => exportDayCsv(grid, activeDay)} disabled={!grid}><Download size={15} /><span>CSV</span></button>
        </div>
      </section>

      {dirty && (
        <div className="tt-dirty-bar" role="status">
          <span>{fr ? 'Modifications non enregistrées dans le fichier Excel.' : 'Unsaved changes.'}</span>
          <button className="secondary-button" type="button" onClick={() => { setDirty(false); setStatus(''); setReloadKey((key) => key + 1) }}>{fr ? 'Annuler' : 'Discard'}</button>
          <button className="primary-button" type="button" onClick={saveAll} disabled={savingAll}><Save size={15} />{savingAll ? '…' : (fr ? 'Enregistrer' : 'Save')}</button>
        </div>
      )}
      {status && !dirty && <p className="timetable-status" role="status">{status}</p>}
      {noTimetable && (
        <section className="panel school-gate">
          <span className="metric-icon icon-green"><CalendarDays size={17} /></span>
          <div>
            <h2>{fr ? `Aucun emploi du temps pour ${school}` : `No timetable for ${school}`}</h2>
            <p>{fr ? 'Chaque école a son propre emploi du temps. Déposez les fichiers lundi.xlsx … samedi.xlsx de cette école dans le dossier :' : 'Each school has its own timetable. Put lundi.xlsx … samedi.xlsx in:'} <code>{directory}</code></p>
            <p>{fr ? 'Sans emploi du temps, aucune absence ni aucun retard ne peut être détecté pour cette école.' : 'Without a timetable, no absence or lateness can be detected.'}</p>
            {canEdit && <button className="primary-button" type="button" onClick={openReplace}><Replace size={15} />{fr ? 'Importer un emploi du temps' : 'Import a timetable'}</button>}
          </div>
        </section>
      )}
      {!noTimetable && (error || loadError) && <p className="app-error" role="alert">{error || loadError}</p>}

      <TimetableResults fr={fr} search={search} results={searchResults} canEdit={canEdit} onEdit={(hit) => openEditor(hit.slot, hit.col, hit.text)} />
      <TeacherLoad fr={fr} name={teacherFocus} groups={teacherHits} />

      {loading && <section className="panel tt-loading" aria-busy="true"><span className="tt-skeleton" /><span className="tt-skeleton" /><span className="tt-skeleton" /></section>}
      {grid && (
        <section className="panel tt-panel">
          {view === 'grid'
            ? <DayGrid fr={fr} grid={grid} canEdit={canEdit} onEditCell={openEditor} onEditBreak={openBreakEditor} onRemoveSlot={removeSlot} targets={targets} />
            : <ClassView fr={fr} grid={grid} classCode={currentClass} onClassCode={setClassCode} canEdit={canEdit} onEditCell={openEditor} onEditBreak={openBreakEditor} targets={targets} />}
        </section>
      )}

      {editing && (
        <CellEditor
          key={`${editing.slot.time}-${editing.classCode}`}
          target={editing}
          saving={savingCell}
          onClose={() => setEditing(null)}
          onClearBreak={() => setBreakRow(editing.slot, '')}
          onSave={handleSave}
        />
      )}
      {showPrint && (
        <TimetablePrintDialog fr={fr} school={school} activeDay={activeDay} days={days} currentGrid={grid} principalName={principalName || dayData.principalName || ''} dirty={dirty} onClose={() => setShowPrint(false)} />
      )}
      {showVersions && (
        <TimetableVersionsDialog
          fr={fr}
          school={school || 'NCIL'}
          personnelType={personnelType}
          onClose={() => setShowVersions(false)}
          onRestore={async (archive) => {
            const data = await restoreArchive(archive.name)
            setShowVersions(false)
            const text = fr ? `Version du ${new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(archive.createdAt))} restaurée (${data.restored.map((key) => dayName(key)).join(', ')}).` : 'Version restored.'
            setStatus(text)
            notifySuccess(text, data.backup ? { undoLabel: fr ? 'Annuler' : 'Undo', undo: () => runUndo(async () => { const back = await restoreArchive(data.backup); setStatus(restoredText(back)) }, fr ? 'Retour en arrière : restauration annulée.' : 'Restore undone.') } : undefined)
          }}
        />
      )}
      {showReplace && (
        <TimetableReplaceDialog fr={fr} school={school || 'NCIL'} personnelType={personnelType} initialDay={activeDay} onClose={() => setShowReplace(false)} onReplaced={handleReplaced} />
      )}
      {showSlotCreator && grid && (
        <SlotCreator
          columns={grid.columns}
          onClose={() => setShowSlotCreator(false)}
          onCreate={(slot) => { setGrid({ ...grid, slots: [...grid.slots, slot] }); setDirty(true) }}
        />
      )}
    </div>
  )
}
