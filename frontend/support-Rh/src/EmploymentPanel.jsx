import { useEffect, useMemo, useState } from 'react'
import { BadgeCheck, ChevronDown, FileSpreadsheet, Pencil, Search } from 'lucide-react'
import { EmploymentDialog } from './EmploymentDialog'
import { readPunchFile, formatIsoDate } from './utils/punchFile'
import { WORK_DAYS, employmentHint, employmentLabel, employmentPluralLabel, workDaysLabel } from './utils/employment'
import { notifyError, notifySuccess } from './utils/notify'
import { apiGet, apiSend } from './api/client'
import { ShowMore } from './components/ShowMore'
import { useShowMore } from './hooks/useShowMore'
import { hasEmploymentStatus, personnelTypeLabel, readStoredPersonnelType, storePersonnelType } from './utils/personnelTypes'
import { PersonnelTypePicker } from './components/PersonnelTypePicker'
import { LoadingProgress } from './components/LoadingProgress'

const postJson = (url, json) => apiSend(url, { json })

/* Statut devant le nom : « Permanent · Lun, Mer, Jeu », « Vacataire » ou
   « Vacant » (service d'entretien). */
export function EmploymentBadge({ value, fr, workDays = [], personnelType = '' }) {
  const status = value || 'vacataire'
  const days = status === 'permanent' ? workDaysLabel(workDays, fr) : ''
  const missing = status === 'permanent' && !days
  return (
    <span className={`emp-badge emp-badge-${status} ${missing ? 'emp-badge-missing' : ''}`} title={employmentHint(status, fr, workDays, personnelType)}>
      {employmentLabel(status, fr, personnelType)}{days && <small> · {days}</small>}{missing && <small> · {fr ? 'jours à définir' : 'days to set'}</small>}
    </span>
  )
}

/* Semaine en un coup d'oeil : jours de présence (permanent) et cours EDT. */
export function WeekStrip({ fr, workDays = [], lessonsByDay = {} }) {
  return (
    <span className="emp-week" aria-label={fr ? 'Semaine' : 'Week'}>
      {WORK_DAYS.map(([key, short, shortEn]) => {
        const on = workDays.includes(key)
        const lessons = lessonsByDay[key] || 0
        const presence = on
          ? (fr ? 'jour de présence' : 'work day')
          : (fr ? 'présence non exigée' : 'presence not required')
        const label = `${short} : ${presence}${lessons ? `, ${lessons} cours` : ''}`
        const title = fr ? label : `${shortEn}: ${presence}${lessons ? `, ${lessons} ${lessons > 1 ? 'lessons' : 'lesson'}` : ''}`
        return (
          <span key={key} className={`emp-week-day ${on ? 'emp-week-on' : ''} ${lessons ? 'emp-week-lesson' : ''}`} title={title}>
            {(fr ? short : shortEn).slice(0, 2)}
          </span>
        )
      })}
    </span>
  )
}

