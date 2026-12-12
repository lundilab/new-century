import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ChevronLeft, ChevronRight, Fingerprint, LogIn, LogOut, MoveHorizontal, Rows3, Rows4, Search, Table2, UsersRound, X } from 'lucide-react'
import { ShowMore } from './components/ShowMore'
import { StickyScrollbar } from './components/StickyScrollbar'
import { WeekTabs } from './components/WeekTabs'
import { useShowMore } from './hooks/useShowMore'
import { defaultWeek, useWeeks } from './hooks/useWeeks'
import { apiGet } from './api/client'
import { personnelTypesForSchool, personnelTypeLabel } from './utils/personnelTypes'
import { MonthlyPointagesView } from './MonthlyPointages'
import { monthOptions } from './utils/months'
import { END_OF_DAY } from './utils/reportObservations'
import { MonthOptions } from './components/MonthSelect'

const EMPTY_ROWS = []
const DAY_SHORT = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim']
const DAY_SHORT_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const VIEWS = ['month', 'week', 'day']
// Deux badges à moins de 5 min = un seul passage (même règle que le serveur).
const SAME_PASSAGE_MINUTES = 5

function weekday(date) {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
}

function dayLabel(date, fr) {
  return `${(fr ? DAY_SHORT : DAY_SHORT_EN)[weekday(date)]} ${date.slice(8)}`
}

const toMinutes = (clock) => {
  const [hours, minutes] = String(clock).split(':').map(Number)
  return hours * 60 + minutes
}

const normalizeSearch = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase()

// Arrivée attendue au plus tard (repère du filtre « Arrivée après 08:00 » ; pas d'EDT ici).
const LATE_ARRIVAL = '08:00'
// Un seul pointage après cette heure, sans heure d'arrivée (filtre dédié).
const LATE_SINGLE_PUNCH = '15:15'
// Deux pointages consécutifs à moins de 20 min d'écart (ex. 07:30 puis 07:40).
const CLOSE_PUNCH_MINUTES = 20

/* Passages distincts : deux badges à moins de 5 min comptent pour un seul passage. */
function passages(scans) {
  return scans.reduce((list, scan) => (list.length && toMinutes(scan) - toMinutes(list.at(-1)) < SAME_PASSAGE_MINUTES ? list : [...list, scan]), [])
}

/* Lecture d'une journée (fin de journée à partir de END_OF_DAY, comme le module Rapports) :
   none        aucun pointage
   full        arrivée le matin et sortie en fin de journée
   startOnly   arrivée sans heure de fin (un seul passage avant END_OF_DAY)
   endOnly     pointé seulement en fin de journée, sans heure d'arrivée
   earlyLeave  arrivée et sortie, mais sortie avant END_OF_DAY
   + drapeaux  lateArrival (arrivée après LATE_ARRIVAL), multi (3 passages ou plus),
               singleAfter (un seul pointage, après LATE_SINGLE_PUNCH),
               closePunches (deux pointages consécutifs à CLOSE_PUNCH_MINUTES min ou moins). */
function punchDay(scans) {
  if (!scans.length) return { kind: 'none', flags: [], list: [] }
  const list = passages(scans)
  const end = toMinutes(END_OF_DAY)
  const first = toMinutes(list[0])
  let kind = 'full'
  if (first >= end) kind = 'endOnly'
  else if (list.length === 1) kind = 'startOnly'
  else if (toMinutes(list.at(-1)) < end) kind = 'earlyLeave'
  const flags = [kind]
  if (kind !== 'endOnly' && first > toMinutes(LATE_ARRIVAL)) flags.push('lateArrival')
  if (list.length >= 3) flags.push('multi')
  if (list.length === 1 && first > toMinutes(LATE_SINGLE_PUNCH)) flags.push('singleAfter')
  if (scans.some((scan, index) => index > 0 && toMinutes(scan) - toMinutes(scans[index - 1]) <= CLOSE_PUNCH_MINUTES)) flags.push('closePunches')
  return { kind, flags, list }
}

