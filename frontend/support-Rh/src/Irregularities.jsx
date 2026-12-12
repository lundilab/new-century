import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, BookX, Bus, Check, Clock3, DoorOpen, Fingerprint, Search, ShieldCheck, Sparkles, Undo2, UserX, UsersRound, X } from 'lucide-react'
import { EmploymentBadge } from './EmploymentPanel'
import { EmploymentFilter } from './components/EmploymentFilter'
import { matchesEmployment } from './utils/employment'
import { Modal } from './components/Modal'
import { ShowMore } from './components/ShowMore'
import { WeekTabs } from './components/WeekTabs'
import { useShowMore } from './hooks/useShowMore'
import { defaultWeek, useWeeks } from './hooks/useWeeks'
import { formatIsoDate } from './utils/punchFile'
import { aggregateIrregularities } from './utils/irregularities'
import { END_OF_DAY, observationLabel, punchFollowUp, timeLabel } from './utils/reportObservations'
import { notifyError, notifySuccess, runUndo } from './utils/notify'
import { apiGet, apiSend } from './api/client'
import { hasEmploymentStatus, personnelTypeLabel, personnelTypesForSchool, readStoredPersonnelType, staffNoun, storePersonnelType } from './utils/personnelTypes'
import { monthOptions } from './utils/months'
import { MonthOptions } from './components/MonthSelect'

/* Types d'irregularite : icone + libelle (jamais la couleur seule). */
// Observations liées aux cours : sans emploi du temps, elles n'existent pas.
const LESSON_TYPES = new Set(['MISSED_LESSON', 'EARLY_LEAVE'])
const TYPES = {
  ABSENT: { fr: 'Absence', en: 'Absence', icon: UserX, tone: 'critical' },
  // Vacataire / permanent hors de ses jours : un cas par cours manque.
  MISSED_LESSON: { fr: 'Cours manqué', en: 'Missed lesson', icon: BookX, tone: 'critical' },
  LATE: { fr: 'Retard', en: 'Late arrival', icon: Clock3, tone: 'warning' },
  EARLY_LEAVE: { fr: 'Départ anticipé', en: 'Early leave', icon: DoorOpen, tone: 'neutral' },
  MISSING_PUNCH: { fr: 'Oubli de pointage', en: 'Missing punch', icon: Fingerprint, tone: 'neutral' },
  SINGLE_PUNCH: { fr: 'Pointé 1 seule fois', en: 'Punched once', icon: Fingerprint, tone: 'neutral' },
}
const TYPE_ORDER = ['ABSENT', 'MISSED_LESSON', 'LATE', 'EARLY_LEAVE', 'MISSING_PUNCH']
const PERSONNEL_TYPE_ICONS = {
  collaborator: Check,
  aide: UsersRound,
  administration: ShieldCheck,
  driver: Bus,
  cleaning: Sparkles,
}
// Decision -> statut de correction enregistre (AttendanceCorrection).
const DECISIONS = [
  ['justify', 'Justifiée', 'Justified'],
  ['present', 'Erreur : présent à l’heure', 'Error: on time'],
  ['unjustified', 'Non justifiée (confirmée)', 'Unjustified (confirmed)'],
]

function decisionStatus(decision, type) {
  if (decision === 'present') return 'PRESENT'
  // Cours manque : la journee reste une presence (ses autres cours ont eu lieu).
  if (type === 'MISSED_LESSON') return decision === 'unjustified' ? 'MISSED' : 'JUSTIFIED'
  if (decision === 'unjustified') return type === 'ABSENT' ? 'ABSENT' : 'LATE'
  return type === 'ABSENT' ? 'JUSTIFIED' : 'EXCUSED'
}

function stateOf(item) {
  if (item.status === 'PENDING') return 'pending'
  if (item.status === 'JUSTIFIED' || item.status === 'EXCUSED') return 'justified'
  if (item.status === 'PRESENT') return 'cancelled'
  return 'unjustified'
}

