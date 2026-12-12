import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CalendarDays, Clock3, LineChart, Maximize2, Printer, Search, UserSearch, UserX, UsersRound, X } from 'lucide-react'
import { apiGet } from './api/client'
import { EmploymentBadge } from './EmploymentPanel'
import { PersonnelTypePicker } from './components/PersonnelTypePicker'
import { PersonOverview } from './components/PersonOverview'
import { SpecialDaysCalendar } from './components/SpecialDaysCalendar'
import { ShowMore } from './components/ShowMore'
import { useShowMore } from './hooks/useShowMore'
import { hasEmploymentStatus, personnelTypeLabel, readStoredPersonnelType, storePersonnelType } from './utils/personnelTypes'
import { OFFICIAL_DEPARTMENTS } from './utils/school'
import { monthOptions } from './utils/months'
import { printHtml } from './utils/timetablePrint'
import { buildFollowUpSummaryHtml } from './utils/followUpPdf'
import { MonthOptions } from './components/MonthSelect'

/* Segments de l'évolution (jours attendus = 100 %), dans l'ordre d'empilement.
   Couleurs validées (daltonisme, séparation) ; libellés toujours affichés. */
const SEGMENTS = [
  { key: 'onTime', fr: 'Présent à l’heure', en: 'On time', color: '#1f8a5c' },
  { key: 'late', fr: 'Retard', en: 'Late', color: '#c98a12' },
  { key: 'absent', fr: 'Absence', en: 'Absence', color: '#c24141' },
  { key: 'justified', fr: 'Absence justifiée', en: 'Justified', color: '#5b7fc7' },
]
const VIEWS = [
  ['absences', 'Absences', 'Absences', UserX],
  ['lates', 'Retards', 'Late arrivals', Clock3],
  ['all', 'Tout le personnel', 'All staff', UsersRound],
]
const shortDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
const percent = (value) => (value == null ? '—' : `${String(value).replace('.', ',')} %`)
const yearLabel = (year) => `${year}–${year + 1}`

function segmentValues(counts) {
  const total = counts.expected || 0
  const share = (value) => (total ? (value / total) * 100 : 0)
  return {
    onTime: share(counts.present - counts.late),
    late: share(counts.late),
    absent: share(counts.absent),
    justified: share(counts.justified),
  }
}

function bucketLabel(bucket, period, fr) {
  if (period === 'year' && /^\d{4}-\d{2}$/.test(bucket.key)) {
    const [year, month] = bucket.key.split('-').map(Number)
    return new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-US', { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1))) + ` ${String(year).slice(2)}`
  }
  return bucket.label
}

function bucketRange(bucket, period) {
  return period === 'year' ? bucket.key : `${shortDate(bucket.start)} → ${shortDate(bucket.end)}`
}

