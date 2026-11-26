import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, BookOpenCheck, Check, Clock3, Download, LogOut, Printer, ScanLine, Search, ShieldCheck, Timer, UserRoundCheck, UserX } from 'lucide-react'
import { EmploymentBadge } from './EmploymentPanel'
import { employmentLabel, isVacantCategory, matchesEmployment } from './utils/employment'
import { ShowMore } from './components/ShowMore'
import { SchoolPicker } from './components/SchoolPicker'
import { TeacherDialog } from './TeacherDialog'
import { useShowMore } from './hooks/useShowMore'
import { notifyError, notifySuccess, runUndo } from './utils/notify'
import { apiGet, apiSend } from './api/client'
import { monthOptions } from './utils/months'
import { hasEmploymentStatus, personnelTypeLabel, readStoredPersonnelType, storePersonnelType } from './utils/personnelTypes'
import { printHtml } from './utils/timetablePrint'
import { buildPunctualityReportHtml } from './utils/punctualityReport'

const LEVELS = [
  { key: 'excellent', min: 95, label: ['Excellente', 'Excellent'], color: '#198754' },
  { key: 'steady', min: 80, label: ['Régulière', 'Steady'], color: '#3182ce' },
  { key: 'watch', min: 60, label: ['À surveiller', 'Needs attention'], color: '#d69e2e' },
  { key: 'priority', min: 0, label: ['Prioritaire', 'Priority'], color: '#c53030' },
]

const SCOPE_FILTERS = [
  ['all', 'Tout le personnel', 'All staff'],
  ['late', 'Retards répétés', 'Repeated lateness'],
  ['delay', 'Retard cumulé ≥ 30 min', 'Total lateness ≥ 30 min'],
  ['lowAttendance', 'Présence < 80 %', 'Attendance < 80%'],
  ['missed', 'Séances manquées', 'Missed lessons'],
  ['absence', 'Absences non justifiées', 'Unjustified absences'],
  ['justified', 'Absences justifiées', 'Justified absences'],
  ['earlyLeave', 'Départs anticipés', 'Early departures'],
  ['missingPunch', 'Pointages incomplets', 'Incomplete punches'],
  ['measured', 'Données évaluées', 'Measured data'],
  ['anyLate', 'Au moins un retard', 'At least one late arrival'],
  ['unmeasured', 'Données insuffisantes', 'Insufficient data'],
]

const heldSessions = (row) => (row.onTimeSessions || 0) + (row.lateSessions || 0)
const rateOf = (row, basis) => basis === 'sessions'
  ? row.sessionPunctualityRate
  : basis === 'attendance' ? row.attendanceRate : row.punctualityRate
const unjustifiedAbsences = (row) => Math.max(0, (row.absentDays || 0) - (row.justifiedDays || 0))
const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase()
const percent = (value) => value == null ? '—' : `${String(value).replace('.', ',')} %`

function levelFor(rate) {
  if (rate == null) return null
  return LEVELS.find((level) => rate >= level.min) || LEVELS.at(-1)
}

