import { useEffect, useMemo, useRef, useState } from 'react'
import { FileText, Search } from 'lucide-react'
import { apiGet } from './api/client'
import { StickyScrollbar } from './components/StickyScrollbar'
import { buildMonthlyPointagesHtml, dayScans } from './utils/monthlyPointagesPdf'
import { printHtml } from './utils/timetablePrint'
import { LoadingProgress } from './components/LoadingProgress'

const PAGE_LIMIT = 500

export function MonthlyPointagesView({ language, school, initialMonth = '', personnelType = '' }) {
  const fr = language !== 'en'
  const [schools, setSchools] = useState([])
  const [departments, setDepartments] = useState([])
  const [months, setMonths] = useState([])
  const [selectedSchool, setSelectedSchool] = useState(school || '')
  const [selectedDepartment, setSelectedDepartment] = useState('')
  const [selectedMonth, setSelectedMonth] = useState(initialMonth)
  const [search, setSearch] = useState('')
  const [result, setResult] = useState({ total: 0, rows: [] })
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  // Compacte : l'heure d'arrivée ; détaillée : tous les pointages du jour (écran et PDF).
  const [view, setView] = useState('compact')
  const [error, setError] = useState('')
  const tableScrollRef = useRef(null)
  const visibleDepartments = useMemo(
    () => departments.filter((item) => !personnelType || item.personnelType === personnelType),
    [departments, personnelType],
  )

  useEffect(() => {
    if (personnelType && selectedDepartment && departments.length && !visibleDepartments.some((item) => item.nom === selectedDepartment)) {
      setSelectedDepartment('')
    }
  }, [departments, personnelType, selectedDepartment, visibleDepartments])

  useEffect(() => {
    let active = true
    apiGet('/api/ecoles/')
      .then((schoolData) => {
        if (!active) return
        const availableSchools = schoolData.ecoles || []
        setSchools(availableSchools)
        setSelectedSchool((current) => {
          if (availableSchools.some((item) => item.code === school)) return school
          return availableSchools.some((item) => item.code === current) ? current : (availableSchools[0]?.code || '')
        })
      })
      .catch((err) => { if (active) setError(err.message) })
    return () => { active = false }
  }, [school])

  useEffect(() => {
    const controller = new AbortController()
    const query = selectedSchool ? `?ecole=${encodeURIComponent(selectedSchool)}` : ''
    apiGet(`/api/mois/${query}`, { signal: controller.signal })
      .then((data) => {
        const availableMonths = data.mois || []
        setMonths(availableMonths)
        setSelectedMonth((current) => (
          availableMonths.includes(current) ? current : (availableMonths[0] || '')
        ))
      })
      .catch((err) => { if (err.name !== 'AbortError') setError(err.message) })
    return () => controller.abort()
  }, [selectedSchool])

  useEffect(() => {
    if (!selectedSchool) {
      return undefined
    }
    const controller = new AbortController()
    apiGet(`/api/departements/?ecole=${encodeURIComponent(selectedSchool)}`, { signal: controller.signal })
      .then((data) => {
        setDepartments(data.departements || [])
        setSelectedDepartment((current) => (
          (data.departements || []).some((item) => item.nom === current) ? current : ''
        ))
      })
      .catch((err) => { if (err.name !== 'AbortError') setError(err.message) })
    return () => controller.abort()
  }, [selectedSchool])

  useEffect(() => {
    if (!selectedMonth) {
      return undefined
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setLoading(true)
      setError('')
      const params = new URLSearchParams({
        mois: selectedMonth,
        limit: String(PAGE_LIMIT),
        offset: '0',
      })
      if (selectedSchool) params.set('ecole', selectedSchool)
      if (personnelType) params.set('personnelType', personnelType)
      if (selectedDepartment) params.set('departement', selectedDepartment)
      if (search.trim()) params.set('search', search.trim())
      apiGet(`/api/pointages/?${params}`, { signal: controller.signal })
        .then((data) => setResult(data))
        .catch((err) => { if (err.name !== 'AbortError') setError(err.message) })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    }, 200)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [selectedMonth, selectedSchool, personnelType, selectedDepartment, search])

  const dayCount = useMemo(() => {
    if (!selectedMonth) return 31
    const [year, month] = selectedMonth.split('-').map(Number)
    return new Date(Date.UTC(year, month, 0)).getUTCDate()
  }, [selectedMonth])
  const visibleRows = selectedMonth ? result.rows : []
  const visibleTotal = selectedMonth ? result.total : 0

  async function exportPdf() {
    if (!selectedMonth || exporting) return
    setExporting(true)
    setError('')
    try {
      const allRows = []
      for (let offset = 0; offset < result.total || offset === 0; offset += PAGE_LIMIT) {
        const params = new URLSearchParams({
          mois: selectedMonth,
          limit: String(PAGE_LIMIT),
          offset: String(offset),
        })
        if (selectedSchool) params.set('ecole', selectedSchool)
        if (personnelType) params.set('personnelType', personnelType)
        if (selectedDepartment) params.set('departement', selectedDepartment)
        if (search.trim()) params.set('search', search.trim())
        const page = await apiGet(`/api/pointages/?${params}`)
        allRows.push(...page.rows)
        if (allRows.length >= page.total) break
      }
      // PDF : tout le relevé filtré (pas seulement les lignes chargées à l'écran).
      printHtml(buildMonthlyPointagesHtml({
        fr, school: selectedSchool, department: selectedDepartment, search: search.trim(), month: selectedMonth, rows: allRows, detailed: view === 'detailed',
      }), document, { onError: () => setError(fr ? 'Impression du PDF impossible.' : 'Could not print the PDF.') })
    } catch (err) {
      setError(err.message)
    } finally {
      setExporting(false)
    }
  }

  async function loadMore() {
    if (result.rows.length >= result.total || loading) return
    setLoading(true)
    try {
      const params = new URLSearchParams({
        mois: selectedMonth,
        limit: String(PAGE_LIMIT),
        offset: String(result.rows.length),
      })
      if (selectedSchool) params.set('ecole', selectedSchool)
      if (personnelType) params.set('personnelType', personnelType)
      if (selectedDepartment) params.set('departement', selectedDepartment)
      if (search.trim()) params.set('search', search.trim())
      const page = await apiGet(`/api/pointages/?${params}`)
      setResult((current) => ({ ...page, rows: [...current.rows, ...page.rows] }))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const dayInfo = Array.from({ length: dayCount }, (_, index) => {
    const day = String(index + 1).padStart(2, '0')
    const weekdayIndex = selectedMonth ? (new Date(`${selectedMonth}-${day}T00:00:00Z`).getUTCDay() + 6) % 7 : null
    return { day, weekday: weekdayIndex }
  })
  const selectClass = 'h-8 rounded-md border border-line bg-white px-2 text-xs text-ink'

  return (
    <section className="panel !p-0 overflow-clip">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <strong className="mr-auto text-sm font-semibold text-ink">{fr
          ? `Relevé mensuel · ${visibleTotal} ${visibleTotal > 1 ? 'personnes' : 'personne'}`
          : `Monthly report · ${visibleTotal} ${visibleTotal === 1 ? 'person' : 'people'}`}</strong>
        <div className="flex flex-wrap gap-2">
          <div className="inline-flex rounded-md border border-line bg-white p-0.5" role="group" aria-label={fr ? 'Affichage' : 'View'}>
            {[['compact', fr ? 'Compacte' : 'Compact'], ['detailed', fr ? 'Détaillée' : 'Detailed']].map(([key, label]) => (
              <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}
                className={`rounded px-2.5 py-1 text-xs font-semibold ${view === key ? 'bg-primary text-white' : 'text-muted hover:text-ink'}`}>{label}</button>
            ))}
          </div>
          <button type="button" className="secondary-button" disabled={!result.total || exporting} onClick={exportPdf}>
            <FileText size={15} />{exporting ? (fr ? 'Préparation…' : 'Preparing…') : 'PDF'}
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3 px-4 py-3" role="group" aria-label={fr ? 'Filtres des pointages' : 'Attendance filters'}>
        <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted"><span>{fr ? 'École' : 'School'}</span>
          <select className={selectClass} aria-label={fr ? 'École' : 'School'} value={selectedSchool} onChange={(event) => { setSelectedSchool(event.target.value); setSelectedDepartment(''); setDepartments([]) }}>
            <option value="">{fr ? 'Toutes' : 'All'}</option>
            {schools.map((item) => <option key={item.code} value={item.code}>{item.code}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted"><span>{fr ? 'Département' : 'Department'}</span>
          <select className={selectClass} aria-label={fr ? 'Département' : 'Department'} value={selectedDepartment} onChange={(event) => setSelectedDepartment(event.target.value)}>
            <option value="">{fr ? 'Tous' : 'All'}</option>
            {visibleDepartments.map((item) => <option key={item.id} value={item.nom}>{item.nom}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted"><span>{fr ? 'Mois' : 'Month'}</span>
          <select className={selectClass} aria-label={fr ? 'Mois' : 'Month'} value={selectedMonth} onChange={(event) => setSelectedMonth(event.target.value)}>
            {months.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <label className="flex h-8 w-full items-center gap-2 rounded-md border border-line bg-white px-2.5 text-muted sm:ml-auto sm:w-60 focus-within:border-primary"><Search size={15} />
          <input className="w-full min-w-0 border-0 bg-transparent text-xs text-ink outline-none" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={fr ? 'Nom ou code…' : 'Name or code…'} aria-label={fr ? 'Rechercher un collaborateur' : 'Search staff'} />
        </label>
      </div>
      {error && <p className="app-error mx-4" role="alert">{error}</p>}
      {loading && <LoadingProgress fr={fr} className="mx-4 mb-2" label={fr ? 'Chargement du relevé mensuel…' : 'Loading the monthly report…'} estimatedSeconds={3} />}
      {exporting && <LoadingProgress fr={fr} className="mx-4 mb-2" label={fr ? 'Préparation du PDF…' : 'Preparing the PDF…'} estimatedSeconds={4} />}
      <div ref={tableScrollRef} className="max-h-[70vh] overflow-auto overscroll-contain border-t border-line" tabIndex={0} role="region" aria-label={fr ? 'Pointages mensuels' : 'Monthly attendance'}>
        <table className="w-max min-w-full border-separate border-spacing-0 text-xs">
          <thead><tr>
            <th className="sticky top-0 left-0 z-30 min-w-32 sm:min-w-52 border-b border-r border-line bg-slate-50 px-3 py-2 text-left text-[11px] font-semibold tracking-normal text-muted normal-case">{fr ? 'Code / Nom' : 'Code / Name'}</th>
            {dayInfo.map(({ day, weekday }) => (
              <th key={day} className={`sticky top-0 z-20 h-auto min-w-12 border-b border-r border-line px-1 py-1 text-center font-normal normal-case tracking-normal ${weekday === 6 ? 'bg-slate-200/80' : 'bg-slate-50'}`}>
                {weekday != null && <span aria-hidden="true" className="block text-[10px] uppercase text-muted">{(fr ? 'LMMJVSD' : 'MTWTFSS')[weekday]}</span>}
                <span className="text-sm font-semibold text-ink">{day}</span>
              </th>
            ))}
          </tr></thead>
          <tbody>
            {visibleRows.map((row) => (
              <tr key={`${row.ecole}-${row.code}`} className="group">
                <th className="sticky left-0 z-10 h-auto border-b border-r border-line bg-white px-3 py-1.5 text-left font-normal normal-case tracking-normal whitespace-normal group-hover:bg-slate-50" scope="row">
                  <strong className="block text-xs font-semibold text-ink">{row.code}</strong>
                  <small className="block max-w-28 truncate sm:max-w-48 text-[11px] text-muted" title={row.nom}>{row.nom}</small>
                </th>
                {dayInfo.map(({ day, weekday }) => {
                  const scans = dayScans(row, day, view === 'detailed')
                  return (
                    <td key={day} className={`h-auto border-b border-r border-line/70 px-1 py-1 text-center tabular-nums ${weekday === 6 ? 'bg-slate-100/80' : weekday === 5 ? 'bg-slate-50' : ''}`}>
                      {!scans.length ? <span className="text-slate-300">-</span> : scans.map((scan, index) => (
                        <span key={index} className={`block rounded-md px-1.5 py-0.5 text-[12px] font-semibold ${index ? 'mt-0.5 bg-slate-50 text-slate-700 ring-1 ring-slate-200' : 'bg-emerald-50 text-emerald-900 ring-1 ring-emerald-100'}`}>{scan}</span>
                      ))}
                    </td>
                  )
                })}
              </tr>
            ))}
            {!loading && visibleRows.length === 0 && <tr><td colSpan={dayCount + 1} className="px-4 py-8 text-center text-sm text-muted">{fr ? 'Aucun pointage pour ces filtres.' : 'No attendance for these filters.'}</td></tr>}
          </tbody>
        </table>
      </div>
                <StickyScrollbar targetRef={tableScrollRef} />
      {visibleRows.length < visibleTotal && (
        <div className="px-4 py-3">
          <button type="button" className="see-more-button" disabled={loading} onClick={loadMore}>
            {fr ? `Charger la suite (${visibleTotal - visibleRows.length})` : `Load more (${visibleTotal - visibleRows.length})`}
          </button>
        </div>
      )}
    </section>
  )
}