/* Évolution : une barre 100 % empilée par semaine (mois) ou par mois (année). */
function EvolutionChart({ buckets, period, fr }) {
  const [hover, setHover] = useState(null)
  // Année : les 12 mois sont affichés (barre vide si aucun relevé), pour situer la période.
  const shown = buckets
  if (!shown.some((bucket) => bucket.expected)) return <p className="timetable-hint">{fr ? 'Aucune donnée sur cette période.' : 'No data for this period.'}</p>
  const active = shown.find((bucket) => bucket.key === hover)
  return (
    <div className="fu-chart">
      <ul className="fu-legend" aria-label={fr ? 'Légende' : 'Legend'}>
        {SEGMENTS.map((segment) => <li key={segment.key}><i style={{ background: segment.color }} aria-hidden="true" />{fr ? segment.fr : segment.en}</li>)}
      </ul>
      <div className="fu-bars" onMouseLeave={() => setHover(null)}>
        {shown.map((bucket) => {
          const values = segmentValues(bucket)
          return (
            <button
              key={bucket.key}
              type="button"
              className={`fu-bar ${hover === bucket.key ? 'fu-bar-active' : ''}`}
              onMouseEnter={() => setHover(bucket.key)}
              onFocus={() => setHover(bucket.key)}
              onBlur={() => setHover(null)}
              aria-label={`${bucketLabel(bucket, period, fr)} : ${fr ? 'présence' : 'attendance'} ${percent(bucket.presenceRate)}, ${fr ? 'retard' : 'late'} ${percent(bucket.lateRate)}, ${fr ? 'absence' : 'absence'} ${percent(bucket.absenceRate)}`}
            >
              <span className="fu-bar-value">{bucket.expected ? percent(bucket.presenceRate) : '—'}</span>
              <span className="fu-bar-track">
                {bucket.expected
                  ? SEGMENTS.map((segment) => values[segment.key] > 0 && <span key={segment.key} className="fu-bar-segment" style={{ height: `${values[segment.key]}%`, background: segment.color }} />)
                  : <span className="fu-bar-empty" />}
              </span>
              <span className="fu-bar-label">{bucketLabel(bucket, period, fr)}</span>
            </button>
          )
        })}
      </div>
      <p className="fu-tooltip" role="status">
        {active ? <>
          <b>{bucketLabel(active, period, fr)}</b> · {bucketRange(active, period)} · {active.expected} {fr ? 'jour(s) attendu(s)' : 'expected day(s)'} ·{' '}
          {fr ? 'présence' : 'attendance'} <b>{percent(active.presenceRate)}</b> · {fr ? 'retard' : 'late'} <b>{percent(active.lateRate)}</b> ({active.late}) · {fr ? 'absence' : 'absence'} <b>{percent(active.absenceRate)}</b> ({active.absent}){active.justified ? ` · ${fr ? 'justifiées' : 'justified'} ${active.justified}` : ''}
        </> : (fr ? 'Survolez une barre pour le détail. Hauteur = 100 % des jours où une présence était attendue.' : 'Hover a bar for details.')}
      </p>
      <details className="fu-data">
        <summary>{fr ? 'Voir les données' : 'Show data'}</summary>
        <div className="table-scroll" tabIndex={0}>
          <table>
            <thead><tr><th>{period === 'year' ? (fr ? 'Mois' : 'Month') : (fr ? 'Semaine' : 'Week')}</th><th>{fr ? 'Jours attendus' : 'Expected'}</th><th>{fr ? 'Présence' : 'Attendance'}</th><th>{fr ? 'Retards' : 'Late'}</th><th>{fr ? 'Absences' : 'Absences'}</th><th>{fr ? 'Justifiées' : 'Justified'}</th></tr></thead>
            <tbody>{shown.map((bucket) => <tr key={bucket.key}><td>{bucketLabel(bucket, period, fr)} <small>{bucketRange(bucket, period)}</small></td><td>{bucket.expected}</td><td>{percent(bucket.presenceRate)}</td><td>{bucket.late} · {percent(bucket.lateRate)}</td><td>{bucket.absent} · {percent(bucket.absenceRate)}</td><td>{bucket.justified}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

function RateLine({ label, value, count, color }) {
  return (
    <div className="fu-rate">
      <span className="fu-rate-head"><span>{label}</span><strong>{percent(value)}</strong></span>
      <span className="fu-rate-track"><span style={{ width: `${value ?? 0}%`, background: color }} /></span>
      <small>{count}</small>
    </div>
  )
}

/* Fiche à côté du tableau : pourcentages de présence / absence / retard. */
function PersonPanel({ person, buckets, period, lateMinutes, withStatus, personnelType, fr, onClose, onOverview }) {
  return (
    <aside className="panel fu-person" aria-label={fr ? `Suivi de ${person.name}` : `${person.name} follow-up`}>
      <div className="fu-person-head">
        <div><h3>{person.name}</h3><small>{person.staffCode}</small>{withStatus && <EmploymentBadge value={person.employment} workDays={person.workDays} fr={fr} personnelType={personnelType} />}</div>
        <button type="button" className="icon-button" aria-label={fr ? 'Fermer la fiche' : 'Close'} onClick={onClose}><X size={16} /></button>
      </div>
      <p className="fu-person-base">{person.expected} {fr ? 'jour(s) où une présence était attendue' : 'expected day(s)'}</p>
      <button type="button" className="primary-button justify-center" onClick={onOverview}><Maximize2 size={15} />{fr ? 'Vue globale' : 'Full overview'}</button>
      <RateLine label={fr ? 'Présence' : 'Attendance'} value={person.presenceRate} count={fr ? `${person.present} jour(s) présent(e)` : `${person.present} day(s)`} color={SEGMENTS[0].color} />
      <RateLine label={fr ? 'Absence' : 'Absence'} value={person.absenceRate} count={fr ? `${person.absent} absence(s) non justifiée(s)${person.justified ? ` · ${person.justified} justifiée(s)` : ''}` : `${person.absent} absence(s)`} color={SEGMENTS[2].color} />
      <RateLine label={fr ? 'Retard' : 'Late'} value={person.lateRate} count={fr ? `${person.late} retard(s) de plus de ${lateMinutes} min · ${person.lateMinutes} min au total` : `${person.late} late arrival(s)`} color={SEGMENTS[1].color} />
      <h4>{period === 'year' ? (fr ? 'Évolution mois par mois' : 'Month by month') : (fr ? 'Évolution semaine par semaine' : 'Week by week')}</h4>
      <table className="fu-person-table">
        <thead><tr><th>{period === 'year' ? (fr ? 'Mois' : 'Month') : (fr ? 'Sem.' : 'Wk')}</th><th>{fr ? 'Prés.' : 'Att.'}</th><th>{fr ? 'Abs.' : 'Abs.'}</th><th>{fr ? 'Ret.' : 'Late'}</th></tr></thead>
        <tbody>
          {buckets.filter((bucket) => person.buckets[bucket.key]).map((bucket) => {
            const counts = person.buckets[bucket.key]
            return <tr key={bucket.key}><td>{bucketLabel(bucket, period, fr)}</td><td>{percent(counts.presenceRate)}</td><td>{counts.absent ? `${counts.absent} · ${percent(counts.absenceRate)}` : '—'}</td><td>{counts.late ? `${counts.late} · ${percent(counts.lateRate)}` : '—'}</td></tr>
          })}
        </tbody>
      </table>
      {person.absences.length > 0 && <><h4>{fr ? 'Dates d’absence' : 'Absence dates'}</h4><p className="fu-dates">{person.absences.map((item) => shortDate(item.date)).join(', ')}</p></>}
      {person.lates.length > 0 && <><h4>{fr ? 'Dates de retard' : 'Late dates'}</h4><ul className="fu-late-list">{person.lates.map((item) => <li key={item.date}><b>{shortDate(item.date)}</b> {fr ? 'arrivé' : 'arrived'} {item.arrival} ({fr ? 'attendu' : 'expected'} {item.expectedAt || '—'}) · +{item.minutes} min</li>)}</ul></>}
    </aside>
  )
}

/* Recherche d'une personne du suivi (nom ou code) : la choisir ouvre sa vue globale. */
function StaffSearch({ staff, fr, onPick }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const needle = query.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
  const results = useMemo(() => {
    const plain = (value) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    return (needle ? staff.filter((person) => plain(`${person.name} ${person.staffCode}`).includes(needle)) : staff).slice(0, 8)
  }, [staff, needle])
  function pick(person) {
    onPick(person.staffCode)
    setQuery(person.name)
    setOpen(false)
  }
  return (
    <div className="relative w-full max-w-xl" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
      <label className="flex h-10 items-center gap-2.5 rounded-full border border-line bg-white px-4 text-muted shadow-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15">
        <UserSearch size={17} aria-hidden="true" />
        <input
          type="search"
          role="combobox"
          aria-expanded={open}
          aria-controls="fu-staff-results"
          aria-label={fr ? 'Rechercher un enseignant' : 'Search a teacher'}
          className="w-full min-w-0 border-0 bg-transparent text-sm text-ink outline-none"
          placeholder={fr ? 'Rechercher un enseignant par nom ou code…' : 'Search a teacher by name or code…'}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(0) }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') { event.preventDefault(); setActive((index) => Math.min(index + 1, results.length - 1)) }
            if (event.key === 'ArrowUp') { event.preventDefault(); setActive((index) => Math.max(index - 1, 0)) }
            if (event.key === 'Enter' && results[active]) { event.preventDefault(); pick(results[active]) }
            if (event.key === 'Escape') setOpen(false)
          }}
        />
      </label>
      {open && (
        <ul id="fu-staff-results" role="listbox" className="absolute top-[calc(100%+6px)] right-0 left-0 z-30 m-0 max-h-80 list-none overflow-y-auto rounded-xl border border-line bg-white p-1.5 shadow-xl">
          {results.map((person, index) => (
            <li key={person.staffCode} role="option" aria-selected={index === active}>
              <button type="button" className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${index === active ? 'bg-primary-soft' : 'hover:bg-slate-50'}`} onMouseEnter={() => setActive(index)} onClick={() => pick(person)}>
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-slate-100 text-[11px] font-semibold text-muted">{person.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2)}</span>
                <span className="min-w-0 flex-1"><strong className="block truncate text-sm font-semibold text-ink">{person.name}</strong><small className="text-[11px] text-muted">{person.staffCode}</small></span>
                <span className="text-xs font-semibold tabular-nums text-ink">{percent(person.presenceRate)}</span>
              </button>
            </li>
          ))}
          {!results.length && <li className="px-3 py-2 text-sm text-muted">{fr ? 'Aucune personne ne correspond.' : 'No one matches.'}</li>}
        </ul>
      )}
    </div>
  )
}

/* Module Suivi : évolution du personnel d'une école et d'une catégorie sur
   un mois (semaine par semaine) ou une année scolaire (mois par mois) ;
   absences et retards par clic, délai de retard choisi par l'utilisateur. */
export function FollowUpView({ language, schools, school, onSchool, initialMonth = '', initialPersonnelType = '' }) {
  const fr = language !== 'en'
  const schoolList = schools?.length ? schools : OFFICIAL_DEPARTMENTS
  const [personnelType, setPersonnelType] = useState(() => initialPersonnelType || readStoredPersonnelType())
  const [period, setPeriod] = useState('month')
  const [month, setMonth] = useState(initialMonth)
  const [year, setYear] = useState('')
  // Délai de retard : brouillon saisi, puis appliqué ('' = délai de la politique de ponctualité).
  const [lateDraft, setLateDraft] = useState('')
  const [lateMinutes, setLateMinutes] = useState('')
  const [view, setView] = useState('absences')
  const [query, setQuery] = useState('')
  const [selectedCode, setSelectedCode] = useState('')
  // Vue globale d'un enseignant : remplace toute la page du Suivi tant qu'elle est ouverte.
  const [overviewCode, setOverviewCode] = useState('')
  // Mois du calendrier des jours spéciaux en vue « Année » ('' = dernier mois importé).
  const [specialMonth, setSpecialMonth] = useState('')
  // Incrémenté après un changement de jours spéciaux : recalcul du suivi.
  const [specialRevision, setSpecialRevision] = useState(0)
  const [result, setResult] = useState({ key: '', data: null, error: '' })
  const requestKey = `${school}|${personnelType}|${period}|${month}|${year}|${lateMinutes}|${specialRevision}`

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams({ school, personnelType, period })
    if (period === 'month' && month) params.set('month', month)
    if (period === 'year' && year) params.set('year', year)
    if (lateMinutes !== '') params.set('lateMinutes', lateMinutes)
    apiGet(`/api/rh/followup/?${params}`)
      .then((data) => { if (!cancelled) setResult({ key: requestKey, data, error: '' }) })
      .catch((err) => { if (!cancelled) setResult({ key: requestKey, data: null, error: err.message }) })
    return () => { cancelled = true }
  }, [school, personnelType, period, month, year, lateMinutes, specialRevision, requestKey])

  const loading = result.key !== requestKey
  // Jamais les données d'une autre école ou catégorie pendant un chargement.
  const data = result.key.startsWith(`${school}|${personnelType}|`) ? result.data : null
  // Le rendu suit la période des données reçues (pas celle en cours de chargement).
  const shownPeriod = data?.period || period
  const importedMonths = (data?.imports ?? []).map((item) => item.month)
  const calendarMonth = shownPeriod === 'month'
    ? (data?.month || '')
    : (importedMonths.includes(specialMonth) ? specialMonth : importedMonths.at(-1) || '')
  const calendarDays = (data?.specialDays ?? []).filter((value) => value.startsWith(`${calendarMonth}-`))
  const staff = useMemo(() => data?.staff ?? [], [data])
  const withStatus = hasEmploymentStatus(personnelType, school)
  const typeLabel = personnelTypeLabel(personnelType, fr)
  const appliedLate = data?.lateMinutes ?? 10
  const counts = {
    absences: staff.filter((person) => person.absent).length,
    lates: staff.filter((person) => person.late).length,
    all: staff.length,
  }

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return staff
      .filter((person) => view === 'all' || (view === 'absences' ? person.absent : person.late))
      .filter((person) => !needle || `${person.name} ${person.staffCode}`.toLowerCase().includes(needle))
      .sort((a, b) => (view === 'absences' ? b.absent - a.absent : view === 'lates' ? b.late - a.late || b.lateMinutes - a.lateMinutes : 0) || a.name.localeCompare(b.name, 'fr'))
  }, [staff, view, query])
  const pager = useShowMore(rows, 25, `${requestKey}|${view}|${query}`)
  const selected = staff.find((person) => person.staffCode === selectedCode)

  function openOverview(code) {
    setOverviewCode(code)
    window.scrollTo({ top: 0 })
  }

  function printSummary() {
    if (!rows.length) return
    printHtml(buildFollowUpSummaryHtml({
      fr,
      title: fr ? `Suivi des collaborateurs · ${typeLabel}` : `Staff follow-up · ${typeLabel}`,
      school,
      schoolName: data?.school?.name || '',
      personnelType: typeLabel,
      period: period === 'year' ? yearLabel(data?.year || year) : (month || data?.month || ''),
      people: rows,
      view,
      lateMinutes: appliedLate,
      withStatus,
    }), document)
  }

  function chooseType(value) {
    if (value === personnelType) return
    setPersonnelType(value)
    storePersonnelType(value)
    setSelectedCode('')
    setOverviewCode('')
  }

  function applyLate(event) {
    event.preventDefault()
    const value = lateDraft.trim()
    if (value !== '' && !(Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 180)) return
    setLateMinutes(value === '' ? '' : String(Number(value)))
  }

  const periodLabel = shownPeriod === 'year'
    ? `${fr ? 'année scolaire' : 'school year'} ${data?.year ? yearLabel(data.year) : '—'}`
    : `${fr ? 'mois' : 'month'} ${data?.month || month || '—'}`

  const searchBar = (
    <section className="panel flex flex-wrap items-center gap-4">
      <div className="min-w-0 flex-1 basis-64">
        <h2 className="m-0 text-sm font-semibold text-ink">{fr ? 'Rechercher un enseignant' : 'Search a teacher'}</h2>
        <p className="m-0 mt-1 text-xs text-muted">{fr ? `Vue globale : pointages du mois, irrégularités et décisions, taux, statut, école, matières et classes · ${personnelTypeLabel(personnelType, fr)}.` : 'Overview: monthly punches, irregularities and decisions, rates, status, school, subjects and classes.'}</p>
      </div>
      <StaffSearch key={overviewCode ? 'open' : 'closed'} staff={staff} fr={fr} onPick={openOverview} />
    </section>
  )

  // Enseignant choisi : sa vue globale occupe toute la page (« Retour au suivi général »).
  if (overviewCode) {
    return (
      <div className="view-stack fu-module">
        {searchBar}
        <PersonOverview
          key={`${school}|${personnelType}|${overviewCode}`}
          fr={fr}
          school={school}
          personnelType={personnelType}
          staffCode={overviewCode}
          initialMonth={calendarMonth}
          lateMinutes={lateMinutes}
          onClose={() => setOverviewCode('')}
        />
      </div>
    )
  }

  return (
    <div className="view-stack fu-module">
      {searchBar}
      <section className="panel tc-header">
        <div className="tc-schools" role="radiogroup" aria-label={fr ? 'École' : 'School'}>
          {schoolList.map((item) => (
            <button key={item.code} type="button" role="radio" aria-checked={item.code === school} className={`tt-chip ${item.code === school ? 'tt-chip-active' : ''}`} onClick={() => { onSchool(item.code); setSelectedCode('') }} title={item.name}>{item.code}</button>
          ))}
        </div>
        <div className="fu-period">
          <div className="tc-filters" role="radiogroup" aria-label={fr ? 'Période' : 'Period'}>
            {[['month', fr ? 'Mois' : 'Month'], ['year', fr ? 'Année scolaire' : 'School year']].map(([value, label]) => (
              <button key={value} type="button" role="radio" aria-checked={period === value} className={`tt-chip ${period === value ? 'tt-chip-active' : ''}`} onClick={() => { setPeriod(value); setSelectedCode('') }}>{label}</button>
            ))}
          </div>
          {period === 'month' && monthOptions(month || data?.month, data?.months).length > 0 && (
            <label className="tc-month"><span>{fr ? 'Mois' : 'Month'}</span>
              <select value={month || data?.month || ''} onChange={(event) => { setMonth(event.target.value); setSelectedCode('') }}>
                <MonthOptions months={monthOptions(month || data?.month, data?.months)} fr={fr} />
              </select>
            </label>
          )}
          {period === 'year' && data?.years?.length > 0 && (
            <label className="tc-month"><span>{fr ? 'Année' : 'Year'}</span>
              <select value={year || data.year || ''} onChange={(event) => { setYear(event.target.value); setSelectedCode('') }}>
                {data.years.map((item) => <option key={item} value={item}>{yearLabel(item)}</option>)}
              </select>
            </label>
          )}
        </div>
      </section>

      <section className="panel tc-categories">
        <PersonnelTypePicker fr={fr} school={school} value={personnelType} onChange={chooseType} />
      </section>

      <section className="panel fu-late-settings">
        <form className="fu-late-form" onSubmit={applyLate}>
          <label><span>{fr ? 'Retard au-delà de (minutes)' : 'Late beyond (minutes)'}</span>
            <input type="number" min={0} max={180} step={1} inputMode="numeric" value={lateDraft} placeholder={String(data?.defaultLateMinutes ?? 10)} onChange={(event) => setLateDraft(event.target.value)} aria-describedby="fu-late-help" />
          </label>
          <button type="submit" className="primary-button" disabled={lateDraft.trim() === lateMinutes}><Clock3 size={15} />{fr ? 'Appliquer' : 'Apply'}</button>
          {lateMinutes !== '' && <button type="button" className="secondary-button" onClick={() => { setLateDraft(''); setLateMinutes('') }}>{fr ? `Délai par défaut (${data?.defaultLateMinutes ?? 10} min)` : 'Default delay'}</button>}
        </form>
        <p id="fu-late-help" className="fu-late-help">{data?.mode === 'daily'
          ? (fr ? `Retard : arrivée plus de ${appliedLate} min après ${data?.dailyStart || 'le début de la journée'}.` : `Late: arrival more than ${appliedLate} min after the start of the day.`)
          : (fr ? `Retard : arrivée plus de ${appliedLate} min après le début du premier cours de la journée (jours où une présence est attendue).` : `Late: arrival more than ${appliedLate} min after the first lesson starts.`)}</p>
      </section>

      {result.error && result.key === requestKey && <p className="app-error" role="alert">{result.error}</p>}
      {loading && !data && <section className="panel tt-loading" aria-busy="true"><span className="tt-skeleton" /><span className="tt-skeleton" /></section>}
      {data && !data.imports?.length && !loading && <p className="tc-warning"><AlertTriangle size={14} />{fr ? `Aucun relevé ${typeLabel} importé pour ${school} sur cette période.` : `No ${typeLabel} report for ${school} in this period.`}</p>}

      {data?.imports?.length > 0 && (
        <div className={`view-stack ${loading ? 'tc-refreshing' : ''}`}>
          <div className="tc-kpis">
            <div className="tc-kpi"><span>{typeLabel}</span><strong>{data.totals.staff}</strong><small>{fr ? `personne(s) suivie(s) · ${periodLabel}` : `people tracked · ${periodLabel}`}</small></div>
            <div className="tc-kpi"><span>{fr ? 'Présence' : 'Attendance'}</span><strong>{percent(data.totals.presenceRate)}</strong><small>{data.totals.expected} {fr ? 'jours attendus' : 'expected days'}</small></div>
            <div className="tc-kpi"><span>{fr ? 'Absence' : 'Absence'}</span><strong>{percent(data.totals.absenceRate)}</strong><small>{data.totals.absent} {fr ? 'jour(s)' : 'day(s)'} · {data.totals.absentStaff} {fr ? 'personne(s)' : 'people'}</small></div>
            <div className="tc-kpi"><span>{fr ? `Retard (> ${appliedLate} min)` : `Late (> ${appliedLate} min)`}</span><strong>{percent(data.totals.lateRate)}</strong><small>{data.totals.late} {fr ? 'jour(s)' : 'day(s)'} · {data.totals.lateStaff} {fr ? 'personne(s)' : 'people'}</small></div>
          </div>

          <section className="panel fu-evolution">
            <div className="fu-evolution-main">
              <div className="panel-heading">
                <div>
                  <h2>{fr ? `Évolution · ${school} · ${typeLabel}` : `Trend · ${school} · ${typeLabel}`}</h2>
                  <p>{shownPeriod === 'year' ? (fr ? 'Mois par mois sur l’année scolaire (septembre → août).' : 'Month by month over the school year.') : (fr ? 'Semaine par semaine sur le mois.' : 'Week by week over the month.')}</p>
                </div>
                <span className="metric-icon icon-green"><LineChart size={17} /></span>
              </div>
              <EvolutionChart key={shownPeriod} buckets={data.buckets} period={shownPeriod} fr={fr} />
            </div>
            {calendarMonth && (
              <SpecialDaysCalendar
                key={`${school}|${calendarMonth}`}
                className="fu-special"
                headingId="fu-special-title"
                fr={fr}
                school={school}
                month={calendarMonth}
                dates={calendarDays}
                onChange={() => setSpecialRevision((value) => value + 1)}
                description={fr ? 'Jours où rien n’est compté (ni présence attendue, ni absence, ni retard). Partagés avec le module Rapports.' : 'Days where nothing is counted. Shared with the Reports module.'}
                monthPicker={shownPeriod === 'year' && importedMonths.length > 1 && (
                  <label className="tc-month fu-special-month"><span>{fr ? 'Mois' : 'Month'}</span>
                    <select value={calendarMonth} onChange={(event) => setSpecialMonth(event.target.value)}>
                      {importedMonths.map((item) => <option key={item} value={item}>{item}</option>)}
                    </select>
                  </label>
                )}
              />
            )}
          </section>

          <section className="panel">
            <div className="panel-heading">
              <div>
                <h2>{fr ? 'Absences et retards par personne' : 'Absences and late arrivals by person'}</h2>
                <p>{fr ? 'Cliquez sur « Absences » ou « Retards » pour générer le tableau, puis sur une personne pour voir ses pourcentages.' : 'Pick Absences or Late arrivals, then click a person to see their rates.'}</p>
              </div>
              <span className="metric-icon icon-green"><CalendarDays size={17} /></span>
            </div>
            <div className="tc-toolbar">
              <div className="tc-filters" role="radiogroup" aria-label={fr ? 'Tableau à générer' : 'Table to generate'}>
                {VIEWS.map(([value, labelFr, labelEn, Icon]) => (
                  <button key={value} type="button" role="radio" aria-checked={view === value} className={`tt-chip ${view === value ? 'tt-chip-active' : ''}`} onClick={() => setView(value)}><Icon size={13} aria-hidden="true" />{fr ? labelFr : labelEn} · {counts[value]}</button>
                ))}
              </div>
              <label className="search-box tc-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Nom ou code…' : 'Name or code…'} aria-label={fr ? 'Rechercher par nom ou code' : 'Search by name or code'} /></label>
              <button type="button" className="secondary-button" disabled={!rows.length} onClick={printSummary}><Printer size={15} />{fr ? 'Imprimer le tableau' : 'Print table'}</button>
            </div>
            <div className={`fu-split ${selected ? 'fu-split-open' : ''}`}>
              <div>
                <div className="table-scroll" tabIndex={0} role="region" aria-label={fr ? 'Tableau du suivi' : 'Follow-up table'}>
                  <table className="zebra-table fu-table">
                    <thead><tr>
                      <th>{fr ? 'Nom et prénom' : 'Name'}</th>
                      {withStatus && <th>{fr ? 'Statut' : 'Status'}</th>}
                      <th>{fr ? 'Jours attendus' : 'Expected days'}</th>
                      {view !== 'lates' && <th>{fr ? 'Absences' : 'Absences'}</th>}
                      {view !== 'absences' && <th>{fr ? `Retards (> ${appliedLate} min)` : `Late (> ${appliedLate} min)`}</th>}
                      <th>{fr ? 'Présence' : 'Attendance'}</th>
                    </tr></thead>
                    <tbody>
                      {pager.visible.map((person, index) => (
                        <tr key={person.staffCode} className={`fu-row ${index % 2 ? 'zebra-even' : ''} ${person.staffCode === selectedCode ? 'fu-row-selected' : ''}`} onClick={() => setSelectedCode(person.staffCode)}>
                          <td><button type="button" className="fu-name" aria-pressed={person.staffCode === selectedCode} onClick={(event) => { event.stopPropagation(); setSelectedCode(person.staffCode === selectedCode ? '' : person.staffCode) }}><strong>{person.name}</strong><small className="rp-code">{person.staffCode}</small></button></td>
                          {withStatus && <td><EmploymentBadge value={person.employment} workDays={person.workDays} fr={fr} personnelType={personnelType} /></td>}
                          <td>{person.expected}</td>
                          {view !== 'lates' && <td><b>{person.absent}</b>{person.absent > 0 && <small className="fu-cell-dates">{person.absences.map((item) => shortDate(item.date)).join(', ')}</small>}</td>}
                          {view !== 'absences' && <td><b>{person.late}</b>{person.late > 0 && <small className="fu-cell-dates">{person.lates.map((item) => `${shortDate(item.date)} (+${item.minutes} min)`).join(', ')}</small>}</td>}
                          <td>{percent(person.presenceRate)}</td>
                        </tr>
                      ))}
                      {!rows.length && <tr><td colSpan={6} className="accounts-empty">{view === 'absences' ? (fr ? 'Aucune absence sur cette période.' : 'No absence in this period.') : view === 'lates' ? (fr ? 'Aucun retard sur cette période.' : 'No late arrival in this period.') : (fr ? 'Aucune personne ne correspond.' : 'No one matches.')}</td></tr>}
                    </tbody>
                  </table>
                </div>
                <ShowMore pager={pager} fr={fr} step={25} />
              </div>
              {selected && <PersonPanel person={selected} buckets={data.buckets} period={shownPeriod} lateMinutes={appliedLate} withStatus={withStatus} personnelType={personnelType} fr={fr} onClose={() => setSelectedCode('')} onOverview={() => openOverview(selected.staffCode)} />}
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
