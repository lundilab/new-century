/* Fiche de paie d'une personne (module Salaire) : pointages jour par jour,
   comme le relevé de la Pointeuse, puis heures, absences, montant et calcul
   du salaire, pour un ou plusieurs mois. */
import { useEffect, useMemo, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { apiGet } from './api/client'
import { Modal } from './components/Modal'
import { employmentLabel } from './utils/employment'
import { personnelTypeLabel } from './utils/personnelTypes'

const MAX_MONTHS = 12
const formatMoney = (value, fr = true) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 2 }).format(Number(value) || 0)} FCFA`
const formatMonth = (value, fr = true) => new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { month: 'long', year: 'numeric' }).format(new Date(`${value}-01T12:00:00`))
const formatHours = (value, fr = true) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 1 }).format(Number(value) || 0)} h`

// Statut du jour : lettre affichée, libellé, teinte.
const STATUS = {
  PRESENT: ['P', 'Présent', 'Present', 'bg-emerald-50 text-emerald-800'],
  LATE: ['R', 'Retard', 'Late', 'bg-amber-100 text-amber-800'],
  ABSENT: ['A', 'Absent', 'Absent', 'bg-rose-100 text-rose-800'],
  JUSTIFIED: ['J', 'Justifié', 'Justified', 'bg-sky-100 text-sky-800'],
  EXCUSED: ['J', 'Justifié', 'Justified', 'bg-sky-100 text-sky-800'],
  EXTRA: ['H', 'Pointé hors cours', 'Punched, no lesson', 'bg-slate-100 text-slate-700'],
  EARLY_LEAVE: ['D', 'Départ anticipé', 'Early leave', 'bg-amber-100 text-amber-800'],
  MISSING_PUNCH: ['M', 'Pointage manquant', 'Missing punch', 'bg-violet-100 text-violet-800'],
  UPCOMING: ['…', 'À venir', 'Upcoming', 'text-muted'],
}
const LEGEND = ['PRESENT', 'LATE', 'ABSENT', 'JUSTIFIED', 'EXTRA', 'EARLY_LEAVE', 'MISSING_PUNCH', 'UPCOMING']

function statusOf(day) {
  if (day.status === 'OFF') return null
  return STATUS[day.status] || [day.status.slice(0, 1), day.status, day.status, 'bg-slate-100 text-slate-700']
}

function payrollState(sheet, fr) {
  if (sheet.salary?.approved) return [fr ? 'Validé' : 'Approved', 'bg-emerald-50 text-emerald-800']
  if (sheet.amount !== null) return [fr ? 'À valider' : 'Pending approval', 'bg-amber-50 text-amber-800']
  return [fr ? 'Montant indisponible' : 'No amount', 'bg-slate-100 text-slate-700']
}

function Kpi({ label, value, hint, tone = '' }) {
  return (
    <div className="rounded-lg border border-line bg-white px-3 py-2">
      <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</span>
      <strong className={`mt-0.5 block text-base tabular-nums ${tone || 'text-ink'}`}>{value}</strong>
      {hint && <small className="block text-[10px] text-muted">{hint}</small>}
    </div>
  )
}

