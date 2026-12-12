import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ArrowUpRight, Eye, Search, UsersRound, X } from 'lucide-react'
import { TeacherDialog } from './TeacherDialog'
import { Modal } from './components/Modal'
import { EmploymentBadge, EmploymentPanel } from './EmploymentPanel'
import { dailyPresenceText, employmentRank, matchesEmployment, overtimeLabel } from './utils/employment'
import { EmploymentFilter } from './components/EmploymentFilter'
import { PersonnelTypePicker } from './components/PersonnelTypePicker'
import { hasEmploymentStatus, personnelTypeLabel, readStoredPersonnelType } from './utils/personnelTypes'
import { OFFICIAL_DEPARTMENTS, readStoredSchool, storeSchool } from './utils/school'
import { initials } from './utils/teacherViz'
import { apiGet, apiSend } from './api/client'
import { monthOptions } from './utils/months'
import { MonthOptions } from './components/MonthSelect'

const FILTERS = [
  ['ALL', 'Tous', 'All'],
  ['ABSENT', 'Avec absences', 'With absences'],
  ['LATE', 'Avec retards', 'With late arrivals'],
  ['UNMATCHED', 'Sans pointage', 'No punch data'],
  ['NO_TIMETABLE', 'Hors emploi du temps', 'Not in timetable'],
]
// Filtres qui n'ont de sens qu'avec un emploi du temps (pas pour l'Administration).
const TIMETABLE_FILTERS = new Set(['UNMATCHED', 'NO_TIMETABLE'])
const SORTS = [
  ['name', 'Nom', 'Name'],
  ['attendance', 'Présence (croissante)', 'Attendance (low first)'],
  ['punctuality', 'Ponctualité (meilleurs)', 'Punctuality (best)'],
  ['absences', 'Absences (plus nombreuses)', 'Absences (most)'],
  ['status', 'Statut (permanents d’abord)', 'Status (permanent first)'],
]

function sortValue(teacher, sort) {
  const stats = teacher.stats
  if (sort === 'attendance') return stats?.attendanceRate ?? 101
  if (sort === 'punctuality') return -(stats?.punctualityRate ?? -1)
  if (sort === 'absences') return -(stats?.absences ?? -1)
  if (sort === 'status') return employmentRank(teacher)
  return 0
}

/* Jauge de presence : piste claire de la meme teinte, remplissage bleu. */
function RateMeter({ value, fr }) {
  if (value == null) return <span className="tc-meter-empty">{fr ? 'Aucun jour de cours évalué' : 'No evaluated course day'}</span>
  return (
    <span className="tc-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-label={fr ? 'Taux de présence' : 'Attendance rate'}>
      <span className="tc-meter-track"><span className="tc-meter-fill" style={{ width: `${value}%` }} /></span>
      <strong>{String(value).replace('.', ',')} %</strong>
    </span>
  )
}

function cardLoad(teacher, fr, mode, dailyStart, personnelType) {
  if (mode === 'daily') return dailyPresenceText(teacher, personnelType, dailyStart, fr)
  if (teacher.inTimetable) return `${teacher.weeklyLessons} ${fr ? 'cours / sem.' : 'lessons / wk'} · ${String(teacher.weeklyHours).replace('.', ',')} h · ${teacher.classes.length} ${fr ? 'classe(s)' : 'class(es)'}`
  return fr ? 'Pas dans l’emploi du temps : aucun cours attendu' : 'Not in timetable: no lesson expected'
}

