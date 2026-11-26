import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ArrowLeft, BookOpen, CalendarDays, CheckCircle2, Clock3, FileText, GraduationCap, LayoutGrid, List, School, UserX, X } from 'lucide-react'
import { apiGet } from '../api/client'
import { EmploymentBadge } from '../EmploymentPanel'
import { Modal } from './Modal'
import { personnelTypeLabel } from '../utils/personnelTypes'
import { observationLabel, punchFollowUp, timeLabel } from '../utils/reportObservations'
import { FOLLOWUP_REPORT_FIELDS, buildFollowUpReportHtml } from '../utils/followUpPdf'
import { printHtml } from '../utils/timetablePrint'

const WEEKDAYS = [['Lun', 'Mon'], ['Mar', 'Tue'], ['Mer', 'Wed'], ['Jeu', 'Thu'], ['Ven', 'Fri'], ['Sam', 'Sat'], ['Dim', 'Sun']]
const TIMETABLE_DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const shortDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
const fullDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
const percent = (value) => (value == null ? '—' : `${String(value).replace('.', ',')} %`)
function weeksForMonths(months) {
  const weeks = new Map()
  months.forEach((month) => {
    const [year, monthNumber] = month.split('-').map(Number)
    const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
    for (let day = 1; day <= lastDay; day += 1) {
      const current = new Date(Date.UTC(year, monthNumber - 1, day))
      const monday = new Date(current)
      monday.setUTCDate(current.getUTCDate() - ((current.getUTCDay() + 6) % 7))
      const sunday = new Date(monday)
      sunday.setUTCDate(monday.getUTCDate() + 6)
      const start = monday.toISOString().slice(0, 10)
      const end = sunday.toISOString().slice(0, 10)
      weeks.set(start, { start, end, label: `${fullDate(start)} – ${fullDate(end)}` })
    }
  })
  return [...weeks.values()].sort((a, b) => a.start.localeCompare(b.start))
}

/* Statut du jour (moteur + décision) : couleur ET libellé. */
const DAY_STATUS = {
  PRESENT: { label: ['Présent', 'Present'], box: 'bg-emerald-50 ring-emerald-200 text-emerald-900', dot: 'bg-emerald-500' },
  LATE: { label: ['Retard', 'Late'], box: 'bg-amber-50 ring-amber-300 text-amber-900', dot: 'bg-amber-500' },
  ABSENT: { label: ['Absent', 'Absent'], box: 'bg-rose-50 ring-rose-300 text-rose-900', dot: 'bg-rose-500' },
  MISSED: { label: ['Cours manqué', 'Missed lesson'], box: 'bg-orange-50 ring-orange-300 text-orange-900', dot: 'bg-orange-500' },
  JUSTIFIED: { label: ['Absence justifiée', 'Justified'], box: 'bg-sky-50 ring-sky-300 text-sky-900', dot: 'bg-sky-500' },
  EXCUSED: { label: ['Retard excusé', 'Excused'], box: 'bg-teal-50 ring-teal-200 text-teal-900', dot: 'bg-teal-500' },
  EXTRA: { label: ['Pointé sans cours', 'Punched, no lesson'], box: 'bg-slate-50 ring-slate-200 text-slate-700', dot: 'bg-slate-400' },
  OFF: { label: ['Pas de cours', 'No lesson'], box: 'bg-white ring-slate-100 text-slate-400', dot: 'bg-slate-200' },
  UPCOMING: { label: ['À venir', 'Upcoming'], box: 'bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(148,163,184,.12)_6px_12px)] ring-slate-100 text-slate-400', dot: 'bg-slate-200' },
}