/* Calcul expliqué : heures × taux pour un vacataire, fixe mensuel sinon. */
function Calculation({ sheet, hourly, fr }) {
  const { totals, formula, calculation, salary } = sheet
  if (hourly) {
    if (!formula.rate || formula.hours === null || formula.hours === undefined) {
      return <p className="m-0 text-xs text-amber-800">{calculation?.message || (fr ? 'Calcul impossible pour ce mois.' : 'No calculation for this month.')}</p>
    }
    const notDone = Math.max(0, totals.scheduledHours - totals.paidHours - totals.justifiedHours)
    return (
      <div className="grid gap-1.5 text-xs">
        <p className="m-0 text-sm font-semibold text-ink tabular-nums">
          {formatHours(formula.hours, fr)} × {formatMoney(formula.rate, fr)} = <span className="text-primary">{formatMoney(sheet.amount, fr)}</span>
        </p>
        <ul className="m-0 grid gap-0.5 pl-4 text-muted">
          <li>{fr ? 'Heures prévues à l’emploi du temps' : 'Scheduled hours'} : <b className="text-ink">{formatHours(totals.scheduledHours, fr)}</b></li>
          <li>{fr ? 'Heures de cours faites (payées)' : 'Lessons taught (paid)'} : <b className="text-ink">{formatHours(totals.paidHours, fr)}</b> — {fr ? 'une séance de cours = une heure' : 'one lesson = one hour'}</li>
          {totals.justifiedHours > 0 && <li>{fr ? 'Heures justifiées (non payées)' : 'Justified hours (unpaid)'} : <b className="text-ink">{formatHours(totals.justifiedHours, fr)}</b></li>}
          {notDone > 0 && <li>{fr ? 'Heures non faites (absences, cours manqués)' : 'Hours not taught (absences, missed lessons)'} : <b className="text-rose-700">{formatHours(notDone, fr)}</b></li>}
          <li>{fr ? 'Taux horaire' : 'Hourly rate'} : <b className="text-ink">{formatMoney(formula.rate, fr)}</b>{sheet.payRate?.effectiveFrom ? ` (${fr ? 'depuis le' : 'since'} ${sheet.payRate.effectiveFrom.split('-').reverse().join('/')})` : ''}</li>
        </ul>
        {salary?.approved && <p className="m-0 text-[11px] text-emerald-800">{fr ? 'Montant validé' : 'Approved amount'}{salary.approvedAt ? ` ${fr ? 'le' : 'on'} ${new Date(salary.approvedAt).toLocaleDateString(fr ? 'fr-FR' : 'en-GB')}` : ''}{salary.approvedBy ? ` ${fr ? 'par' : 'by'} ${salary.approvedBy}` : ''}.</p>}
      </div>
    )
  }
  return (
    <div className="grid gap-1 text-xs">
      <p className="m-0 text-sm font-semibold text-ink">
        {fr ? 'Salaire fixe mensuel' : 'Fixed monthly salary'} = <span className="text-primary">{sheet.amount !== null ? formatMoney(sheet.amount, fr) : (fr ? 'non renseigné' : 'not entered')}</span>
      </p>
      <p className="m-0 text-muted">{fr ? 'Le montant ne dépend pas des heures : les pointages et absences ci-dessous sont donnés pour information.' : 'The amount does not depend on hours: punches and absences below are for information.'}</p>
      {salary?.approved && <p className="m-0 text-[11px] text-emerald-800">{fr ? 'Montant validé' : 'Approved amount'}{salary.approvedAt ? ` ${fr ? 'le' : 'on'} ${new Date(salary.approvedAt).toLocaleDateString(fr ? 'fr-FR' : 'en-GB')}` : ''}.</p>}
    </div>
  )
}