function TeacherCard({ teacher, fr, onOpen, mode, dailyStart, withStatus, personnelType }) {
  const stats = teacher.stats
  const identity = teacher.staffCode
    ? `${teacher.staffCode}${!teacher.inTimetable && teacher.suggestions?.length ? ` · ${fr ? 'peut-être dans l’EDT' : 'maybe in timetable'} : ${teacher.suggestions.join(' / ')}` : ''}`
    : (teacher.suggestions?.length ? `${fr ? 'Peut-être' : 'Maybe'} : ${teacher.suggestions.join(' / ')}` : (fr ? 'Non retrouvé dans le fichier' : 'Not in punch file'))
  return (
    <li>
      <button type="button" className={`tc-card ${teacher.matched ? '' : 'tc-card-unmatched'}`} onClick={() => onOpen(teacher.id)} aria-label={fr ? `Ouvrir la fiche de ${teacher.name}` : `Open ${teacher.name}`}>
        <span className="tc-card-top">
          <span className="tc-avatar" aria-hidden="true">{initials(teacher.name)}</span>
          <span className="tc-identity">
            <strong>{teacher.name}</strong>
            <small>{identity}</small>
          </span>
          {teacher.rank && <span className="tc-rank" title={fr ? 'Rang de ponctualité' : 'Punctuality rank'}>#{teacher.rank}</span>}
          <ArrowUpRight size={16} className="tc-open" aria-hidden="true" />
        </span>
        <span className="tc-tags">
          {withStatus && teacher.matched && <EmploymentBadge value={teacher.employment} workDays={teacher.workDays} fr={fr} personnelType={personnelType} />}
          {mode === 'timetable' && teacher.matched && !teacher.inTimetable && <span className="tc-tag">{fr ? 'Hors EDT' : 'Not in timetable'}</span>}
          {teacher.subjects.slice(0, 3).map((subject) => <span key={subject} className="tc-tag">{subject}</span>)}
          {teacher.subjects.length > 3 && <span className="tc-tag">+{teacher.subjects.length - 3}</span>}
        </span>
        <span className="tc-load">{cardLoad(teacher, fr, mode, dailyStart, personnelType)}</span>
        {stats ? (
          <>
            <RateMeter value={stats.attendanceRate} fr={fr} />
            <span className="tc-figures">
              <span><b>{stats.absences}</b> {fr ? 'abs.' : 'abs.'}</span>
              <span><b>{stats.lateDays}</b> {fr ? 'retard(s)' : 'late'}</span>
              {stats.overtimeMinutes > 0 && <span>{fr ? 'H. sup.' : 'Overtime'} <b>{overtimeLabel(stats.overtimeMinutes)}</b></span>}
              <span>{fr ? 'Arrivée' : 'Arrival'} <b>{stats.averageArrival || '—'}</b></span>
            </span>
          </>
        ) : <span className="tc-meter-empty">{fr ? 'Emploi du temps uniquement' : 'Timetable only'}</span>}
      </button>
    </li>
  )
}

/* Module Collaborateurs : personnel de la catégorie choisie (collaborateurs,
   administration, chauffeurs, service d’entretien) de l'école, statistiques du relevé
   de pointage de cette catégorie, croisé avec l'EDT, fiche 360° au clic. */
export function TeachersView({ language, schools, school: appSchool, onSchool, canManage = false, initialMonth = '', initialPersonnelType = '' }) {
  const fr = language !== 'en'
  const schoolList = schools?.length ? schools : OFFICIAL_DEPARTMENTS
  // Ecole partagee par l'application ; repli local si utilise seul.
  const [localSchool, setLocalSchool] = useState(() => {
    const stored = readStoredSchool()
    return schoolList.some((item) => item.code === stored) ? stored : schoolList[0].code
  })
  const school = onSchool ? appSchool : localSchool
  const canPreviewBothSchools = ['NCIL', 'NCILII'].every((code) => schoolList.some((item) => item.code === code || (code === 'NCILII' && item.code === 'NCIL2')))
  const [personnelType, setPersonnelType] = useState(initialPersonnelType || readStoredPersonnelType)
  // Mois global (Vue d'ensemble) au départ ; un changement ici reste local au module.
  const [month, setMonth] = useState(initialMonth)
  const [result, setResult] = useState({ key: '', data: null, error: '' })
  const [query, setQuery] = useState('')
  const [classFilter, setClassFilter] = useState('')
  const [filter, setFilter] = useState('ALL')
  const [status, setStatus] = useState('ALL')
  const [sort, setSort] = useState('name')
  const [openId, setOpenId] = useState('')
  // Incremente apres un changement de statut : recharge les cartes.
  const [reload, setReload] = useState(0)
  const [alignmentOpen, setAlignmentOpen] = useState(false)
  const [alignmentLoading, setAlignmentLoading] = useState(false)
  const [alignmentError, setAlignmentError] = useState('')
  const [alignment, setAlignment] = useState(null)
  const [alignmentApplying, setAlignmentApplying] = useState(false)
  const requestKey = `${school}|${personnelType}|${month}|${reload}`

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams({ school, personnelType })
    if (month) params.set('month', month)
    apiGet(`/api/rh/teachers/?${params}`)
      .then((data) => { if (!cancelled) setResult({ key: requestKey, data, error: '' }) })
      .catch((err) => { if (!cancelled) setResult({ key: requestKey, data: null, error: err.message }) })
    return () => { cancelled = true }
  }, [school, personnelType, month, requestKey])

  const loading = result.key !== requestKey
  // Pendant un rechargement, on garde l'affichage precedent (attenue) ; jamais
  // celui d'une autre catégorie (sinon des enseignants s'afficheraient sous « Administration »).
  const data = result.key.startsWith(`${school}|${personnelType}|`) ? result.data : null
  const teachers = useMemo(() => data?.teachers ?? [], [data])
  const mode = data?.mode || (personnelType === 'administration' ? 'daily' : 'timetable')
  const withStatus = hasEmploymentStatus(personnelType, school)
  const typeLabel = personnelTypeLabel(personnelType, fr)
  const filters = FILTERS.filter(([value]) => mode === 'timetable' || !TIMETABLE_FILTERS.has(value))
  const activeFilter = filters.some(([value]) => value === filter) ? filter : 'ALL'

  // Classes enseignees dans l'ecole (filtre « Classe »).
  const classes = useMemo(() => [...new Set(teachers.flatMap((teacher) => teacher.classes))].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true })), [teachers])
  const activeClass = classes.includes(classFilter) ? classFilter : ''

  const visible = useMemo(() => {
    // Recherche par nom (ou code, ou nom tel qu'ecrit dans l'emploi du temps).
    const needle = query.trim().toLowerCase()
    return teachers
      .filter((teacher) => {
        if (activeFilter === 'ABSENT' && !(teacher.stats?.absences > 0)) return false
        if (activeFilter === 'LATE' && !(teacher.stats?.lateDays > 0)) return false
        if (activeFilter === 'UNMATCHED' && teacher.matched) return false
        if (activeFilter === 'NO_TIMETABLE' && !(teacher.matched && !teacher.inTimetable)) return false
        if (withStatus && status !== 'ALL' && !(teacher.matched && matchesEmployment(teacher, status))) return false
        if (activeClass && !teacher.classes.includes(activeClass)) return false
        if (!needle) return true
        return [teacher.name, teacher.staffCode, ...teacher.timetableNames].join(' ').toLowerCase().includes(needle)
      })
      .sort((a, b) => sortValue(a, sort) - sortValue(b, sort) || Number(b.matched) - Number(a.matched) || a.name.localeCompare(b.name))
  }, [teachers, query, activeFilter, status, sort, activeClass, withStatus])

  function chooseType(value) {
    if (value === personnelType) return
    setPersonnelType(value)
    setMonth(initialMonth)
    setFilter('ALL')
    setStatus('ALL')
    setClassFilter('')
    setOpenId('')
  }

  function chooseSchool(code) {
    setMonth(initialMonth)
    if (onSchool) onSchool(code)
    else {
      setLocalSchool(code)
      storeSchool(code)
    }
  }

  async function previewAlignment() {
    setAlignmentOpen(true)
    setAlignmentLoading(true)
    setAlignmentError('')
    setAlignment(null)
    try {
      const params = new URLSearchParams()
      const selectedMonth = month || data?.import?.month
      if (selectedMonth) params.set('month', selectedMonth)
      setAlignment(await apiGet(`/api/rh/staff/alignment-preview/?${params}`, { fr, fallback: 'Erreur' }))
    } catch (error) {
      setAlignmentError(error.message)
    } finally {
      setAlignmentLoading(false)
    }
  }

  async function applyAlignment() {
    const selectedMonth = month || data?.import?.month
    if (!selectedMonth) return
    const confirmed = window.confirm(
      fr
        ? `Traiter les écarts EDT/pointeuse pour le mois ${selectedMonth} ? Les fiches concernées seront désactivées, pas supprimées physiquement.`
        : `Process timetable/punch differences for ${selectedMonth}? Listed staff will be deactivated, not physically deleted.`,
    )
    if (!confirmed) return
    setAlignmentApplying(true)
    setAlignmentError('')
    try {
      const report = await apiSend('/api/rh/staff/alignment/', {
        method: 'POST',
        json: { month: selectedMonth },
        fallback: fr ? 'Traitement impossible.' : 'Unable to process alignment.',
      })
      setAlignment(report)
      setReload((value) => value + 1)
    } catch (error) {
      setAlignmentError(error.message)
    } finally {
      setAlignmentApplying(false)
    }
  }

  const counts = {
    ALL: teachers.length,
    ABSENT: teachers.filter((teacher) => teacher.stats?.absences > 0).length,
    LATE: teachers.filter((teacher) => teacher.stats?.lateDays > 0).length,
    UNMATCHED: teachers.filter((teacher) => !teacher.matched).length,
    NO_TIMETABLE: teachers.filter((teacher) => teacher.matched && !teacher.inTimetable).length,
  }
  return (
    <div className="view-stack tc-module">
      <section className="panel tc-header">
        <div className="tc-schools" role="radiogroup" aria-label={fr ? 'École' : 'School'}>
          {schoolList.map((item) => (
            <button key={item.code} type="button" role="radio" aria-checked={item.code === school} className={`tt-chip ${item.code === school ? 'tt-chip-active' : ''}`} onClick={() => chooseSchool(item.code)} title={item.name}>{item.code}</button>
          ))}
        </div>
        <div className="tc-report">
          {data?.import
            ? <span>{fr ? 'Relevé' : 'Report'} <b>{data.import.month}</b> · v{data.import.version} · {fr ? 'évalué jusqu’au' : 'until'} <b>{data.import.evaluatedUntil ? data.import.evaluatedUntil.split('-').reverse().join('/') : '—'}</b></span>
            : !loading && <span className="tc-warning"><AlertTriangle size={14} />{fr ? `Aucun relevé ${typeLabel} importé pour cette école` : `No ${typeLabel} report imported for this school`}</span>}
          {monthOptions(month, data?.months).length > 0 && (
            <label className="tc-month"><span>{fr ? 'Mois' : 'Month'}</span>
              <select value={month || data.import?.month || ''} onChange={(event) => setMonth(event.target.value)}>
                <MonthOptions months={monthOptions(month, data?.months)} fr={fr} />
              </select>
            </label>
          )}
        </div>
      </section>

      <section className="panel tc-categories">
        <PersonnelTypePicker fr={fr} school={school} value={personnelType} counts={data?.categoryCounts || result.data?.categoryCounts} onChange={chooseType} />
      </section>

      <section className="panel tc-toolbar">
        <label className="search-box tc-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Nom ou code…' : 'Name or code…'} aria-label={fr ? 'Rechercher par nom ou code' : 'Search by name or code'} /></label>
        {classes.length > 0 && (
          <label className="tc-sort tc-class-filter"><span>{fr ? 'Classe' : 'Class'}</span>
            <select value={activeClass} onChange={(event) => setClassFilter(event.target.value)} aria-label={fr ? 'Filtrer par classe' : 'Filter by class'}>
              <option value="">{fr ? 'Toutes les classes' : 'All classes'}</option>
              {classes.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
        )}
        <div className="tc-filters" role="group" aria-label={fr ? 'Filtrer' : 'Filter'}>
          {filters.map(([value, labelFr, labelEn]) => (
            <button key={value} type="button" aria-pressed={activeFilter === value} className={`tt-chip ${activeFilter === value ? 'tt-chip-active' : ''}`} onClick={() => setFilter(value)}>{fr ? labelFr : labelEn} · {counts[value]}</button>
          ))}
        </div>
        {withStatus && <EmploymentFilter value={status} onChange={setStatus} items={teachers.filter((teacher) => teacher.matched)} fr={fr} personnelType={personnelType} />}
        <label className="tc-sort"><span>{fr ? 'Trier' : 'Sort'}</span>
          <select value={sort} onChange={(event) => setSort(event.target.value)} aria-label={fr ? 'Trier le personnel' : 'Sort staff'}>
            {SORTS.filter(([value]) => withStatus || value !== 'status').map(([value, labelFr, labelEn]) => <option key={value} value={value}>{fr ? labelFr : labelEn}</option>)}
          </select>
        </label>
      </section>

      <EmploymentPanel key={personnelType} fr={fr} school={school} personnelType={personnelType} canManage={canManage} onChanged={() => setReload((value) => value + 1)} />
      {canManage && canPreviewBothSchools && personnelType === 'collaborator' && ['NCIL', 'NCILII'].includes(school) && (
        <section className="panel flex flex-wrap items-center gap-3">
          <div className="mr-auto">
            <h2 className="m-0 text-sm font-semibold text-ink">{fr ? 'Alignement des collaborateurs · NCIL et NCIL2' : 'Staff alignment · NCIL and NCIL2'}</h2>
            <p className="m-0 mt-1 text-xs text-muted">{fr ? 'Compare les collaborateurs actifs à la pointeuse du mois et à l’emploi du temps actif. Aperçu uniquement : aucune donnée ne sera modifiée.' : 'Compares active staff against the selected month’s punch report and current timetable. Preview only; no data will be changed.'}</p>
          </div>
          <button type="button" className="secondary-button" disabled={loading} onClick={previewAlignment}>
            <Eye size={15} />{fr ? 'Prévisualiser les écarts' : 'Preview differences'}
          </button>
        </section>
      )}

      {result.error && result.key === requestKey && <p className="app-error" role="alert">{result.error}</p>}
      {data && mode === 'timetable' && data.timetableAvailable === false && <p className="timetable-hint">{fr ? 'Emploi du temps illisible : vérifiez les fichiers du module Emploi du temps.' : 'Timetable unavailable.'}</p>}
      {loading && !data && <section className="panel tt-loading" aria-busy="true"><span className="tt-skeleton" /><span className="tt-skeleton" /><span className="tt-skeleton" /></section>}

      {data && (
        <ul className={`tc-grid ${loading ? 'tc-refreshing' : ''}`} aria-label={typeLabel}>
          {visible.map((teacher) => <TeacherCard key={teacher.id} teacher={teacher} fr={fr} onOpen={setOpenId} mode={mode} dailyStart={data.dailyStart} withStatus={withStatus} personnelType={personnelType} />)}
          {!visible.length && <li className="tc-empty"><UsersRound size={18} />{activeClass ? (fr ? `Aucune personne ne correspond en ${activeClass}.` : `No one matches in ${activeClass}.`) : (fr ? 'Aucune personne ne correspond.' : 'No one matches.')}</li>}
        </ul>
      )}

      {openId && <TeacherDialog fr={fr} school={school} personnelType={personnelType} month={month || data?.import?.month || ''} teacherId={openId} onClose={() => setOpenId('')} canManage={canManage} onChanged={() => setReload((value) => value + 1)} />}
      {alignmentOpen && (
        <Modal onClose={() => setAlignmentOpen(false)} labelledBy="staff-alignment-title" className="dialog-panel rp-preview-dialog">
          <div className="dialog-heading">
            <div>
              <h2 id="staff-alignment-title">{fr ? 'Aperçu d’alignement · NCIL et NCIL2' : 'Alignment preview · NCIL and NCIL2'}</h2>
              <p>{fr ? 'Les écarts sont vérifiés par code dans la pointeuse et par nom normalisé dans l’emploi du temps. Le traitement désactive les fiches concernées et conserve leur historique.' : 'Differences are checked by punch code and normalized timetable name. Processing deactivates affected records while preserving history.'}</p>
            </div>
            <button type="button" className="icon-button" aria-label={fr ? 'Fermer l’aperçu d’alignement' : 'Close alignment preview'} onClick={() => setAlignmentOpen(false)}><X size={18} /></button>
          </div>
          {alignmentLoading && <p role="status">{fr ? 'Lecture des relevés et emplois du temps…' : 'Reading punch reports and timetables…'}</p>}
          {alignmentError && <p className="app-error" role="alert">{alignmentError}</p>}
          {alignment && (
            <div className="space-y-4">
              <p className="tc-warning">{alignment.written
                ? (fr ? 'Rapport du traitement : les fiches listées ont été désactivées, pas supprimées physiquement.' : 'Processing report: listed records were deactivated, not physically deleted.')
                : (fr ? 'Mode aperçu : aucun collaborateur n’a été désactivé ni supprimé. Les cas affichés doivent être vérifiés avant toute action.' : 'Preview only: no staff were deactivated or deleted. Review listed cases before any action.')}</p>
              {alignment.schools.map((item) => (
                <section key={item.school} className="rounded-lg border border-line p-3">
                  <h3 className="m-0 text-sm font-semibold text-ink">{item.school === 'NCILII' ? 'NCIL2' : item.school} · {item.month || (fr ? 'sans mois actif' : 'no active month')}</h3>
                  {item.processed ? (
                    <>
                      <p className="my-2 text-xs text-muted">{fr
                        ? `${item.deactivatedCount} fiche(s) désactivée(s)`
                        : `${item.deactivatedCount} record(s) deactivated`}</p>
                      <p className="m-0 text-sm"><strong>{fr ? 'Dans l’EDT mais absent de la pointeuse' : 'In timetable but absent from punch'} :</strong> {item.timetableOnly?.length || 0}</p>
                      {item.timetableOnly?.map((person) => <div key={person.staffCode} className="text-sm">{person.name} · {person.staffCode}</div>)}
                      <p className="mt-2 mb-0 text-sm"><strong>{fr ? 'Dans la pointeuse mais absent de l’EDT' : 'In punch but absent from timetable'} :</strong> {item.punchOnly?.length || 0}</p>
                      {item.punchOnly?.map((person) => <div key={person.staffCode} className="text-sm">{person.name} · {person.staffCode}</div>)}
                    </>
                  ) : item.verifiable ? (
                    <>
                      <p className="my-2 text-xs text-muted">{fr
                        ? `${item.activeCollaborators} collaborateur(s) actif(s) · ${item.timetableTeachers} nom(s) dans l’EDT · ${item.candidateCount} écart(s) à vérifier`
                        : `${item.activeCollaborators} active staff · ${item.timetableTeachers} timetable names · ${item.candidateCount} difference(s) to review`}</p>
                      {item.candidates.length > 0
                        ? <ul className="m-0 list-disc pl-5 text-sm">{item.candidates.map((person) => <li key={person.staffCode}><strong>{person.name}</strong> · {person.staffCode}</li>)}</ul>
                        : <p className="m-0 text-sm text-muted">{fr ? 'Aucun écart à vérifier.' : 'No differences to review.'}</p>}
                    </>
                  ) : <p className="mb-0 text-sm text-amber-800">{item.reason}</p>}
                </section>
              ))}
            </div>
          )}
          <div className="rp-preview-actions">
            <button type="button" className="secondary-button" onClick={() => setAlignmentOpen(false)}>{fr ? 'Fermer' : 'Close'}</button>
            {alignment?.written !== true && alignment?.schools?.some((item) => item.verifiable && item.candidateCount > 0) && (
              <button type="button" className="primary-button" disabled={alignmentApplying} onClick={applyAlignment}>
                {alignmentApplying ? (fr ? 'Traitement…' : 'Processing…') : (fr ? 'Traiter les écarts' : 'Process differences')}
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
