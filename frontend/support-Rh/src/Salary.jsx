import { useEffect, useMemo, useState } from 'react'
import { Banknote, CalendarDays, Check, Printer, Save, Search, UsersRound, X } from 'lucide-react'
import { apiGet, apiSend } from './api/client'
import { SalarySheet } from './SalarySheet'
import { employmentLabel } from './utils/employment'
import { PERSONNEL_TYPES, personnelTypeLabel } from './utils/personnelTypes'
import { buildSalaryReportHtml } from './utils/salaryReport'
import { printHtml } from './utils/timetablePrint'

const EMPTY_ROWS = []
const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase()
const formatMoney = (value, fr = true) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 2 }).format(Number(value) || 0)} FCFA`
const formatMonth = (value, fr = true) => new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { month: 'long', year: 'numeric' }).format(new Date(`${value}-01T12:00:00`))
const activeEmploymentTypes = (personnelType) => personnelType === 'cleaning' ? ['permanent', 'vacant'] : ['permanent', 'vacataire']
const displayEmployment = (row, fr) => row.employment === 'vacant'
  ? employmentLabel('vacataire', fr, 'cleaning')
  : employmentLabel(row.employment, fr, row.personnelType)
const isHourlyPaid = (row) => row.personnelType === 'collaborator' && row.employment !== 'permanent'
const storedOrCalculatedAmount = (row) => {
  if (row.salary?.approved) return Number(row.salary.amount)
  if (isHourlyPaid(row)) return row.calculation?.status === 'ready' ? Number(row.calculation.amount) : null
  const amount = row.salary?.amount
  return amount !== '' && amount !== null && amount !== undefined && Number.isFinite(Number(amount))
    ? Number(amount)
    : null
}
function amountFor(row, draft) {
  if (row.salary?.approved) return Number(row.salary.amount)
  if (isHourlyPaid(row)) {
    if (row.calculation?.status === 'ready') return Number(row.calculation.amount)
    return null
  }
  const amount = draft ?? row.salary?.amount
  return amount !== '' && amount !== null && amount !== undefined && Number.isFinite(Number(amount))
    ? Number(amount)
    : null
}

export function SalaryView({ language, schools = [], school = '', onSchool, initialMonth = '', canManage = false }) {
  const fr = language !== 'en'
  const [month, setMonth] = useState(initialMonth || new Date().toISOString().slice(0, 7))
  const [personnelType, setPersonnelType] = useState('collaborator')
  const [employment, setEmployment] = useState('')
  const [query, setQuery] = useState('')
  const [printStaffCode, setPrintStaffCode] = useState('')
  const [comparisonMonths, setComparisonMonths] = useState([initialMonth || new Date().toISOString().slice(0, 7)])
  const [monthToAdd, setMonthToAdd] = useState('')
  const [selectedStaffCode, setSelectedStaffCode] = useState('')
  const [state, setState] = useState({ key: '', rowsByMonth: {}, error: '' })
  const [rateDrafts, setRateDrafts] = useState({})
  const [salaryDrafts, setSalaryDrafts] = useState({})
  const [rateErrors, setRateErrors] = useState({})
  const [salaryErrors, setSalaryErrors] = useState({})
  const [savingCode, setSavingCode] = useState('')
  const [validating, setValidating] = useState(false)
  const [validationMessage, setValidationMessage] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const requestedMonths = useMemo(
    () => [...new Set([month, ...comparisonMonths].filter(Boolean))].sort(),
    [month, comparisonMonths],
  )
  const requestKey = `${school}|${personnelType}|${employment}|${requestedMonths.join(',')}|${reloadKey}`

  useEffect(() => {
    let cancelled = false
    Promise.all(requestedMonths.map(async (requestedMonth) => {
      const params = new URLSearchParams({ department: school, month: requestedMonth, personnelType })
      if (employment) params.set('employment', employment)
      return [requestedMonth, await apiGet(`/api/rh/salary/?${params}`)]
    }))
      .then((results) => {
        if (cancelled) return
        const rowsByMonth = Object.fromEntries(results.map(([requestedMonth, data]) => [requestedMonth, data.rows || []]))
        const nextRows = rowsByMonth[month] || []
        setState({ key: requestKey, rowsByMonth, error: '' })
        setRateDrafts(Object.fromEntries(nextRows.map((row) => [row.code, row.payRate?.amount || ''])))
        setSalaryDrafts(Object.fromEntries(nextRows.map((row) => [row.code, row.salary?.amount || ''])))
        setRateErrors({})
        setSalaryErrors({})
      })
      .catch((error) => {
        if (!cancelled) setState({ key: requestKey, rowsByMonth: {}, error: error.message })
      })
    return () => { cancelled = true }
  }, [requestKey, school, personnelType, employment, month, requestedMonths])

  const loading = state.key !== requestKey
  const rowsByMonth = state.key === requestKey ? state.rowsByMonth : {}
  const rows = rowsByMonth[month] || EMPTY_ROWS
  const selectedStaff = rows.find((row) => row.code === selectedStaffCode)
  const monthSummaries = comparisonMonths.map((selectedMonth) => {
    const monthRows = rowsByMonth[selectedMonth] || EMPTY_ROWS
    const activeRows = monthRows.filter((row) => row.active)
    const approvedRows = monthRows.filter((row) => row.salary?.approved)
    const total = monthRows.reduce((sum, row) => sum + (storedOrCalculatedAmount(row) || 0), 0)
    return { month: selectedMonth, activeCount: activeRows.length, approvedCount: approvedRows.length, total }
  })
  const visibleRows = useMemo(() => {
    const needle = normalize(query.trim())
    return rows.filter((row) => !needle || normalize(`${row.name} ${row.code}`).includes(needle))
  }, [rows, query])
  const statusOptions = activeEmploymentTypes(personnelType)
  const paidRows = visibleRows.filter((row) => amountFor(row, salaryDrafts[row.code]) !== null)
  const salaryTotal = paidRows.reduce((total, row) => total + amountFor(row, salaryDrafts[row.code]), 0)
  const readyToValidate = visibleRows.filter((row) => {
    const amount = amountFor(row, salaryDrafts[row.code])
    return amount !== null && amount >= 0 && !row.salary?.approved
      && (isHourlyPaid(row)
        ? row.calculation?.status === 'ready'
        : amount > 0)
  })

  function addComparisonMonth() {
    if (!monthToAdd || comparisonMonths.includes(monthToAdd)) return
    setComparisonMonths((current) => [...current, monthToAdd].sort())
    setMonthToAdd('')
  }

  function removeComparisonMonth(value) {
    setComparisonMonths((current) => current.filter((item) => item !== value))
  }

  async function saveRate(row) {
    setSavingCode(row.code)
    setRateErrors((current) => ({ ...current, [row.code]: '' }))
    try {
      await apiSend('/api/rh/salary/rates/', {
        method: 'POST',
        json: {
          staffCode: row.code,
          department: school,
          effectiveFrom: `${month}-01`,
          amount: rateDrafts[row.code],
        },
      })
      setReloadKey((current) => current + 1)
    } catch (error) {
      setRateErrors((current) => ({ ...current, [row.code]: error.message }))
    } finally {
      setSavingCode('')
    }
  }

  async function saveMonthlySalary(row) {
    const amount = salaryDrafts[row.code]
    setSavingCode(row.code)
    setSalaryErrors((current) => ({ ...current, [row.code]: '' }))
    try {
      await apiSend('/api/rh/salary/', {
        method: 'POST',
        json: {
          staffCode: row.code,
          department: school,
          month,
          amount,
          workedHours: null,
        },
      })
      setReloadKey((current) => current + 1)
    } catch (error) {
      setSalaryErrors((current) => ({ ...current, [row.code]: error.message }))
    } finally {
      setSavingCode('')
    }
  }

  async function validatePayroll() {
    const items = readyToValidate.map((row) => ({
      staffCode: row.code,
      amount: String(amountFor(row, salaryDrafts[row.code])),
      workedHours: isHourlyPaid(row) ? row.calculation.workedHours : null,
    }))
    setValidating(true)
    setValidationMessage('')
    setState((current) => ({ ...current, error: '' }))
    try {
      const result = await apiSend('/api/rh/salary/validate/', {
        method: 'POST',
        json: { department: school, month, rows: items },
      })
      setValidationMessage(fr
        ? `${result.validated} salaire(s) enregistré(s) et validé(s) pour ${month}.`
        : `${result.validated} salaries saved and approved for ${month}.`)
      setReloadKey((current) => current + 1)
    } catch (error) {
      setState((current) => ({ ...current, error: error.message }))
    } finally {
      setValidating(false)
    }
  }

  function printReport() {
    const reportRows = printStaffCode
      ? rows.filter((row) => row.code === printStaffCode)
      : visibleRows
    const html = buildSalaryReportHtml({
      fr,
      school,
      personnelType,
      employment,
      month,
      rows: reportRows,
      individual: Boolean(printStaffCode),
      filtersLabel: query.trim() ? `${fr ? 'Recherche' : 'Search'} : ${query.trim()}` : '',
      printedAt: new Date(),
    })
    printHtml(html, document, {
      onError: () => setState((current) => ({
        ...current,
        error: fr
          ? 'La fiche n’a pas pu être ouverte pour impression. Autorisez les fenêtres d’impression puis réessayez.'
          : 'The statement could not be opened for printing. Allow print windows and try again.',
      })),
    })
  }

  return (
    <div className={`view-stack salary-module ${loading && state.key ? 'tc-refreshing' : ''}`}>
      <section className="panel flex flex-wrap items-end justify-between gap-4 p-4 sm:p-5">
        <div className="min-w-[15rem] flex-1">
          <span className="text-[10px] font-extrabold tracking-[.12em] text-emerald-800">{fr ? 'PAIE MENSUELLE' : 'MONTHLY PAYROLL'}</span>
          <h2 className="mb-1 mt-1 text-xl font-bold text-ink">{fr ? 'Calcul et validation des salaires' : 'Salary calculation and approval'}</h2>
          <p className="m-0 max-w-2xl text-xs leading-relaxed text-muted">
            {fr
              ? 'Vacataires : heures travaillées × taux horaire. Une période de cours compte pour une heure, comme dans les fiches de paie. Permanents : montant mensuel fixe.'
              : 'Casual staff: hours worked × hourly rate. Each lesson period counts as one hour, as in the payroll documents. Permanent staff: fixed monthly amount.'}
          </p>
        </div>
        <div className="grid w-full gap-3 sm:w-auto sm:grid-cols-2">
          <label className="filter-field">
            <span>{fr ? 'Établissement' : 'School'}</span>
            <select aria-label={fr ? 'Établissement du salaire' : 'Salary school'} value={school} onChange={(event) => { setValidationMessage(''); onSchool?.(event.target.value) }}>
              {schools.map((item) => <option key={item.code} value={item.code}>{item.code}</option>)}
              {!schools.length && school && <option value={school}>{school}</option>}
            </select>
          </label>
          <label className="filter-field">
            <span>{fr ? 'Mois courant (édition et impression)' : 'Current month (editing and printing)'}</span>
            <input aria-label={fr ? 'Mois de paie' : 'Pay month'} type="month" value={month} onChange={(event) => {
              const nextMonth = event.target.value
              setValidationMessage('')
              setMonth(nextMonth)
              setComparisonMonths((current) => current.includes(nextMonth) ? current : [...current, nextMonth].sort())
            }} />
          </label>
          <label className="filter-field sm:col-span-2">
            <span>{fr ? 'Catégorie du personnel' : 'Staff category'}</span>
            <select aria-label={fr ? 'Catégorie du salaire' : 'Salary category'} value={personnelType} onChange={(event) => { setValidationMessage(''); setPersonnelType(event.target.value); setEmployment('') }}>
              {PERSONNEL_TYPES.map(({ value }) => <option key={value} value={value}>{personnelTypeLabel(value, fr)}</option>)}
            </select>
          </label>
        </div>
      </section>

      <section className="panel grid gap-4 p-4 sm:p-5" aria-label={fr ? 'Comparaison des mois' : 'Month comparison'}>
        <div className="flex flex-wrap items-end gap-3">
          <label className="filter-field">
            <span>{fr ? 'Ajouter un mois à comparer' : 'Add a month to compare'}</span>
            <input aria-label={fr ? 'Mois à ajouter' : 'Month to add'} type="month" value={monthToAdd} onChange={(event) => setMonthToAdd(event.target.value)} />
          </label>
          <button type="button" className="secondary-button" disabled={!monthToAdd || comparisonMonths.includes(monthToAdd)} onClick={addComparisonMonth}>
            {fr ? 'Ajouter le mois' : 'Add month'}
          </button>
          <span className="text-xs text-muted">{fr ? 'Sélectionnez un ou plusieurs mois pour comparer l’activité et les états de paie.' : 'Select one or more months to compare activity and payroll status.'}</span>
        </div>
        <div className="flex flex-wrap gap-2" aria-label={fr ? 'Mois sélectionnés' : 'Selected months'}>
          {comparisonMonths.map((selectedMonth) => (
            <span key={selectedMonth} className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900">
              {formatMonth(selectedMonth, fr)}
              <button type="button" className="rounded-full p-1 hover:bg-emerald-100" aria-label={`${fr ? 'Retirer' : 'Remove'} ${selectedMonth}`} onClick={() => removeComparisonMonth(selectedMonth)}>
                <X size={13} />
              </button>
            </span>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {monthSummaries.map((summary) => (
            <article key={summary.month} className="rounded-xl border border-line bg-slate-50 p-3">
              <strong className="block text-sm capitalize text-ink">{formatMonth(summary.month, fr)}</strong>
              <span className="mt-2 block text-xs text-muted">{summary.activeCount} {fr ? 'collaborateur(s) actif(s)' : 'active staff'}</span>
              <span className="mt-1 block text-xs text-muted">{summary.approvedCount} {fr ? 'salaire(s) validé(s)' : 'approved salaries'}</span>
              <span className="mt-2 block text-sm font-bold tabular-nums text-ink">{formatMoney(summary.total, fr)}</span>
            </article>
          ))}
        </div>
      </section>

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label={fr ? 'Résumé des salaires' : 'Salary summary'}>
        <article className="panel p-4">
          <span className="flex items-center gap-2 text-xs font-medium text-muted"><Banknote size={15} className="text-primary" />{fr ? 'Masse salariale affichée' : 'Displayed payroll total'}</span>
          <strong className="mt-2 block text-xl font-bold tabular-nums text-ink">{formatMoney(salaryTotal, fr)}</strong>
          <small className="text-[11px] text-muted">{paidRows.length} / {visibleRows.length} {fr ? 'montants disponibles' : 'amounts available'}</small>
        </article>
        <article className="panel p-4">
          <span className="flex items-center gap-2 text-xs font-medium text-muted"><UsersRound size={15} className="text-primary" />{fr ? 'Collaborateurs' : 'Staff members'}</span>
          <strong className="mt-2 block text-xl font-bold tabular-nums text-ink">{visibleRows.length}</strong>
          <small className="text-[11px] text-muted">{school} · {personnelTypeLabel(personnelType, fr)}{employment ? ` · ${employmentLabel(employment === 'vacant' ? 'vacataire' : employment, fr, personnelType)}` : ''}</small>
        </article>
        <article className="panel p-4">
          <span className="flex items-center gap-2 text-xs font-medium text-muted"><CalendarDays size={15} className="text-primary" />{fr ? 'Période de paie' : 'Pay period'}</span>
          <strong className="mt-2 block text-xl font-bold text-ink">{month}</strong>
          <small className="text-[11px] text-muted">{fr ? 'Les montants validés sont conservés pour ce mois.' : 'Approved amounts are saved for this month.'}</small>
        </article>
      </section>

      <section className="panel overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line p-4 xl:flex-row xl:items-center">
          <div className="flex min-w-0 flex-1 flex-col gap-3 md:flex-row md:items-center">
            <label className="search-box !h-12 !w-full min-w-0 flex-1 gap-3 rounded-xl px-4 sm:min-w-[20rem]">
              <Search size={19} />
              <input className="!text-base" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Rechercher par nom ou matricule…' : 'Search by name or staff code…'} aria-label={fr ? 'Rechercher un salaire' : 'Search salary'} />
            </label>
            <div className="pq-status-filters salary-status-filters" role="group" aria-label={fr ? 'Filtrer par statut' : 'Filter by status'}>
              <button type="button" aria-pressed={!employment} className={!employment ? 'pq-status-active' : ''} onClick={() => { setValidationMessage(''); setEmployment('') }}>{fr ? 'Tous' : 'All'}</button>
              {statusOptions.map((value) => <button key={value} type="button" aria-pressed={employment === value} className={employment === value ? 'pq-status-active' : ''} onClick={() => { setValidationMessage(''); setEmployment(value) }}>{employmentLabel(value === 'vacant' ? 'vacataire' : value, fr, personnelType)}</button>)}
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="filter-field">
              <span>{fr ? 'Imprimer' : 'Print'}</span>
              <select aria-label={fr ? 'Collaborateur à imprimer' : 'Staff member to print'} value={printStaffCode} onChange={(event) => setPrintStaffCode(event.target.value)}>
                <option value="">{fr ? 'Paie affichée' : 'Displayed payroll'}</option>
                {rows.map((row) => <option key={row.code} value={row.code}>{row.name}</option>)}
              </select>
            </label>
            <button type="button" className="secondary-button self-start xl:self-auto" disabled={!(printStaffCode ? rows.some((row) => row.code === printStaffCode) : visibleRows.length) || loading} onClick={printReport}>
              <Printer size={15} />{printStaffCode ? (fr ? 'Fiche individuelle' : 'Individual statement') : (fr ? 'Imprimer le global' : 'Print payroll')}
            </button>
          </div>
        </div>

        {state.error && state.key === requestKey && <p className="app-error mx-4 mb-3 mt-3" role="alert">{state.error}</p>}
        {validationMessage && <p className="mx-4 mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800" role="status">{validationMessage}</p>}

        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <p className="m-0 text-xs text-muted" role="status">
            {loading ? (fr ? 'Chargement…' : 'Loading…') : `${visibleRows.length} ${fr ? 'collaborateur(s)' : 'staff member(s)'} · ${month}`}
          </p>
          {canManage && <button type="button" className="primary-button" disabled={validating || Boolean(savingCode) || loading || !readyToValidate.length} onClick={validatePayroll}>
            {validating ? <span>{fr ? 'Validation…' : 'Approving…'}</span> : <><Check size={15} />{fr ? `Valider les ${readyToValidate.length} salaires affichés` : `Approve the ${readyToValidate.length} displayed salaries`}</>}
          </button>}
        </div>

        {!loading && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] border-collapse text-left text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="sticky left-0 z-10 border-y border-line bg-slate-50 px-3 py-3">{fr ? 'Collaborateur' : 'Staff member'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'Statut' : 'Status'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'Heures travaillées' : 'Hours worked'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'Taux horaire / fixe' : 'Hourly rate / fixed'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'Salaire du mois' : 'Monthly salary'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'État' : 'Status'}</th>
                  {canManage && <th className="border-y border-line px-3 py-3">{fr ? 'Action' : 'Action'}</th>}
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => {
                  const hourlyPaid = isHourlyPaid(row)
                  const currentAmount = amountFor(row, salaryDrafts[row.code])
                  const approved = Boolean(row.salary?.approved)
                  return (
                    <tr key={row.code} className="border-b border-line/70 align-middle last:border-0">
                      <th scope="row" className="sticky left-0 bg-white px-3 py-3 text-left">
                        <button type="button" className="block text-left text-xs font-semibold text-primary underline-offset-2 hover:underline" onClick={() => setSelectedStaffCode(row.code)} aria-label={`${fr ? 'Ouvrir la fiche de paie de' : 'Open the pay sheet of'} ${row.name}`}>
                          {row.name}
                        </button>
                        <span className="mt-1 block text-[10px] font-normal text-muted">{row.code} · {personnelTypeLabel(row.personnelType, fr)}</span>
                      </th>
                      <td className="px-3 py-3"><span className="inline-flex rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-700">{displayEmployment(row, fr)}</span></td>
                      <td className="px-3 py-3">
                        {hourlyPaid
                          ? <div className="grid gap-1">
                            <strong className="text-sm tabular-nums text-ink">{row.salary?.approved && row.salary.workedHours !== null && row.salary.workedHours !== undefined ? row.salary.workedHours : (row.calculation?.workedHours ?? '—')}</strong>
                            <small className="text-muted">{row.calculation ? `${row.calculation.scheduledHours} ${fr ? 'prévues' : 'scheduled'} · ${row.calculation.justifiedHours} ${fr ? 'justifiée(s)' : 'justified'}` : (fr ? 'Données de présence indisponibles' : 'Attendance data unavailable')}</small>
                          </div>
                          : <span className="text-muted">—</span>}
                      </td>
                      <td className="px-3 py-3">
                        {hourlyPaid ? <div className="grid gap-1">
                          {canManage
                            ? <div className="flex items-center gap-2">
                              <input aria-label={fr ? `Taux horaire de ${row.name}` : `Hourly rate for ${row.name}`} type="number" min="0.01" step="0.01" value={rateDrafts[row.code] || ''} onChange={(event) => setRateDrafts((current) => ({ ...current, [row.code]: event.target.value }))} className="min-h-9 w-36 rounded-lg border border-line px-3 text-xs font-semibold tabular-nums text-ink" placeholder={fr ? 'Taux / heure' : 'Rate / hour'} />
                              <button type="button" className="secondary-button !min-h-9 !px-2 !text-[11px]" disabled={savingCode === row.code || !rateDrafts[row.code]} onClick={() => saveRate(row)}><Save size={13} />{savingCode === row.code ? (fr ? 'Enregistrement…' : 'Saving…') : (fr ? 'Enregistrer le taux' : 'Save rate')}</button>
                            </div>
                            : <strong className="tabular-nums text-ink">{row.payRate ? formatMoney(row.payRate.amount, fr) : '—'}</strong>}
                          {rateErrors[row.code] && <small className="text-rose-700" role="alert">{rateErrors[row.code]}</small>}
                          {row.calculation?.status === 'issue' && <small className="text-amber-800">{row.calculation.message}</small>}
                        </div> : <span className="text-muted">{fr ? 'Fixe mensuel' : 'Fixed monthly'}</span>}
                      </td>
                      <td className="px-3 py-3">
                        {canManage && !hourlyPaid
                          ? <input aria-label={fr ? `Salaire de ${row.name}` : `Salary for ${row.name}`} type="number" min="0.01" step="0.01" value={salaryDrafts[row.code] || ''} onChange={(event) => setSalaryDrafts((current) => ({ ...current, [row.code]: event.target.value }))} className="min-h-10 w-44 rounded-lg border border-line px-3 text-sm font-semibold tabular-nums text-ink" placeholder={fr ? 'Montant mensuel' : 'Monthly amount'} />
                          : <strong className="tabular-nums text-ink">{currentAmount !== null ? formatMoney(currentAmount, fr) : '—'}</strong>}
                        {row.salary?.approved && <small className="mt-1 block text-[10px] text-emerald-800">{fr ? `Validé le ${month}` : `Approved for ${month}`}</small>}
                        {salaryErrors[row.code] && <small className="block text-rose-700" role="alert">{salaryErrors[row.code]}</small>}
                      </td>
                      <td className="px-3 py-3">
                        {approved
                          ? <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-1 font-semibold text-emerald-800"><Check size={12} />{fr ? 'Validé' : 'Approved'}</span>
                          : currentAmount !== null
                            ? <span className="text-muted">{fr ? 'À valider' : 'Pending'}</span>
                            : <span className="text-muted">{fr ? '—' : '—'}</span>}
                      </td>
                      {canManage && <td className="px-3 py-3">
                        {!hourlyPaid && <button type="button" className="secondary-button !min-h-9 !px-3" disabled={savingCode === row.code || !salaryDrafts[row.code]} onClick={() => saveMonthlySalary(row)}>
                          <Save size={14} />{savingCode === row.code ? (fr ? 'Enregistrement…' : 'Saving…') : (fr ? 'Enregistrer' : 'Save')}
                        </button>}
                      </td>}
                    </tr>
                  )
                })}
                {!visibleRows.length && <tr><td colSpan={canManage ? 7 : 6} className="px-4 py-10 text-center text-sm text-muted">{state.error ? (fr ? 'Impossible de charger les salaires.' : 'Unable to load salaries.') : (fr ? 'Aucun collaborateur pour cette sélection.' : 'No staff for this selection.')}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-slate-50/60 px-4 py-3 text-xs">
          <span className="font-semibold text-ink">{fr ? `Total affiché · ${paidRows.length} salaire(s)` : `Displayed total · ${paidRows.length} salaries`}</span>
          <strong className="tabular-nums text-ink">{formatMoney(salaryTotal, fr)}</strong>
          <span className="w-full text-[10px] text-muted">{fr ? 'Les absences ne sont pas payées aux vacataires. Les primes éventuelles restent séparées du salaire.' : 'Absences are unpaid for casual staff. Any bonuses remain separate from salary.'}</span>
        </div>
      </section>
      {selectedStaff && <SalarySheet
        language={language}
        school={school}
        staffCode={selectedStaff.code}
        staffName={selectedStaff.name}
        initialMonths={[month, ...comparisonMonths]}
        onClose={() => setSelectedStaffCode('')}
      />}
    </div>
  )
}