/* Grille du mois, comme le relevé de la Pointeuse : une colonne par jour. */
function DayGrid({ sheet, hourly, detailed, fr }) {
  const letters = fr ? 'LMMJVSD' : 'MTWTFSS'
  const shade = (weekday) => (weekday === 6 ? 'bg-slate-100/80' : weekday === 5 ? 'bg-slate-50' : '')
  const label = 'sticky left-0 z-10 border-b border-r border-line bg-white px-2 py-1.5 text-left text-[11px] font-semibold text-muted whitespace-nowrap'
  const cell = (day) => `border-b border-r border-line/70 px-1 py-1 text-center tabular-nums ${shade(day.weekday)}`
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-max min-w-full border-separate border-spacing-0 text-xs">
        <thead><tr>
          <th className={`${label} !bg-slate-50`}>{fr ? 'Jour' : 'Day'}</th>
          {sheet.days.map((day) => (
            <th key={day.date} className={`min-w-11 border-b border-r border-line px-1 py-1 text-center font-normal ${day.weekday === 6 ? 'bg-slate-200/80' : 'bg-slate-50'}`}>
              <span className="block text-[10px] uppercase text-muted">{letters[day.weekday]}</span>
              <span className="text-sm font-semibold text-ink">{day.date.slice(8)}</span>
            </th>
          ))}
        </tr></thead>
        <tbody>
          <tr>
            <th scope="row" className={label}>{fr ? 'Pointages' : 'Punches'}</th>
            {sheet.days.map((day) => {
              const scans = detailed ? day.scans : day.scans.slice(0, 1)
              return (
                <td key={day.date} className={cell(day)}>
                  {!scans.length ? <span className="text-slate-300">-</span> : scans.map((scan, index) => (
                    <span key={index} className={`block rounded px-1 py-0.5 text-[11px] font-semibold ${index ? 'mt-0.5 bg-slate-50 text-slate-700 ring-1 ring-slate-200' : 'bg-emerald-50 text-emerald-900 ring-1 ring-emerald-100'}`}>{scan}</span>
                  ))}
                </td>
              )
            })}
          </tr>
          <tr>
            <th scope="row" className={label}>{fr ? 'Statut' : 'Status'}</th>
            {sheet.days.map((day) => {
              const status = statusOf(day)
              const title = [status ? status[fr ? 1 : 2] : '', ...day.notes].filter(Boolean).join(' — ')
              return (
                <td key={day.date} className={cell(day)} title={title || undefined}>
                  {status ? <span className={`inline-flex min-w-6 justify-center rounded-full px-1.5 py-0.5 text-[11px] font-bold ${status[3]}`} aria-label={status[fr ? 1 : 2]}>{status[0]}</span> : <span className="text-slate-300">·</span>}
                </td>
              )
            })}
          </tr>
          {sheet.timetableMode && (
            <tr>
              <th scope="row" className={label}>{fr ? 'Cours prévus' : 'Scheduled'}</th>
              {sheet.days.map((day) => <td key={day.date} className={`${cell(day)} text-muted`}>{day.lessons || ''}</td>)}
            </tr>
          )}
          {hourly && (
            <tr>
              <th scope="row" className={label}>{fr ? 'Heures payées' : 'Paid hours'}</th>
              {sheet.days.map((day) => (
                <td key={day.date} className={`${cell(day)} font-semibold ${day.lessons && day.paidHours < day.lessons ? 'text-rose-700' : 'text-ink'}`}>
                  {day.lessons || day.paidHours ? day.paidHours : ''}
                </td>
              ))}
            </tr>
          )}
          {detailed && (
            <tr>
              <th scope="row" className={label}>{fr ? 'Temps sur site' : 'Time on site'}</th>
              {sheet.days.map((day) => (
                <td key={day.date} className={`${cell(day)} text-[11px] text-muted`}>
                  {day.workedMinutes ? `${Math.floor(day.workedMinutes / 60)}h${String(day.workedMinutes % 60).padStart(2, '0')}` : ''}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

function MonthSection({ sheet, hourly, detailed, fr }) {
  const [state, tone] = payrollState(sheet, fr)
  const { totals } = sheet
  const notes = sheet.days.filter((day) => day.notes.length)
  return (
    <article className="grid gap-3 rounded-xl border border-line p-3 sm:p-4" aria-label={formatMonth(sheet.month, fr)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-base font-bold capitalize text-ink">{formatMonth(sheet.month, fr)}</h3>
        <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${tone}`}>{state}</span>
      </div>
      {!sheet.attendanceAvailable && (
        <p className="m-0 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{fr ? 'Aucun relevé de pointeuse pour ce mois.' : 'No punch clock report for this month.'}</p>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Kpi label={fr ? 'Jours pointés' : 'Days punched'} value={totals.punchedDays} hint={sheet.evaluatedUntil ? `${fr ? 'évalué jusqu’au' : 'until'} ${sheet.evaluatedUntil.split('-').reverse().join('/')}` : ''} />
        <Kpi label={fr ? 'Absences' : 'Absences'} value={`${totals.absentDays} ${fr ? 'jour(s)' : 'day(s)'}`} hint={totals.missedSessions ? `${totals.missedSessions} ${fr ? 'cours manqué(s)' : 'missed lesson(s)'}` : ''} tone={totals.absentDays ? 'text-rose-700' : ''} />
        {sheet.timetableMode && <Kpi label={fr ? 'Heures prévues' : 'Scheduled hours'} value={formatHours(totals.scheduledHours, fr)} hint={`${totals.expectedDays} ${fr ? 'jour(s) de cours' : 'teaching day(s)'}`} />}
        {hourly && <Kpi label={fr ? 'Heures payées' : 'Paid hours'} value={formatHours(totals.paidHours, fr)} hint={totals.justifiedHours ? `${formatHours(totals.justifiedHours, fr)} ${fr ? 'justifiée(s)' : 'justified'}` : ''} />}
        <Kpi label={fr ? 'Temps sur site' : 'Time on site'} value={formatHours(totals.hoursOnSite, fr)} hint={totals.lateDays ? `${totals.lateDays} ${fr ? 'retard(s)' : 'late day(s)'}` : ''} />
        <Kpi label={fr ? 'Montant' : 'Amount'} value={sheet.amount !== null ? formatMoney(sheet.amount, fr) : '—'} tone="text-primary" />
      </div>
      <section className="rounded-lg bg-slate-50 px-3 py-2.5" aria-label={fr ? 'Calcul du salaire' : 'Salary calculation'}>
        <span className="mb-1 block text-[10px] font-extrabold uppercase tracking-[.12em] text-emerald-800">{fr ? 'Calcul du salaire' : 'Salary calculation'}</span>
        <Calculation sheet={sheet} hourly={hourly} fr={fr} />
        {sheet.bonuses.length > 0 && (
          <p className="mb-0 mt-2 text-[11px] text-muted">
            {fr ? 'Primes du mois (versées à part, non incluses)' : 'Bonuses this month (paid separately, not included)'} : {sheet.bonuses.map((bonus) => `${bonus.title} ${formatMoney(bonus.amount, fr)}`).join(' · ')}
          </p>
        )}
      </section>
      <DayGrid sheet={sheet} hourly={hourly} detailed={detailed} fr={fr} />
      {detailed && notes.length > 0 && (
        <ul className="m-0 grid gap-0.5 pl-4 text-[11px] text-muted">
          {notes.map((day) => <li key={day.date}><b className="text-ink">{day.date.split('-').reverse().join('/')}</b> : {day.notes.join(' ; ')}</li>)}
        </ul>
      )}
    </article>
  )
}

export function SalarySheet({ language, school, staffCode, staffName, initialMonths = [], onClose }) {
  const fr = language !== 'en'
  const [months, setMonths] = useState(() => [...new Set(initialMonths.filter(Boolean))].sort().slice(-MAX_MONTHS))
  const [monthToAdd, setMonthToAdd] = useState('')
  const [detailed, setDetailed] = useState(false)
  const [state, setState] = useState({ key: '', data: null, error: '' })
  const key = `${school}|${staffCode}|${months.join(',')}`

  useEffect(() => {
    if (!months.length) return undefined
    let cancelled = false
    const params = new URLSearchParams({ department: school, staffCode, months: months.join(',') })
    apiGet(`/api/rh/salary/sheet/?${params}`)
      .then((data) => { if (!cancelled) setState({ key, data, error: '' }) })
      .catch((error) => { if (!cancelled) setState({ key, data: null, error: error.message }) })
    return () => { cancelled = true }
  }, [key, school, staffCode, months])

  const loading = months.length > 0 && state.key !== key
  const data = state.key === key ? state.data : null
  const staff = data?.staff
  const hourly = Boolean(staff?.hourly)
  const status = useMemo(() => {
    if (!staff) return ''
    return staff.employment === 'vacant' ? employmentLabel('vacataire', fr, 'cleaning') : employmentLabel(staff.employment, fr, staff.personnelType)
  }, [staff, fr])

  function addMonth() {
    if (!monthToAdd || months.includes(monthToAdd) || months.length >= MAX_MONTHS) return
    setMonths((current) => [...current, monthToAdd].sort())
    setMonthToAdd('')
  }

  return (
    <Modal onClose={onClose} labelledBy="salary-sheet-title" className="dialog-panel salary-history-dialog">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <span className="dialog-eyebrow">{staffCode}{staff ? ` · ${status} · ${personnelTypeLabel(staff.personnelType, fr)} · ${staff.department}` : ''}</span>
          <h2 id="salary-sheet-title" className="m-0 text-lg font-bold text-ink">{staff?.name || staffName}</h2>
          <p className="mt-1 text-xs text-muted">{fr ? 'Fiche de paie : pointages du mois, heures, absences et calcul du salaire' : 'Pay sheet: punches, hours, absences and salary calculation'}</p>
        </div>
        <button type="button" className="dialog-close rounded-lg p-2 hover:bg-slate-100" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}><X size={18} /></button>
      </div>

      <div className="mb-3 flex flex-wrap items-end gap-2 border-b border-line pb-3">
        <div className="flex flex-wrap gap-1.5" aria-label={fr ? 'Mois de la fiche' : 'Sheet months'}>
          {months.map((item) => (
            <span key={item} className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold capitalize text-emerald-900">
              {formatMonth(item, fr)}
              {months.length > 1 && (
                <button type="button" className="rounded-full p-0.5 hover:bg-emerald-100" aria-label={`${fr ? 'Retirer' : 'Remove'} ${item}`} onClick={() => setMonths((current) => current.filter((value) => value !== item))}><X size={12} /></button>
              )}
            </span>
          ))}
        </div>
        <label className="filter-field ml-auto">
          <span>{fr ? 'Associer un mois' : 'Add a month'}</span>
          <input aria-label={fr ? 'Mois à associer' : 'Month to add'} type="month" value={monthToAdd} onChange={(event) => setMonthToAdd(event.target.value)} />
        </label>
        <button type="button" className="secondary-button" disabled={!monthToAdd || months.includes(monthToAdd) || months.length >= MAX_MONTHS} onClick={addMonth}><Plus size={14} />{fr ? 'Ajouter' : 'Add'}</button>
        <div className="inline-flex rounded-md border border-line bg-white p-0.5" role="group" aria-label={fr ? 'Affichage des pointages' : 'Punch view'}>
          {[[false, fr ? 'Compacte' : 'Compact'], [true, fr ? 'Détaillée' : 'Detailed']].map(([value, text]) => (
            <button key={text} type="button" aria-pressed={detailed === value} onClick={() => setDetailed(value)}
              className={`rounded px-2.5 py-1 text-xs font-semibold ${detailed === value ? 'bg-primary text-white' : 'text-muted hover:text-ink'}`}>{text}</button>
          ))}
        </div>
      </div>

      {state.error && state.key === key && <p className="app-error" role="alert">{state.error}</p>}
      {loading && <p className="text-xs text-muted" aria-live="polite">{fr ? 'Chargement de la fiche…' : 'Loading…'}</p>}

      {data && (
        <div className="grid gap-3">
          {data.months.length > 1 && (
            <section className="grid grid-cols-2 gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 sm:grid-cols-4" aria-label={fr ? 'Total des mois' : 'Total of months'}>
              <Kpi label={fr ? `Total sur ${data.months.length} mois` : `Total over ${data.months.length} months`} value={formatMoney(data.total.amount, fr)} tone="text-primary"
                hint={data.total.monthsWithAmount < data.months.length ? `${data.total.monthsWithAmount}/${data.months.length} ${fr ? 'mois avec montant' : 'months with amount'}` : ''} />
              {hourly && <Kpi label={fr ? 'Heures payées' : 'Paid hours'} value={formatHours(data.total.paidHours, fr)} />}
              <Kpi label={fr ? 'Absences' : 'Absences'} value={`${data.total.absentDays} ${fr ? 'jour(s)' : 'day(s)'}`} tone={data.total.absentDays ? 'text-rose-700' : ''} />
              <Kpi label={fr ? 'Temps sur site' : 'Time on site'} value={formatHours(data.total.hoursOnSite, fr)} />
            </section>
          )}
          {data.months.map((sheet) => <MonthSection key={sheet.month} sheet={sheet} hourly={hourly} detailed={detailed} fr={fr} />)}
          <p className="m-0 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
            {LEGEND.map((code) => <span key={code}><b className="text-ink">{STATUS[code][0]}</b> {STATUS[code][fr ? 1 : 2]}</span>)}
          </p>
        </div>
      )}
    </Modal>
  )
}