/* Filtres du personnel : une personne est retenue si au moins un jour affiché est dans le cas
   (« Sans pointage » : aucun pointage sur tous les jours ouvrés affichés). */
const FILTERS = [
  ['all', 'Tous', 'All'],
  ['none', 'Sans pointage', 'No punch at all'],
  ['startOnly', 'Arrivée sans fin', 'Arrival, no end'],
  ['endOnly', 'Fin sans arrivée', 'End, no arrival'],
  ['earlyLeave', `Parti avant ${END_OF_DAY}`, `Left before ${END_OF_DAY}`],
  ['lateArrival', `Arrivée après ${LATE_ARRIVAL}`, `Arrived after ${LATE_ARRIVAL}`],
  ['multi', 'Plusieurs passages', 'Several passages'],
  ['singleAfter', `Pointé 1 fois après ${LATE_SINGLE_PUNCH}`, `Punched once after ${LATE_SINGLE_PUNCH}`],
  ['closePunches', `2 pointages en ${CLOSE_PUNCH_MINUTES} min`, `2 punches within ${CLOSE_PUNCH_MINUTES} min`],
]

/* Style de chaque cas (pastille, légende, bilan) : toujours avec un libellé, jamais la couleur seule. */
const KIND_STYLES = {
  full: { box: 'bg-emerald-50 text-emerald-900 ring-emerald-200', label: ['Arrivée → fin', 'Arrival → end'] },
  startOnly: { box: 'bg-amber-50 text-amber-900 ring-amber-300', label: ['sans fin', 'no end'] },
  endOnly: { box: 'bg-violet-50 text-violet-900 ring-violet-300', label: ['sans arrivée', 'no arrival'] },
  earlyLeave: { box: 'bg-sky-50 text-sky-900 ring-sky-300', label: ['parti tôt', 'left early'] },
}

const segmentClass = (active) => `inline-flex min-h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors ${active ? 'bg-white text-ink shadow-sm' : 'text-muted hover:text-ink'}`
const chipClass = (active) => `inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors ${active ? 'border-primary bg-primary text-white' : 'border-line bg-white text-muted hover:border-primary/40 hover:text-ink'}`
const iconButtonClass = 'grid size-8 place-items-center rounded-md border border-line bg-white text-muted transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-40'

/* Cellule d'un jour. Filtre actif : les jours qui ne sont pas dans le cas sont estompés. */
function PunchCell({ scans, date, upcoming, compact, fr, highlight }) {
  const sunday = weekday(date) === 6
  const saturday = weekday(date) === 5
  const base = `border-b border-r border-line/70 px-1.5 py-1 text-center align-middle tabular-nums ${sunday ? 'bg-slate-100/80' : saturday ? 'bg-slate-50' : ''}`
  if (upcoming) return <td className={`${base} bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(148,163,184,.12)_6px_12px)] text-slate-300`} title={fr ? 'Pas encore couvert par le fichier' : 'Not covered yet'}>·</td>
  const day = punchDay(scans)
  const title = scans.length ? scans.join(' · ') : (fr ? 'Aucun pointage' : 'No punch')
  const dimmed = highlight && highlight !== 'all' && highlight !== 'none' && !day.flags.includes(highlight)
  if (day.kind === 'none') {
    return <td className={`${base} ${highlight === 'none' && !sunday ? 'bg-rose-50/70 text-rose-300' : 'text-slate-300'}`} title={title}>{sunday ? '' : '—'}</td>
  }
  const style = KIND_STYLES[day.kind]
  const late = day.flags.includes('lateArrival')
  const extra = day.list.length - (day.kind === 'full' || day.kind === 'earlyLeave' ? 2 : 1)
  return (
    <td className={`${base} transition-opacity ${dimmed ? 'opacity-30' : ''}`} title={title}>
      <span className={`inline-flex min-w-12 flex-col items-center rounded-md px-1.5 py-0.5 ring-1 ${style.box} ${highlight === day.kind || day.flags.includes(highlight) ? 'ring-2' : ''}`}>
        <span className={`text-[12px] font-semibold ${late ? 'text-rose-600' : ''}`}>{day.kind === 'endOnly' ? day.list.at(-1) : day.list[0]}</span>
        {!compact && (day.kind === 'full' || day.kind === 'earlyLeave') && <span className="text-[11px] opacity-80">{day.list.at(-1)}</span>}
        {!compact && day.kind !== 'full' && <span className="text-[9px] font-semibold uppercase tracking-wide">{style.label[fr ? 0 : 1]}</span>}
        {!compact && extra > 0 && <span className="text-[9px] font-medium opacity-70">+{extra} {fr ? 'passage(s)' : 'more'}</span>}
        {!compact && day.flags.includes('closePunches') && <span className="text-[9px] font-semibold text-fuchsia-700">≤ {CLOSE_PUNCH_MINUTES} min</span>}
      </span>
    </td>
  )
}