/* Décision prise dans le module Irrégularités. */
const DECISIONS = {
  PRESENT: ['Présent (erreur de pointage)', 'Present (punch error)', 'bg-emerald-100 text-emerald-800'],
  JUSTIFIED: ['Absence justifiée', 'Justified absence', 'bg-sky-100 text-sky-800'],
  EXCUSED: ['Retard excusé', 'Excused late arrival', 'bg-teal-100 text-teal-800'],
  ABSENT: ['Absence confirmée', 'Absence confirmed', 'bg-rose-100 text-rose-800'],
  LATE: ['Retard confirmé', 'Late confirmed', 'bg-amber-100 text-amber-800'],
  MISSED: ['Cours manqué confirmé', 'Missed lesson confirmed', 'bg-orange-100 text-orange-800'],
}
const OBSERVATION_TONE = {
  ABSENT: 'bg-rose-100 text-rose-800', MISSED_LESSON: 'bg-rose-100 text-rose-800',
  LATE: 'bg-amber-100 text-amber-800', EARLY_LEAVE: 'bg-amber-100 text-amber-800',
  SINGLE_PUNCH: 'bg-indigo-100 text-indigo-800', NO_END: 'bg-indigo-100 text-indigo-800',
}

function DecisionBadge({ decision, fr }) {
  if (!decision) return <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">{fr ? 'À traiter' : 'To review'}</span>
  const [labelFr, labelEn, tone] = DECISIONS[decision.status] || [decision.status, decision.status, 'bg-slate-100 text-slate-700']
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${tone}`}>{fr ? labelFr : labelEn}</span>
}

function Stat({ icon: Icon, label, value, hint, tone = 'text-primary' }) {
  return (
    <div className="rounded-lg border border-line bg-white px-4 py-3 shadow-sm">
      <span className="flex items-center gap-2 text-xs font-medium text-muted"><Icon size={14} className={tone} />{label}</span>
      <strong className="mt-1 block text-2xl font-semibold text-ink tabular-nums">{value}</strong>
      {hint && <small className="text-[11px] text-muted">{hint}</small>}
    </div>
  )
}

/* Vue globale d'une personne (module Suivi, en page entière) : identité, taux, calendrier des
   pointages du mois, irrégularités avec leur décision, emploi du temps. */
export function PersonOverview({ fr, school, personnelType, staffCode, initialMonth, lateMinutes, onClose }) {
  const [month, setMonth] = useState(initialMonth || '')
  // Téléphone : la liste est plus lisible qu'un calendrier de 7 colonnes.
  const [layout, setLayout] = useState(() => (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 640px)').matches ? 'list' : 'calendar'))
  const [caseFilter, setCaseFilter] = useState('all')
  const [result, setResult] = useState({ key: '', data: null, error: '' })
  const [pdfOpen, setPdfOpen] = useState(false)
  const [pdfMonths, setPdfMonths] = useState([])
  const [pdfWeeks, setPdfWeeks] = useState(() => new Set())
  const [pdfFields, setPdfFields] = useState(() => new Set(FOLLOWUP_REPORT_FIELDS.map((field) => field.key)))
  const [pdfRows, setPdfRows] = useState(null)
  const [pdfLoading, setPdfLoading] = useState(false)
  const [pdfError, setPdfError] = useState('')
  const requestKey = `${school}|${personnelType}|${staffCode}|${month}|${lateMinutes}`

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams({ school, personnelType, staffCode })
    if (month) params.set('month', month)
    if (lateMinutes !== '' && lateMinutes != null) params.set('lateMinutes', lateMinutes)
    apiGet(`/api/rh/followup/person/?${params}`)
      .then((data) => { if (!cancelled) setResult({ key: requestKey, data, error: '' }) })
      .catch((err) => { if (!cancelled) setResult({ key: requestKey, data: null, error: err.message }) })
    return () => { cancelled = true }
  }, [school, personnelType, staffCode, month, lateMinutes, requestKey])

  const loading = result.key !== requestKey
  const data = result.data
  const person = data?.person
  const days = useMemo(() => data?.days ?? [], [data])
  const cases = useMemo(() => days.filter((day) => day.observations.length), [days])
  const shownCases = cases.filter((day) => caseFilter === 'all' || (caseFilter === 'pending' ? !day.decision : Boolean(day.decision)))
  const reviewed = cases.filter((day) => day.decision).length
  const leading = days.length ? days[0].weekday : 0
  const pdfWeekOptions = useMemo(() => weeksForMonths(pdfMonths), [pdfMonths])

  function openPdfReport() {
    const availableMonths = data?.months ?? []
    const defaultMonth = month || data?.month || availableMonths[0]
    setPdfMonths(defaultMonth ? [defaultMonth] : [])
    setPdfWeeks(new Set())
    setPdfFields(new Set(FOLLOWUP_REPORT_FIELDS.map((field) => field.key)))
    setPdfRows(null)
    setPdfError('')
    setPdfOpen(true)
  }

  function togglePdfMonth(value) {
    setPdfMonths((current) => current.includes(value)
      ? current.filter((item) => item !== value)
      : [...current, value].sort())
    setPdfWeeks(new Set())
    setPdfRows(null)
  }

  function togglePdfWeek(value) {
    setPdfWeeks((current) => {
      const next = new Set(current)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
    setPdfRows(null)
  }

  function togglePdfField(value) {
    setPdfFields((current) => {
      const next = new Set(current)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
  }

  async function generatePdfPreview() {
    if (!pdfMonths.length || !pdfFields.size) return
    setPdfLoading(true)
    setPdfError('')
    setPdfRows(null)
    try {
      const results = await Promise.all([...pdfMonths].sort().map(async (selectedMonth) => {
        const params = new URLSearchParams({ school, personnelType, staffCode, month: selectedMonth })
        if (lateMinutes !== '' && lateMinutes != null) params.set('lateMinutes', lateMinutes)
        return apiGet(`/api/rh/followup/person/?${params}`, { fr, fallback: 'Erreur' })
      }))
      const rows = results.flatMap((item) => item.days ?? [])
        .filter((day) => day.status !== 'UPCOMING')
        .filter((day) => day.scans?.length > 0)
        .filter((day) => !pdfWeeks.size || pdfWeeks.has(weekStart(day.date)))
        .sort((a, b) => a.date.localeCompare(b.date))
      setPdfRows(rows)
    } catch (error) {
      setPdfError(error.message)
    } finally {
      setPdfLoading(false)
    }
  }

  function weekStart(date) {
    const day = new Date(`${date}T00:00:00Z`)
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7))
    return day.toISOString().slice(0, 10)
  }

  function printPdfReport() {
    if (!person || !pdfRows) return
    const selectedWeeks = pdfWeekOptions.filter((week) => pdfWeeks.has(week.start))
    const title = fr
      ? `Suivi de ${person.name} · ${pdfMonths.slice().sort().join('_')}`
      : `${person.name} follow-up · ${pdfMonths.slice().sort().join('_')}`
    try {
      printHtml(buildFollowUpReportHtml({
        fr,
        title,
        school: data?.school?.code || school,
        schoolName: data?.school?.name || '',
        person,
        days: pdfRows,
        months: pdfMonths.slice().sort(),
        weeks: selectedWeeks,
        fields: [...pdfFields],
      }), document, {
        onError: () => setPdfError(fr ? 'Le document PDF n’a pas pu être ouvert. Autorisez l’impression pour ce site puis réessayez.' : 'The PDF could not be opened. Allow printing for this site and try again.'),
      })
      setPdfError('')
    } catch (error) {
      setPdfError(error.message)
    }
  }

  return (
    <>
    <section className={`panel !p-0 overflow-clip ${loading && data ? 'opacity-60' : ''}`} aria-label={fr ? 'Vue globale de la personne' : 'Person overview'}>
      <div className="border-b border-line px-5 py-2.5">
        <button type="button" className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-primary hover:bg-primary-soft" onClick={onClose}><ArrowLeft size={15} />{fr ? 'Retour au suivi général' : 'Back to overall follow-up'}</button>
      </div>
      <header className="flex flex-wrap items-start gap-4 border-b border-line bg-gradient-to-r from-primary-soft to-white px-5 py-4">
        <span className="grid size-14 shrink-0 place-items-center rounded-full bg-primary text-lg font-semibold text-white shadow-sm" aria-hidden="true">
          {(person?.name || staffCode).split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-lg font-semibold text-ink">{person?.name || staffCode}</h2>
          <p className="m-0 mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className="font-semibold text-ink">{staffCode}</span>
            {person?.employment && <EmploymentBadge value={person.employment} workDays={person.workDays} fr={fr} />}
            <span className="rounded-full bg-white px-2 py-0.5 ring-1 ring-line">{personnelTypeLabel(personnelType, fr)}</span>
            {data?.school && <span className="inline-flex max-w-full items-center gap-1 rounded-md bg-white px-2 py-0.5 ring-1 ring-line"><School size={12} className="shrink-0" />{data.school.code}{data.school.name && data.school.name !== data.school.code ? ` · ${data.school.name}` : ''}</span>}
            {person && !person.inTimetable && data?.mode === 'timetable' && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-800 ring-1 ring-amber-200">{fr ? 'Hors emploi du temps' : 'Not in timetable'}</span>}
          </p>
        </div>
        {data?.months?.length > 0 && (
          <label className="flex items-center gap-2 text-xs font-semibold text-muted"><span>{fr ? 'Mois' : 'Month'}</span>
            <select className="h-8 rounded-md border border-line bg-white px-2 text-xs text-ink" value={month || data.month || ''} onChange={(event) => setMonth(event.target.value)}>
              {data.months.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
        )}
        {person && <button type="button" className="secondary-button" onClick={openPdfReport}><FileText size={15} />{fr ? 'Rapport PDF' : 'PDF report'}</button>}
      </header>

      {result.error && result.key === requestKey && <p className="app-error mx-5 mt-4" role="alert">{result.error}</p>}
      {loading && !data && <div className="space-y-2 p-5" aria-busy="true"><div className="h-6 animate-pulse rounded bg-slate-100" /><div className="h-40 animate-pulse rounded bg-slate-100" /></div>}
      {data && !data.import && <p className="m-5 inline-flex items-center gap-2 text-sm text-amber-700"><AlertTriangle size={15} />{fr ? 'Aucun relevé pour ce mois.' : 'No report for this month.'}</p>}

      {person && (
        <div className="space-y-5 p-5">
          <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              [BookOpen, fr ? 'Matière(s) enseignée(s)' : 'Subject(s)', person.subjects],
              [GraduationCap, fr ? 'Classe(s)' : 'Class(es)', person.classes],
              [CalendarDays, fr ? 'Jours de cours' : 'Teaching days', person.teachingDays.map((day) => day.slice(0, 3))],
              [Clock3, fr ? 'Volume hebdomadaire' : 'Weekly load', person.weeklyLessons ? [`${person.weeklyLessons} ${fr ? 'cours' : 'lessons'}`, `${String(person.weeklyHours).replace('.', ',')} h`] : []],
            ].map(([Icon, label, values]) => (
              <div key={label} className="rounded-lg bg-slate-50 px-3 py-2.5 ring-1 ring-line">
                <dt className="flex items-center gap-1.5 text-[11px] font-semibold text-muted"><Icon size={13} className="text-primary" />{label}</dt>
                <dd className="m-0 mt-1.5 flex flex-wrap gap-1">
                  {values.length ? values.map((value) => <span key={value} className="rounded-md bg-white px-2 py-0.5 text-xs font-medium text-ink ring-1 ring-line">{value}</span>) : <span className="text-xs text-muted">—</span>}
                </dd>
              </div>
            ))}
          </dl>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Stat icon={CheckCircle2} label={fr ? 'Présence' : 'Attendance'} value={percent(data.rates.presenceRate)} hint={fr ? `${data.rates.present} / ${data.rates.expected} jours attendus` : `${data.rates.present} / ${data.rates.expected} expected days`} />
            <Stat icon={UserX} tone="text-rose-600" label={fr ? 'Absence' : 'Absence'} value={percent(data.rates.absenceRate)} hint={fr ? `${data.rates.absent} non justifiée(s) · ${data.rates.justified} justifiée(s)` : `${data.rates.absent} unjustified · ${data.rates.justified} justified`} />
            <Stat icon={Clock3} tone="text-amber-600" label={fr ? `Retard (> ${data.lateMinutes} min)` : `Late (> ${data.lateMinutes} min)`} value={percent(data.rates.lateRate)} hint={fr ? `${data.rates.late} jour(s) · ${data.rates.lateMinutes} min` : `${data.rates.late} day(s) · ${data.rates.lateMinutes} min`} />
            <Stat icon={AlertTriangle} tone="text-indigo-600" label={fr ? 'Jours irréguliers' : 'Irregular days'} value={cases.length} hint={fr ? `${cases.length - reviewed} à traiter` : `${cases.length - reviewed} to review`} />
            <Stat icon={CheckCircle2} tone="text-sky-600" label={fr ? 'Décisions prises' : 'Decisions'} value={reviewed} hint={fr ? 'dans Irrégularités' : 'in Irregularities'} />
          </div>

          <section aria-labelledby="po-days">
            <div className="mb-2 flex flex-wrap items-center gap-3">
              <h3 id="po-days" className="m-0 mr-auto text-sm font-semibold text-ink">{fr ? `Pointages du mois · ${data.month}` : `Punches · ${data.month}`}</h3>
              <div className="inline-flex rounded-lg bg-slate-100 p-1" role="group" aria-label={fr ? 'Présentation' : 'Layout'}>
                {[['calendar', LayoutGrid, fr ? 'Calendrier' : 'Calendar'], ['list', List, fr ? 'Liste' : 'List']].map(([value, Icon, label]) => (
                  <button key={value} type="button" aria-pressed={layout === value} onClick={() => setLayout(value)} className={`inline-flex min-h-7 items-center gap-1.5 rounded-md px-3 text-xs font-semibold ${layout === value ? 'bg-white text-ink shadow-sm' : 'text-muted hover:text-ink'}`}><Icon size={13} />{label}</button>
                ))}
              </div>
            </div>
            <ul className="m-0 mb-2 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-[11px] text-muted">
              {['PRESENT', 'LATE', 'ABSENT', 'JUSTIFIED', 'MISSED', 'OFF'].map((status) => <li key={status} className="inline-flex items-center gap-1.5"><i className={`size-2.5 rounded-full ${DAY_STATUS[status].dot}`} />{DAY_STATUS[status].label[fr ? 0 : 1]}</li>)}
              <li className="inline-flex items-center gap-1.5"><i className="size-2.5 rounded-full ring-2 ring-violet-400" />{fr ? 'Jour spécial (non compté)' : 'Special day (not counted)'}</li>
            </ul>

            {layout === 'calendar' ? (
              <div className="overflow-x-auto">
                <div className="grid min-w-[640px] grid-cols-7 gap-1.5">
                  {WEEKDAYS.map(([dayFr, dayEn]) => <span key={dayFr} className="pb-1 text-center text-[11px] font-semibold text-muted">{fr ? dayFr : dayEn}</span>)}
                  {Array.from({ length: leading }, (_, index) => <span key={`empty-${index}`} aria-hidden="true" />)}
                  {days.map((day) => {
                    const style = DAY_STATUS[day.status] || DAY_STATUS.OFF
                    return (
                      <article key={day.date} className={`relative flex min-h-24 flex-col gap-1 rounded-lg p-2 text-[11px] ring-1 ${style.box} ${day.special ? 'ring-2 ring-violet-400' : ''}`} title={day.scans.length ? day.scans.join(' · ') : undefined}>
                        <div className="flex items-center justify-between">
                          <strong className="text-sm">{day.date.slice(8)}</strong>
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold"><i className={`size-2 rounded-full ${style.dot}`} />{day.special ? (fr ? 'Spécial' : 'Special') : style.label[fr ? 0 : 1]}</span>
                        </div>
                        {day.firstScan
                          ? <span className="font-semibold tabular-nums text-ink">{day.firstScan}{day.lastScan && day.lastScan !== day.firstScan ? ` → ${day.lastScan}` : ''}</span>
                          : day.expected && <span className="text-rose-700">{fr ? 'Aucun pointage' : 'No punch'}</span>}
                        {day.lessons.length > 0 && <span className="text-[10px] opacity-80">{day.lessons.length} {fr ? 'cours' : 'lesson(s)'}{day.expectedAt ? ` · ${fr ? 'dès' : 'from'} ${day.expectedAt}` : ''}</span>}
                        <span className="mt-auto flex flex-wrap gap-1">
                          {day.observations.map((item) => <span key={item.type} className={`rounded px-1 text-[9px] font-semibold ${OBSERVATION_TONE[item.type] || 'bg-slate-100 text-slate-700'}`}>{observationLabel(item.type, fr)}</span>)}
                          {day.observations.length > 0 && <DecisionBadge decision={day.decision} fr={fr} />}
                        </span>
                      </article>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className="max-h-[60vh] overflow-auto rounded-lg ring-1 ring-line">
                <table className="w-full border-separate border-spacing-0 text-xs">
                  <thead><tr>{[fr ? 'Date' : 'Date', fr ? 'Statut' : 'Status', fr ? 'Arrivée' : 'Arrival', fr ? 'Départ' : 'Departure', fr ? 'Pointages' : 'Punches', fr ? 'Cours' : 'Lessons', fr ? 'Observation' : 'Observation', fr ? 'Décision' : 'Decision'].map((label) => <th key={label} className="sticky top-0 z-10 h-auto border-b border-line bg-slate-50 px-3 py-2 text-left text-[11px] font-semibold tracking-normal text-muted normal-case">{label}</th>)}</tr></thead>
                  <tbody>
                    {days.filter((day) => day.status !== 'UPCOMING').map((day, index) => {
                      const style = DAY_STATUS[day.status] || DAY_STATUS.OFF
                      return (
                        <tr key={day.date} className={index % 2 ? 'bg-slate-50/60' : 'bg-white'}>
                          <td className="h-auto border-b border-line px-3 py-1.5 font-semibold text-ink">{WEEKDAYS[day.weekday][fr ? 0 : 1]} {shortDate(day.date)}</td>
                          <td className="h-auto border-b border-line px-3 py-1.5"><span className="inline-flex items-center gap-1.5"><i className={`size-2 rounded-full ${style.dot}`} />{day.special ? (fr ? 'Jour spécial' : 'Special day') : style.label[fr ? 0 : 1]}</span></td>
                          <td className="h-auto border-b border-line px-3 py-1.5 tabular-nums">{day.firstScan || '—'}</td>
                          <td className="h-auto border-b border-line px-3 py-1.5 tabular-nums">{day.lastScan && day.lastScan !== day.firstScan ? day.lastScan : '—'}</td>
                          <td className="h-auto border-b border-line px-3 py-1.5 tabular-nums text-muted">{day.scans.join(' · ') || '—'}</td>
                          <td className="h-auto border-b border-line px-3 py-1.5">{day.lessons.length || '—'}</td>
                          <td className="h-auto border-b border-line px-3 py-1.5">{day.observations.map((item) => observationLabel(item.type, fr)).join(', ') || '—'}</td>
                          <td className="h-auto border-b border-line px-3 py-1.5">{day.observations.length ? <DecisionBadge decision={day.decision} fr={fr} /> : '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section aria-labelledby="po-cases">
            <div className="mb-2 flex flex-wrap items-center gap-3">
              <h3 id="po-cases" className="m-0 mr-auto text-sm font-semibold text-ink">{fr ? 'Irrégularités et décisions' : 'Irregularities and decisions'}</h3>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={fr ? 'Filtrer les irrégularités' : 'Filter irregularities'}>
                {[['all', fr ? 'Toutes' : 'All', cases.length], ['pending', fr ? 'À traiter' : 'To review', cases.length - reviewed], ['done', fr ? 'Traitées' : 'Reviewed', reviewed]].map(([value, label, count]) => (
                  <button key={value} type="button" aria-pressed={caseFilter === value} onClick={() => setCaseFilter(value)} className={`rounded-full border px-3 py-1 text-xs font-semibold ${caseFilter === value ? 'border-primary bg-primary text-white' : 'border-line bg-white text-muted hover:text-ink'}`}>{label} · {count}</button>
                ))}
              </div>
            </div>
            {shownCases.length ? (
              <div className="overflow-x-auto rounded-lg ring-1 ring-line">
                <table className="w-full min-w-[760px] border-separate border-spacing-0 text-xs">
                  <thead><tr>{[fr ? 'Date' : 'Date', fr ? 'Observation' : 'Observation', fr ? 'Heure' : 'Time', fr ? 'Pointages' : 'Punches', fr ? 'Suivi' : 'Follow-up', fr ? 'Décision' : 'Decision', fr ? 'Motif' : 'Reason'].map((label) => <th key={label} className="h-auto border-b border-line bg-slate-50 px-3 py-2 text-left text-[11px] font-semibold tracking-normal text-muted normal-case">{label}</th>)}</tr></thead>
                  <tbody>
                    {shownCases.map((day, index) => (
                      <tr key={day.date} className={`align-top ${index % 2 ? 'bg-slate-50/60' : 'bg-white'}`}>
                        <td className="h-auto border-b border-line px-3 py-2 font-semibold text-ink whitespace-nowrap">{WEEKDAYS[day.weekday][fr ? 0 : 1]} {shortDate(day.date)}</td>
                        <td className="h-auto border-b border-line px-3 py-2 whitespace-normal">
                          <span className="flex flex-wrap gap-1">{day.observations.map((item) => <span key={item.type} className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${OBSERVATION_TONE[item.type] || 'bg-slate-100 text-slate-700'}`} title={item.detail}>{observationLabel(item.type, fr)}</span>)}</span>
                          <small className="mt-1 block max-w-xs text-[10px] text-muted">{day.observations.map((item) => item.detail).join(' ')}</small>
                        </td>
                        <td className="h-auto border-b border-line px-3 py-2 whitespace-nowrap">{day.observations.map((item) => <span key={item.type} className="block">{timeLabel(item.type, item.time, fr)}</span>)}</td>
                        <td className="h-auto border-b border-line px-3 py-2 tabular-nums whitespace-nowrap">{day.scans.join(' – ') || '—'}</td>
                        <td className="h-auto border-b border-line px-3 py-2 whitespace-normal text-muted">{punchFollowUp(day.scans, fr, day.employment || person.employment)}</td>
                        <td className="h-auto border-b border-line px-3 py-2">
                          <DecisionBadge decision={day.decision} fr={fr} />
                          {day.decision?.decidedBy?.name && (
                            <small className="mt-1 block text-[10px] text-muted">
                              {fr ? 'par' : 'by'} {day.decision.decidedBy.role && <b className="font-semibold text-primary">{day.decision.decidedBy.role}</b>}{day.decision.decidedBy.role ? ' · ' : ''}{day.decision.decidedBy.name}
                              {day.decision.decidedBy.at && <> · {new Date(day.decision.decidedBy.at).toLocaleString(fr ? 'fr-FR' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })}</>}
                            </small>
                          )}
                        </td>
                        <td className="h-auto border-b border-line px-3 py-2 whitespace-normal text-muted">{day.decision?.reason || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-muted">{cases.length ? (fr ? 'Aucune irrégularité pour ce filtre.' : 'No irregularity for this filter.') : (fr ? 'Aucune irrégularité ce mois-ci.' : 'No irregularity this month.')}</p>}
          </section>

          {Object.keys(data.timetable || {}).length > 0 && (
            <section aria-labelledby="po-timetable">
              <h3 id="po-timetable" className="m-0 mb-2 text-sm font-semibold text-ink">{fr ? 'Emploi du temps de la semaine' : 'Weekly timetable'}</h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {TIMETABLE_DAYS.filter((day) => data.timetable[day]).map((day) => (
                  <div key={day} className="rounded-lg bg-white p-3 ring-1 ring-line">
                    <strong className="text-xs capitalize text-ink">{day}</strong>
                    <ul className="m-0 mt-1.5 list-none space-y-1 p-0">
                      {data.timetable[day].map((lesson, index) => (
                        <li key={`${lesson.time}-${index}`} className="flex gap-2 text-[11px]"><span className="w-24 shrink-0 tabular-nums text-muted">{lesson.time}</span><span className="font-medium text-ink">{lesson.subject}</span>{lesson.class && <span className="ml-auto rounded bg-slate-100 px-1.5 text-muted">{lesson.class}</span>}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </section>
    {pdfOpen && (
      <Modal onClose={() => setPdfOpen(false)} labelledBy="fu-pdf-title" className="dialog-panel rp-preview-dialog">
        <div className="dialog-heading">
          <div><h2 id="fu-pdf-title">{fr ? `Rapport PDF · ${person?.name || staffCode}` : `PDF report · ${person?.name || staffCode}`}</h2><p>{fr ? 'Choisissez les mois, semaines et informations à afficher, puis visualisez le rapport avant impression.' : 'Choose months, weeks and information to display, then preview the report before printing.'}</p></div>
          <button type="button" className="icon-button" aria-label={fr ? 'Fermer le rapport PDF' : 'Close PDF report'} onClick={() => setPdfOpen(false)}><X size={18} /></button>
        </div>
        <fieldset className="rp-month-picker" aria-label={fr ? 'Mois du rapport' : 'Report months'}>
          <legend>{fr ? 'Mois à inclure' : 'Months to include'}</legend>
          <div>{(data?.months ?? []).map((item) => (
            <label key={item}><input type="checkbox" checked={pdfMonths.includes(item)} disabled={pdfLoading} onChange={() => togglePdfMonth(item)} /><span>{item}</span></label>
          ))}</div>
        </fieldset>
        {pdfWeekOptions.length > 0 && (
          <fieldset className="rp-month-picker" aria-label={fr ? 'Semaines du rapport' : 'Report weeks'}>
            <legend>{fr ? 'Semaines à inclure · aucune sélection = toutes' : 'Weeks to include · none selected = all'}</legend>
            <div>{pdfWeekOptions.map((week) => (
              <label key={week.start}><input type="checkbox" checked={pdfWeeks.has(week.start)} disabled={pdfLoading} onChange={() => togglePdfWeek(week.start)} /><span>{week.label}</span></label>
            ))}</div>
          </fieldset>
        )}
        <fieldset className="rp-columns">
          <legend>{fr ? 'Informations à afficher' : 'Information to display'}</legend>
          <div className="rp-columns-list">
            {FOLLOWUP_REPORT_FIELDS.map((field) => (
              <label key={field.key} className={`rp-column-option ${pdfFields.has(field.key) ? 'rp-column-on' : ''}`}>
                <input type="checkbox" checked={pdfFields.has(field.key)} disabled={pdfLoading} onChange={() => togglePdfField(field.key)} />
                <span>{field[fr ? 'fr' : 'en']}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="rp-quick-actions">
          <button type="button" className="primary-button" disabled={pdfLoading || !pdfMonths.length || !pdfFields.size} onClick={generatePdfPreview}>
            <FileText size={15} />{pdfLoading ? (fr ? 'Génération de l’aperçu…' : 'Generating preview…') : (fr ? 'Visualiser' : 'Preview')}
          </button>
          {pdfRows && <button type="button" className="secondary-button" onClick={printPdfReport}><FileText size={15} />{fr ? 'Imprimer / enregistrer en PDF' : 'Print / save as PDF'}</button>}
        </div>
        {pdfError && <p className="app-error" role="alert">{pdfError}</p>}
        {pdfRows && (
          <div className="table-scroll rp-preview-table" tabIndex={0} role="region" aria-label={fr ? 'Aperçu du rapport de suivi' : 'Follow-up report preview'}>
            <table className="zebra-table">
              <thead><tr><th>{fr ? 'Date' : 'Date'}</th>{FOLLOWUP_REPORT_FIELDS.filter((field) => pdfFields.has(field.key)).map((field) => <th key={field.key}>{field[fr ? 'fr' : 'en']}</th>)}</tr></thead>
              <tbody>{pdfRows.map((day) => (
                <tr key={day.date}>
                  <td>{fullDate(day.date)}</td>
                  {FOLLOWUP_REPORT_FIELDS.filter((field) => pdfFields.has(field.key)).map((field) => (
                    <td key={field.key}>{field.key === 'punches' ? day.scans?.join(' · ') || '—'
                      : field.key === 'observations' ? day.observations?.map((item) => observationLabel(item.type, fr)).join(', ') || '—'
                        : field.key === 'reason' ? day.decision?.reason || '—'
                          : field.key === 'decision' ? day.decision?.status || '—'
                            : field.key === 'lessons' ? day.lessons?.length || '—'
                              : field.key === 'arrival' ? day.firstScan || '—'
                                : field.key === 'departure' ? day.lastScan && day.lastScan !== day.firstScan ? day.lastScan : '—'
                                  : field.key === 'expectedAt' ? day.expectedAt || '—'
                                    : day.status}</td>
                  ))}
                </tr>
              ))}</tbody>
            </table>
            {!pdfRows.length && <p className="tc-warning">{fr ? 'Aucune donnée pour cette sélection.' : 'No data for this selection.'}</p>}
          </div>
        )}
        <div className="rp-preview-actions"><button type="button" className="secondary-button" onClick={() => setPdfOpen(false)}>{fr ? 'Fermer' : 'Close'}</button></div>
      </Modal>
    )}
    </>
  )
}