const STATE_LABEL = {
  pending: ['À traiter', 'To review'],
  justified: ['Justifiée', 'Justified'],
  cancelled: ['Annulée (présent)', 'Cancelled (present)'],
  unjustified: ['Non justifiée', 'Unjustified'],
}

const shortDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`

/* Auteur d'une décision : « DRH · Awa Diop », détail (date, heure) au survol. */
function DecisionAuthor({ author, fr }) {
  if (!author?.name) return null
  const when = author.at ? new Date(author.at).toLocaleString(fr ? 'fr-FR' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }) : ''
  const label = fr
    ? `Décision de ${author.name}${author.role ? ` (${author.role})` : ''}${when ? ` le ${when}` : ''}`
    : `Decision by ${author.name}${author.role ? ` (${author.role})` : ''}${when ? ` on ${when}` : ''}`
  return (
    <span className="ml-1.5 inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-700 ring-1 ring-slate-200" title={label} aria-label={label}>
      {author.role && <b className="font-semibold text-primary">{author.role}</b>}
      {author.role && <span aria-hidden="true">·</span>}
      <span>{author.name}</span>
    </span>
  )
}

/* Formulaire de traitement d'une irregularite (justifier / confirmer). */
function ResolveForm({ item, fr, saving, onSave, onCancel }) {
  const [decision, setDecision] = useState('justify')
  const [reason, setReason] = useState(item.reason || '')
  return (
    <form className="ir-resolve" onSubmit={(event) => { event.preventDefault(); onSave(decisionStatus(decision, item.type), reason) }}>
      <label><span>{fr ? 'Décision' : 'Decision'}</span>
        <select value={decision} onChange={(event) => setDecision(event.target.value)}>
          {DECISIONS.map(([value, labelFr, labelEn]) => <option key={value} value={value}>{fr ? labelFr : labelEn}</option>)}
        </select>
      </label>
      <label className="ir-reason"><span>{fr ? 'Motif / pièce justificative' : 'Reason'}</span>
        <input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} placeholder={fr ? 'Ex : certificat médical, mission, panne de la pointeuse…' : 'e.g. medical certificate'} />
      </label>
      <div className="ir-resolve-actions">
        <button type="button" className="secondary-button" onClick={onCancel}>{fr ? 'Annuler' : 'Cancel'}</button>
        <button type="submit" className="primary-button" disabled={saving}><Check size={15} />{saving ? '…' : (fr ? 'Enregistrer' : 'Save')}</button>
      </div>
      <p className="ir-note">{fr ? 'La décision s’applique à toute la journée de la personne ; le fichier importé n’est pas modifié. Votre nom et votre rôle sont enregistrés avec la décision et figurent dans les rapports (« Régularisé par »).' : 'Applies to the whole day; the imported file is unchanged. Your name and role are recorded with the decision and shown in reports.'}</p>
    </form>
  )
}

/* Module Irregularites : cas detectes semaine par semaine a partir des
   pointages et de l'emploi du temps de l'ecole, a traiter par la DRH. */
export function IrregularitiesWeeksView({ language, school, canResolve, initialPersonnelType, initialMonth, initialStateFilter, onPersonnelTypeChange }) {
  const fr = language !== 'en'
  const [month, setMonth] = useState(initialMonth || '')
  const [selected, setSelected] = useState(null)
  const [typeFilter, setTypeFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [stateFilter, setStateFilter] = useState(initialStateFilter || 'pending')
  const [status, setStatus] = useState('ALL')
  const [personnelType, setPersonnelType] = useState(initialPersonnelType || readStoredPersonnelType)
  const [categoryState, setCategoryState] = useState({ school: '', categories: {}, error: '' })
  const [categoryReloadKey, setCategoryReloadKey] = useState(0)
  const [query, setQuery] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [editing, setEditing] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState({ text: '', error: false })
  const { data, loading, error } = useWeeks('irregularities', school, month, reloadKey, personnelType)
  const countMonth = month || data?.import?.month || ''
  const categoryCounts = categoryState.school === school && categoryState.month === countMonth ? categoryState.categories : {}
  const withEmploymentStatus = hasEmploymentStatus(personnelType, school)

  useEffect(() => {
    if (!school) return undefined
    let cancelled = false
    const params = new URLSearchParams({ department: school, pendingCounts: '1' })
    if (countMonth) params.set('month', countMonth)
    apiGet(`/api/rh/irregularities/?${params}`)
      .then(({ pendingCounts }) => {
        if (cancelled) return
        setCategoryState({ school, month: countMonth, categories: pendingCounts || {}, error: '' })
      })
      .catch((err) => {
        if (!cancelled) setCategoryState({ school, month: countMonth, categories: {}, error: err.message })
      })
    return () => { cancelled = true }
  }, [school, countMonth, categoryReloadKey])
  const weeks = useMemo(() => data?.weeks ?? [], [data])
  const weekIndex = weeks.some((week) => week.index === selected) ? selected : defaultWeek(weeks)
  const week = weeks.find((item) => item.index === weekIndex)
  // Decisions deja enregistrees mais pas encore relues du serveur : appliquees tout de suite.
  const [overrides, setOverrides] = useState({ source: null, map: {} })
  const localDecisions = overrides.source === data ? overrides.map : null
  const items = useMemo(() => (week?.irregularities ?? []).map((item) => {
    const decision = localDecisions?.[`${item.staffCode}|${item.date}`]
    return decision ? { ...item, ...decision } : item
  }), [week, localDecisions])

  const counts = useMemo(() => {
    const result = { pending: new Set(), reviewed: new Set(), all: new Set() }
    const typeStaff = new Map()
    items.forEach((item) => {
      const staffCode = item.staffCode || item.staffName
      if (staffCode) {
        result.all.add(staffCode)
        if (stateOf(item) === 'pending') {
          result.pending.add(staffCode)
          if (!typeStaff.has(item.type)) typeStaff.set(item.type, new Set())
          typeStaff.get(item.type).add(staffCode)
        } else {
          result.reviewed.add(staffCode)
        }
      }
    })
    return {
      pending: result.pending.size,
      reviewed: result.reviewed.size,
      all: result.all.size,
      types: Object.fromEntries([...typeStaff].map(([type, staff]) => [type, staff.size])),
    }
  }, [items])
  const monthItems = useMemo(
    () => weeks.flatMap((item) => item.index === weekIndex ? items : item.irregularities ?? []),
    [weeks, weekIndex, items],
  )
  const statistics = useMemo(() => {
    const summarize = (entries) => ({
      cases: entries.length,
      staff: new Set(entries.map((item) => item.staffCode || item.staffName).filter(Boolean)).size,
      pendingStaff: new Set(entries.filter((item) => stateOf(item) === 'pending').map((item) => item.staffCode || item.staffName).filter(Boolean)).size,
    })
    return { month: summarize(monthItems), week: summarize(items) }
  }, [items, monthItems])

  // Une ligne par personne et par observation, dates regroupées (comme le module Rapports).
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return aggregateIrregularities(items
      .filter((item) => categoryFilter === 'all'
        || (categoryFilter === 'absence' && ['ABSENT', 'MISSED_LESSON'].includes(item.type))
        || (categoryFilter === 'late' && item.type === 'LATE'))
      .filter((item) => !typeFilter || item.type === typeFilter)
      .filter((item) => stateFilter === 'all' || stateOf(item) === stateFilter || (stateFilter === 'done' && stateOf(item) !== 'pending'))
      .filter((item) => matchesEmployment(item, status))
      .filter((item) => !needle || `${item.staffName} ${item.staffCode}`.toLowerCase().includes(needle)))
  }, [items, categoryFilter, typeFilter, stateFilter, status, query])
  // Cas ouvert dans la fenêtre « Traiter l'irrégularité ».
  const editingTarget = editing ? groups
    .map((group) => ({ group, entry: group.entries.find((item) => editing === `${group.key}|${item.date}`) }))
    .find((target) => target.entry) ?? null : null
  const pager = useShowMore(groups, 25, `${school}|${month}|${weekIndex}|${categoryFilter}|${typeFilter}|${stateFilter}|${status}|${query}`)

  // Donnees les plus recentes, pour un retour en arriere demande apres un rechargement.
  const dataRef = useRef(data)
  useEffect(() => { dataRef.current = data }, [data])

  function applyLocal(item, decision) {
    const source = dataRef.current
    setOverrides((current) => ({ source, map: { ...(current.source === source ? current.map : {}), [`${item.staffCode}|${item.date}`]: decision } }))
  }

  function send(method, json) {
    return apiSend('/api/rh/irregularities/', { method, json })
  }

  // Retour en arriere : la decision precedente est retablie (ou retiree si le cas etait a traiter).
  async function revert(item, previous, correctionId) {
    if (previous.status === 'PENDING') await send('DELETE', { id: correctionId })
    const restored = previous.status === 'PENDING' ? null : await send('POST', { importId: data.import.id, staffCode: item.staffCode, date: item.date, status: previous.status, reason: previous.reason || '' })
    applyLocal(item, { status: previous.status, reason: previous.reason || '', correctionId: previous.status === 'PENDING' ? null : correctionId, decidedBy: restored?.decidedBy ?? null })
    setMessage({ text: '', error: false })
    setReloadKey((key) => key + 1)
    setCategoryReloadKey((key) => key + 1)
  }

  function undoDecision(item) {
    const label = fr ? `Décision annulée pour ${item.staffName} (${formatIsoDate(item.date)}) : le cas est de nouveau à traiter.` : 'Decision undone.'
    runUndo(() => revert(item, { status: 'PENDING', reason: '' }, item.correctionId), label)
  }

  async function save(item, status, reason) {
    setSaving(true)
    setMessage({ text: '', error: false })
    const previous = { status: item.status, reason: item.reason }
    try {
      const body = await send('POST', { importId: data.import.id, staffCode: item.staffCode, date: item.date, status, reason })
      setEditing('')
      applyLocal(item, { status, reason, correctionId: body.id, decidedBy: body.decidedBy ?? null })
      const text = fr ? `Décision enregistrée pour ${item.staffName} (${formatIsoDate(item.date)}) : ${STATE_LABEL[stateOf({ status })][0].toLowerCase()}.` : 'Decision saved.'
      setMessage({ text, error: false })
      notifySuccess(text, {
        undoLabel: fr ? 'Annuler' : 'Undo',
        undo: () => runUndo(() => revert(item, previous, body.id), fr ? `Retour en arrière : décision précédente rétablie pour ${item.staffName}.` : 'Previous decision restored.'),
      })
      setReloadKey((key) => key + 1)
      setCategoryReloadKey((key) => key + 1)
    } catch (err) {
      setMessage({ text: err.message, error: true })
      notifyError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const kpiTile = (type) => {
    const meta = TYPES[type]
    const Icon = meta.icon
    const active = typeFilter === type
    return (
      <button key={type} type="button" aria-pressed={active} className={`ir-kpi ir-kpi-${meta.tone} ${active ? 'ir-kpi-active' : ''}`} onClick={() => { setTypeFilter(active ? '' : type); setCategoryFilter('all') }}>
        <span><Icon size={14} aria-hidden="true" />{fr ? meta.fr : meta.en}</span>
        <strong>{counts.types[type] || 0}</strong>
        <small>{fr ? `${staffNoun(personnelType, fr)} concerné(s) · semaine ${week?.index ?? ''}` : `${staffNoun(personnelType, fr)} affected · week ${week?.index ?? ''}`}</small>
      </button>
    )
  }

  return (
    <div className={`view-stack ir-module ${loading && data ? 'tc-refreshing' : ''}`}>
      <section className="panel overview-panel overview-type-panel">
        <div className="panel-heading">
          <div>
            <h2>{fr ? 'Choisir le type de personnel' : 'Choose the personnel type'}</h2>
            <p>{fr ? 'Les irrégularités affichées et traitées concernent uniquement la catégorie sélectionnée.' : 'Only irregularities for the selected category are shown and managed.'}</p>
          </div>
        </div>
        <div className="overview-type-grid" role="radiogroup" aria-label={fr ? 'Type de personnel' : 'Personnel type'}>
          {personnelTypesForSchool(school).map(({ value }) => {
            const Icon = PERSONNEL_TYPE_ICONS[value]
            const teachers = categoryCounts[value] || 0
            const active = personnelType === value
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={active}
                className={`overview-type-card overview-type-${value} ${active ? 'overview-type-active' : ''}`}
                onClick={() => {
                  setPersonnelType(value)
                  onPersonnelTypeChange?.(value)
                  storePersonnelType(value)
                  setMonth(initialMonth || '')
                  setSelected(null)
                  setEditing('')
                  setStatus('ALL')
                  setTypeFilter('')
                  setCategoryFilter('all')
                  setStateFilter('pending')
                  setQuery('')
                  setOverrides({ source: null, map: {} })
                  setMessage({ text: '', error: false })
                }}
              >
                <span className="overview-type-icon"><Icon size={18} /></span>
                <strong>{personnelTypeLabel(value, fr)}</strong>
                <span className="overview-type-count" aria-label={fr ? `${teachers} ${staffNoun(value, fr)} irrégulier(s) à traiter` : `${teachers} ${staffNoun(value, fr)} to review`}>{teachers}</span>
                <small>{fr ? `${staffNoun(value, fr)} irrégulier(s) à traiter · ce mois` : `${staffNoun(value, fr)} to review · this month`}</small>
              </button>
            )
          })}
        </div>
      </section>
      <section className="panel tc-header">
        <div className="tc-report">
          {data?.import
            ? <span>{school} · {fr ? 'relevé' : 'report'} <b>{data.import.month}</b> · {fr ? 'évalué jusqu’au' : 'until'} <b>{formatIsoDate(data.import.evaluatedUntil) || '—'}</b> · {fr ? `retard au-delà de ${data.graceMinutes} min après le début du cours` : `late beyond ${data.graceMinutes} min after lesson start`}</span>
            : !loading && <span className="tc-warning"><AlertTriangle size={14} />{fr ? `Aucun relevé importé pour ${school}.` : `No report for ${school}.`}</span>}
        </div>
        {monthOptions(month, data?.months).length > 0 && (
          <label className="tc-month"><span>{fr ? 'Mois' : 'Month'}</span>
            <select value={month || data.import?.month || ''} onChange={(event) => { setMonth(event.target.value); setSelected(null); setEditing(''); setTypeFilter(''); setCategoryFilter('all') }}>
              <MonthOptions months={monthOptions(month, data?.months)} fr={fr} />
            </select>
          </label>
        )}
      </section>

      {error && <p className="app-error" role="alert">{error}</p>}
      {categoryState.error && categoryState.school === school && <p className="app-error" role="alert">{categoryState.error}</p>}
      {message.text && <p className={message.error ? 'app-error' : 'import-success'} role={message.error ? 'alert' : 'status'}>{!message.error && <Check size={15} />}<span>{message.text}</span></p>}
      {loading && !data && <section className="panel tt-loading" aria-busy="true"><span className="tt-skeleton" /><span className="tt-skeleton" /></section>}
      {data && data.mode === 'daily' && <p className="timetable-hint">{fr
        ? `Pas d’emploi du temps : la pointeuse fait foi (retard après ${data.dailyStart || '08:00'} + ${data.graceMinutes ?? 10} min). ${personnelType === 'cleaning'
          ? 'Permanents attendus leurs jours cochés ; vacants jamais absents, pointages contrôlés les jours où ils viennent.'
          : withEmploymentStatus ? 'Permanents attendus leurs jours cochés ; vacataires du lundi au vendredi.' : 'Attendus du lundi au vendredi.'}`
        : 'No timetable: the punch clock is the reference.'}</p>}
      {data && data.mode !== 'daily' && data.timetableAvailable === false && <p className="timetable-hint">{fr ? `Emploi du temps de ${school} introuvable : les absences et retards aux cours ne peuvent pas être calculés.` : 'Timetable not found for this school.'}</p>}

      {weeks.length > 0 && <WeekTabs weeks={weeks} active={weekIndex} onChange={(index) => { setSelected(index); setEditing('') }} fr={fr} />}

      {week && (
        <>
          <section className="panel ir-statistics" aria-label={fr ? 'Statistiques des irrégularités' : 'Irregularity statistics'}>
            {[
              // Période explicite : tout le mois (toutes les semaines) puis la semaine choisie.
              [fr ? `Mois · ${month || data?.import?.month || '—'} · toutes les semaines du mois` : `Month · ${month || data?.import?.month || '—'} · all weeks`, statistics.month],
              [fr ? `Semaine ${week.index} · du ${formatIsoDate(week.start).slice(0, 5)} au ${formatIsoDate(week.end).slice(0, 5)}` : `Week ${week.index} · ${formatIsoDate(week.start).slice(0, 5)} → ${formatIsoDate(week.end).slice(0, 5)}`, statistics.week],
            ].map(([label, stats]) => (
              <div className="ir-stat-period" key={label}>
                <h2>{label}</h2>
                <div className="ir-stat-values">
                  {/* Nombre de personnes irrégulières (pas de cas) : règle du 17/11/2026. */}
                  <span><strong>{stats.staff}</strong>{fr ? ` ${staffNoun(personnelType, fr)} irrégulier(s)` : ` irregular ${staffNoun(personnelType, fr)}`}</span>
                  <span><strong>{stats.pendingStaff}</strong>{fr ? ' à traiter' : ' to review'}</span>
                </div>
              </div>
            ))}
          </section>
          <div className="ir-kpis">
            {TYPE_ORDER.filter((type) => data?.mode !== 'daily' || !LESSON_TYPES.has(type)).map(kpiTile)}
            <div className="ir-kpi ir-kpi-done"><span><ShieldCheck size={14} aria-hidden="true" />{fr ? 'Traitées' : 'Reviewed'}</span><strong>{counts.reviewed}</strong><small>{fr ? `${staffNoun(personnelType, fr)} concerné(s) · semaine ${week.index}` : `${staffNoun(personnelType, fr)} affected · week ${week.index}`}</small></div>
          </div>

          <section className="panel tc-toolbar">
            <div className="tc-filters" role="group" aria-label={fr ? `État · semaine ${week.index}` : `State · week ${week.index}`}>
              <span className="ir-scope-label">{fr ? `Semaine ${week.index} :` : `Week ${week.index}:`}</span>
              {[['pending', fr ? 'À traiter' : 'To review', counts.pending], ['done', fr ? 'Traitées' : 'Reviewed', counts.reviewed], ['all', fr ? 'Toutes' : 'All', counts.all]].map(([value, label, count]) => (
                <button key={value} type="button" aria-pressed={stateFilter === value} className={`tt-chip ${stateFilter === value ? 'tt-chip-active' : ''}`} onClick={() => setStateFilter(value)}>{label} · {count}</button>
              ))}
            </div>
            <label className="tc-month">
              <span>{fr ? 'Type de cas' : 'Case type'}</span>
              <select aria-label={fr ? 'Filtrer les cas par type' : 'Filter cases by type'} value={categoryFilter} onChange={(event) => { setCategoryFilter(event.target.value); setTypeFilter('') }}>
                <option value="all">{fr ? 'Toutes les irrégularités' : 'All irregularities'}</option>
                <option value="absence">{fr ? 'Absences' : 'Absences'}</option>
                <option value="late">{fr ? 'Retards' : 'Late arrivals'}</option>
              </select>
            </label>
            {typeFilter && <button type="button" className="link-button" onClick={() => setTypeFilter('')}>{fr ? `Type : ${TYPES[typeFilter].fr} ✕` : `Type: ${TYPES[typeFilter].en} ✕`}</button>}
            {withEmploymentStatus && <EmploymentFilter value={status} onChange={setStatus} items={[...new Map(items.map((item) => [item.staffCode, item])).values()]} fr={fr} personnelType={personnelType} />}
            <label className="search-box tc-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Nom ou code…' : 'Name or code…'} aria-label={fr ? 'Rechercher une personne' : 'Search person'} /></label>
          </section>

          {week.state === 'upcoming' && <p className="timetable-hint">{fr ? 'Semaine à venir : rien n’est encore évalué.' : 'Upcoming week.'}</p>}

          {groups.length > 0 ? <div className="table-scroll ir-table-scroll" tabIndex={0} role="region" aria-label={fr ? 'Tableau des irrégularités' : 'Irregularities table'}>
            <table className="zebra-table ir-agg-table">
              <thead><tr>
                <th scope="col">{fr ? 'Nom et prénom' : 'Name'}</th>
                {withEmploymentStatus && <th scope="col">{fr ? 'Statut' : 'Status'}</th>}
                <th scope="col">{fr ? 'Observation' : 'Observation'}</th>
                <th scope="col">{fr ? 'Dates' : 'Dates'}</th>
                <th scope="col" title={fr ? 'Heure qui explique l’observation : attendu (absence), cours (cours manqué), arrivé (retard), parti (départ anticipé), pointé (pointage unique ou sans fin).' : 'Time explaining the observation.'}>{fr ? 'Heure' : 'Time'}</th>
                <th scope="col">{fr ? 'Pointages' : 'Punches'}</th>
                <th scope="col" title={fr ? `Fin de journée à partir de ${END_OF_DAY} pour les permanents ; les vacataires sont évalués selon leurs cours, sans pointage de fin attendu.` : `End of day from ${END_OF_DAY} for permanent staff; substitutes are assessed by their lessons and do not need an end-of-day punch.`}>{fr ? 'Suivi' : 'Follow-up'}</th>
                <th scope="col">{fr ? 'Traitement' : 'Review status'}</th>
                <th scope="col">{fr ? 'Action' : 'Action'}</th>
              </tr></thead>
              <tbody>
                {pager.visible.map((group, index) => {
                  const pending = group.entries.some((entry) => stateOf(entry.item) === 'pending')
                  return (
                      <tr key={group.key} className={`ir-table-row ${index % 2 ? 'zebra-even' : ''} ${pending ? 'ir-state-pending' : ''}`}>
                        <td><strong>{group.name}</strong><small className="rp-code">{group.staffCode}</small></td>
                        {withEmploymentStatus && <td><EmploymentBadge value={group.employment} workDays={group.workDays} fr={fr} personnelType={personnelType} /></td>}
                        <td><span className={`rp-type rp-type-${group.type.toLowerCase()}`}>{observationLabel(group.type, fr)}</span><small className="rp-count">× {group.entries.length}</small></td>
                        <td><ul className="rp-lines">{group.entries.map((entry) => <li key={entry.date} title={entry.detail}>{shortDate(entry.date)}</li>)}</ul></td>
                        <td><ul className="rp-lines">{group.entries.map((entry) => <li key={entry.date}>{timeLabel(group.type, entry.time, fr)}</li>)}</ul></td>
                        <td><ul className="rp-lines">{group.entries.map((entry) => <li key={entry.date}>{entry.scans.length ? entry.scans.join(' – ') : '—'}</li>)}</ul></td>
                        <td><ul className="rp-lines">{group.entries.map((entry) => <li key={entry.date}>{punchFollowUp(entry.scans, fr, group.employment)}</li>)}</ul></td>
                        <td><ul className="rp-lines">{group.entries.map((entry) => {
                          const state = stateOf(entry.item)
                          const reason = entry.item.reason ? `${fr ? 'Motif' : 'Reason'} : ${entry.item.reason}` : ''
                          return <li key={entry.date}><span className={`ir-state ir-state-badge-${state}`}>{STATE_LABEL[state][fr ? 0 : 1]}</span>{reason && <small className="ir-entry-reason" title={reason}>{reason}</small>}{state !== 'pending' && <DecisionAuthor author={entry.item.decidedBy} fr={fr} />}</li>
                        })}</ul></td>
                        <td className="ir-table-actions"><ul className="rp-lines">{group.entries.map((entry) => {
                          const key = `${group.key}|${entry.date}`
                          const state = stateOf(entry.item)
                          const label = state === 'pending' ? (fr ? 'Traiter' : 'Review') : (fr ? 'Modifier' : 'Edit')
                          return (
                            <li key={entry.date} className="ir-entry-actions">
                              {canResolve ? <>
                                <button type="button" className="secondary-button ir-action ir-mini-action" aria-pressed={editing === key} title={`${group.name} · ${shortDate(entry.date)}`} onClick={() => setEditing(editing === key ? '' : key)}>{label}</button>
                                {state !== 'pending' && entry.item.correctionId && <button type="button" className="text-action ir-undo" onClick={() => undoDecision(entry.item)} title={fr ? 'Retirer la décision : le cas redevient à traiter' : 'Remove decision'} aria-label={fr ? `Annuler la décision du ${shortDate(entry.date)}` : 'Undo decision'}><Undo2 size={13} /></button>}
                              </> : '—'}
                            </li>
                          )
                        })}</ul></td>
                      </tr>
                  )
                })}
              </tbody>
            </table>
          </div> : <div className="panel tc-empty"><ShieldCheck size={18} />{stateFilter === 'pending' ? (fr ? 'Aucune irrégularité à traiter cette semaine.' : 'Nothing to review this week.') : (fr ? 'Aucun cas pour ce filtre.' : 'No case for this filter.')}</div>}
          <ShowMore pager={pager} fr={fr} step={25} />
          {/* Fenêtre toujours entière à l'écran (le tableau large défile
              horizontalement : un formulaire sous la ligne y était coupé). */}
          {editingTarget && canResolve && (
            <Modal onClose={() => { if (!saving) setEditing('') }} closable={!saving} labelledBy="ir-resolve-title" className="dialog-panel ir-resolve-dialog">
              <div className="dialog-heading">
                <div>
                  <h2 id="ir-resolve-title">{fr ? 'Traiter l’irrégularité' : 'Review irregularity'}</h2>
                  <p>{editingTarget.group.name} · {editingTarget.group.staffCode} · {observationLabel(editingTarget.group.type, fr)} · {formatIsoDate(editingTarget.entry.date)}</p>
                </div>
                <button type="button" className="icon-button" aria-label={fr ? 'Fermer' : 'Close'} disabled={saving} onClick={() => setEditing('')}><X size={18} /></button>
              </div>
              <dl className="ir-resolve-facts">
                <div><dt>{fr ? 'Constat' : 'Finding'}</dt><dd>{editingTarget.entry.detail || '—'}</dd></div>
                <div><dt>{fr ? 'Pointages' : 'Punches'}</dt><dd>{editingTarget.entry.scans.length ? editingTarget.entry.scans.join(' – ') : (fr ? 'Aucun' : 'None')}</dd></div>
                {stateOf(editingTarget.entry.item) !== 'pending' && <div><dt>{fr ? 'Décision actuelle' : 'Current decision'}</dt><dd>{STATE_LABEL[stateOf(editingTarget.entry.item)][fr ? 0 : 1]}<DecisionAuthor author={editingTarget.entry.item.decidedBy} fr={fr} /></dd></div>}
              </dl>
              <ResolveForm key={editing} item={editingTarget.entry.item} fr={fr} saving={saving} onSave={(status, reason) => save(editingTarget.entry.item, status, reason)} onCancel={() => setEditing('')} />
            </Modal>
          )}
        </>
      )}
    </div>
  )
}