/* Module Pointeuses : cellules du fichier source, lisibles par période (mois, semaine, jour). */
export function AttendanceWeeksView({ language, school, initialMonth = '', initialPersonnelType = 'collaborator' }) {
  const fr = language !== 'en'
  // Mois global (Vue d'ensemble) au départ ; un changement ici reste local au module.
  const [month, setMonth] = useState(initialMonth)
  const [selected, setSelected] = useState(null)
  const [view, setView] = useState('week')
  const [personnelType, setPersonnelType] = useState(initialPersonnelType)
  const [monthlyMode, setMonthlyMode] = useState(false)
  const [selectedDay, setSelectedDay] = useState('')
  const [query, setQuery] = useState('')
  const [rowFilter, setRowFilter] = useState('all')
  const [compact, setCompact] = useState(false)
  // Tableau large : sa barre horizontale est doublée d'une barre collée en bas de l'écran.
  const tableScrollRef = useRef(null)
  const [rawReportState, setRawReportState] = useState({ id: null, report: null, error: '' })
  const { data, loading, error } = useWeeks('attendance', school, month, 0, personnelType)
  const weeks = useMemo(() => data?.weeks ?? [], [data])
  const weekIndex = weeks.some((week) => week.index === selected) ? selected : defaultWeek(weeks)
  const week = weeks.find((item) => item.index === weekIndex)
  const cutoff = data?.import?.evaluatedUntil || ''

  useEffect(() => {
    if (!data?.import?.id) return undefined
    let cancelled = false
    apiGet(`/api/rh/weekly-imports/${data.import.id}/`)
      .then((report) => { if (!cancelled) setRawReportState({ id: data.import.id, report, error: '' }) })
      .catch((err) => { if (!cancelled) setRawReportState({ id: data.import.id, report: null, error: err.message }) })
    return () => { cancelled = true }
  }, [data?.import?.id])

  const rawReport = rawReportState.id === data?.import?.id ? rawReportState.report : null
  const rawError = rawReportState.id === data?.import?.id ? rawReportState.error : ''
  const rows = rawReport?.rows ?? EMPTY_ROWS
  const monthDates = useMemo(
    () => [...new Set(rows.flatMap((person) => person.days.map((item) => item.date)))].sort(),
    [rows],
  )
  const weekDates = monthDates.filter((date) => date >= (week?.start || '') && date <= (week?.end || ''))
  const visibleDates = view === 'month' ? monthDates : weekDates
  const dayDate = visibleDates.includes(selectedDay) ? selectedDay : visibleDates.at(-1) || ''
  const displayedDates = useMemo(() => (view === 'day' ? (dayDate ? [dayDate] : []) : visibleDates), [view, dayDate, visibleDates])
  const isUpcoming = (date) => Boolean(cutoff) && date > cutoff

  // Bilan par personne sur les jours affichés : jours ouvrés évalués (hors dimanche), pointés, pointés une fois.
  const people = useMemo(() => rows.map((person) => {
    const byDate = new Map(person.days.map((item) => [item.date, item.scans || []]))
    const workdays = displayedDates.filter((date) => weekday(date) !== 6 && !(cutoff && date > cutoff))
    const read = workdays.map((date) => punchDay(byDate.get(date) || []))
    const daysWith = (flag) => read.filter((day) => day.flags.includes(flag)).length
    const punched = read.filter((day) => day.kind !== 'none').length
    return {
      ...person,
      byDate,
      workdays: workdays.length,
      punched,
      // Aucun pointage sur tous les jours ouvrés affichés.
      none: workdays.length > 0 && !punched ? 1 : 0,
      ...Object.fromEntries(['startOnly', 'endOnly', 'earlyLeave', 'lateArrival', 'multi', 'singleAfter', 'closePunches'].map((flag) => [flag, daysWith(flag)])),
    }
  }), [rows, displayedDates, cutoff])

  const counts = Object.fromEntries(FILTERS.map(([value]) => [value, value === 'all' ? people.length : people.filter((person) => person[value] > 0).length]))
  const visibleRows = useMemo(() => {
    const needle = normalizeSearch(query.trim())
    return people
      .filter((person) => rowFilter === 'all' || person[rowFilter] > 0)
      .filter((person) => !needle || normalizeSearch(`${person.name} ${person.code}`).includes(needle))
  }, [people, query, rowFilter])
  const pager = useShowMore(visibleRows, 50, `${school}|${month}|${weekIndex}|${view}|${dayDate}|${query}|${rowFilter}`)
  const totals = useMemo(() => {
    const workdays = people.reduce((sum, person) => sum + person.workdays, 0)
    const punched = people.reduce((sum, person) => sum + person.punched, 0)
    const days = (flag) => people.reduce((sum, person) => sum + person[flag], 0)
    return { workdays, punched, startOnly: days('startOnly'), endOnly: days('endOnly'), rate: workdays ? Math.round(punched / workdays * 1000) / 10 : null }
  }, [people])

  function openDay(date) {
    const target = weeks.find((item) => date >= item.start && date <= item.end)
    if (target) setSelected(target.index)
    setSelectedDay(date)
    setView('day')
  }

  function stepDay(offset) {
    const index = monthDates.indexOf(dayDate) + offset
    if (index >= 0 && index < monthDates.length) openDay(monthDates[index])
  }

  const title = view === 'month'
    ? (fr ? `Relevé mensuel · ${monthDates.length} jours` : `Monthly report · ${monthDates.length} days`)
    : view === 'week' ? (fr ? `Semaine ${weekIndex}` : `Week ${weekIndex}`) : dayDate ? dayLabel(dayDate, fr) : (fr ? 'Aucun jour' : 'No day')

  if (monthlyMode) {
    return (
      <div className="view-stack">
        <section className="panel flex flex-wrap items-center gap-3">
          <button type="button" className="secondary-button" onClick={() => setMonthlyMode(false)}>
            <ChevronLeft size={15} />{fr ? 'Vue par semaine' : 'Weekly view'}
          </button>
          {school && (
            <label className="flex items-center gap-2 text-xs font-semibold text-muted">
              <span>{fr ? 'Catégorie' : 'Category'}</span>
              <select
                className="h-8 rounded-md border border-line bg-white px-2 text-xs text-ink"
                aria-label={fr ? 'Catégorie' : 'Category'}
                value={personnelType}
                onChange={(event) => setPersonnelType(event.target.value)}
              >
                {personnelTypesForSchool(school).map(({ value }) => (
                  <option key={value} value={value}>{personnelTypeLabel(value, fr)}</option>
                ))}
              </select>
            </label>
          )}
        </section>
        <MonthlyPointagesView
          language={language}
          school={school}
          initialMonth={initialMonth}
          personnelType={['NCBS', 'NCIIBS'].includes(school) ? personnelType : ''}
        />
      </div>
    )
  }

  return (
    <div className={`view-stack ${loading && data ? 'opacity-60 transition-opacity' : ''}`}>
      <section className="panel flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 text-xs text-muted">
          {data?.import
            ? <span>{school} · {fr ? 'relevé' : 'report'} <b className="text-ink">{data.import.month}</b> · v{data.import.version} · <b className="text-ink">{data.import.filename}</b>{cutoff && <> · {fr ? 'couvert jusqu’au' : 'covered until'} <b className="text-ink">{cutoff.split('-').reverse().join('/')}</b></>}</span>
            : !loading && <span className="inline-flex items-center gap-1.5 text-amber-700"><AlertTriangle size={14} />{fr ? `Aucun relevé importé pour ${school} : importez-le depuis la Vue d’ensemble.` : `No report for ${school}.`}</span>}
        </div>
        {monthOptions(month, data?.months).length > 0 && (
          <label className="flex items-center gap-2 text-xs font-semibold text-muted"><span>{fr ? 'Mois' : 'Month'}</span>
            <select className="h-8 rounded-md border border-line bg-white px-2 text-xs text-ink" aria-label={fr ? 'Mois' : 'Month'} value={month || data.import?.month || ''} onChange={(event) => { setMonth(event.target.value); setSelected(null); setSelectedDay('') }}>
              <MonthOptions months={monthOptions(month, data?.months)} fr={fr} />
            </select>
          </label>
        )}
        {school && (
          <label className="flex items-center gap-2 text-xs font-semibold text-muted"><span>{fr ? 'Catégorie' : 'Category'}</span>
            <select className="h-8 rounded-md border border-line bg-white px-2 text-xs text-ink" aria-label={fr ? 'Catégorie' : 'Category'} value={personnelType} onChange={(event) => { setPersonnelType(event.target.value); setMonth(initialMonth); setSelected(null); setSelectedDay('') }}>
              {personnelTypesForSchool(school).map(({ value }) => <option key={value} value={value}>{personnelTypeLabel(value, fr)}</option>)}
            </select>
          </label>
        )}
        <button type="button" className="secondary-button" onClick={() => setMonthlyMode(true)}>
          <Table2 size={15} />{fr ? 'Tableau mensuel complet' : 'Full monthly table'}
        </button>
      </section>

      {error && <p className="app-error" role="alert">{error}</p>}
      {rawError && <p className="app-error" role="alert">{rawError}</p>}
      {(loading || (data?.import && !rawReport && !rawError)) && <section className="panel tt-loading" aria-busy="true"><span className="tt-skeleton" /><span className="tt-skeleton" /><span className="tt-skeleton" /></section>}

      {data?.import && (
        <>
          <section className="panel flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex rounded-lg bg-slate-100 p-1" role="group" aria-label={fr ? 'Période' : 'Period'}>
                {VIEWS.map((item) => (
                  <button key={item} type="button" aria-pressed={view === item} className={segmentClass(view === item)} onClick={() => setView(item)}>
                    {item === 'month' ? (fr ? 'Mois' : 'Month') : item === 'week' ? (fr ? 'Semaine' : 'Week') : (fr ? 'Jour' : 'Day')}
                  </button>
                ))}
              </div>
              {view === 'day' && dayDate && (
                <div className="inline-flex items-center gap-2">
                  <button type="button" className={iconButtonClass} disabled={monthDates.indexOf(dayDate) <= 0} onClick={() => stepDay(-1)} aria-label={fr ? 'Jour précédent' : 'Previous day'}><ChevronLeft size={16} /></button>
                  <span className="min-w-28 text-center text-sm font-semibold text-ink">{dayDate.split('-').reverse().join('/')}</span>
                  <button type="button" className={iconButtonClass} disabled={monthDates.indexOf(dayDate) >= monthDates.length - 1} onClick={() => stepDay(1)} aria-label={fr ? 'Jour suivant' : 'Next day'}><ChevronRight size={16} /></button>
                </div>
              )}
            </div>
            {view !== 'month' && weeks.length > 0 && <WeekTabs weeks={weeks} active={weekIndex} onChange={(index) => { setSelected(index); setSelectedDay('') }} fr={fr} />}
            {view === 'day' && weekDates.length > 0 && (
              <nav className="flex flex-wrap gap-1.5" aria-label={fr ? 'Jours de la semaine' : 'Days of the week'}>
                {weekDates.map((date) => (
                  <button key={date} type="button" aria-pressed={date === dayDate} className={chipClass(date === dayDate)} onClick={() => setSelectedDay(date)}>
                    {dayLabel(date, fr)}
                  </button>
                ))}
              </nav>
            )}
          </section>

          {week?.state === 'upcoming' && view !== 'month' && <p className="timetable-hint">{fr ? 'Semaine à venir : le fichier de pointage ne la couvre pas encore.' : 'Upcoming week: not covered by the punch file yet.'}</p>}

          {rawReport && (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {[
                  [UsersRound, fr ? 'Personnes' : 'People', people.length, fr ? 'dans le relevé' : 'in the report'],
                  [Fingerprint, fr ? 'Jours pointés' : 'Days punched', totals.rate == null ? '—' : `${String(totals.rate).replace('.', ',')} %`, fr ? `${totals.punched} / ${totals.workdays} jours ouvrés` : `${totals.punched} / ${totals.workdays} workdays`],
                  [LogIn, fr ? 'Arrivée sans fin' : 'Arrival, no end', totals.startOnly, fr ? 'jour(s) sans heure de sortie' : 'day(s) without exit time'],
                  [LogOut, fr ? 'Fin sans arrivée' : 'End, no arrival', totals.endOnly, fr ? `jour(s) pointés seulement après ${END_OF_DAY}` : `day(s) punched only after ${END_OF_DAY}`],
                ].map(([Icon, label, value, hint]) => (
                  <div key={label} className="rounded-lg border border-line bg-white/90 px-4 py-3 shadow-sm">
                    <span className="flex items-center gap-2 text-xs font-medium text-muted"><Icon size={14} className="text-primary" />{label}</span>
                    <strong className="mt-1 block text-2xl font-semibold text-ink tabular-nums">{value}</strong>
                    <small className="text-[11px] text-muted">{hint}</small>
                  </div>
                ))}
              </div>

              <section className="panel !p-0 overflow-clip">
                <div className="border-b border-line px-4 py-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <strong className="text-sm font-semibold text-ink">{title}</strong>
                    <div className="inline-flex rounded-lg bg-slate-100 p-1" role="group" aria-label={fr ? 'Densité' : 'Density'}>
                      <button type="button" aria-pressed={!compact} className={segmentClass(!compact)} onClick={() => setCompact(false)} title={fr ? 'Arrivée et départ' : 'Arrival and departure'}><Rows3 size={14} />{fr ? 'Détaillé' : 'Detailed'}</button>
                      <button type="button" aria-pressed={compact} className={segmentClass(compact)} onClick={() => setCompact(true)} title={fr ? 'Arrivée seulement' : 'Arrival only'}><Rows4 size={14} />{fr ? 'Compact' : 'Compact'}</button>
                    </div>
                  </div>
                  <div className="mt-4">
                    <label className="group flex min-h-12 w-full items-center gap-3 rounded-xl border border-line bg-white px-3 shadow-sm transition-all focus-within:border-primary focus-within:ring-4 focus-within:ring-emerald-100 sm:px-4">
                      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-emerald-50 text-primary transition-colors group-focus-within:bg-primary group-focus-within:text-white">
                        <Search size={17} aria-hidden="true" />
                      </span>
                      <input className="h-10 w-full min-w-0 border-0 bg-transparent text-sm text-ink outline-none placeholder:text-slate-400 focus:ring-0" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Nom ou code collaborateur…' : 'Staff name or code…'} aria-label={fr ? 'Rechercher dans les pointeuses' : 'Search punch records'} aria-describedby="attendance-search-hint" />
                      {query && <button type="button" className="grid size-8 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-slate-100 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary" onClick={() => setQuery('')} aria-label={fr ? 'Effacer la recherche' : 'Clear search'}><X size={16} /></button>}
                    </label>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-muted">
                      <span id="attendance-search-hint">{fr ? 'Recherche ciblée par nom ou code, sans tenir compte des accents.' : 'Search by staff name or code; accents are ignored.'}</span>
                      <span role="status" aria-live="polite" className="font-medium tabular-nums text-ink">{fr ? `${visibleRows.length} résultat${visibleRows.length > 1 ? 's' : ''} sur ${people.length}` : `${visibleRows.length} result${visibleRows.length === 1 ? '' : 's'} of ${people.length}`}</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5 border-b border-line bg-slate-50/60 px-4 py-2.5" role="group" aria-label={fr ? 'Filtrer le personnel' : 'Filter staff'}>
                  {FILTERS.map(([value, labelFr, labelEn]) => (
                    <button key={value} type="button" aria-pressed={rowFilter === value} disabled={value !== 'all' && !counts[value]} className={`${chipClass(rowFilter === value)} disabled:cursor-not-allowed disabled:opacity-40`} onClick={() => setRowFilter(value)}>
                      {KIND_STYLES[value] && <i aria-hidden="true" className={`size-2.5 rounded-full ring-1 ${KIND_STYLES[value].box}`} />}
                      {fr ? labelFr : labelEn} · {counts[value]}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-[11px] text-muted">
                  <span className="inline-flex items-center gap-1.5"><MoveHorizontal size={14} className="text-primary" />{fr ? 'Faites défiler horizontalement pour voir tous les jours ; le personnel reste visible à gauche.' : 'Scroll horizontally to see every day; staff names stay visible on the left.'}</span>
                  {Object.entries(KIND_STYLES).map(([kind, style]) => <span key={kind} className="inline-flex items-center gap-1.5"><i className={`size-3 rounded-sm ring-1 ${style.box}`} />{style.label[fr ? 0 : 1]}</span>)}
                  <span className="inline-flex items-center gap-1.5"><b className="font-semibold text-rose-600">07:58</b>{fr ? `arrivée après ${LATE_ARRIVAL}` : `arrival after ${LATE_ARRIVAL}`}</span>
                  <span className="inline-flex items-center gap-1.5"><b className="font-semibold text-slate-400">—</b>{fr ? 'Aucun pointage' : 'No punch'}</span>
                  <span className="inline-flex items-center gap-1.5"><i className="size-3 rounded-sm bg-slate-100 ring-1 ring-slate-200" />{fr ? 'Week-end' : 'Weekend'}</span>
                  {view !== 'day' && <span>{fr ? 'Cliquez sur un jour pour l’ouvrir.' : 'Click a day to open it.'}</span>}
                </div>

                <div ref={tableScrollRef} className="max-h-[70vh] overflow-auto overscroll-contain border-t border-line" tabIndex={0} role="region" aria-label={fr ? 'Relevé de pointage importé' : 'Imported punch report'}>
                  <table className="w-max min-w-full border-separate border-spacing-0 text-xs">
                    <thead>
                      <tr>
                        <th className="sticky top-0 left-0 z-30 min-w-32 sm:min-w-52 border-b border-r border-line bg-slate-50 px-3 py-2 text-left text-[11px] font-semibold tracking-normal text-muted normal-case">{fr ? 'Personnel' : 'Staff'}</th>
                        {displayedDates.map((date) => {
                          const sunday = weekday(date) === 6
                          return (
                            <th key={date} scope="col" className={`sticky top-0 z-20 h-auto min-w-16 border-b border-r border-line px-1 py-1 text-center font-normal normal-case tracking-normal ${sunday ? 'bg-slate-200/80' : 'bg-slate-50'} ${isUpcoming(date) ? 'text-slate-400' : 'text-muted'}`}>
                              {view === 'day'
                                ? <span className="block px-2 py-1 text-[11px] font-semibold">{dayLabel(date, fr)}</span>
                                : <button type="button" className="flex w-full flex-col items-center rounded px-1 py-0.5 hover:bg-white hover:text-ink" onClick={() => openDay(date)} title={fr ? 'Ouvrir ce jour' : 'Open this day'}>
                                  <span className="text-[10px] uppercase">{(fr ? DAY_SHORT : DAY_SHORT_EN)[weekday(date)]}</span>{' '}
                                  <span className="text-sm font-semibold text-ink">{date.slice(8)}</span>
                                </button>}
                            </th>
                          )
                        })}
                        <th className="sticky top-0 z-30 min-w-36 sm:right-0 border-b border-l border-line bg-slate-50 px-3 py-2 text-left text-[11px] font-semibold tracking-normal text-muted normal-case">{fr ? 'Bilan' : 'Summary'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pager.visible.map((person) => {
                        const rate = person.workdays ? Math.round(person.punched / person.workdays * 100) : null
                        return (
                          <tr key={person.code} className="group">
                            <th scope="row" className="sticky left-0 z-10 h-auto border-b border-r border-line bg-white px-2 sm:px-3 py-1.5 text-left font-normal normal-case tracking-normal whitespace-normal group-hover:bg-slate-50">
                              <strong className="block text-xs font-semibold text-ink">{person.code}</strong>
                              <small className="block max-w-28 truncate sm:max-w-48 text-[11px] text-muted" title={person.name}>{person.name}</small>
                            </th>
                            {displayedDates.map((date) => (
                              <PunchCell key={date} date={date} scans={person.byDate.get(date) || []} upcoming={isUpcoming(date)} compact={compact} fr={fr} highlight={rowFilter} />
                            ))}
                            <td className="z-10 h-auto border-b border-l sm:sticky sm:right-0 border-line bg-white px-3 py-1.5 group-hover:bg-slate-50">
                              <span className="block text-xs font-semibold text-ink tabular-nums">{person.punched}/{person.workdays} {fr ? 'j.' : 'd.'}</span>
                              <span className="mt-1 block h-1.5 w-20 overflow-hidden rounded-full bg-slate-100"><span className="block h-full rounded-full bg-primary" style={{ width: `${rate ?? 0}%` }} /></span>
                              <span className="mt-1 flex flex-wrap gap-1">
                                {['startOnly', 'endOnly', 'earlyLeave'].filter((kind) => person[kind]).map((kind) => (
                                  <span key={kind} className={`rounded px-1 text-[9px] font-semibold ring-1 ${KIND_STYLES[kind].box}`} title={KIND_STYLES[kind].label[fr ? 0 : 1]}>{person[kind]} {KIND_STYLES[kind].label[fr ? 0 : 1]}</span>
                                ))}
                              </span>
                            </td>
                          </tr>
                        )
                      })}
                      {!pager.visible.length && <tr><td colSpan={displayedDates.length + 2} className="px-4 py-8 text-center text-sm text-muted">{rows.length ? (fr ? 'Aucune personne ne correspond.' : 'No one matches.') : (fr ? 'Aucun collaborateur dans ce relevé.' : 'No staff in this report.')}</td></tr>}
                    </tbody>
                  </table>
                </div>
                <StickyScrollbar targetRef={tableScrollRef} />
                <div className="px-4 pb-3"><ShowMore pager={pager} fr={fr} /></div>
              </section>
            </>
          )}
        </>
      )}
    </div>
  )
}