function ImportResult({ fr, result, personnelType }) {
  const missing = [...result.unmatched, ...result.ambiguous]
  return (
    <div className="timetable-hint emp-import-result" role="status">
      <p>
        {fr
          ? `${result.entries} ligne(s) lue(s) : ${result.applied.length} statut(s) appliqué(s), ${result.unchanged.length} inchangé(s)${result.keptManual.length ? `, ${result.keptManual.length} conservé(s) (changement saisi par la DRH)` : ''}${missing.length ? `, ${missing.length} non retrouvé(s)` : ''}.`
          : `${result.entries} row(s): ${result.applied.length} applied, ${result.unchanged.length} unchanged, ${missing.length} not found.`}
      </p>
      {missing.length > 0 && (
        <details>
          <summary>{fr ? 'Noms introuvables dans la catégorie sélectionnée (importez d’abord son relevé de pointage)' : 'Names not found in the selected category'}</summary>
          <ul>
            {missing.map((item) => (
              <li key={`${item.line}-${item.name}`}>{item.name} — {employmentLabel(item.employment, fr, personnelType)}{item.candidates?.length ? ` (${fr ? 'ambigu' : 'ambiguous'} : ${item.candidates.map((candidate) => candidate.name).join(', ')})` : ''}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/* Statut permanent / vacataire des collaborateurs de l'ecole.
   personnelType fourni : la catégorie est choisie par le module parent (le
   panneau suit, sans son propre sélecteur, et démarre replié). */
export function EmploymentPanel({ fr, school, canManage, onChanged, personnelType: controlledType }) {
  const controlled = controlledType !== undefined
  const [open, setOpen] = useState(!controlled)
  const [state, setState] = useState({ key: '', data: null, error: '' })
  const [reload, setReload] = useState(0)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('ALL')
  const [ownType, setOwnType] = useState(readStoredPersonnelType)
  const personnelType = controlled ? controlledType : ownType
  const [editing, setEditing] = useState(null)
  const [importing, setImporting] = useState(false)
  const [importResult, setImportResult] = useState(null)
  const requestKey = `${school}|${personnelType}|${reload}`
  const withEmploymentStatus = hasEmploymentStatus(personnelType, school)

  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    const params = new URLSearchParams({ school, personnelType })
    apiGet(`/api/rh/staff/employment/?${params}`)
      .then((data) => { if (!cancelled) setState({ key: requestKey, data, error: '' }) })
      .catch((err) => { if (!cancelled) setState({ key: requestKey, data: null, error: err.message }) })
    return () => { cancelled = true }
  }, [open, school, personnelType, requestKey])

  const currentData = state.key === requestKey ? state.data : null
  const staff = useMemo(() => currentData?.staff ?? [], [currentData])
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return staff.filter((person) => {
      if (withEmploymentStatus && (kind === 'DAYS_MISSING' ? !(person.employment === 'permanent' && !person.workDays?.length) : kind !== 'ALL' && person.employment !== kind)) return false
      return !needle || `${person.name} ${person.code}`.toLowerCase().includes(needle)
    })
  }, [staff, query, kind, withEmploymentStatus])
  const pager = useShowMore(visible, 15, `${school}|${personnelType}|${kind}|${query}`)
  const counts = currentData?.counts || { permanent: 0, vacataire: 0, daysMissing: 0 }
  const categoryCounts = state.key.startsWith(`${school}|`) ? state.data?.categoryCounts || {} : {}
  const editingPerson = staff.find((person) => person.id === editing)
  const loading = open && state.key !== requestKey

  function refresh() {
    setReload((value) => value + 1)
    onChanged?.()
  }

  async function importFile(file) {
    setImporting(true)
    setImportResult(null)
    try {
      const rows = await readPunchFile(file)
      const result = await postJson('/api/rh/staff/employment/import/', { school, personnelType, filename: file.name, rows })
      setImportResult(result)
      notifySuccess(fr ? `Fichier des grades importé pour ${personnelTypeLabel(personnelType, fr)} · ${school} : ${result.applied.length} statut(s) appliqué(s).` : `Grade file imported for ${personnelTypeLabel(personnelType, fr)} · ${school}.`)
      refresh()
    } catch (err) {
      notifyError(err.message)
    } finally {
      setImporting(false)
    }
  }

  return (
    <section className="panel emp-panel">
      <button type="button" className="emp-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="metric-icon icon-green"><BadgeCheck size={17} /></span>
        <span className="emp-toggle-text">
          <strong>{controlled
          ? (personnelType === 'collaborator'
            ? (fr ? 'Changer le statut du collaborateur · Vacataire ↔ Permanent' : 'Change staff status · Part-time ↔ Permanent')
            : (fr ? `Gestion du personnel · ${personnelTypeLabel(personnelType, fr)}` : `Staff management · ${personnelTypeLabel(personnelType, fr)}`))
          : (fr ? 'Choisir le type de personnel' : 'Choose the personnel type')}</strong>
          <small>{controlled
            ? (withEmploymentStatus
              ? (fr ? 'Liste, statut permanent / vacataire et fichier des grades.' : 'List, permanent / part-time status and grade file.')
              : (fr ? 'Liste du personnel de cette catégorie (pas de statut permanent / vacataire).' : 'Staff list for this category (no permanent / part-time status).'))
            : (fr ? 'Gérez les quatre catégories de personnel. Les statuts permanent / vacataire concernent uniquement les collaborateurs ; l’administration est attendue chaque jour ouvré.' : 'Manage all four personnel categories. Permanent / part-time status applies only to staff; administration is expected every working day.')}</small>
        </span>
        <ChevronDown size={16} className={`emp-chevron ${open ? 'emp-chevron-open' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="emp-body">
          {!controlled && (
            <PersonnelTypePicker fr={fr} school={school} value={personnelType} counts={categoryCounts} onChange={(value) => { setOwnType(value); storePersonnelType(value); setKind('ALL'); setQuery('') }} />
          )}
          <div className="emp-toolbar">
            {withEmploymentStatus && (
              <div className="tc-filters" role="group" aria-label={fr ? 'Filtrer par statut' : 'Filter by status'}>
                {[['ALL', fr ? 'Tous' : 'All', staff.length], ['vacataire', employmentPluralLabel('vacataire', fr, personnelType), counts.vacataire], ['permanent', 'Permanents', counts.permanent], ...(counts.daysMissing ? [['DAYS_MISSING', fr ? 'Jours à définir' : 'Days to set', counts.daysMissing]] : [])].map(([value, label, count]) => (
                  <button key={value} type="button" aria-pressed={kind === value} className={`tt-chip ${kind === value ? 'tt-chip-active' : ''}`} onClick={() => setKind(value)}>{label} · {count}</button>
                ))}
              </div>
            )}
            <label className="search-box"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Nom ou code…' : 'Name or code…'} aria-label={fr ? 'Rechercher un collaborateur' : 'Search staff'} /></label>
            {canManage && withEmploymentStatus && (
              <label className={`secondary-button emp-import ${importing ? 'emp-import-busy' : ''}`}>
                <FileSpreadsheet size={15} />{importing ? (fr ? 'Import…' : 'Importing…') : (fr ? 'Importer le fichier des grades' : 'Import grade file')}
                <input type="file" accept=".xlsx,.xls,.xlsm,.csv,.ods" hidden disabled={importing} onChange={(event) => { const file = event.target.files?.[0]; if (file) importFile(file); event.target.value = '' }} />
              </label>
            )}
          </div>
          {canManage && withEmploymentStatus && <p className="emp-help">{fr ? 'Fichier des grades : Nom | Fonction | Matière | Perm ou Vac (ex. perm_vaccat.xlsx). Les noms sont rapprochés du personnel de la catégorie sélectionnée.' : 'Grade file: Name | Role | Subject | Perm or Vac. Names are matched within the selected category.'}</p>}
          {importResult && <ImportResult fr={fr} result={importResult} personnelType={personnelType} />}
          {state.error && state.key === requestKey && <p className="app-error" role="alert">{state.error}</p>}
          {loading && <LoadingProgress fr={fr} label={fr ? 'Chargement du personnel…' : 'Loading staff…'} estimatedSeconds={3} />}
          <div className="table-scroll" tabIndex={0} role="region" aria-label={fr ? `Personnel : ${personnelTypeLabel(personnelType, fr)}` : `Staff: ${personnelTypeLabel(personnelType, fr)}`}><table>
            <thead><tr>
              <th>{personnelTypeLabel(personnelType, fr)}</th>
              {withEmploymentStatus && <>
                <th>{fr ? 'Statut' : 'Status'}</th>
                <th>{fr ? 'Semaine' : 'Week'} <small className="emp-legend"><span className="emp-week-day emp-week-on">Lu</span> {fr ? 'présence' : 'work day'} <span className="emp-week-day emp-week-lesson">Ma</span> {fr ? 'cours' : 'lessons'}</small></th>
                <th>{fr ? 'Historique' : 'History'}</th>
              </>}
              {canManage && withEmploymentStatus && <th />}
            </tr></thead>
            <tbody>
              {pager.visible.map((person) => (
                <tr key={person.id}>
                  <td><strong>{person.name}</strong> <span className="muted-inline">{person.code}</span>{person.subject && <span className="muted-inline"> · {person.subject}</span>}</td>
                  {withEmploymentStatus && <>
                    <td><EmploymentBadge value={person.employment} workDays={person.workDays} fr={fr} personnelType={personnelType} /></td>
                    <td><WeekStrip fr={fr} workDays={person.employment === 'permanent' ? person.workDays : []} lessonsByDay={person.lessonsByDay} /></td>
                    <td className="emp-history">
                      {person.history.length
                        ? person.history.map((item) => (
                          <span key={item.id} title={[item.comment, item.changedBy && `${fr ? 'par' : 'by'} ${item.changedBy}`].filter(Boolean).join(' · ')}>
                            {employmentLabel(item.employment, fr, personnelType)}{item.workDays?.length ? ` (${workDaysLabel(item.workDays, fr)})` : ''} {item.source === 'import' ? (fr ? '(fichier des grades)' : '(grade file)') : `${fr ? 'dès le' : 'from'} ${formatIsoDate(item.effectiveFrom)}`}
                          </span>
                        ))
                        : '—'}
                    </td>
                    {canManage && <td><button className="secondary-button emp-edit" type="button" onClick={() => setEditing(person.id)} aria-label={fr ? `Modifier le statut de ${person.name}` : `Edit ${person.name}`}><Pencil size={13} />{fr ? 'Modifier' : 'Edit'}</button></td>}
                  </>}
                </tr>
              ))}
              {currentData && visible.length === 0 && <tr><td colSpan={withEmploymentStatus ? (canManage ? 5 : 4) : 1} className="accounts-empty">{staff.length ? (fr ? 'Aucun membre du personnel ne correspond.' : 'No staff match.') : (fr ? 'Aucun personnel dans cette catégorie : importez d’abord le relevé correspondant dans Vue d’ensemble.' : 'No staff in this category. Import a matching report from Overview first.')}</td></tr>}
            </tbody>
          </table></div>
          <ShowMore pager={pager} fr={fr} />
        </div>
      )}
      {editingPerson && withEmploymentStatus && <EmploymentDialog fr={fr} personnelType={personnelType} person={editingPerson} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh() }} />}
    </section>
  )
}
