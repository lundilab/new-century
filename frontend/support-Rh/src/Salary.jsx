import { useEffect, useMemo, useState } from 'react'
import { Banknote, CalendarDays, Check, Lock, Pencil, Printer, Save, Search, UsersRound, X } from 'lucide-react'
import { apiGet, apiSend } from './api/client'
import { SalarySheet } from './SalarySheet'
import { DefaultSalaries } from './components/DefaultSalaries'
import { employmentLabel } from './utils/employment'
import { hasEmploymentStatus, personnelTypeLabel, personnelTypesForSchool } from './utils/personnelTypes'
import { buildSalaryReportHtml } from './utils/salaryReport'
import { deductionFor, formatRate } from './utils/salaryDeduction'
import { printHtml } from './utils/timetablePrint'
import { LoadingProgress } from './components/LoadingProgress'

const EMPTY_ROWS = []
const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase()
const formatMoney = (value, fr = true) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 2 }).format(Number(value) || 0)} FCFA`
const formatHours = (value, fr = true) => (value === null || value === undefined || value === '' ? '—'
  : `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 2 }).format(Number(value))} h`)
const formatMonth = (value, fr = true) => new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { month: 'long', year: 'numeric' }).format(new Date(`${value}-01T12:00:00`))
const activeEmploymentTypes = (personnelType) => personnelType === 'cleaning' ? ['permanent', 'vacant'] : ['permanent', 'vacataire']
const usesManualAbsenceDivisor = (code) => ['NCBS', 'NCIIBS', 'NC2BS'].includes(String(code || '').trim().toUpperCase())
const displayEmployment = (row, fr) => row.employment === 'vacant'
  ? employmentLabel('vacataire', fr, 'cleaning')
  : employmentLabel(row.employment, fr, row.personnelType)
// Payé à l'heure : vacataire d'une école avec emploi du temps (le backend le précise).
const isHourlyPaid = (row) => row.hourly ?? (row.personnelType === 'collaborator' && row.employment !== 'permanent')
// Salaire fixe proposé : montant enregistré pour le mois, sinon salaire par défaut de la catégorie.
// Montant calculé par le serveur à chaque chargement (fixedAmount) : jamais une
// valeur gardée d'un affichage précédent.
const fixedDefault = (row) => row.fixedAmount || (row.legacyHourlySalary ? '' : row.salary?.amount) || row.defaultAmount || ''
const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100
const storedOrCalculatedAmount = (row) => {
  return payableFor(row, fixedDefault(row))
}
function amountFor(row, draft) {
  if (isHourlyPaid(row)) {
    if (row.salary?.approved && !row.outdated) return Number(row.salary.amount)
    if (row.calculation?.status === 'ready') return Number(row.calculation.amount)
    return null
  }
  const amount = draft ?? fixedDefault(row)
  return amount !== '' && amount !== null && amount !== undefined && Number.isFinite(Number(amount))
    ? Number(amount)
    : null
}
function payableFor(row, draft) {
  if (row.salary?.approved && !row.outdated) return Number(row.salary.amount)
  const amount = amountFor(row, draft)
  if (amount === null || isHourlyPaid(row) || !row.prorata?.applied) return amount
  return roundMoney(amount * Number(row.prorata.factor || 1))
}

export function SalaryView({ language, schools = [], school = '', onSchool, initialMonth = '', canManage = false }) {
  const fr = language !== 'en'
  const [month, setMonth] = useState(initialMonth || new Date().toISOString().slice(0, 7))
  const [personnelType, setPersonnelType] = useState('collaborator')
  const [employmentChoice, setEmployment] = useState('')
  const [query, setQuery] = useState('')
  const [printStaffCode, setPrintStaffCode] = useState('')
  const [includeAbsentDays, setIncludeAbsentDays] = useState(true)
  const [comparisonMonths, setComparisonMonths] = useState([initialMonth || new Date().toISOString().slice(0, 7)])
  const [monthToAdd, setMonthToAdd] = useState('')
  const [selectedStaffCode, setSelectedStaffCode] = useState('')
  const [state, setState] = useState({ key: '', rowsByMonth: {}, deductionRates: {}, error: '' })
  const [rateDrafts, setRateDrafts] = useState({})
  const [salaryDrafts, setSalaryDrafts] = useState({})
  const [rateErrors, setRateErrors] = useState({})
  const [salaryErrors, setSalaryErrors] = useState({})
  const [savingCode, setSavingCode] = useState('')
  // Numéro de compte : verrouillé une fois enregistré (déverrouillage explicite).
  const [accountDrafts, setAccountDrafts] = useState({})
  const [unlockedAccounts, setUnlockedAccounts] = useState(() => new Set())
  // Arriérés du mois, ajoutés au salaire (total à payer).
  const [arrearsDrafts, setArrearsDrafts] = useState({})
  const [deductionEnabled, setDeductionEnabled] = useState(false)
  const [prorataEnabled, setProrataEnabled] = useState(true)
  const [arrearsEnabled, setArrearsEnabled] = useState(true)
  const [absenceDivisor, setAbsenceDivisor] = useState('')
  const [savedPolicy, setSavedPolicy] = useState({
    deductionEnabled: false,
    prorataEnabled: true,
    arrearsEnabled: true,
    absenceDivisor: '',
  })
  const presenceBasedPayroll = usesManualAbsenceDivisor(school)
  const divisorNumber = Number(absenceDivisor)
  const validAbsenceDivisor = Number.isInteger(divisorNumber) && divisorNumber > 0
  const [policySaving, setPolicySaving] = useState(false)
  const [policyError, setPolicyError] = useState('')
  const [policyMessage, setPolicyMessage] = useState('')
  const [validating, setValidating] = useState(false)
  const [validationMessage, setValidationMessage] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [defaults, setDefaults] = useState({ school: '', list: [] })
  // Statut permanent / vacataire : enseignants de NCIL / NCILII et entretien seulement.
  const withStatus = hasEmploymentStatus(personnelType, school)
  const employment = withStatus ? employmentChoice : ''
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
        // Les règles de paie sont persistées au niveau de l'école, par catégorie si nécessaire.
        const deductionRates = Object.fromEntries(results.map(([requestedMonth, data]) => [requestedMonth, Number(data.deductionRate) || 0]))
        const selectedData = results.find(([requestedMonth]) => requestedMonth === month)?.[1]
        const deductionEnabled = Boolean(selectedData?.deductionEnabled ?? (Number(selectedData?.deductionRate) > 0))
        const policy = {
          deductionEnabled,
          prorataEnabled: Boolean(selectedData?.prorataEnabled ?? true),
          arrearsEnabled: Boolean(selectedData?.arrearsEnabled ?? true),
          absenceDivisor: selectedData?.absenceDivisor ?? '',
        }
        const nextRows = rowsByMonth[month] || []
        setState({ key: requestKey, rowsByMonth, deductionRates, error: '' })
        setDeductionEnabled(policy.deductionEnabled)
        setProrataEnabled(policy.prorataEnabled)
        setArrearsEnabled(policy.arrearsEnabled)
        setAbsenceDivisor(policy.absenceDivisor === null ? '' : String(policy.absenceDivisor))
        setSavedPolicy(policy)
        setRateDrafts(Object.fromEntries(nextRows.map((row) => [row.code, row.payRate?.amount || ''])))
        setSalaryDrafts(Object.fromEntries(nextRows.map((row) => [row.code, fixedDefault(row)])))
        setAccountDrafts(Object.fromEntries(nextRows.map((row) => [row.code, row.bankAccount || ''])))
        setUnlockedAccounts(new Set())
        setArrearsDrafts(Object.fromEntries(nextRows.map((row) => [row.code, row.arrears?.amount || ''])))
        setRateErrors({})
        setSalaryErrors({})
      })
      .catch((error) => {
        if (!cancelled) {
          setState({ key: requestKey, rowsByMonth: {}, deductionRates: {}, error: error.message })
          setDeductionEnabled(false)
          setProrataEnabled(false)
          setArrearsEnabled(false)
          setAbsenceDivisor('')
          setSavedPolicy({ deductionEnabled: false, prorataEnabled: false, arrearsEnabled: false, absenceDivisor: '' })
        }
      })
    return () => { cancelled = true }
  }, [requestKey, school, personnelType, employment, month, requestedMonths])

  useEffect(() => {
    let cancelled = false
    apiGet(`/api/rh/salary/defaults/?${new URLSearchParams({ department: school })}`)
      .then((data) => { if (!cancelled) setDefaults({ school, list: data.defaults || [] }) })
      .catch(() => { if (!cancelled) setDefaults({ school, list: [] }) })
    return () => { cancelled = true }
  }, [school, reloadKey])
  const defaultList = defaults.school === school ? defaults.list : EMPTY_ROWS

  const loading = state.key !== requestKey
  const rowsByMonth = state.key === requestKey ? state.rowsByMonth : {}
  const rows = rowsByMonth[month] || EMPTY_ROWS
  const deductionRates = state.key === requestKey ? state.deductionRates || {} : {}
  // Les règles de retenue, de prorata et d'arriérés peuvent se cumuler.
  const deductionRate = deductionRates[month] || 0
  const selectedStaff = rows.find((row) => row.code === selectedStaffCode)
  const monthSummaries = comparisonMonths.map((selectedMonth) => {
    const monthRows = rowsByMonth[selectedMonth] || EMPTY_ROWS
    const activeRows = monthRows.filter((row) => row.active)
    const approvedRows = monthRows.filter((row) => row.salary?.approved && !row.outdated)
    // Total à payer du mois : salaires + arriérés enregistrés (NCIL : salaires - retenue).
    const rate = deductionRates[selectedMonth] || 0
    const total = monthRows.reduce((sum, row) => {
      const salary = storedOrCalculatedAmount(row)
      const arrears = row.arrearsEnabled === false ? 0 : Number(row.arrears?.amount || 0)
      return sum + (salary || 0) - deductionFor(salary, rate) + arrears
    }, 0)
    return { month: selectedMonth, activeCount: activeRows.length, approvedCount: approvedRows.length, total }
  })
  const visibleRows = useMemo(() => {
    const needle = normalize(query.trim())
    return rows.filter((row) => !needle || normalize(`${row.name} ${row.code}`).includes(needle))
  }, [rows, query])
  const statusOptions = withStatus ? activeEmploymentTypes(personnelType) : []
  const paidRows = visibleRows.filter((row) => payableFor(row, salaryDrafts[row.code]) !== null)
  const salaryTotal = paidRows.reduce((total, row) => total + payableFor(row, salaryDrafts[row.code]), 0)
  // Arriérés du mois : valeur saisie (même pas encore enregistrée), sinon enregistrée.
  const arrearsOf = (row) => arrearsEnabled ? Number(arrearsDrafts[row.code] ?? row.arrears?.amount ?? 0) || 0 : 0
  const arrearsPending = (row) => String(arrearsDrafts[row.code] ?? '') !== String(row.arrears?.amount ?? '')
  const hasUnsavedPayrollChanges = canManage && visibleRows.some((row) => (
    arrearsPending(row)
    || (!isHourlyPaid(row) && String(salaryDrafts[row.code] ?? '') !== String(fixedDefault(row) ?? ''))
    || (isHourlyPaid(row) && String(rateDrafts[row.code] ?? '') !== String(row.payRate?.amount ?? ''))
    || String(accountDrafts[row.code] ?? '') !== String(row.bankAccount ?? '')
  ))
  const policyDirty = deductionEnabled !== savedPolicy.deductionEnabled
    || prorataEnabled !== savedPolicy.prorataEnabled
    || arrearsEnabled !== savedPolicy.arrearsEnabled
    || String(absenceDivisor) !== String(savedPolicy.absenceDivisor ?? '')
  const arrearsTotal = visibleRows.reduce((total, row) => total + arrearsOf(row), 0)
  // La retenue porte sur le salaire après prorata, y compris les saisies non enregistrées.
  const deductionOf = (row) => deductionEnabled
    ? deductionFor(payableFor(row, salaryDrafts[row.code]), deductionRate)
    : 0
  const deductionTotal = visibleRows.reduce((total, row) => total + deductionOf(row), 0)
  const payTotal = salaryTotal + arrearsTotal - deductionTotal
  const rateLabel = formatRate(deductionRate, fr)
  const readyToValidate = visibleRows.filter((row) => {
    const amount = amountFor(row, salaryDrafts[row.code])
    return amount !== null && amount >= 0 && (!row.salary?.approved || row.outdated)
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
      const saved = await apiSend('/api/rh/salary/rates/', {
        method: 'POST',
        json: {
          staffCode: row.code,
          department: school,
          effectiveFrom: `${month}-01`,
          amount: rateDrafts[row.code],
        },
      })
      // Salaires déjà validés recalculés avec le nouveau taux : à revalider.
      setValidationMessage(saved?.reopenedMonths?.length
        ? (fr
          ? `Taux de ${row.name} enregistré. Salaire recalculé et à revalider pour : ${saved.reopenedMonths.map((item) => formatMonth(item, fr)).join(', ')}.`
          : `Rate saved. Salary recalculated, approve again for: ${saved.reopenedMonths.join(', ')}.`)
        : '')
      setReloadKey((current) => current + 1)
    } catch (error) {
      setRateErrors((current) => ({ ...current, [row.code]: error.message }))
    } finally {
      setSavingCode('')
    }
  }

  async function saveAccount(row) {
    setSavingCode(row.code)
    setSalaryErrors((current) => ({ ...current, [row.code]: '' }))
    try {
      await apiSend('/api/rh/salary/account/', {
        method: 'POST',
        json: { staffCode: row.code, department: school, account: accountDrafts[row.code] || '', unlock: Boolean(row.bankAccount) },
      })
      setReloadKey((current) => current + 1)
    } catch (error) {
      setSalaryErrors((current) => ({ ...current, [row.code]: error.message }))
    } finally {
      setSavingCode('')
    }
  }

  // Enregistre les arriérés saisis (automatique en quittant le champ, avec Entrée,
  // et avant la validation globale). reload=false : enregistrement groupé.
  async function saveArrears(row, { reload = true } = {}) {
    if (!arrearsPending(row)) return true
    setSavingCode(row.code)
    setSalaryErrors((current) => ({ ...current, [row.code]: '' }))
    try {
      await apiSend('/api/rh/salary/arrears/', {
        method: 'POST',
        json: { staffCode: row.code, department: school, month, amount: arrearsDrafts[row.code] || '' },
      })
      if (reload) setReloadKey((current) => current + 1)
      return true
    } catch (error) {
      setSalaryErrors((current) => ({ ...current, [row.code]: error.message }))
      return false
    } finally {
      setSavingCode('')
    }
  }

  async function savePolicy() {
    setPolicyError('')
    setPolicyMessage('')
    setPolicySaving(true)
    try {
      const result = await apiSend('/api/rh/salary/policy/', {
        json: {
          department: school,
          deductionEnabled,
          prorataEnabled,
          arrearsEnabled,
          ...(presenceBasedPayroll ? {
            personnelType,
            absenceDivisor: absenceDivisor === '' ? null : divisorNumber,
          } : {}),
        },
      })
      const saved = {
        deductionEnabled: Boolean(result.deductionEnabled),
        prorataEnabled: Boolean(result.prorataEnabled),
        arrearsEnabled: Boolean(result.arrearsEnabled),
        absenceDivisor: result.absenceDivisor ?? '',
      }
      setDeductionEnabled(saved.deductionEnabled)
      setProrataEnabled(saved.prorataEnabled)
      setArrearsEnabled(saved.arrearsEnabled)
      setAbsenceDivisor(saved.absenceDivisor === null ? '' : String(saved.absenceDivisor))
      setSavedPolicy(saved)
      setState((current) => ({
        ...current,
        deductionRates: {
          ...current.deductionRates,
          [month]: Number(result.deductionRate) || 0,
        },
      }))
      setPolicyMessage(fr
        ? `Règles de paie enregistrées pour ${school}.`
        : `Payroll rules saved for ${school}.`)
      setReloadKey((current) => current + 1)
    } catch (error) {
      setPolicyError(error.message)
    } finally {
      setPolicySaving(false)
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
    // Arriérés saisis mais pas encore enregistrés : enregistrés d'abord.
    const pending = visibleRows.filter(arrearsPending)
    for (const row of pending) {
      if (!(await saveArrears(row, { reload: false }))) return
    }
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
    const reportRows = (printStaffCode
      ? rows.filter((row) => row.code === printStaffCode)
      : visibleRows).map((row) => ({
      ...row,
      payableAmount: payableFor(row, salaryDrafts[row.code]),
      arrears: arrearsPending(row)
        ? (arrearsOf(row) ? { amount: String(arrearsOf(row)), reason: row.arrears?.reason || '' } : null)
        : row.arrears,
      deduction: deductionEnabled && payableFor(row, salaryDrafts[row.code]) !== null
        ? { rate: String(deductionRate), amount: String(deductionOf(row)) }
        : null,
    }))
    const html = buildSalaryReportHtml({
      fr,
      school,
      personnelType,
      employment,
      month,
      rows: reportRows,
      individual: Boolean(printStaffCode),
      includeAbsentDays,
      includeDeduction: deductionEnabled,
      includeArrears: arrearsEnabled,
      absenceDivisor: presenceBasedPayroll ? savedPolicy.absenceDivisor : null,
      prorataEnabled: savedPolicy.prorataEnabled,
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
              ? 'NCIL et NCIL2 : vacataires = séances de cours faites × taux horaire ; permanents = salaire mensuel fixe. NCBS et NC2BS : salaire mensuel fixe, avec déduction des absences selon le diviseur choisi.'
              : 'NCIL and NCIL2: casual staff are paid per lesson; permanent staff receive a fixed monthly salary. NCBS and NC2BS: fixed monthly salary, with absences deducted using the configured divisor.'}
          </p>
        </div>
        <div className="grid w-full gap-3 sm:w-auto sm:grid-cols-2">
          <label className="filter-field">
            <span>{fr ? 'Établissement' : 'School'}</span>
            <select aria-label={fr ? 'Établissement du salaire' : 'Salary school'} value={school} onChange={(event) => { setValidationMessage(''); setPolicyMessage(''); onSchool?.(event.target.value) }}>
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
              {personnelTypesForSchool(school).map(({ value }) => <option key={value} value={value}>{personnelTypeLabel(value, fr)}</option>)}
            </select>
          </label>
          {canManage && <div className="sm:col-span-2 grid gap-2 rounded-lg border border-line bg-slate-50 px-3 py-2.5">
            <label className="flex items-start gap-2 text-xs font-semibold text-ink">
              <input type="checkbox" aria-label={fr ? 'Appliquer la retenue de 5,5 % à toute l’école' : 'Apply the 5.5% deduction to the whole school'}
                checked={deductionEnabled} disabled={loading || policySaving || Boolean(savingCode) || validating || hasUnsavedPayrollChanges}
                onChange={(event) => { setDeductionEnabled(event.target.checked); setPolicyError(''); setPolicyMessage('') }} className="mt-0.5 accent-emerald-700" />
              <span>{fr ? `Appliquer la retenue de 5,5 % à ${school}` : `Apply the 5.5% deduction at ${school}`}</span>
            </label>
            <label className="flex items-start gap-2 text-xs font-semibold text-ink">
              <input type="checkbox" aria-label={fr ? 'Déduire les absences non régularisées du salaire à payer' : 'Deduct unregularized absences from payable salary'}
                checked={prorataEnabled} disabled={loading || policySaving || Boolean(savingCode) || validating || hasUnsavedPayrollChanges}
                onChange={(event) => { setProrataEnabled(event.target.checked); setPolicyError(''); setPolicyMessage('') }} className="mt-0.5 accent-emerald-700" />
              <span>{fr ? 'Déduire les absences non régularisées du salaire à payer' : 'Deduct unregularized absences from payable salary'}</span>
            </label>
            {presenceBasedPayroll && prorataEnabled && <label className="grid gap-1 pl-5 text-xs font-semibold text-ink">
              <span>{fr ? `Diviseur d’absence mensuel · ${school}` : `Monthly absence divisor · ${school}`}</span>
              <input aria-label={fr ? 'Diviseur d’absence mensuel' : 'Monthly absence divisor'} type="number" min="1" step="1"
                value={absenceDivisor} onChange={(event) => { setAbsenceDivisor(event.target.value); setPolicyError(''); setPolicyMessage('') }}
                className="min-h-9 w-36 rounded-lg border border-line bg-white px-3 text-xs font-semibold tabular-nums text-ink" />
              <small className="font-normal text-muted">{fr
                ? 'Salaire à payer = salaire mensuel × (diviseur − absences) ÷ diviseur. Les jours attendus sans pointage sont comptés absents.'
                : 'Payable salary = monthly salary × (divisor − absences) ÷ divisor. Expected days without a punch count as absences.'}</small>
            </label>}
            <label className="flex items-start gap-2 text-xs font-semibold text-ink">
              <input type="checkbox" aria-label={fr ? 'Inclure les arriérés dans le salaire' : 'Include arrears in salary'}
                checked={arrearsEnabled} disabled={loading || policySaving || Boolean(savingCode) || validating || hasUnsavedPayrollChanges}
                onChange={(event) => { setArrearsEnabled(event.target.checked); setPolicyError(''); setPolicyMessage('') }} className="mt-0.5 accent-emerald-700" />
              <span>{fr ? 'Inclure les arriérés dans le total et le relevé imprimé' : 'Include arrears in the total and printed report'}</span>
            </label>
            {hasUnsavedPayrollChanges && <p className="mb-0 mt-1 pl-5 text-[11px] text-amber-800">{fr ? 'Enregistrez ou annulez les modifications en cours avant de changer cette règle.' : 'Save or cancel pending edits before changing this setting.'}</p>}
            <div className="flex flex-wrap items-center gap-3 pl-5">
              <button type="button" className="secondary-button !min-h-8 !px-3 !text-[11px]"
                disabled={!policyDirty || loading || policySaving || validating || Boolean(savingCode) || hasUnsavedPayrollChanges
                  || (presenceBasedPayroll && prorataEnabled && !validAbsenceDivisor)}
                onClick={savePolicy}>
                {policySaving
                  ? (fr ? 'Enregistrement des règles…' : 'Saving rules…')
                  : (fr ? `Enregistrer les règles pour ${school}` : `Save rules for ${school}`)}
              </button>
              {policyMessage && <span className="text-[11px] font-medium text-emerald-800" role="status">{policyMessage}</span>}
            </div>
            {presenceBasedPayroll && prorataEnabled && !validAbsenceDivisor && <p className="mb-0 mt-1 pl-5 text-[11px] text-amber-800">{fr
              ? 'Saisissez un diviseur entier supérieur à zéro pour activer le calcul des absences.'
              : 'Enter a whole-number divisor greater than zero to enable absence calculation.'}</p>}
            {policyError && <p className="mb-0 mt-1 pl-5 text-[11px] text-rose-700" role="alert">{policyError}</p>}
          </div>}
        </div>
      </section>

      <DefaultSalaries fr={fr} school={school} defaults={defaultList} canManage={canManage} onChanged={() => setReloadKey((current) => current + 1)} />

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
          <span className="flex items-center gap-2 text-xs font-medium text-muted"><Banknote size={15} className="text-primary" />{fr
            ? `Total à payer${deductionEnabled ? ` · retenue ${rateLabel}` : ''}${arrearsEnabled ? ' · arriérés' : ''}`
            : `Total to pay${deductionEnabled ? ` · ${rateLabel} deduction` : ''}${arrearsEnabled ? ' · arrears' : ''}`}</span>
          <strong className="mt-2 block text-xl font-bold tabular-nums text-ink">{formatMoney(payTotal, fr)}</strong>
          <small className="text-[11px] text-muted">
            {fr ? `Salaires à payer ${formatMoney(salaryTotal, fr)} (${paidRows.length}/${visibleRows.length})` : `Salaries payable ${formatMoney(salaryTotal, fr)}`}
            {deductionEnabled ? ` · ${fr ? 'retenue' : 'deduction'} ${formatMoney(deductionTotal, fr)}` : ''}
            {arrearsEnabled ? ` · ${fr ? 'arriérés' : 'arrears'} ${formatMoney(arrearsTotal, fr)}` : ''}
          </small>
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
            {withStatus && <div className="pq-status-filters salary-status-filters" role="group" aria-label={fr ? 'Filtrer par statut' : 'Filter by status'}>
              <button type="button" aria-pressed={!employment} className={!employment ? 'pq-status-active' : ''} onClick={() => { setValidationMessage(''); setEmployment('') }}>{fr ? 'Tous' : 'All'}</button>
              {statusOptions.map((value) => <button key={value} type="button" aria-pressed={employment === value} className={employment === value ? 'pq-status-active' : ''} onClick={() => { setValidationMessage(''); setEmployment(value) }}>{employmentLabel(value === 'vacant' ? 'vacataire' : value, fr, personnelType)}</button>)}
            </div>}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="filter-field">
              <span>{fr ? 'Imprimer' : 'Print'}</span>
              <select aria-label={fr ? 'Collaborateur à imprimer' : 'Staff member to print'} value={printStaffCode} onChange={(event) => setPrintStaffCode(event.target.value)}>
                <option value="">{fr ? 'Paie affichée' : 'Displayed payroll'}</option>
                {rows.map((row) => <option key={row.code} value={row.code}>{row.name}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2 pb-2 text-xs font-medium text-ink">
              <input
                type="checkbox"
                aria-label={fr ? 'Afficher le nombre de jours absents dans le relevé imprimé' : 'Show absent days in the printed report'}
                checked={includeAbsentDays}
                onChange={(event) => setIncludeAbsentDays(event.target.checked)}
                className="accent-emerald-700"
              />
              <span>{fr ? 'Afficher les jours absents' : 'Show absent days'}</span>
            </label>
            <button type="button" className="secondary-button self-start xl:self-auto" disabled={!(printStaffCode ? rows.some((row) => row.code === printStaffCode) : visibleRows.length) || loading} onClick={printReport}>
              <Printer size={15} />{printStaffCode ? (fr ? 'Fiche individuelle' : 'Individual statement') : (fr ? 'Imprimer le global' : 'Print payroll')}
            </button>
          </div>
        </div>

        {state.error && state.key === requestKey && <p className="app-error mx-4 mb-3 mt-3" role="alert">{state.error}</p>}
        {!loading && prorataEnabled && visibleRows.some((row) => row.prorata?.warning === 'missing_attendance') && (
          <p className="mx-4 mb-3 mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">
            {fr ? 'Aucun relevé de présence pour ce mois : le prorata n’est pas appliqué aux salaires fixes concernés.' : 'No attendance report for this month; fixed salaries are not prorated.'}
          </p>
        )}
        {!loading && prorataEnabled && visibleRows.some((row) => row.prorata?.warning === 'missing_absence_divisor') && (
          <p className="mx-4 mb-3 mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">
            {fr ? 'Le diviseur d’absence de l’école n’est pas défini : renseignez-le dans les règles de paie avant de valider.' : 'The school absence divisor is not set; configure it in payroll rules before approval.'}
          </p>
        )}
        {loading && <LoadingProgress fr={fr} className="mx-4 mt-3" label={fr ? `Calcul des salaires · ${school} · ${personnelTypeLabel(personnelType, fr)}…` : 'Calculating salaries…'} estimatedSeconds={3 + 2 * requestedMonths.length} />}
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
            <table className="w-full min-w-[1280px] border-collapse text-left text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="sticky left-0 z-10 border-y border-line bg-slate-50 px-3 py-3">{fr ? 'Collaborateur' : 'Staff member'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'N° de compte' : 'Account no.'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'Statut' : 'Status'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'Heures travaillées' : 'Hours worked'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'Taux horaire / fixe' : 'Hourly rate / fixed'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'Salaire du mois' : 'Monthly salary'}</th>
                  <th className="border-y border-line px-3 py-3">{[
                    deductionEnabled ? (fr ? `Retenue ${rateLabel}` : `Deduction ${rateLabel}`) : '',
                    arrearsEnabled ? (fr ? 'Arriérés' : 'Arrears') : '',
                  ].filter(Boolean).join(' / ') || (fr ? 'Ajustements' : 'Adjustments')}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'Total à payer' : 'Total to pay'}</th>
                  <th className="border-y border-line px-3 py-3">{fr ? 'État' : 'Status'}</th>
                  {canManage && <th className="border-y border-line px-3 py-3">{fr ? 'Action' : 'Action'}</th>}
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => {
                  const hourlyPaid = isHourlyPaid(row)
                  const currentAmount = amountFor(row, salaryDrafts[row.code])
                  const payableAmount = payableFor(row, salaryDrafts[row.code])
                  const approved = Boolean(row.salary?.approved) && !row.outdated
                  return (
                    <tr key={row.code} className="border-b border-line/70 align-middle last:border-0">
                      <th scope="row" className="sticky left-0 bg-white px-3 py-3 text-left">
                        <button type="button" className="block text-left text-xs font-semibold text-primary underline-offset-2 hover:underline" onClick={() => setSelectedStaffCode(row.code)} aria-label={`${fr ? 'Ouvrir la fiche de paie de' : 'Open the pay sheet of'} ${row.name}`}>
                          {row.name}
                        </button>
                        <span className="mt-1 block text-[10px] font-normal text-muted">{row.code} · {personnelTypeLabel(row.personnelType, fr)}</span>
                      </th>
                      <td className="px-3 py-3">
                        {(() => {
                          const locked = Boolean(row.bankAccount) && !unlockedAccounts.has(row.code)
                          if (!canManage) return <span className="font-mono text-[11px] text-ink">{row.bankAccount || '—'}</span>
                          return (
                            <div className="flex items-center gap-1">
                              <input aria-label={fr ? `Numéro de compte de ${row.name}` : `Account number of ${row.name}`} value={accountDrafts[row.code] ?? ''} disabled={locked || savingCode === row.code}
                                onChange={(event) => setAccountDrafts((current) => ({ ...current, [row.code]: event.target.value }))}
                                className={`min-h-9 w-40 rounded-lg border border-line px-2 font-mono text-[11px] text-ink ${locked ? 'bg-slate-50 text-slate-600' : 'bg-white'}`} placeholder={fr ? 'N° de compte' : 'Account no.'} />
                              {locked
                                ? <button type="button" className="rounded-lg p-2 text-muted hover:bg-slate-100" aria-label={fr ? `Modifier le numéro de compte de ${row.name}` : `Edit account of ${row.name}`} title={fr ? 'Verrouillé · cliquer pour corriger' : 'Locked · click to correct'}
                                  onClick={() => setUnlockedAccounts((current) => new Set(current).add(row.code))}><Pencil size={13} /></button>
                                : <button type="button" className="rounded-lg p-2 text-primary hover:bg-emerald-50" aria-label={fr ? `Enregistrer le numéro de compte de ${row.name}` : `Save account of ${row.name}`}
                                  disabled={savingCode === row.code || (accountDrafts[row.code] || '') === (row.bankAccount || '')} onClick={() => saveAccount(row)}><Lock size={13} /></button>}
                            </div>
                          )
                        })()}
                      </td>
                      <td className="px-3 py-3">{row.employment
                        ? <span className="inline-flex rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-700">{displayEmployment(row, fr)}</span>
                        : <span className="text-[10px] text-muted">{fr ? 'Sans statut' : 'No status'}</span>}</td>
                      <td className="px-3 py-3">
                        {hourlyPaid
                          ? <div className="grid gap-1">
                            <strong className="text-sm tabular-nums text-ink">{formatHours(row.salary?.approved && !row.outdated && row.salary.workedHours !== null && row.salary.workedHours !== undefined ? row.salary.workedHours : row.calculation?.workedHours, fr)}</strong>
                            <small className="text-muted">{!row.calculation
                              ? (fr ? 'Données de présence indisponibles' : 'Attendance data unavailable')
                              : row.calculation.basis === 'presence'
                                // NCBS / NCIIBS : temps de présence pointé (arrivée -> départ).
                                ? `${fr ? 'temps de présence pointé' : 'time on site'} · ${row.calculation.presenceDays} ${fr ? 'jour(s)' : 'day(s)'}${row.calculation.singlePunchDays ? ` · ${row.calculation.singlePunchDays} ${fr ? 'jour(s) à un seul pointage non compté(s)' : 'single-punch day(s) not counted'}` : ''}`
                                : `${row.calculation.scheduledHours} ${fr ? 'prévues' : 'scheduled'} · ${row.calculation.justifiedHours} ${fr ? 'justifiée(s)' : 'justified'}`}</small>
                          </div>
                          : <span className="text-muted">—</span>}
                      </td>
                      <td className="px-3 py-3">
                        {hourlyPaid ? <div className="grid gap-1">
                          {canManage
                            ? <div className="flex items-center gap-2">
                              <input aria-label={fr ? `Taux horaire de ${row.name}` : `Hourly rate for ${row.name}`} type="number" min="0.01" step="0.01" value={rateDrafts[row.code] || ''} onChange={(event) => setRateDrafts((current) => ({ ...current, [row.code]: event.target.value }))} className="min-h-9 w-36 rounded-lg border border-line px-3 text-xs font-semibold tabular-nums text-ink" placeholder={row.defaultRate ? `${fr ? 'défaut' : 'default'} ${row.defaultRate}` : (fr ? 'Taux / heure' : 'Rate / hour')} />
                              <button type="button" className="secondary-button !min-h-9 !px-2 !text-[11px]" disabled={savingCode === row.code || !rateDrafts[row.code]} onClick={() => saveRate(row)}><Save size={13} />{savingCode === row.code ? (fr ? 'Enregistrement…' : 'Saving…') : (fr ? 'Enregistrer le taux' : 'Save rate')}</button>
                            </div>
                            : <strong className="tabular-nums text-ink">{row.payRate ? formatMoney(row.payRate.amount, fr) : row.defaultRate ? `${formatMoney(row.defaultRate, fr)} (${fr ? 'défaut' : 'default'})` : '—'}</strong>}
                          {!row.payRate && row.defaultRate && <small className="text-muted">{fr ? `Taux par défaut appliqué : ${formatMoney(row.defaultRate, fr)} / h` : `Default rate applied: ${formatMoney(row.defaultRate, fr)} / h`}</small>}
                          {rateErrors[row.code] && <small className="text-rose-700" role="alert">{rateErrors[row.code]}</small>}
                          {row.calculation?.status === 'issue' && <small className="text-amber-800">{row.calculation.message}</small>}
                        </div> : <div className="grid gap-1">
                            <strong className="text-xs text-ink">{fr ? 'Fixe mensuel' : 'Fixed monthly'}</strong>
                            <small className="text-muted">{row.defaultAmount
                              ? `${fr ? 'défaut' : 'default'} ${formatMoney(row.defaultAmount, fr)}`
                              : (row.separateFixedSalary
                                ? (fr ? 'salaire mensuel fixe à saisir ci-dessous' : 'enter the fixed monthly salary below')
                                : (fr ? 'aucun salaire par défaut' : 'no default salary'))}</small>
                          </div>
                        }
                      </td>
                      <td className="px-3 py-3">
                        {canManage && !hourlyPaid
                          ? <div className="grid gap-1">
                            <input aria-label={fr ? `Salaire de ${row.name}` : `Salary for ${row.name}`} type="number" min="0.01" step="0.01" value={salaryDrafts[row.code] || ''} onChange={(event) => setSalaryDrafts((current) => ({ ...current, [row.code]: event.target.value }))} className="min-h-10 w-44 rounded-lg border border-line px-3 text-sm font-semibold tabular-nums text-ink" placeholder={fr ? 'Salaire mensuel de base' : 'Monthly base salary'} />
                          </div>
                          : <strong className="tabular-nums text-ink">{currentAmount !== null ? formatMoney(currentAmount, fr) : '—'}</strong>}
                        {!hourlyPaid && row.prorata?.applicable && <small className="text-muted">{fr ? `Salaire à payer après prorata : ${formatMoney(payableAmount, fr)}` : `Payable salary after prorating: ${formatMoney(payableAmount, fr)}`}</small>}
                        {row.prorata?.warning === 'missing_attendance' && <small className="mt-1 block text-amber-800">{fr ? 'Aucun relevé : prorata non appliqué.' : 'No report: prorating not applied.'}</small>}
                        {row.prorata?.warning === 'missing_attendance_row' && <small className="mt-1 block text-amber-800">{fr ? `Absent du relevé : ${row.prorata.absentDays} jour(s) d’absence.` : `Missing from report: ${row.prorata.absentDays} absent day(s).`}</small>}
                        {row.prorata?.applicable && row.prorata.absentDays > 0 && !row.prorata.warning && <small className="mt-1 block text-muted">{row.separateFixedSalary
                          ? (row.prorata.denominatorDays
                            ? (fr ? `${row.prorata.absentDays} absence(s) non régularisée(s) · ${row.prorata.payableDays}/${row.prorata.denominatorDays} jours retenus selon le diviseur de l’école.` : `${row.prorata.absentDays} unregularized absence(s) · ${row.prorata.payableDays}/${row.prorata.denominatorDays} days counted using the school divisor.`)
                            : (fr ? `${row.prorata.absentDays} jour(s) d’absence non régularisé(s) sur ${row.prorata.expectedDays} jour(s) attendus.` : `${row.prorata.absentDays} unregularized absence(s) out of ${row.prorata.expectedDays} expected days.`))
                          : row.personnelType === 'administration' || (row.personnelType === 'collaborator' && row.employment === 'permanent')
                          ? (fr ? `${row.prorata.absentDays} absence(s) non régularisée(s) · ${row.prorata.payableDays}/${row.prorata.denominatorDays} unité(s) salariale(s) retenue(s), sur une base de ${row.prorata.denominatorDays}.` : `${row.prorata.absentDays} unregularized absence(s) · ${row.prorata.payableDays}/${row.prorata.denominatorDays} salary unit(s) counted, from a ${row.prorata.denominatorDays}-unit base.`)
                          : (fr ? `${row.prorata.absentDays} jour(s) d’absence non régularisé(s) sur ${row.prorata.expectedDays} jour(s) attendus · ${row.prorata.payableDays}/${row.prorata.denominatorDays} jour(s) retenu(s) pour le calcul.` : `${row.prorata.absentDays} unregularized absence(s) out of ${row.prorata.expectedDays} expected days · ${row.prorata.payableDays}/${row.prorata.denominatorDays} day(s) counted in the calculation.`)}</small>}
                        {!hourlyPaid && (!row.salary || row.outdated || (!row.salary.approved && row.fixedAmount === row.defaultAmount)) && row.defaultAmount && <small className="mt-1 block text-[10px] text-muted">{fr ? 'Salaire par défaut de la catégorie, modifiable' : 'Category default salary, editable'}</small>}
                        {row.outdated && <small className="mt-1 block text-[10px] font-semibold text-amber-800" role="status">{fr ? `Salaire à payer validé à ${formatMoney(row.salary.amount, fr)} ; le calcul a changé depuis (taux, présences ou salaire par défaut) : à revalider.` : `Payable salary approved at ${formatMoney(row.salary.amount, fr)}; calculation changed since: approve again.`}</small>}
                        {approved && <small className="mt-1 block text-[10px] text-emerald-800">{fr ? `Validé le ${month}` : `Approved for ${month}`}</small>}
                        {salaryErrors[row.code] && <small className="block text-rose-700" role="alert">{salaryErrors[row.code]}</small>}
                      </td>
                      <td className="px-3 py-3">
                        <div className="grid gap-1">
                          {deductionEnabled && <span className="tabular-nums font-semibold text-rose-700" aria-label={fr ? `Retenue de ${row.name}` : `Deduction of ${row.name}`}>{payableAmount !== null ? `- ${formatMoney(deductionOf(row), fr)}` : '—'}</span>}
                          {arrearsEnabled && (canManage
                            ? <div className="flex items-center gap-1">
                            <input aria-label={fr ? `Arriérés de ${row.name}` : `Arrears of ${row.name}`} type="number" min="0" step="0.01" value={arrearsDrafts[row.code] ?? ''} placeholder="0"
                              onChange={(event) => setArrearsDrafts((current) => ({ ...current, [row.code]: event.target.value }))}
                              onBlur={() => saveArrears(row)}
                              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); saveArrears(row) } }}
                              className={`min-h-9 w-28 rounded-lg border px-2 text-xs font-semibold tabular-nums text-ink ${arrearsPending(row) ? 'border-amber-400 bg-amber-50' : 'border-line'}`} />
                            <button type="button" className="rounded-lg p-2 text-primary hover:bg-emerald-50" aria-label={fr ? `Enregistrer les arriérés de ${row.name}` : `Save arrears of ${row.name}`}
                              disabled={savingCode === row.code || !arrearsPending(row)} onClick={() => saveArrears(row)}><Save size={13} /></button>
                          </div>
                            : <span className="tabular-nums text-ink">{row.arrears ? formatMoney(row.arrears.amount, fr) : '—'}</span>)}
                          {!deductionEnabled && !arrearsEnabled && <span className="text-muted">—</span>}
                        </div>
                      </td>
                      <td className="px-3 py-3"><strong className="tabular-nums text-ink">{payableAmount !== null || arrearsOf(row) ? formatMoney((payableAmount || 0) + arrearsOf(row) - deductionOf(row), fr) : '—'}</strong>
                        {deductionEnabled && payableAmount !== null && <small className="mt-1 block text-[10px] text-muted">{fr ? `salaire - retenue ${rateLabel}` : `salary - ${rateLabel} deduction`}</small>}
                        {arrearsOf(row) > 0 && <small className="mt-1 block text-[10px] text-muted">{fr ? `dont arriérés ${formatMoney(arrearsOf(row), fr)}` : `incl. arrears ${formatMoney(arrearsOf(row), fr)}`}{arrearsPending(row) ? (fr ? ' · enregistrement…' : ' · saving…') : ''}</small>}</td>
                      <td className="px-3 py-3">
                        {approved
                          ? <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-1 font-semibold text-emerald-800"><Check size={12} />{fr ? 'Validé' : 'Approved'}</span>
                          : row.outdated
                            ? <span className="inline-flex rounded-full bg-amber-50 px-2 py-1 font-semibold text-amber-800">{fr ? 'À revalider' : 'Approve again'}</span>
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
                {!visibleRows.length && <tr><td colSpan={canManage ? 10 : 9} className="px-4 py-10 text-center text-sm text-muted">{state.error ? (fr ? 'Impossible de charger les salaires.' : 'Unable to load salaries.') : (fr ? 'Aucun collaborateur pour cette sélection.' : 'No staff for this selection.')}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-slate-50/60 px-4 py-3 text-xs">
          <span className="font-semibold text-ink">
            {fr ? `Total à payer · ${paidRows.length} salaire(s)` : `Total to pay · ${paidRows.length} salaries`}
            {deductionEnabled ? ` · ${fr ? 'retenue' : 'deduction'} ${formatMoney(deductionTotal, fr)}` : ''}
            {arrearsEnabled ? ` · ${fr ? 'arriérés' : 'arrears'} ${formatMoney(arrearsTotal, fr)}` : ''}
          </span>
          <strong className="tabular-nums text-ink">{formatMoney(payTotal, fr)}</strong>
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