function csvCell(value) {
  const text = String(value ?? '')
  return /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function downloadSelection(rows, basis, fr) {
  const headers = fr
    ? ['Établissement', 'Catégorie', 'Code', 'Nom', 'Statut', basis === 'attendance' ? 'Présence attendue' : 'Ponctualité', 'Présence', 'Jours évalués', 'Séances à l’heure', 'Retards', 'Minutes de retard', 'Absences non justifiées', 'Absences justifiées', 'Séances manquées', 'Départs anticipés', 'Pointages incomplets']
    : ['School', 'Category', 'Code', 'Name', 'Status', basis === 'attendance' ? 'Scheduled attendance' : 'Punctuality', 'Attendance', 'Evaluated days', 'On-time lessons', 'Late days', 'Late minutes', 'Unjustified absences', 'Justified absences', 'Missed lessons', 'Early departures', 'Incomplete punches']
  const lines = rows.map((row) => [
    row.department || '', personnelTypeLabel(row.personnelType, fr), row.code, row.name,
    row.employment ? employmentLabel(row.employment, fr, row.personnelType) : '',
    rateOf(row, basis) == null ? '' : `${rateOf(row, basis)}%`,
    row.attendanceRate == null ? '' : `${row.attendanceRate}%`,
    `${row.eligibleDays || 0}/${row.courseDays || 0}`, `${row.onTimeSessions || 0}/${heldSessions(row)}`,
    row.lateDays || 0, row.lateMinutesTotal || 0, unjustifiedAbsences(row), row.justifiedDays || 0,
    row.missedSessions || 0, row.earlyLeaveDays || 0, row.missingPunchDays || 0,
  ])
  const content = `\uFEFF${[headers, ...lines].map((line) => line.map(csvCell).join(';')).join('\r\n')}`
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `ponctualite-${rows[0]?.department || 'ecole'}-${new Date().toISOString().slice(0, 10)}.csv`
  anchor.click()
  URL.revokeObjectURL(url)
}

function LevelMeter({ value }) {
  const level = levelFor(value)
  return (
    <span className="pq-level-meter">
      <span className="pq-level-track"><span style={{ width: `${Math.min(100, Math.max(0, value || 0))}%`, background: level?.color || '#a0aec0' }} /></span>
      <strong>{percent(value)}</strong>
      {level && <small>{level.label[0]}</small>}
    </span>
  )
}

export function PunctualityView({ language, school, schools = [], onSchool, canManagePolicy, initialMonth = '', initialPersonnelType = 'collaborator', onPersonnelTypeChange }) {
  const fr = language !== 'en'
  const [month, setMonth] = useState(initialMonth)
  const [personnelType, setPersonnelType] = useState(initialPersonnelType || readStoredPersonnelType())
  const [state, setState] = useState({ key: '', data: null, error: '' })
  const [policy, setPolicy] = useState(null)
  const [graceDraft, setGraceDraft] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [basis, setBasis] = useState('days')
  const [level, setLevel] = useState('all')
  const [status, setStatus] = useState('ALL')
  const [scope, setScope] = useState('all')
  const [query, setQuery] = useState('')
  const [selectedCodes, setSelectedCodes] = useState(() => new Set())
  const [openTeacher, setOpenTeacher] = useState(null)
  const [message, setMessage] = useState({ text: '', error: false })
  const requestKey = `${school}|${personnelType}|${month}|${reloadKey}`

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams({ department: school, limit: '500', personnelType })
    if (month) params.set('month', month)
    Promise.all([apiGet(`/api/rh/punctuality/?${params}`), apiGet('/api/rh/punctuality-policy/')])
      .then(([data, currentPolicy]) => {
        if (cancelled) return
        setState({ key: requestKey, data, error: '' })
        setPolicy(currentPolicy)
      })
      .catch((err) => { if (!cancelled) setState({ key: requestKey, data: null, error: err.message }) })
    return () => { cancelled = true }
  }, [school, personnelType, month, requestKey])

  const loading = state.key !== requestKey
  const data = state.key === requestKey ? state.data : null
  const ranking = useMemo(() => {
    const rows = [...(data?.ranking || [])]
    return rows.sort((a, b) => {
      if (basis === 'sessions') return (rateOf(b, basis) ?? -1) - (rateOf(a, basis) ?? -1) || heldSessions(b) - heldSessions(a) || a.name.localeCompare(b.name)
      if (basis === 'attendance') return (rateOf(b, basis) ?? -1) - (rateOf(a, basis) ?? -1) || (b.courseDays || 0) - (a.courseDays || 0) || a.name.localeCompare(b.name)
      return (rateOf(b, basis) ?? -1) - (rateOf(a, basis) ?? -1) || (b.eligibleDays || 0) - (a.eligibleDays || 0) || a.name.localeCompare(b.name)
    })
  }, [data, basis])
  const selectedMonth = month || data?.months?.[0] || ''

  const counts = useMemo(() => Object.fromEntries(LEVELS.map((item, index) => {
    const next = LEVELS[index + 1]?.min ?? -1
    return [item.key, ranking.filter((row) => {
      const rate = rateOf(row, basis)
      return rate != null && rate >= item.min && rate < (index === LEVELS.length - 1 ? Infinity : next)
    }).length]
  })), [ranking, basis])
  const notMeasured = ranking.filter((row) => rateOf(row, basis) == null).length

  const visible = useMemo(() => ranking.filter((row) => {
    const rate = rateOf(row, basis)
    const rowLevel = levelFor(rate)
    const statusMatches = status === 'ALL'
      || (status === 'vacant' ? isVacantCategory(personnelType) && row.employment !== 'permanent' : matchesEmployment(row, status))
    const scopeMatches = scope === 'all'
      || (scope === 'late' && (row.lateDays || 0) >= 2)
      || (scope === 'delay' && (row.lateMinutesTotal || 0) >= 30)
      || (scope === 'lowAttendance' && row.attendanceRate != null && row.attendanceRate < 80)
      || (scope === 'missed' && (row.missedSessions || 0) > 0)
      || (scope === 'absence' && unjustifiedAbsences(row) > 0)
      || (scope === 'justified' && (row.justifiedDays || 0) > 0)
      || (scope === 'earlyLeave' && (row.earlyLeaveDays || 0) > 0)
      || (scope === 'missingPunch' && (row.missingPunchDays || 0) > 0)
      || (scope === 'measured' && rate != null)
      || (scope === 'anyLate' && (row.lateDays || 0) > 0)
      || (scope === 'unmeasured' && rate == null)
    const levelMatches = level === 'all' || rowLevel?.key === level || (level === 'unmeasured' && rate == null)
    const needle = normalize(query.trim())
    return statusMatches && scopeMatches && levelMatches && (!needle || normalize(`${row.name} ${row.code}`).includes(needle))
  }), [ranking, basis, status, scope, level, personnelType, query])
  const pager = useShowMore(visible, 25, `${requestKey}|${basis}|${status}|${scope}|${level}|${query}`)
  const selectedRows = visible.filter((row) => selectedCodes.has(row.code))

  const stats = useMemo(() => {
    const eligible = ranking.reduce((sum, row) => sum + (row.eligibleDays || 0), 0)
    const punctual = ranking.reduce((sum, row) => sum + (row.punctualDays || 0), 0)
    const held = ranking.reduce((sum, row) => sum + heldSessions(row), 0)
    const onTime = ranking.reduce((sum, row) => sum + (row.onTimeSessions || 0), 0)
    return {
      people: ranking.length,
      dayRate: eligible ? Math.round(punctual / eligible * 1000) / 10 : null,
      sessionRate: held ? Math.round(onTime / held * 1000) / 10 : null,
      lateDays: ranking.reduce((sum, row) => sum + (row.lateDays || 0), 0),
      lateMinutes: ranking.reduce((sum, row) => sum + (row.lateMinutesTotal || 0), 0),
      missed: ranking.reduce((sum, row) => sum + (row.missedSessions || 0), 0),
      unjustified: ranking.reduce((sum, row) => sum + unjustifiedAbsences(row), 0),
      justified: ranking.reduce((sum, row) => sum + (row.justifiedDays || 0), 0),
      attendanceRate: (() => {
        const scheduled = ranking.reduce((sum, row) => sum + (row.courseDays || 0), 0)
        const attended = ranking.reduce((sum, row) => sum + (row.attendedDays || 0), 0)
        return scheduled ? Math.round(attended / scheduled * 1000) / 10 : null
      })(),
      earlyLeaves: ranking.reduce((sum, row) => sum + (row.earlyLeaveDays || 0), 0),
      missingPunches: ranking.reduce((sum, row) => sum + (row.missingPunchDays || 0), 0),
    }
  }, [ranking])

  const statusOptions = useMemo(() => hasEmploymentStatus(personnelType)
    ? [
        ['ALL', fr ? 'Tous les statuts' : 'All statuses'],
        ['permanent', fr ? 'Permanents' : 'Permanent'],
        [isVacantCategory(personnelType) ? 'vacant' : 'vacataire', isVacantCategory(personnelType) ? (fr ? 'Vacants' : 'Casual') : (fr ? 'Vacataires' : 'Part-time')],
      ]
    : [], [personnelType, fr])
  const statusCounts = useMemo(() => Object.fromEntries(statusOptions.map(([value]) => [
    value,
    value === 'ALL' ? ranking.length : ranking.filter((row) => value === 'vacant'
      ? row.employment !== 'permanent'
      : matchesEmployment(row, value)).length,
  ])), [ranking, statusOptions])

  async function patchGrace(minutes) {
    const saved = await apiSend('/api/rh/punctuality-policy/', { method: 'PATCH', json: { graceMinutes: minutes } })
    setPolicy(saved)
    setReloadKey((key) => key + 1)
    return saved
  }

  function changePersonnelType(value) {
    setPersonnelType(value)
    storePersonnelType(value)
    setSelectedCodes(new Set())
    setLevel('all')
    setStatus('ALL')
    setScope('all')
    setOpenTeacher(null)
    onPersonnelTypeChange?.(value)
  }

  async function saveGrace(event) {
    event.preventDefault()
    setMessage({ text: '', error: false })
    const previous = policy.graceMinutes
    try {
      const saved = await patchGrace(Number(graceDraft === '' ? previous : graceDraft))
      setGraceDraft('')
      setMessage({ text: fr ? `Délai de grâce enregistré : ${saved.graceMinutes} min.` : `Grace period saved: ${saved.graceMinutes} min.`, error: false })
      notifySuccess(fr ? `Délai de grâce enregistré : ${saved.graceMinutes} min.` : `Grace period saved: ${saved.graceMinutes} min.`, saved.graceMinutes === previous ? undefined : {
        undoLabel: fr ? 'Annuler' : 'Undo',
        undo: () => runUndo(async () => { await patchGrace(previous); setMessage({ text: '', error: false }) }, fr ? `Délai de grâce remis à ${previous} min.` : `Grace period back to ${previous} min.`),
      })
    } catch (err) {
      setMessage({ text: err.message, error: true })
      notifyError(err.message)
    }
  }

  function toggleSelected(code) {
    setSelectedCodes((current) => {
      const next = new Set(current)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  }

  const selectableCodes = visible.map((row) => row.code)
  const allVisibleSelected = selectableCodes.length > 0 && selectableCodes.every((code) => selectedCodes.has(code))
  function toggleVisible() {
    setSelectedCodes((current) => {
      const next = new Set(current)
      if (allVisibleSelected) selectableCodes.forEach((code) => next.delete(code))
      else selectableCodes.forEach((code) => next.add(code))
      return next
    })
  }

  function activateMetric(metric) {
    setSelectedCodes(new Set())
    setLevel('all')
    setQuery('')
    if (metric === 'measured') {
      setScope('measured')
      return
    }
    if (metric === 'days') {
      setBasis('days')
      setScope('all')
      return
    }
    if (metric === 'attendance') {
      setBasis('attendance')
      setScope('all')
      return
    }
    if (metric === 'sessions') {
      setBasis('sessions')
      setScope(stats.missed ? 'missed' : 'all')
      return
    }
    setScope(metric)
  }

  function isMetricActive(metric) {
    if (metric === 'measured') return scope === 'measured'
    if (metric === 'days') return basis === 'days'
    if (metric === 'attendance') return basis === 'attendance'
    if (metric === 'sessions') return basis === 'sessions'
    return scope === metric
  }

  function printReport() {
    const reportRows = selectedRows.length ? selectedRows : visible
    const activeFilters = []
    if (status !== 'ALL') activeFilters.push(statusOptions.find(([value]) => value === status)?.[1] || status)
    if (scope !== 'all') activeFilters.push(SCOPE_FILTERS.find(([value]) => value === scope)?.[fr ? 1 : 2])
    if (level !== 'all') activeFilters.push(level === 'unmeasured' ? (fr ? 'Non évalués' : 'Not measured') : LEVELS.find((item) => item.key === level)?.label[fr ? 0 : 1])
    if (query.trim()) activeFilters.push(`${fr ? 'Recherche' : 'Search'}: ${query.trim()}`)
    if (selectedRows.length) activeFilters.push(fr ? `${selectedRows.length} sélectionné(s)` : `${selectedRows.length} selected`)
    const html = buildPunctualityReportHtml({
      fr, school, personnelType, period: selectedMonth, rows: reportRows, basis,
      filtersLabel: activeFilters.filter(Boolean).join(' · '),
    })
    printHtml(html, document, {
      onError: () => {
        const text = fr ? 'Le rapport n’a pas pu être ouvert pour impression. Autorisez l’impression puis réessayez.' : 'The report could not be opened for printing. Allow printing and try again.'
        setMessage({ text, error: true })
        notifyError(text)
      },
    })
  }

  return (
    <div className={`view-stack pq-module ${loading && data ? 'tc-refreshing' : ''}`}>
      <section className="panel pq-heading">
        <div>
          <span className="pq-eyebrow">{fr ? 'TABLEAU DE PILOTAGE · PONCTUALITÉ' : 'PUNCTUALITY · MANAGEMENT VIEW'}</span>
          <h2>{school} · {personnelTypeLabel(personnelType, fr)}</h2>
          <p>{fr ? 'Comparez les niveaux de présence et les événements de ponctualité pour l’établissement et la catégorie sélectionnés.' : 'Compare attendance levels and punctuality events for the selected school and staff category.'}</p>
          {schools.length > 1 && <SchoolPicker school={school} schools={schools} onChange={onSchool} fr={fr} />}
        </div>
        <div className="pq-context-fields">
          <label className="tc-month"><span>{fr ? 'Catégorie' : 'Category'}</span>
            <select aria-label={fr ? 'Catégorie' : 'Category'} value={personnelType} onChange={(event) => changePersonnelType(event.target.value)}>
              {['collaborator', 'administration', 'driver', 'cleaning'].map((type) => <option key={type} value={type}>{personnelTypeLabel(type, fr)}</option>)}
            </select>
          </label>
          <label className="tc-month"><span>{fr ? 'Période' : 'Period'}</span>
            <select aria-label={fr ? 'Période de ponctualité' : 'Punctuality period'} value={selectedMonth} onChange={(event) => { setMonth(event.target.value); setSelectedCodes(new Set()) }}>
              {monthOptions(selectedMonth, data?.months).map((item) => <option key={item} value={item}>{item}</option>)}
              {!selectedMonth && <option value="">{fr ? 'Toutes les périodes' : 'All periods'}</option>}
            </select>
          </label>
        </div>
      </section>

      {state.error && state.key === requestKey && <p className="app-error" role="alert">{state.error}</p>}
      {message.text && <p className={message.error ? 'app-error' : 'import-success'} role={message.error ? 'alert' : 'status'}>{!message.error && <Check size={15} />}<span>{message.text}</span></p>}
      {loading && !data && <section className="panel tt-loading" aria-busy="true"><span className="tt-skeleton" /><span className="tt-skeleton" /><span className="tt-skeleton" /></section>}

      {!loading && data && (
        <>
          <section className="pq-metrics" aria-label={fr ? 'Indicateurs de ponctualité' : 'Punctuality indicators'}>
            <button type="button" aria-pressed={isMetricActive('measured')} className={`panel pq-metric ${isMetricActive('measured') ? 'pq-metric-active' : ''}`} onClick={() => activateMetric('measured')}><span><UserRoundCheck size={15} />{fr ? 'Personnel évalué' : 'Staff measured'}</span><strong>{stats.people - notMeasured}</strong><small>{fr ? `${notMeasured} sans exposition suffisante` : `${notMeasured} without sufficient exposure`}</small></button>
            <button type="button" aria-pressed={isMetricActive('days')} className={`panel pq-metric ${isMetricActive('days') ? 'pq-metric-active' : ''}`} onClick={() => activateMetric('days')}><span><Clock3 size={15} />{fr ? 'À l’heure · jours' : 'On time · days'}</span><strong>{percent(stats.dayRate)}</strong><small>{fr ? 'jours évalués, hors absences' : 'evaluated days, absences excluded'}</small></button>
            <button type="button" aria-pressed={isMetricActive('attendance')} className={`panel pq-metric ${isMetricActive('attendance') ? 'pq-metric-active' : ''}`} onClick={() => activateMetric('attendance')}><span><UserRoundCheck size={15} />{fr ? 'Présence attendue' : 'Scheduled attendance'}</span><strong>{percent(stats.attendanceRate)}</strong><small>{fr ? 'jours de présence / jours attendus' : 'days attended / days scheduled'}</small></button>
            <button type="button" aria-pressed={isMetricActive('sessions')} className={`panel pq-metric ${isMetricActive('sessions') ? 'pq-metric-active' : ''}`} onClick={() => activateMetric('sessions')}><span><BookOpenCheck size={15} />{fr ? 'À l’heure · séances' : 'On time · lessons'}</span><strong>{percent(stats.sessionRate)}</strong><small>{fr ? `${stats.missed} séance(s) manquée(s)` : `${stats.missed} missed lesson(s)`}</small></button>
            <button type="button" aria-pressed={isMetricActive('anyLate')} className={`panel pq-metric pq-metric-attention ${isMetricActive('anyLate') ? 'pq-metric-active' : ''}`} onClick={() => activateMetric('anyLate')}><span><Timer size={15} />{fr ? 'Retards' : 'Late arrivals'}</span><strong>{stats.lateDays}</strong><small>{fr ? `${stats.lateMinutes} min cumulées` : `${stats.lateMinutes} total minutes`}</small></button>
            <button type="button" aria-pressed={isMetricActive('absence')} className={`panel pq-metric pq-metric-attention ${isMetricActive('absence') ? 'pq-metric-active' : ''}`} onClick={() => activateMetric('absence')}><span><UserX size={15} />{fr ? 'Absences non justifiées' : 'Unjustified absences'}</span><strong>{stats.unjustified}</strong><small>{fr ? `${stats.justified} justifiée(s)` : `${stats.justified} justified`}</small></button>
            <button type="button" aria-pressed={isMetricActive('earlyLeave')} className={`panel pq-metric pq-metric-attention ${isMetricActive('earlyLeave') ? 'pq-metric-active' : ''}`} onClick={() => activateMetric('earlyLeave')}><span><LogOut size={15} />{fr ? 'Départs anticipés' : 'Early departures'}</span><strong>{stats.earlyLeaves}</strong><small>{fr ? 'jours avec départ avant la fin prévue' : 'days leaving before scheduled end'}</small></button>
            <button type="button" aria-pressed={isMetricActive('missingPunch')} className={`panel pq-metric pq-metric-attention ${isMetricActive('missingPunch') ? 'pq-metric-active' : ''}`} onClick={() => activateMetric('missingPunch')}><span><ScanLine size={15} />{fr ? 'Pointages incomplets' : 'Incomplete punches'}</span><strong>{stats.missingPunches}</strong><small>{fr ? 'jours avec un pointage manquant' : 'days with a missing punch'}</small></button>
          </section>

          <section className="panel pq-levels" aria-label={fr ? 'Répartition des niveaux de ponctualité' : 'Punctuality level distribution'}>
            <div className="pq-section-title"><div><h3>{fr ? 'Niveaux de présence et de ponctualité' : 'Attendance and punctuality levels'}</h3><p>{fr ? 'Taux agrégé selon le critère choisi, avec son volume de données.' : 'Aggregated rate for the selected measure, with its exposure.'}</p></div>
              <div className="pq-toggle" role="group" aria-label={fr ? 'Mesure du taux' : 'Rate measure'}>
                <button type="button" aria-pressed={basis === 'days'} className={basis === 'days' ? 'pq-toggle-active' : ''} onClick={() => setBasis('days')}>{fr ? 'Par jours' : 'By day'}</button>
                <button type="button" aria-pressed={basis === 'sessions'} className={basis === 'sessions' ? 'pq-toggle-active' : ''} onClick={() => setBasis('sessions')}>{fr ? 'Par séances' : 'By lesson'}</button>
                <button type="button" aria-pressed={basis === 'attendance'} className={basis === 'attendance' ? 'pq-toggle-active' : ''} onClick={() => setBasis('attendance')}>{fr ? 'Présence' : 'Attendance'}</button>
              </div>
            </div>
            <div className="pq-level-grid">
              {LEVELS.map((item) => (
                <button key={item.key} type="button" aria-pressed={level === item.key} className={`pq-level-card ${level === item.key ? 'pq-level-card-active' : ''}`} onClick={() => setLevel(level === item.key ? 'all' : item.key)}>
                  <span><i style={{ background: item.color }} />{item.label[fr ? 0 : 1]}</span><strong>{counts[item.key]}</strong><small>{item.min === 95 ? '≥ 95 %' : item.min === 80 ? '80–94,9 %' : item.min === 60 ? '60–79,9 %' : '< 60 %'}</small>
                </button>
              ))}
              <button type="button" aria-pressed={level === 'unmeasured'} className={`pq-level-card pq-level-unmeasured ${level === 'unmeasured' ? 'pq-level-card-active' : ''}`} onClick={() => setLevel(level === 'unmeasured' ? 'all' : 'unmeasured')}>
                <span><i />{fr ? 'Non évalués' : 'Not measured'}</span><strong>{notMeasured}</strong><small>{fr ? 'aucun jour ou cours exploitable' : 'no usable day or lesson data'}</small>
              </button>
            </div>
          </section>

          {canManagePolicy && policy && (
            <details className="panel pq-policy-details">
              <summary><ShieldCheck size={15} />{fr ? 'Règle de mesure · délai de grâce' : 'Measurement rule · grace period'} <strong>{policy.graceMinutes} min</strong></summary>
              <form onSubmit={saveGrace}>
                <label><span>{fr ? 'Retard compté après le début du cours +' : 'Late after lesson start +'}</span><input type="number" min="0" max="120" aria-label={fr ? 'Délai de grâce en minutes' : 'Grace minutes'} value={graceDraft === '' ? policy.graceMinutes : graceDraft} onChange={(event) => setGraceDraft(event.target.value)} /><span>min</span></label>
                <button className="secondary-button" type="submit">{fr ? 'Enregistrer la règle' : 'Save rule'}</button>
              </form>
            </details>
          )}

          <section className="panel pq-list-panel">
            <div className="pq-list-heading">
              <div><h3>{fr ? 'Cibler les collaborateurs' : 'Target staff for follow-up'}</h3><p>{fr ? `${visible.length} résultat(s) sur ${ranking.length} · sélectionnez des personnes pour exporter une synthèse.` : `${visible.length} result(s) of ${ranking.length} · select people to export a summary.`}</p></div>
              <div className="pq-report-actions">
                <button type="button" className="secondary-button" disabled={!visible.length} onClick={printReport}><Printer size={15} />{fr ? (selectedRows.length ? `Imprimer la sélection (${selectedRows.length})` : 'Imprimer le rapport') : (selectedRows.length ? `Print selection (${selectedRows.length})` : 'Print report')}</button>
                <button type="button" className="secondary-button" disabled={!selectedRows.length} onClick={() => downloadSelection(selectedRows, basis, fr)}><Download size={15} />{fr ? `Exporter la sélection (${selectedRows.length})` : `Export selection (${selectedRows.length})`}</button>
              </div>
            </div>
            <div className="pq-filters">
              <label className="search-box tc-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Nom ou code…' : 'Name or code…'} aria-label={fr ? 'Rechercher un collaborateur' : 'Search staff'} /></label>
              {statusOptions.length > 0 && <div className="pq-status-filters" role="group" aria-label={fr ? 'Filtrer par statut' : 'Filter by status'}>
                {statusOptions.map(([value, label]) => <button key={value} type="button" aria-pressed={status === value} className={status === value ? 'pq-status-active' : ''} onClick={() => setStatus(value)}>{label}<strong>{statusCounts[value] || 0}</strong></button>)}
              </div>}
              <label className="pq-select"><span>{fr ? 'Critère de suivi' : 'Follow-up criterion'}</span><select aria-label={fr ? 'Filtrer par critère' : 'Filter by criterion'} value={scope} onChange={(event) => setScope(event.target.value)}>
                {SCOPE_FILTERS.map(([value, labelFr, labelEn]) => <option key={value} value={value}>{fr ? labelFr : labelEn}</option>)}
              </select></label>
            </div>

            <div className="table-scroll" tabIndex={0} role="region" aria-label={fr ? 'Collaborateurs et indicateurs de ponctualité' : 'Staff punctuality indicators'}>
              <table className="aw-table pq-table">
                <thead><tr>
                  <th><input type="checkbox" aria-label={fr ? 'Sélectionner tous les résultats visibles' : 'Select all visible results'} checked={allVisibleSelected} onChange={toggleVisible} /></th>
                  <th>#</th><th className="aw-name-col">{fr ? 'Collaborateur' : 'Staff member'}</th>{(personnelType === 'collaborator' || personnelType === 'cleaning') && <th>{fr ? 'Statut' : 'Status'}</th>}
                  <th>{basis === 'attendance' ? (fr ? 'Présence attendue' : 'Scheduled attendance') : basis === 'days' ? (fr ? 'Ponctualité · jours' : 'Punctuality · days') : (fr ? 'Ponctualité · séances' : 'Punctuality · lessons')}</th>
                  <th>{fr ? 'Présence' : 'Attendance'}</th><th>{fr ? 'Retards · jours' : 'Late · days'}</th><th>{fr ? 'Retard cumulé' : 'Total lateness'}</th><th>{fr ? 'Abs. non justifiées' : 'Unjustified abs.'}</th><th>{fr ? 'Séances manquées' : 'Missed lessons'}</th><th>{fr ? 'Abs. justifiées' : 'Justified abs.'}</th><th>{fr ? 'Départs anticipés' : 'Early departures'}</th><th>{fr ? 'Pointages incomplets' : 'Incomplete punches'}</th>
                </tr></thead>
                <tbody>
                  {pager.visible.map((row, index) => {
                    const selected = selectedCodes.has(row.code)
                    return <tr key={row.code} className={`pq-row ${selected ? 'pq-row-selected' : ''}`}>
                      <td><input type="checkbox" aria-label={fr ? `Sélectionner ${row.name}` : `Select ${row.name}`} checked={selected} onChange={() => toggleSelected(row.code)} /></td>
                      <td><b>{index + 1}</b></td>
                      <th className="aw-name-col" scope="row"><button type="button" className="pq-person-link" onClick={() => setOpenTeacher({ id: row.teacherId, personnelType: row.personnelType || personnelType })}><strong>{row.name}</strong><small>{row.code}</small></button></th>
                      {(personnelType === 'collaborator' || personnelType === 'cleaning') && <td>{row.employment ? <EmploymentBadge value={row.employment} fr={fr} personnelType={personnelType} /> : <span className="pq-no-status">—</span>}</td>}
                      <td><LevelMeter value={rateOf(row, basis)} /><small className="pq-exposure">{basis === 'attendance' ? `${row.attendedDays || 0}/${row.courseDays || 0} ${fr ? 'jours attendus' : 'scheduled days'}` : basis === 'days' ? `${row.punctualDays || 0}/${row.eligibleDays || 0} ${fr ? 'jours évalués' : 'evaluated days'}` : `${row.onTimeSessions || 0}/${heldSessions(row)} ${fr ? 'séances tenues' : 'held lessons'}`}</small></td>
                      <td>{percent(row.attendanceRate)}<small className="pq-exposure">{`${row.attendedDays || 0}/${row.courseDays || 0} ${fr ? 'jours attendus' : 'scheduled days'}`}</small></td>
                      <td>{row.lateDays || '—'}</td><td>{row.lateMinutesTotal ? `${row.lateMinutesTotal} min` : '—'}{row.averageLateMinutes ? <small className="pq-exposure">{fr ? `moy. ${String(row.averageLateMinutes).replace('.', ',')} min` : `avg. ${row.averageLateMinutes} min`}</small> : null}</td>
                      <td>{unjustifiedAbsences(row) || '—'}</td><td>{row.missedSessions || '—'}</td><td>{row.justifiedDays || '—'}</td><td>{row.earlyLeaveDays || '—'}{row.earlyLeaveMinutesTotal ? <small className="pq-exposure">{`${row.earlyLeaveMinutesTotal} ${fr ? 'min perdues' : 'minutes'}`}</small> : null}</td><td>{row.missingPunchDays || '—'}</td>
                    </tr>
                  })}
                  {!pager.visible.length && <tr><td colSpan={statusOptions.length ? 13 : 12} className="accounts-empty">{fr ? 'Aucun collaborateur ne correspond à ces critères.' : 'No staff match these criteria.'}</td></tr>}
                </tbody>
              </table>
            </div>
            <ShowMore pager={pager} fr={fr} step={25} />
          </section>
        </>
      )}

      {!loading && data && !ranking.length && (
        <section className="panel pq-empty">
          <AlertTriangle size={20} />
          <div><h3>{fr ? 'Aucune donnée de ponctualité pour cette sélection' : 'No punctuality data for this selection'}</h3><p>{fr ? `Vérifiez les relevés, les jours d’emploi du temps et la catégorie ${personnelTypeLabel(personnelType, fr)} de ${school}.` : `Check attendance reports, scheduled lessons and the ${personnelTypeLabel(personnelType, fr)} category for ${school}.`}</p></div>
        </section>
      )}
      {openTeacher && <TeacherDialog fr={fr} school={school} month={selectedMonth} teacherId={openTeacher.id} personnelType={openTeacher.personnelType} onClose={() => setOpenTeacher(null)} />}
    </div>
  )
}
