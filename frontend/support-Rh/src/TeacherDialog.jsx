import { useEffect, useMemo, useRef, useState } from 'react'
import { AlarmClock, BookOpen, CalendarDays, Clock3, Hourglass, LogIn, LogOut, Pencil, Timer, TrendingUp, X } from 'lucide-react'
import { apiGet } from './api/client'
import { EmploymentDialog } from './EmploymentDialog'
import { EmploymentBadge } from './EmploymentPanel'
import { dailyPresenceText, overtimeLabel } from './utils/employment'
import { hasEmploymentStatus, personnelTypeLabel } from './utils/personnelTypes'
import {
  calendarWeeks,
  formatDayLabel,
  formatDuration,
  initials,
  statusLabel,
  statusMeta,
  statusShares,
} from './utils/teacherViz'

const WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const WEEKDAY_SHORT = { lundi: 'Lun', mardi: 'Mar', mercredi: 'Mer', jeudi: 'Jeu', vendredi: 'Ven', samedi: 'Sam' }
const WEEKDAY_LONG = { lundi: 'Lundi', mardi: 'Mardi', mercredi: 'Mercredi', jeudi: 'Jeudi', vendredi: 'Vendredi', samedi: 'Samedi' }
const CAL_HEAD = ['L', 'M', 'M', 'J', 'V', 'S', 'D']
// Statuts proposes au filtre (presents dans le mois uniquement).
const FILTERABLE = ['PRESENT', 'LATE', 'ABSENT', 'JUSTIFIED', 'EXCUSED', 'EXTRA', 'OFF']

/* Largeur reelle du conteneur : le SVG est dessine a l'echelle 1:1 pour que
   les textes gardent leur taille quelle que soit la largeur de la carte. */
function useWidth(fallback) {
  const ref = useRef(null)
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

function pct(value) {
  return value == null ? '—' : `${String(value).replace('.', ',')} %`
}

function StatusPill({ status, fr }) {
  const meta = statusMeta(status)
  return (
    <span className="t360-pill">
      <i style={{ background: meta.color }} aria-hidden="true">{meta.letter}</i>
      {statusLabel(status, fr)}
    </span>
  )
}

/* Infobulle unique de la fiche : la valeur d'abord, le libelle ensuite. */
function useTooltip(containerRef) {
  const [tip, setTip] = useState(null)
  function show(event, content) {
    const box = containerRef.current?.getBoundingClientRect()
    const target = event.currentTarget.getBoundingClientRect()
    if (!box) return
    const x = (event.clientX ?? target.left + target.width / 2) - box.left
    const y = (event.clientY ?? target.top) - box.top
    setTip({ x, y, ...content })
  }
  return { tip, show, hide: () => setTip(null) }
}

function Tooltip({ tip }) {
  if (!tip) return null
  return (
    <div className="t360-tooltip" role="status" style={{ left: tip.x, top: tip.y }}>
      <strong>{tip.value}</strong>
      {tip.lines.map((line) => <span key={line}>{line}</span>)}
    </div>
  )
}

function Kpi({ icon: Icon, label, value, note, hero }) {
  return (
    <div className={`t360-kpi ${hero ? 't360-kpi-hero' : ''}`}>
      <span className="t360-kpi-label"><Icon size={14} aria-hidden="true" />{label}</span>
      <strong className="t360-kpi-value">{value}</strong>
      {note && <span className="t360-kpi-note">{note}</span>}
    </div>
  )
}

/* Calendrier du mois : une case par jour, lettre + couleur de statut. */
function MonthCalendar({ fr, days, filter, selected, onSelect, tooltip }) {
  const weeks = useMemo(() => calendarWeeks(days), [days])
  return (
    <div className="t360-calendar" role="grid" aria-label={fr ? 'Calendrier du mois' : 'Month calendar'}>
      <div role="row" className="t360-cal-row">
        {CAL_HEAD.map((label, index) => <span key={index} role="columnheader" className="t360-cal-head">{label}</span>)}
      </div>
      {weeks.map((week, index) => (
        <div role="row" className="t360-cal-row" key={index}>
          {week.map((day, cellIndex) => {
            if (!day) return <span key={cellIndex} role="gridcell" className="t360-cal-cell t360-cal-blank" />
            const meta = statusMeta(day.status)
            const dimmed = filter && day.status !== filter
            const label = `${formatDayLabel(day.date, fr)} : ${statusLabel(day.status, fr)}${day.firstScan ? `, arrivée ${day.firstScan}` : ''}`
            return (
              <button
                key={day.date}
                type="button"
                role="gridcell"
                aria-label={label}
                aria-selected={selected === day.date}
                className={`t360-cal-cell t360-cal-${day.status.toLowerCase()} ${dimmed ? 't360-dim' : ''} ${selected === day.date ? 't360-cal-selected' : ''}`}
                style={{ background: meta.color, color: meta.ink }}
                onClick={() => onSelect(selected === day.date ? '' : day.date)}
                onPointerMove={(event) => tooltip.show(event, {
                  value: statusLabel(day.status, fr),
                  lines: [formatDayLabel(day.date, fr), day.firstScan ? `${fr ? 'Arrivée' : 'Arrival'} ${day.firstScan}${day.lastScan ? ` · ${fr ? 'départ' : 'leave'} ${day.lastScan}` : ''}` : (fr ? 'Aucun pointage' : 'No punch'), `${day.lessons.length} ${fr ? 'cours prévu(s)' : 'lesson(s)'}`],
                })}
                onFocus={(event) => tooltip.show(event, { value: statusLabel(day.status, fr), lines: [formatDayLabel(day.date, fr)] })}
                onPointerLeave={tooltip.hide}
                onBlur={tooltip.hide}
              >
                <span className="t360-cal-num">{Number(day.date.slice(8))}</span>
                <span className="t360-cal-letter">{meta.letter}</span>
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )
}

/* Barre empilee 100 % : repartition des jours ; la legende sert de filtre. */
function StatusBreakdown({ fr, days, filter, onFilter, tooltip }) {
  const shares = statusShares(days.filter((day) => day.status !== 'UPCOMING'), FILTERABLE)
  if (!shares.length) return <p className="t360-empty">{fr ? 'Aucun jour évalué.' : 'No evaluated day.'}</p>
  return (
    <div className="t360-breakdown">
      <div className="t360-stack" role="img" aria-label={shares.map((item) => `${statusLabel(item.status, fr)} ${item.count}`).join(', ')}>
        {shares.map((item) => {
          const meta = statusMeta(item.status)
          return (
            <span
              key={item.status}
              className={`t360-stack-seg ${filter && filter !== item.status ? 't360-dim' : ''}`}
              style={{ flexGrow: item.count, background: meta.color, color: meta.ink }}
              onPointerMove={(event) => tooltip.show(event, { value: `${item.count} ${fr ? 'jour(s)' : 'day(s)'} · ${Math.round(item.share * 100)} %`, lines: [statusLabel(item.status, fr)] })}
              onPointerLeave={tooltip.hide}
            >
              {item.share >= 0.12 ? item.count : ''}
            </span>
          )
        })}
      </div>
      <div className="t360-legend" role="group" aria-label={fr ? 'Filtrer par statut' : 'Filter by status'}>
        {shares.map((item) => (
          <button key={item.status} type="button" aria-pressed={filter === item.status} className={filter === item.status ? 't360-legend-active' : ''} onClick={() => onFilter(filter === item.status ? '' : item.status)}>
            <i style={{ background: statusMeta(item.status).color }} aria-hidden="true">{statusMeta(item.status).letter}</i>
            {statusLabel(item.status, fr)} <strong>{item.count}</strong>
          </button>
        ))}
      </div>
    </div>
  )
}

/* Colonnes : taux de presence par jour de la semaine (une seule teinte). */
function WeekdayChart({ fr, byWeekday, tooltip }) {
  const [boxRef, W] = useWidth(360)
  const H = 190
  const M = { l: 8, r: 8, t: 22, b: 26 }
  const slot = (W - M.l - M.r) / WEEKDAYS.length
  const barW = Math.min(24, slot * 0.5)
  const h = (rate) => (H - M.t - M.b) * (rate / 100)
  return (
    <div ref={boxRef}>
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="t360-svg" role="img" aria-label={fr ? 'Présence par jour de la semaine' : 'Attendance by weekday'}>
      <line x1={M.l} x2={W - M.r} y1={H - M.b} y2={H - M.b} className="t360-baseline" />
      {WEEKDAYS.map((day, index) => {
        const item = byWeekday?.[day]
        const cx = M.l + slot * index + slot / 2
        // Hauteur minimale de 5 px pour garder l'arrondi de 4 px d'une petite valeur.
        const barH = item && item.rate > 0 ? Math.max(h(item.rate), 5) : 0
        return (
          <g key={day}>
            {item && (
              <>
                {barH > 0 && <path
                  d={`M${cx - barW / 2},${H - M.b} V${H - M.b - barH + 4} q0,-4 4,-4 h${barW - 8} q4,0 4,4 V${H - M.b} Z`}
                  fill="#2a78d6"
                  className="t360-bar"
                />}
                <text x={cx} y={H - M.b - barH - 6} textAnchor="middle" className="t360-value">{Math.round(item.rate)} %</text>
                <rect
                  x={cx - slot / 2}
                  y={M.t - 18}
                  width={slot}
                  height={H - M.t - M.b + 18}
                  fill="transparent"
                  tabIndex={0}
                  aria-label={`${WEEKDAY_LONG[day]} : ${item.rate} %`}
                  onPointerMove={(event) => tooltip.show(event, { value: `${item.rate} %`, lines: [WEEKDAY_LONG[day], `${item.attended} / ${item.courseDays} ${fr ? 'jours de cours' : 'course days'}`, item.averageArrival ? `${fr ? 'Arrivée moy.' : 'Avg arrival'} ${item.averageArrival}` : ''].filter(Boolean) })}
                  onFocus={(event) => tooltip.show(event, { value: `${item.rate} %`, lines: [WEEKDAY_LONG[day]] })}
                  onPointerLeave={tooltip.hide}
                  onBlur={tooltip.hide}
                />
              </>
            )}
            {!item && <text x={cx} y={H - M.b - 6} textAnchor="middle" className="t360-axis">—</text>}
            <text x={cx} y={H - 8} textAnchor="middle" className="t360-axis">{WEEKDAY_SHORT[day]}</text>
          </g>
        )
      })}
    </svg>
    </div>
  )
}

const LESSON_RESULT = { ok: ['à l’heure', 'on time'], late: ['en retard', 'late'], missed: ['manqué', 'missed'] }

function DayDetail({ fr, day, onClose }) {
  return (
    <div className="t360-day-detail" role="region" aria-label={fr ? 'Détail du jour' : 'Day detail'}>
      <div className="t360-day-head">
        <strong>{formatDayLabel(day.date, fr)}</strong>
        <StatusPill status={day.status} fr={fr} />
        <button type="button" className="icon-button" aria-label={fr ? 'Fermer le détail' : 'Close detail'} onClick={onClose}><X size={15} /></button>
      </div>
      <div className="t360-day-grid">
        <div><span>{fr ? 'Pointages' : 'Punches'}</span>{day.scans.length ? <p className="t360-scan-list">{day.scans.map((scan, i) => <b key={`${scan}-${i}`}>{scan}</b>)}</p> : <p>{fr ? 'Aucun' : 'None'}</p>}</div>
        <div><span>{fr ? 'Cours prévus' : 'Lessons'}</span>{day.lessons.length ? <ul>{day.lessons.map((lesson) => <li key={`${lesson.time}-${lesson.class}`}>{lesson.time} · <b>{lesson.class}</b> · {lesson.subject}{lesson.result && <em className={`t360-lesson t360-lesson-${lesson.result}`}>{LESSON_RESULT[lesson.result][fr ? 0 : 1]}{lesson.result === 'late' ? ` +${lesson.lateMinutes} min` : ''}</em>}</li>)}</ul> : <p>{fr ? 'Aucun cours' : 'No lesson'}</p>}</div>
        <div><span>{fr ? 'Indicateurs' : 'Figures'}</span><p>{fr ? 'Présence' : 'On site'} : {formatDuration(day.workedMinutes)}</p>{day.overtimeMinutes > 0 && <p>{fr ? 'Heures supplémentaires' : 'Overtime'} : {overtimeLabel(day.overtimeMinutes)}</p>}{day.marginMinutes != null && <p>{day.marginMinutes >= 0 ? (fr ? `${day.marginMinutes} min avant le 1er cours` : `${day.marginMinutes} min before 1st lesson`) : (fr ? `${-day.marginMinutes} min après le début du 1er cours` : `${-day.marginMinutes} min after 1st lesson start`)}</p>}{day.earlyLeaveMinutes > 0 && <p>{fr ? `Départ ${formatDuration(day.earlyLeaveMinutes)} avant la fin du dernier cours` : `Left ${formatDuration(day.earlyLeaveMinutes)} early`}</p>}{day.missingPunch && <p>{fr ? 'Un seul pointage : départ non pointé' : 'Single punch: no exit'}</p>}{day.reason && <p>{fr ? 'Justification' : 'Reason'} : {day.reason}</p>}</div>
      </div>
    </div>
  )
}

/* Fiche 360° d'une personne (toute catégorie) pour le relevé actif de l'école. */
export function TeacherDialog({ fr, school, month, teacherId, personnelType = 'collaborator', onClose, canManage = false, onChanged }) {
  const [state, setState] = useState({ key: '', data: null, error: '' })
  const [filter, setFilter] = useState('')
  const [selectedDay, setSelectedDay] = useState('')
  const [editingStatus, setEditingStatus] = useState(false)
  // Incremente apres un changement de statut : la fiche est recalculee.
  const [reload, setReload] = useState(0)
  const canvasRef = useRef(null)
  const panelRef = useRef(null)
  // Ref : le parent recree onClose a chaque rendu, l'effet clavier ne doit pas se relancer.
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])
  const tooltip = useTooltip(canvasRef)
  const requestKey = `${school}|${personnelType}|${month}|${teacherId}|${reload}`

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams({ school, teacher: teacherId, personnelType })
    if (month) params.set('month', month)
    apiGet(`/api/rh/teachers/detail/?${params}`)
      .then((data) => { if (!cancelled) setState({ key: requestKey, data, error: '' }) })
      .catch((err) => { if (!cancelled) setState({ key: requestKey, data: null, error: err.message }) })
    return () => { cancelled = true }
  }, [school, personnelType, month, teacherId, requestKey])

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onCloseRef.current() }
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    panelRef.current?.focus()
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = previous }
  }, [])

  const loading = state.key !== requestKey
  const data = loading ? null : state.data
  const teacher = data?.teacher
  const stats = teacher?.stats
  const days = useMemo(() => data?.days ?? [], [data])
  const tableDays = useMemo(() => days.filter((day) => day.status !== 'UPCOMING' && (!filter || day.status === filter)), [days, filter])
  const selected = days.find((day) => day.date === selectedDay)
  const daily = data?.mode === 'daily'
  const withStatus = hasEmploymentStatus(personnelType, school)
  // Libellés : « jours de cours » (EDT) ou « jours ouvrés » (Administration).
  const dayWord = daily ? (fr ? 'jours ouvrés' : 'working days') : (fr ? 'jours de cours' : 'course days')
  const startWord = daily ? (fr ? `l’heure de début (${data.dailyStart})` : `start time (${data.dailyStart})`) : (fr ? 'le 1er cours' : '1st lesson')

  return (
    <div className="modal-backdrop t360-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={panelRef} tabIndex={-1} className="t360-panel" role="dialog" aria-modal="true" aria-labelledby="t360-title">
        <header className="t360-header">
          <span className="t360-avatar" aria-hidden="true">{initials(teacher?.name || teacherId)}</span>
          <div className="t360-identity">
            <span className="eyebrow">{fr ? 'Vue 360°' : '360° view'} · {personnelTypeLabel(personnelType, fr)}</span>
            <h2 id="t360-title">{teacher?.name || teacherId.toUpperCase()}</h2>
            <p>
              {[teacher?.staffCode, data?.school?.code, data?.import ? `${fr ? 'relevé' : 'report'} ${data.import.month} v${data.import.version}` : null, data?.import?.evaluatedUntil ? `${fr ? 'évalué jusqu’au' : 'until'} ${data.import.evaluatedUntil.split('-').reverse().join('/')}` : null].filter(Boolean).join(' · ')}
            </p>
            {teacher && (
              <div className="t360-tags">
                {withStatus && teacher.matched && <EmploymentBadge value={teacher.employment} workDays={teacher.workDays} fr={fr} personnelType={personnelType} />}
                {withStatus && teacher.matched && canManage && teacher.staffId && (
                  <button type="button" className="link-button t360-edit-status" onClick={() => setEditingStatus(true)}><Pencil size={12} />{fr ? 'Modifier le statut' : 'Edit status'}</button>
                )}
                {teacher.subjects.map((subject) => <span key={subject} className="t360-tag t360-tag-subject"><BookOpen size={11} />{subject}</span>)}
                {teacher.classes.map((cls) => <span key={cls} className="t360-tag">{cls}</span>)}
              </div>
            )}
          </div>
          <button className="icon-button t360-close" type="button" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}><X size={20} /></button>
        </header>

        <div className="t360-canvas" ref={canvasRef}>
          {loading && <div className="t360-loading" aria-busy="true">{Array.from({ length: 6 }, (_, i) => <span key={i} className="tt-skeleton" />)}</div>}
          {!loading && state.error && <p className="app-error" role="alert">{state.error}</p>}
          {teacher && !teacher.matched && (
            <p className="timetable-hint">{fr ? 'Cet enseignant figure dans l’emploi du temps mais n’a pas été retrouvé dans le fichier de pointage de cette école : seul son emploi du temps est affiché.' : 'Not found in this school’s punch file: timetable only.'}{teacher.suggestions?.length ? ` ${fr ? 'Peut-être' : 'Maybe'} : ${teacher.suggestions.join(' / ')}.` : ''}</p>
          )}
          {teacher && teacher.matched && !teacher.inTimetable && !daily && (
            <p className="timetable-hint">{fr ? 'Cette personne pointe mais ne figure pas dans l’emploi du temps de l’école : aucun cours n’est attendu, donc ni absence ni retard ne peuvent être calculés.' : 'Punches but is not in the school timetable: no lesson is expected.'}{teacher.suggestions?.length ? ` ${fr ? 'Nom possible dans l’EDT' : 'Possible timetable name'} : ${teacher.suggestions.join(' / ')}.` : ''}</p>
          )}
          {teacher && !data.import && <p className="timetable-hint">{fr ? 'Aucun relevé importé pour cette école : importez le fichier de pointeuse depuis la Vue d’ensemble.' : 'No report imported for this school.'}</p>}

          {stats && (
            <>
              <div className="t360-filters" role="group" aria-label={fr ? 'Filtre de statut (s’applique à tous les visuels)' : 'Status filter'}>
                <span className="t360-filter-label">{fr ? 'Filtrer' : 'Filter'}</span>
                <button type="button" aria-pressed={!filter} className={!filter ? 't360-chip-active' : ''} onClick={() => setFilter('')}>{fr ? 'Tous les jours' : 'All days'}</button>
                {FILTERABLE.filter((status) => stats.statusCounts[status]).map((status) => (
                  <button key={status} type="button" aria-pressed={filter === status} className={filter === status ? 't360-chip-active' : ''} onClick={() => setFilter(filter === status ? '' : status)}>
                    <i style={{ background: statusMeta(status).color }} aria-hidden="true">{statusMeta(status).letter}</i>{statusLabel(status, fr)} · {stats.statusCounts[status]}
                  </button>
                ))}
              </div>

              <div className="t360-kpis">
                <Kpi hero icon={TrendingUp} label={fr ? 'Taux de présence' : 'Attendance rate'} value={pct(stats.attendanceRate)} note={fr ? `${stats.attendedDays} / ${stats.courseDays} ${dayWord} · ${stats.evaluatedDays} jours évalués${stats.upcomingDays ? `, ${stats.upcomingDays} à venir` : ''}` : `${stats.attendedDays} / ${stats.courseDays} ${dayWord} · ${stats.evaluatedDays} evaluated`} />
                <Kpi icon={AlarmClock} label={fr ? 'Ponctualité' : 'Punctuality'} value={pct(stats.punctualityRate)} note={teacher.rank ? (fr ? `Rang ${teacher.rank} / ${data.rankedTotal}` : `Rank ${teacher.rank} / ${data.rankedTotal}`) : null} />
                <Kpi icon={CalendarDays} label={fr ? 'Absences' : 'Absences'} value={stats.absences} note={stats.justified ? (fr ? `+ ${stats.justified} justifiée(s)` : `+ ${stats.justified} justified`) : (fr ? 'non justifiées' : 'unjustified')} />
                <Kpi icon={Timer} label={fr ? 'Retards' : 'Late arrivals'} value={stats.lateDays} note={stats.lateDays ? (fr ? `${stats.lateMinutesTotal} min · moy. ${stats.averageLateMinutes} min` : `${stats.lateMinutesTotal} min total`) : (fr ? 'aucun' : 'none')} />
                <Kpi icon={LogIn} label={fr ? 'Arrivée moyenne' : 'Avg arrival'} value={stats.averageArrival || '—'} note={stats.averageMarginMinutes != null ? (fr ? `${Math.round(stats.averageMarginMinutes)} min avant ${startWord}` : `${Math.round(stats.averageMarginMinutes)} min before ${startWord}`) : (fr ? `tolérance ${data.graceMinutes} min après ${startWord}` : `${data.graceMinutes} min grace`)} />
                <Kpi icon={LogOut} label={fr ? 'Départ moyen' : 'Avg departure'} value={stats.averageDeparture || '—'} note={stats.averageWorkedHours != null ? (fr ? `${String(stats.averageWorkedHours).replace('.', ',')} h sur place / jour` : `${stats.averageWorkedHours} h on site`) : null} />
                {(teacher.employment === 'permanent' || stats.overtimeMinutes > 0) && (
                  <Kpi icon={Hourglass} label={fr ? 'Heures supplémentaires' : 'Overtime'} value={overtimeLabel(stats.overtimeMinutes)} note={stats.overtimeDays ? (fr ? `${stats.overtimeDays} jour(s) hors de ses jours contractuels` : `${stats.overtimeDays} day(s) outside work days`) : (fr ? 'aucune ce mois' : 'none this month')} />
                )}
                {teacher.inTimetable && <Kpi icon={Clock3} label={fr ? 'Charge hebdomadaire' : 'Weekly load'} value={`${String(teacher.weeklyHours).replace('.', ',')} h`} note={fr ? `${teacher.weeklyLessons} cours · ${teacher.classes.length} classe(s)` : `${teacher.weeklyLessons} lessons`} />}
              </div>

              <div className="t360-visuals">
                <section className="t360-card">
                  <h3>{fr ? 'Calendrier du mois' : 'Month calendar'}</h3>
                  <MonthCalendar fr={fr} days={days} filter={filter} selected={selectedDay} onSelect={setSelectedDay} tooltip={tooltip} />
                  {selected && <DayDetail fr={fr} day={selected} onClose={() => setSelectedDay('')} />}
                </section>
                <section className="t360-card">
                  <h3>{fr ? 'Répartition des jours' : 'Day breakdown'}</h3>
                  <StatusBreakdown fr={fr} days={days} filter={filter} onFilter={setFilter} tooltip={tooltip} />
                  <h3 className="t360-sub">{fr ? 'Présence par jour de la semaine' : 'Attendance by weekday'}</h3>
                  <WeekdayChart fr={fr} byWeekday={stats.byWeekday} tooltip={tooltip} />
                </section>
              </div>
            </>
          )}

          {teacher && daily && (
            <section className="t360-card t360-card-wide">
              <h3>{fr ? 'Présence attendue' : 'Expected presence'}</h3>
              <p className="t360-empty">{fr ? `Pas d’emploi du temps, la pointeuse fait foi. ${dailyPresenceText(teacher, personnelType, data.dailyStart, fr)} (tolérance ${data.graceMinutes} min) ; un pointage à l’arrivée et un au départ.` : `No timetable: ${dailyPresenceText(teacher, personnelType, data.dailyStart, fr)} (+${data.graceMinutes} min), arrival and departure punches.`}</p>
            </section>
          )}

          {teacher && !daily && (teacher.inTimetable || !teacher.matched) && (
            <section className="t360-card t360-card-wide">
              <h3>{fr ? 'Emploi du temps hebdomadaire' : 'Weekly timetable'}</h3>
              <div className="t360-week">
                {WEEKDAYS.map((day) => (
                  <div key={day} className="t360-week-day">
                    <strong>{WEEKDAY_LONG[day]}</strong>
                    {(data.timetable[day] || []).length
                      ? <ul>{data.timetable[day].map((lesson) => <li key={`${lesson.time}-${lesson.class}`}><span>{lesson.time}</span><b>{lesson.class}</b>{lesson.subject}</li>)}</ul>
                      : <em>{fr ? 'Pas de cours' : 'No lesson'}</em>}
                  </div>
                ))}
              </div>
            </section>
          )}

          {stats && (
            <section className="t360-card t360-card-wide">
              <h3>{fr ? `Détail jour par jour${filter ? ` · ${statusLabel(filter, fr)}` : ''}` : `Daily detail${filter ? ` · ${statusLabel(filter, fr)}` : ''}`} <span className="t360-count">{tableDays.length}</span></h3>
              <div className="table-scroll t360-table-wrap" tabIndex={0} role="region" aria-label="Tableau défilant">
                <table className="t360-table">
                  <thead><tr><th>{fr ? 'Jour' : 'Day'}</th><th>{fr ? 'Cours' : 'Lessons'}</th><th>{fr ? 'Arrivée' : 'Arrival'}</th><th>{fr ? 'Départ' : 'Leave'}</th><th>{fr ? 'Sur place' : 'On site'}</th><th>{fr ? 'Retard' : 'Late'}</th><th>{fr ? 'Heures sup.' : 'Overtime'}</th><th>{fr ? 'Statut' : 'Status'}</th><th>{fr ? 'Justification' : 'Reason'}</th></tr></thead>
                  <tbody>
                    {tableDays.map((day) => (
                      <tr key={day.date} className={selectedDay === day.date ? 't360-row-selected' : ''} onClick={() => setSelectedDay(day.date)} tabIndex={0} aria-selected={selectedDay === day.date} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedDay(day.date) } }}>
                        <td><strong>{formatDayLabel(day.date, fr)}</strong></td>
                        <td>{day.lessons.length ? `${day.lessons.length} · ${day.lessons[0].time.split('-')[0].trim()}` : '—'}</td>
                        <td>{day.firstScan || '—'}</td>
                        <td>{day.lastScan || '—'}</td>
                        <td>{formatDuration(day.workedMinutes)}</td>
                        <td>{day.lateMinutes ? `${day.lateMinutes} min` : '—'}</td>
                        <td>{day.overtimeMinutes > 0 ? overtimeLabel(day.overtimeMinutes) : '—'}</td>
                        <td><StatusPill status={day.status} fr={fr} /></td>
                        <td>{day.reason || '—'}</td>
                      </tr>
                    ))}
                    {!tableDays.length && <tr><td colSpan={9} className="accounts-empty">{fr ? 'Aucun jour pour ce filtre.' : 'No day for this filter.'}</td></tr>}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          <Tooltip tip={tooltip.tip} />
        </div>
      </section>
      {editingStatus && teacher && (
        <EmploymentDialog
          fr={fr}
          personnelType={personnelType}
          person={{
            id: teacher.staffId, name: teacher.name, code: teacher.staffCode, employment: teacher.employment, workDays: teacher.workDays,
            lessonsByDay: Object.fromEntries(Object.entries(data?.timetable || {}).map(([day, lessons]) => [day, lessons.length])),
          }}
          onClose={() => setEditingStatus(false)}
          onSaved={() => { setEditingStatus(false); setReload((value) => value + 1); onChanged?.() }}
        />
      )}
    </div>
  )
}
