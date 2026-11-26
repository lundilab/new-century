import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Archive, Check, ClipboardList, Columns3, Eye, FileText, RefreshCw, Search, X } from 'lucide-react'
import { apiGet } from './api/client'
import { Modal } from './components/Modal'
import { SpecialDaysCalendar } from './components/SpecialDaysCalendar'
import { PersonnelTypePicker } from './components/PersonnelTypePicker'
import { ReportTable } from './components/ReportTable'
import { ShowMore } from './components/ShowMore'
import { useShowMore } from './hooks/useShowMore'
import { hasEmploymentStatus, personnelTypeLabel, PERSONNEL_TYPES, readStoredPersonnelType, storePersonnelType } from './utils/personnelTypes'
import { END_OF_DAY, OBSERVATION_TYPES as TYPES, aggregateObservations, observationLabel } from './utils/reportObservations'
import { monthLabel, monthOptions } from './utils/months'
import { employmentPluralLabel } from './utils/employment'
import { buildReportHtml } from './utils/reportPdf'
import { availableColumns, columnLabel, selectedColumns } from './utils/reportColumns'
import { printHtml } from './utils/timetablePrint'
import { buildQuickReportsHtml, groupQuickReportsBySchool } from './utils/quickReports'
import { currentMonth } from './utils/school'

// Statuts : « Vacants » pour le service d'entretien, « Vacataires » ailleurs.
const EMPLOYMENT_VALUES = ['', 'permanent', 'vacataire']
const employmentChoiceLabel = (value, fr, personnelType) => (value ? employmentPluralLabel(value, fr, personnelType) : (fr ? 'Tous' : 'All'))
const QUICK_SCHOOL_CODES = [
  { code: 'NCIL', label: 'NCIL', aliases: [] },
  { code: 'NCILII', label: 'NCIL2', aliases: ['NCIL2'] },
  { code: 'NCBS', label: 'NCBS', aliases: [] },
  { code: 'NCIIBS', label: 'NC2BS', aliases: ['NC2BS'] },
]
// Filtre global : irrégularités, tout le personnel pointé, ou jamais pointé depuis le début du mois.
const SCOPES = [['irregular', 'Irrégularités uniquement', 'Irregularities only'], ['punched-irregular', 'Irrégularités + pointage', 'Irregularities + punch'], ['all', 'Tout le personnel', 'All personnel'], ['never', 'Jamais pointé depuis le début du mois', 'Never punched this month']]
// Tableau à l'écran : le code est sous le nom, le nombre dans le résumé.
const SCREEN_COLUMNS = ['name', 'status', 'observation', 'dates', 'time', 'punches', 'followUp', 'regularization', 'regularizedBy']
const fullDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
function weekStartForDate(iso) {
  const date = new Date(`${iso}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
  return date.toISOString().slice(0, 10)
}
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
/* Module Rapports : observations de la catégorie choisie, avec un filtre
   permettant d'inclure également les personnes sans irrégularité. */
export function ReportsView({ language, school, schools = [], initialMonth = '', initialPersonnelType = '' }) {
  const fr = language !== 'en'
  const [personnelType, setPersonnelType] = useState(() => initialPersonnelType || readStoredPersonnelType())
  const [employment, setEmployment] = useState('')
  const [scope, setScope] = useState('irregular')
  // Mois global (Vue d'ensemble) au départ ; un changement ici reste local au module.
  const [month, setMonth] = useState(initialMonth)
  const [selectedMonths, setSelectedMonths] = useState(null)
  const [selectedWeeks, setSelectedWeeks] = useState(() => new Set())
  // Observations choisies (sélection multiple) ; vide = toutes.
  const [selectedTypes, setSelectedTypes] = useState(() => new Set())
  const [query, setQuery] = useState('')
  const [reportTitle, setReportTitle] = useState('')
  const [validatedTitle, setValidatedTitle] = useState({ title: '', context: '' })
  const [previewOpen, setPreviewOpen] = useState(false)
  // Colonnes de l'aperçu et du PDF : brouillon (cases) puis appliquées
  // par « Actualiser la visualisation ». null = toutes les colonnes.
  const [appliedColumns, setAppliedColumns] = useState(null)
  const [columnDraft, setColumnDraft] = useState(null)
  const [specialSelection, setSpecialSelection] = useState({ key: '', dates: [] })
  const [specialRevision, setSpecialRevision] = useState(0)
  const [result, setResult] = useState({ key: '', data: null, error: '' })
  const [printError, setPrintError] = useState(false)
  const [quickOpen, setQuickOpen] = useState(false)
  const [quickMode, setQuickMode] = useState('irregular')
  const [quickMonth, setQuickMonth] = useState(initialMonth || currentMonth())
  const [quickAvailableMonths, setQuickAvailableMonths] = useState([])
  const [quickMonths, setQuickMonths] = useState([])
  const [quickWeeks, setQuickWeeks] = useState(() => new Set())
  const [quickPeriodsLoading, setQuickPeriodsLoading] = useState(false)
  const [quickTypes, setQuickTypes] = useState(() => new Set(PERSONNEL_TYPES.map((item) => item.value)))
  const [quickReports, setQuickReports] = useState([])
  const [quickPreviewIndex, setQuickPreviewIndex] = useState(0)
  const [quickGenerated, setQuickGenerated] = useState(false)
  const [quickLoading, setQuickLoading] = useState(false)
  const [quickError, setQuickError] = useState('')
  const schoolCodes = new Set(schools.map((item) => String(item.code || '').toUpperCase()))
  const quickSchools = QUICK_SCHOOL_CODES.flatMap((schoolCode) => {
    const accessibleSchool = schools.find((item) => String(item.code || '').toUpperCase() === schoolCode.code)
      || schools.find((item) => schoolCode.aliases.includes(String(item.code || '').toUpperCase()))
    return accessibleSchool && (schoolCodes.has(schoolCode.code) || schoolCode.aliases.some((alias) => schoolCodes.has(alias)))
      ? [{ ...accessibleSchool, code: schoolCode.code, reportLabel: schoolCode.label }]
      : []
  })
  const withStatus = hasEmploymentStatus(personnelType)
  const statusFilter = withStatus ? employment : ''
  const monthKey = selectedMonths === null ? month : selectedMonths.join(',')
  const requestKey = `${school}|${personnelType}|${statusFilter}|${monthKey}|${specialRevision}`

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams({ school, personnelType })
    if (statusFilter) params.set('employment', statusFilter)
    if (selectedMonths !== null) {
      if (selectedMonths.length > 1) params.set('months', [...selectedMonths].sort().join(','))
      else if (selectedMonths.length === 1) params.set('month', selectedMonths[0])
    } else if (month) params.set('month', month)
    apiGet(`/api/rh/reports/observations/?${params}`)
      .then((data) => { if (!cancelled) setResult({ key: requestKey, data, error: '' }) })
      .catch((err) => { if (!cancelled) setResult({ key: requestKey, data: null, error: err.message }) })
    return () => { cancelled = true }
  }, [school, personnelType, statusFilter, month, selectedMonths, requestKey])

  const loading = result.key !== requestKey
  // Jamais les lignes d'une autre école ou catégorie pendant un chargement.
  const data = result.key.startsWith(`${school}|${personnelType}|`) ? result.data : null
  const activeMonths = [...(selectedMonths ?? (month || data?.month ? [month || data.month] : []))].sort()
  const selectedMonth = activeMonths.join(' + ')
  const savedCalendarMonth = specialSelection.key.split('|')[1]
  const calendarMonth = activeMonths.includes(savedCalendarMonth)
    ? savedCalendarMonth
    : activeMonths[0] || ''
  const includeYear = activeMonths.length > 1
  const specialSelectionKey = `${school}|${calendarMonth}`
  const specialDays = specialSelection.key === specialSelectionKey
    ? specialSelection.dates
    : (data?.specialDays ?? []).filter((item) => item.startsWith(`${calendarMonth}-`))
  const reportSpecialDays = [
    ...(data?.specialDays ?? []).filter((item) => !item.startsWith(`${calendarMonth}-`)),
    ...specialDays,
  ].sort()
  const imports = data?.imports ?? (data?.import ? [data.import] : [])
  const hasReport = imports.length > 0
  const rows = useMemo(() => data?.rows ?? [], [data])
  const lastEvaluated = imports.map((item) => item.evaluatedUntil).filter(Boolean).sort().at(-1) || ''
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const matchesNeedle = (person) => !needle || `${person.name} ${person.staffCode}`.toLowerCase().includes(needle)
    const staffRow = (person, extra) => ({
      key: `${person.staffCode}|${extra.neverPunched ? 'never' : 'no-observation'}`,
      staffCode: person.staffCode, name: person.name, employment: person.employment, workDays: person.workDays,
      personnelType, includeYear, entries: [], typeCounts: [], noObservation: true, ...extra,
    })
    // Aucun pointage sur toute la période choisie (depuis le 1er du mois).
    if (scope === 'never') {
      return (data?.staff ?? [])
        .filter((person) => person.inLatestRoster !== false && !person.hasPunch && matchesNeedle(person))
        .map((person) => staffRow(person, { neverPunched: true, since: activeMonths[0] ? `${activeMonths[0]}-01` : '', until: lastEvaluated }))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr') || a.staffCode.localeCompare(b.staffCode, 'fr'))
    }
    const matching = rows.filter((row) => {
      if (!matchesNeedle(row) || !selectedWeeks.size) return matchesNeedle(row)
      const monday = new Date(`${row.date}T00:00:00Z`)
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
      return selectedWeeks.has(monday.toISOString().slice(0, 10))
    })
    const groups = aggregateObservations(matching, selectedTypes, includeYear, personnelType)
    if (scope === 'punched-irregular') {
      const punchedCodes = new Set((data?.staff ?? []).filter((person) => person.hasPunch).map((person) => person.staffCode))
      return groups.filter((group) => punchedCodes.has(group.staffCode))
    }
    if (scope !== 'all') return groups
    const pointed = (data?.staff ?? []).filter((person) => person.hasPunch)
    const pointedCodes = new Set(pointed.map((person) => person.staffCode))
    const pointedGroups = groups.filter((group) => pointedCodes.has(group.staffCode))
    const groupedCodes = new Set(pointedGroups.map((group) => group.staffCode))
    const others = pointed
      .filter((person) => matchesNeedle(person) && !groupedCodes.has(person.staffCode))
      .map((person) => staffRow(person, { present: personnelType === 'collaborator' }))
    return [...pointedGroups, ...others].sort((a, b) => a.name.localeCompare(b.name, 'fr') || a.staffCode.localeCompare(b.staffCode, 'fr'))
  // activeMonths est dérivé de monthKey / data (déjà dans les dépendances).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, data?.staff, selectedTypes, query, includeYear, selectedWeeks, scope, personnelType, monthKey, lastEvaluated])
  const selectionKey = [...selectedTypes].sort().join(',')
  const pager = useShowMore(visible, 25, `${requestKey}|${selectionKey}|${query}|${scope}`)
  const shownDays = visible.reduce((total, group) => total + group.entries.length, 0)
  const shownPeople = new Set(visible.map((group) => group.staffCode)).size
  const weekKey = [...selectedWeeks].sort().join(',')
  const titleContext = `${requestKey}|${JSON.stringify(imports)}|${selectionKey}|${weekKey}|${query.trim()}|${scope}`
  const normalizedTitle = reportTitle.trim()
  const titleIsValidated = Boolean(normalizedTitle)
    && validatedTitle.title === normalizedTitle
    && validatedTitle.context === titleContext

  function toggleType(type) {
    setSelectedTypes((current) => {
      const next = new Set(current)
      if (next.has(type)) next.delete(type)
      else next.add(type)
      return next
    })
  }

  function changeSpecialDays(next) {
    setSpecialSelection({ key: specialSelectionKey, dates: next })
    setSpecialRevision((current) => current + 1)
  }
  function toggleMonth(value) {
    const current = selectedMonths ?? (month || data?.month ? [month || data.month] : [])
    if (current.includes(value) && current.length === 1) return
    setSelectedMonths(current.includes(value) ? current.filter((item) => item !== value) : [...current, value])
    setSelectedWeeks(new Set())
  }
  function toggleWeek(value) {
    setSelectedWeeks((current) => {
      const next = new Set(current)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
  }
  function selectCalendarMonth(value) {
    setSpecialSelection({ key: `${school}|${value}`, dates: (data?.specialDays ?? []).filter((item) => item.startsWith(`${value}-`)) })
  }
  const typeLabel = personnelTypeLabel(personnelType, fr)
  // Boutons d'observation : nombre de personnes concernées (pas de séances).
  const counts = Object.fromEntries(TYPES.map((type) => [
    type, new Set(rows.filter((row) => row.events?.some((event) => event.type === type)).map((row) => row.staffCode)).size,
  ]))
  const weekOptions = weeksForMonths(activeMonths)
  const statusLabel = withStatus ? employmentChoiceLabel(employment, fr, personnelType) : ''
  const columnChoices = availableColumns(withStatus)
  const appliedKeys = appliedColumns ?? columnChoices.map((column) => column.key)
  const draftKeys = columnDraft ?? appliedKeys
  const shownColumns = selectedColumns(appliedKeys, withStatus)
  const sameColumns = (a, b) => columnChoices.every((column) => a.includes(column.key) === b.includes(column.key))
  const columnsPending = !sameColumns(draftKeys, appliedKeys)
  const canExport = titleIsValidated && shownColumns.length > 0 && !columnsPending

  function toggleColumn(key) {
    setColumnDraft(draftKeys.includes(key) ? draftKeys.filter((item) => item !== key) : [...draftKeys, key])
  }

  function refreshPreview() {
    setAppliedColumns(draftKeys)
    setColumnDraft(null)
  }

  function openPreview() {
    setColumnDraft(null)
    setPreviewOpen(true)
  }

  /* PDF : exactement l'aperçu (mêmes lignes, colonnes cochées), A4 paysage,
     imprimé par le navigateur (« Enregistrer en PDF »). */
  function printPdf() {
    try {
      printHtml(buildReportHtml({
        fr, title: normalizedTitle, school, schoolName: data?.school?.name, typeLabel,
        statusLabel: withStatus ? statusLabel : '', month: activeMonths, evaluatedUntil: imports,
        selectedWeeks: scope === 'never' ? [] : weekOptions.filter((week) => selectedWeeks.has(week.start)),
        specialDays: reportSpecialDays, selectedTypes: scope === 'never' ? [] : TYPES.filter((type) => selectedTypes.has(type)), groups: visible, withStatus,
        scope,
        columns: appliedKeys,
      }), document, { onError: () => setPrintError(true) })
      setPrintError(false)
    } catch (error) {
      console.error('Rapport PDF :', error)
      setPrintError(true)
    }
  }

  function chooseType(value) {
    if (value === personnelType) return
    setPersonnelType(value)
    storePersonnelType(value)
    setSelectedTypes(new Set())
    setMonth(initialMonth)
    setSelectedMonths(null)
  }

  function toggleQuickType(value) {
    setQuickTypes((current) => {
      const next = new Set(current)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
    setQuickReports([])
    setQuickGenerated(false)
    setQuickError('')
  }

  async function openQuickReports(mode) {
    setQuickMode(mode)
    setQuickError('')
    setQuickReports([])
    setQuickGenerated(false)
    setQuickOpen(true)
    if (mode !== 'never') return

    setQuickPeriodsLoading(true)
    try {
      const periods = await Promise.all(quickSchools.flatMap((schoolItem) => PERSONNEL_TYPES.map(async ({ value }) => {
        const params = new URLSearchParams({ school: schoolItem.code, personnelType: value })
        const data = await apiGet(`/api/rh/reports/observations/?${params}`)
        return data.months ?? []
      })))
      const months = [...new Set(periods.flat())].sort().reverse()
      setQuickAvailableMonths(months)
      const defaultMonth = months.includes(quickMonth) ? quickMonth : months[0]
      setQuickMonths(defaultMonth ? [defaultMonth] : [])
      setQuickWeeks(new Set())
    } catch (error) {
      setQuickAvailableMonths([])
      setQuickMonths([])
      setQuickError(error.message)
    } finally {
      setQuickPeriodsLoading(false)
    }
  }

  function toggleQuickMonth(value) {
    setQuickMonths((current) => current.includes(value)
      ? current.filter((item) => item !== value)
      : [...current, value].sort())
    setQuickWeeks(new Set())
    setQuickReports([])
    setQuickGenerated(false)
    setQuickError('')
  }

  function toggleQuickWeek(value) {
    setQuickWeeks((current) => {
      const next = new Set(current)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
    setQuickReports([])
    setQuickGenerated(false)
    setQuickError('')
  }

  async function generateQuickReports() {
    const reportMonths = quickMode === 'never' ? quickMonths : [quickMonth]
    if (!reportMonths.length || !quickTypes.size || !quickSchools.length) return
    setQuickLoading(true)
    setQuickError('')
    setQuickReports([])
    setQuickGenerated(false)
    try {
      const requests = quickSchools.flatMap((item) => [...quickTypes].map((type) => ({ school: item, personnelType: type })))
      const reports = await Promise.all(requests.map(async ({ school: schoolItem, personnelType: type }) => {
        const params = new URLSearchParams({ school: schoolItem.code, personnelType: type })
        if (reportMonths.length === 1) params.set('month', reportMonths[0])
        else params.set('months', [...reportMonths].sort().join(','))
        const data = await apiGet(`/api/rh/reports/observations/?${params}`)
        const staffByCode = new Map((data.staff ?? []).map((person) => [person.staffCode, person]))
        const groups = quickMode === 'never'
          ? (data.staff ?? [])
            .filter((person) => {
              const punchedDates = person.punchedDates ?? []
              if (person.inLatestRoster === false) return false
              return quickWeeks.size
                ? !punchedDates.some((date) => quickWeeks.has(weekStartForDate(date)))
                : !person.hasPunch
            })
            .map((person) => ({
              key: `${person.staffCode}|never`,
              staffCode: person.staffCode,
              name: person.name,
              employment: person.employment,
              workDays: person.workDays,
              personnelType: type,
              entries: [],
              typeCounts: [],
              noObservation: true,
              neverPunched: true,
              since: `${[...reportMonths].sort()[0]}-01`,
              until: (data.imports ?? []).map((item) => item.evaluatedUntil).filter(Boolean).sort().at(-1) || '',
            }))
          : (() => {
            const punchedCodes = new Set((data.staff ?? []).filter((person) => person.hasPunch).map((person) => person.staffCode))
            return aggregateObservations(data.rows ?? [], new Set(), false, type)
              .filter((group) => punchedCodes.has(group.staffCode))
              .map((group) => ({
                ...group,
                employment: staffByCode.get(group.staffCode)?.employment || group.employment || 'vacataire',
              }))
          })()
        const base = {
          school: schoolItem.reportLabel,
          schoolName: schoolItem.reportLabel,
          personnelType: type,
          evaluatedUntil: data.imports ?? (data.import ? [data.import] : []),
        }
        if (type !== 'cleaning') return [{ ...base, groups }]
        return ['permanent', 'vacataire'].flatMap((status) => {
          const statusGroups = groups.filter((group) => group.employment === status)
          return statusGroups.length ? [{ ...base, employment: status, groups: statusGroups }] : []
        })
      }))
      const nonEmpty = reports.flat().filter((report) => report.groups.length)
      setQuickReports(nonEmpty)
      setQuickPreviewIndex(0)
      setQuickGenerated(true)
    } catch (error) {
      setQuickError(error.message)
    } finally {
      setQuickLoading(false)
    }
  }

  function printQuickReports(schoolReports) {
    if (!schoolReports?.reports.length) return
    try {
      const html = buildQuickReportsHtml(schoolReports.reports, quickMonth, fr)
      printHtml(html, document, { onError: () => setQuickError(fr ? 'Le document PDF n’a pas pu être ouvert. Autorisez l’impression pour ce site puis réessayez.' : 'The PDF could not be opened. Allow printing for this site and try again.') })
      setQuickError('')
    } catch (error) {
      setQuickError(error.message)
    }
  }

  function printNeverReports() {
    try {
      const parser = new DOMParser()
      const documents = quickReports.map((report) => parser.parseFromString(buildReportHtml({
        fr,
        title: fr
          ? `Jamais venu · ${report.school} · ${personnelTypeLabel(report.personnelType, fr)} · ${[...quickMonths].sort().map((item) => monthLabel(item, fr)).join(' + ')}`
          : `Never attended · ${report.school} · ${personnelTypeLabel(report.personnelType, fr)} · ${[...quickMonths].sort().map((item) => monthLabel(item, fr)).join(' + ')}`,
        school: report.school,
        schoolName: report.schoolName,
        typeLabel: personnelTypeLabel(report.personnelType, fr),
        statusLabel: report.employment ? employmentPluralLabel(report.employment, fr, report.personnelType) : '',
        month: [...quickMonths].sort(),
        evaluatedUntil: report.evaluatedUntil,
        selectedWeeks: [...quickWeeks].sort().map((start) => weeksForMonths(quickMonths).find((week) => week.start === start)).filter(Boolean),
        groups: report.groups,
        withStatus: hasEmploymentStatus(report.personnelType),
        scope: 'never',
      }), 'text/html'))
      const combined = documents[0]
      const reportBodies = documents.map((source) => [...source.body.childNodes].map((node) => node.cloneNode(true)))
      combined.title = fr
        ? `Rapports jamais venu · ${[...quickMonths].sort().map((item) => monthLabel(item, fr)).join('_')}`
        : `Never attended reports · ${[...quickMonths].sort().join('_')}`
      combined.body.replaceChildren()
      reportBodies.forEach((nodes, index) => {
        if (index > 0) {
          const pageBreak = combined.createElement('div')
          pageBreak.className = 'quick-report-next'
          combined.body.append(pageBreak)
        }
        nodes.forEach((node) => combined.body.append(node))
      })
      combined.head.querySelector('style')?.append('\n@media print { .quick-report-next { break-before: page; page-break-before: always; } }\n')
      printHtml(`<!doctype html>\n${combined.documentElement.outerHTML}`, document, {
        onError: () => setQuickError(fr ? 'Le document PDF n’a pas pu être ouvert. Autorisez l’impression pour ce site puis réessayez.' : 'The PDF could not be opened. Allow printing for this site and try again.'),
      })
      setQuickError('')
    } catch (error) {
      setQuickError(error.message)
    }
  }

  return (
    <div className="view-stack rp-module">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>{fr ? `Rapport des observations · ${school} · ${typeLabel}` : `Observations report · ${school} · ${typeLabel}`}</h2>
            <p>{fr
              ? 'Dans « Visualiser », choisissez les mois ou semaines à analyser et gérez les jours spéciaux de chaque mois. Les jours de présence dépendent du statut.'
              : 'In “Preview”, choose the months or weeks to analyze and manage each month’s special days.'}</p>
          </div>
          <span className="metric-icon icon-green"><ClipboardList size={17} /></span>
        </div>
        <PersonnelTypePicker fr={fr} value={personnelType} onChange={chooseType} />
        <div className="rp-quick-actions">
          <button type="button" className="secondary-button" disabled={!quickSchools.length} onClick={() => openQuickReports('irregular')}>
            <Archive size={15} />{fr ? 'Rapport rapide · toutes les écoles : Irrégularité' : 'Quick report · all schools: Irregularities'}
          </button>
          <button type="button" className="secondary-button" disabled={!quickSchools.length} onClick={() => openQuickReports('never')}>
            <Archive size={15} />{fr ? 'Rapport rapide · toutes les écoles : jamais venu' : 'Quick report · all schools: never attended'}
          </button>
        </div>
        <div className="tc-toolbar rp-toolbar">
          {withStatus && (
            <div className="tc-filters" role="radiogroup" aria-label={fr ? 'Statut' : 'Status'}>
              {EMPLOYMENT_VALUES.map((value) => (
                <button key={value || 'all'} type="button" role="radio" aria-checked={employment === value} className={`tt-chip ${employment === value ? 'tt-chip-active' : ''}`} onClick={() => setEmployment(value)}>{employmentChoiceLabel(value, fr, personnelType)}</button>
              ))}
            </div>
          )}
          {quickOpen && (
            <Modal onClose={() => setQuickOpen(false)} labelledBy="rp-quick-title" className="dialog-panel rp-preview-dialog">
              <div className="dialog-heading">
                <div><h2 id="rp-quick-title">{quickMode === 'never'
                  ? (fr ? 'Rapports PDF · jamais venu · toutes les écoles' : 'PDF reports · never attended · all schools')
                  : (fr ? 'Rapports PDF · irrégularités · toutes les écoles' : 'PDF reports · irregularities · all schools')}</h2><p>{quickMode === 'never'
                  ? (fr ? 'Liste les personnes sans pointage pendant les mois et semaines sélectionnés, par école et catégorie.' : 'Lists people with no punch during the selected months and weeks, by school and category.')
                  : (fr ? 'Rapports par école et catégorie. Seules les personnes avec irrégularités et pointage dans le mois sont incluses.' : 'Reports by school and category. Only staff with irregularities and a punch during the month are included.')}</p></div>
                <button type="button" className="icon-button" aria-label={fr ? 'Fermer le rapport rapide' : 'Close quick report'} onClick={() => setQuickOpen(false)}><X size={18} /></button>
              </div>
              {quickMode === 'never' ? (
                <>
                  <fieldset className="rp-month-picker" aria-label={fr ? 'Mois à analyser' : 'Months to analyze'}>
                    <legend>{fr ? 'Mois à analyser · sélectionnez un ou plusieurs mois' : 'Months to analyze · select one or more months'}</legend>
                    {quickPeriodsLoading
                      ? <p role="status">{fr ? 'Chargement des mois disponibles…' : 'Loading available months…'}</p>
                      : <div>{quickAvailableMonths.map((item) => (
                        <label key={item}>
                          <input type="checkbox" checked={quickMonths.includes(item)} disabled={quickLoading} onChange={() => toggleQuickMonth(item)} />
                          <span>{monthLabel(item, fr)}</span>
                        </label>
                      ))}</div>}
                    {!quickPeriodsLoading && !quickAvailableMonths.length && !quickError && <p className="tc-warning">{fr ? 'Aucun mois avec relevé disponible.' : 'No report months available.'}</p>}
                  </fieldset>
                  {weeksForMonths(quickMonths).length > 0 && (
                    <fieldset className="rp-month-picker" aria-label={fr ? 'Semaines à analyser' : 'Weeks to analyze'}>
                      <legend>{fr ? 'Semaines à analyser · aucune sélection = toutes les semaines' : 'Weeks to analyze · none selected = all weeks'}</legend>
                      <div>{weeksForMonths(quickMonths).map((week) => (
                        <label key={week.start}>
                          <input type="checkbox" checked={quickWeeks.has(week.start)} disabled={quickLoading} onChange={() => toggleQuickWeek(week.start)} />
                          <span>{week.label}</span>
                        </label>
                      ))}</div>
                    </fieldset>
                  )}
                </>
              ) : (
                <label className="filter-field">
                  <span>{fr ? 'Mois à analyser' : 'Month to analyze'}</span>
                  <input type="month" value={quickMonth} disabled={quickLoading} onChange={(event) => {
                    setQuickMonth(event.target.value)
                    setQuickReports([])
                    setQuickGenerated(false)
                    setQuickError('')
                  }} />
                </label>
              )}
              <fieldset className="rp-columns">
                <legend>{fr ? 'Catégories à inclure' : 'Categories to include'}</legend>
                <div className="rp-columns-list">
                  {PERSONNEL_TYPES.map((item) => (
                    <label key={item.value} className={`rp-column-option ${quickTypes.has(item.value) ? 'rp-column-on' : ''}`}>
                      <input type="checkbox" checked={quickTypes.has(item.value)} disabled={quickLoading} onChange={() => toggleQuickType(item.value)} />
                      <span>{personnelTypeLabel(item.value, fr)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <p className="rp-quick-schools">{fr ? `Écoles accessibles incluses : ${quickSchools.map((item) => item.code).join(', ') || 'aucune'}.` : `Accessible schools included: ${quickSchools.map((item) => item.code).join(', ') || 'none'}.`}</p>
              <div className="rp-quick-actions">
                <button type="button" className="primary-button" disabled={quickLoading || quickPeriodsLoading || !(quickMode === 'never' ? quickMonths.length : quickMonth) || !quickTypes.size || !quickSchools.length} onClick={generateQuickReports}>
                  <Eye size={15} />{quickLoading ? (fr ? 'Génération de l’aperçu…' : 'Generating preview…') : (fr ? 'Générer l’aperçu' : 'Generate preview')}
                </button>
                {quickMode === 'never' && quickReports.length > 0 && (
                  <button type="button" className="secondary-button" disabled={quickLoading} onClick={printNeverReports}>
                    <FileText size={15} />{fr ? 'Imprimer / enregistrer en PDF' : 'Print / save as PDF'}
                  </button>
                )}
                {quickMode === 'irregular' && groupQuickReportsBySchool(quickReports).map((schoolReports) => (
                  <button key={schoolReports.school} type="button" className="secondary-button" disabled={quickLoading} onClick={() => printQuickReports(schoolReports)}>
                    <FileText size={15} />{fr
                      ? `PDF séparé · ${schoolReports.school} (${schoolReports.reports.length} rapport(s))`
                      : `Separate PDF · ${schoolReports.school} (${schoolReports.reports.length} report(s))`}
                  </button>
                ))}
              </div>
              {quickLoading && <p role="status">{fr ? `Analyse de ${quickSchools.length} école(s)…` : `Analyzing ${quickSchools.length} school(s)…`}</p>}
              {quickError && <p className="app-error" role="alert">{quickError}</p>}
              {quickGenerated && !quickLoading && quickReports.length === 0 && !quickError && (
                <p className="tc-warning">{fr ? 'Aucun rapport ne correspond. Vérifiez le mois et les catégories, puis générez l’aperçu.' : 'No reports match. Check the month and categories, then generate the preview.'}</p>
              )}
              {quickReports.length > 0 && (
                <>
                  <label className="filter-field">
                    <span>{fr ? `Rapport à visualiser (${quickReports.length} résultat(s))` : `Report to preview (${quickReports.length} result(s))`}</span>
                    <select value={quickPreviewIndex} onChange={(event) => setQuickPreviewIndex(Number(event.target.value))}>
                      {quickReports.map((report, index) => <option key={`${report.school}-${report.personnelType}-${report.employment || ''}`} value={index}>{report.school} · {personnelTypeLabel(report.personnelType, fr)}{report.employment ? ` · ${employmentPluralLabel(report.employment, fr, report.personnelType)}` : ''} · ${report.groups.length} {fr ? 'personne(s)' : 'people'}</option>)}
                    </select>
                  </label>
                  {quickReports[quickPreviewIndex] && (
                    <div className="table-scroll rp-preview-table" tabIndex={0} role="region" aria-label={fr ? 'Aperçu du rapport rapide' : 'Quick report preview'}>
                      <ReportTable
                        groups={quickReports[quickPreviewIndex].groups}
                        columns={availableColumns(hasEmploymentStatus(quickReports[quickPreviewIndex].personnelType))}
                        fr={fr}
                      />
                    </div>
                  )}
                </>
              )}
              <div className="rp-preview-actions">
                <button type="button" className="secondary-button" onClick={() => setQuickOpen(false)}>{fr ? 'Fermer' : 'Close'}</button>
              </div>
            </Modal>
          )}
          <div className="tc-filters" role="radiogroup" aria-label={fr ? 'Filtre global' : 'Global filter'}>
            {SCOPES.map(([value, labelFr, labelEn]) => (
              <button key={value} type="button" role="radio" aria-checked={scope === value} className={`tt-chip ${scope === value ? 'tt-chip-active' : ''}`} onClick={() => setScope(value)}>{fr ? labelFr : labelEn}</button>
            ))}
          </div>
          {hasReport && <span className="rp-cutoff">{fr ? 'Périodes évaluées' : 'Evaluated periods'} <b>{imports.map((item) => `${item.month}: ${item.evaluatedUntil ? item.evaluatedUntil.split('-').reverse().join('/') : '—'}`).join(' · ')}</b></span>}
        </div>
      </section>

      {result.error && result.key === requestKey && <p className="app-error" role="alert">{result.error}</p>}
      {data && !hasReport && !loading && (
        <p className="tc-warning"><AlertTriangle size={14} />{fr ? `Aucun relevé ${typeLabel} importé pour ${school}.` : `No ${typeLabel} report for ${school}.`}</p>
      )}
      {hasReport && data?.mode === 'daily' && (
        <p className="timetable-hint">{fr
          ? `Pas d’emploi du temps : la pointeuse fait foi (retard après ${data.dailyStart || 'l’heure de début'} + ${data.graceMinutes ?? 10} min). ${personnelType === 'cleaning'
            ? 'Permanents : attendus leurs jours cochés ; vacants : jamais absents, pointages contrôlés les jours où ils viennent.'
            : withStatus ? 'Permanents : attendus leurs jours cochés ; vacataires : du lundi au vendredi.' : 'Attendus du lundi au vendredi.'}`
          : 'No timetable: the punch clock is the reference.'}</p>
      )}
      {hasReport && data?.mode === 'timetable' && personnelType === 'collaborator' && data.timetableAvailable === false && (
        <p className="timetable-hint">{fr ? `Aucun emploi du temps pour ${school} : les absences et retards des vacataires ne peuvent pas être calculés.` : `No timetable for ${school}.`}</p>
      )}

      {hasReport && (
        <section className={`panel rp-table-panel ${loading ? 'tc-refreshing' : ''}`}>
          <div className="tc-toolbar">
            {scope === 'never'
              ? <p className="rp-scope-hint">{fr ? `Personnes sans aucun pointage depuis le début du mois${lastEvaluated ? ` (jusqu’au ${lastEvaluated.split('-').reverse().join('/')})` : ''}.` : 'People with no punch since the start of the month.'}</p>
              : <div className="tc-filters" role="group" aria-label={fr ? 'Observations à afficher (plusieurs choix possibles)' : 'Observations to show (multiple choice)'}>
                <button type="button" aria-pressed={!selectedTypes.size} className={`tt-chip ${!selectedTypes.size ? 'tt-chip-active' : ''}`} onClick={() => setSelectedTypes(new Set())}>{fr ? 'Toutes' : 'All'}</button>
                {TYPES.filter((type) => counts[type]).map((type) => (
                  <button key={type} type="button" aria-pressed={selectedTypes.has(type)} className={`tt-chip ${selectedTypes.has(type) ? 'tt-chip-active' : ''}`} onClick={() => toggleType(type)} title={fr ? `${counts[type]} personne(s) concernée(s)` : `${counts[type]} people affected`}>{observationLabel(type, fr)} · {counts[type]}</button>
                ))}
              </div>}
            <label className="search-box tc-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Nom ou code…' : 'Name or code…'} aria-label={fr ? 'Rechercher par nom ou code' : 'Search by name or code'} /></label>
            <div className="rp-export-actions">
              <button type="button" className="secondary-button" disabled={!visible.length || !titleIsValidated} onClick={openPreview}><Eye size={15} />{fr ? 'Visualiser' : 'Preview'}</button>
              <button type="button" className="secondary-button" disabled={!visible.length || !titleIsValidated || !shownColumns.length} onClick={printPdf}><FileText size={15} />PDF</button>
            </div>
          </div>
          <p className="rp-summary">{fr
            ? `${shownPeople} personne(s) · ${shownDays} date(s)`
            : `${shownPeople} people · ${shownDays} date(s)`}</p>
          {printError && <p className="app-error" role="alert">{fr ? 'Le PDF n’a pas pu être ouvert. Autorisez l’impression pour ce site puis réessayez (dans la fenêtre d’impression, choisissez « Enregistrer au format PDF »).' : 'The PDF could not be opened. Allow printing for this site and try again.'}</p>}
          <div className="rp-title-entry">
            <label className="filter-field rp-title-field">
              <span>{fr ? 'Titre du document' : 'Document title'}</span>
              <input
                type="text"
                value={reportTitle}
                maxLength={160}
                placeholder={fr ? 'Ex. Collaborateurs permanents irréguliers' : 'e.g. Irregular permanent staff'}
                aria-label={fr ? 'Titre du document' : 'Document title'}
                onChange={(event) => setReportTitle(event.target.value)}
              />
            </label>
            <button
              type="button"
              className={`secondary-button ${titleIsValidated ? 'rp-title-validated' : ''}`}
              disabled={!normalizedTitle || !visible.length}
              onClick={() => setValidatedTitle({ title: normalizedTitle, context: titleContext })}
            ><Check size={15} />{titleIsValidated ? (fr ? 'Titre validé' : 'Title validated') : (fr ? 'Valider le titre' : 'Validate title')}</button>
            <p className={`rp-title-status ${titleIsValidated ? 'rp-title-status-ok' : ''}`} role="status">
              {titleIsValidated
                ? (fr ? 'Le titre est validé pour les filtres et les données affichés.' : 'The title is validated for the displayed filters and data.')
                : (fr ? 'Saisissez un titre puis validez-le avant l’aperçu ou l’export.' : 'Enter a title and validate it before previewing or exporting.')}
            </p>
          </div>
          <div className="table-scroll" tabIndex={0} role="region" aria-label={fr ? 'Observations de la pointeuse' : 'Punch clock observations'}>
            <ReportTable
              groups={pager.visible}
              columns={selectedColumns(SCREEN_COLUMNS, withStatus)}
              fr={fr}
              codeUnderName
              emptyText={scope === 'never'
                ? (fr ? 'Tout le monde a pointé au moins une fois ce mois-ci.' : 'Everyone punched at least once this month.')
                : rows.length ? (fr ? 'Aucune observation ne correspond.' : 'No observation matches.') : (fr ? 'Aucune irrégularité observée sur cette période.' : 'No irregularity in this period.')}
            />
          </div>
          <p className="rp-legend">{fr
            ? `Une ligne par personne, une sous-ligne par date. Heure : attendu (absence), cours (cours manqué), arrivé (retard), parti (départ anticipé), pointé (pointage unique ou sans fin). Suivi : à partir de ${END_OF_DAY}, un pointage compte comme fin de journée pour les permanents.`
            : `One row per person, one line per date. Follow-up: from ${END_OF_DAY}, a punch counts as end of day for permanent staff.`}</p>
          <ShowMore pager={pager} fr={fr} step={25} />
        </section>
      )}
      {previewOpen && (
        <Modal onClose={() => setPreviewOpen(false)} labelledBy="rp-preview-title" className="dialog-panel rp-preview-dialog">
          <div className="dialog-heading">
            <div><h2 id="rp-preview-title">{fr ? 'Aperçu du rapport' : 'Report preview'}</h2><p>{fr ? `${school} · ${typeLabel} · ${selectedMonth} · ${shownPeople} personne(s) · ${shownDays} date(s)` : `${school} · ${typeLabel} · ${selectedMonth} · ${shownPeople} people · ${shownDays} date(s)`}</p></div>
            <button type="button" className="icon-button" aria-label={fr ? 'Fermer l’aperçu' : 'Close preview'} onClick={() => setPreviewOpen(false)}><X size={18} /></button>
          </div>
          <fieldset className="rp-month-picker" aria-label={fr ? 'Période du rapport' : 'Report period'}>
            <legend>{fr ? 'Période du rapport · choisir les mois' : 'Report period · choose months'}</legend>
            <div>{monthOptions(month || data?.month, data?.months).map((item) => (
              <label key={item}>
                <input
                  type="checkbox"
                  checked={activeMonths.includes(item)}
                  disabled={activeMonths.length === 1 && activeMonths.includes(item)}
                  onChange={() => toggleMonth(item)}
                />
                <span>{item}</span>
              </label>
            ))}</div>
          </fieldset>
          {weekOptions.length > 0 && (
            <fieldset className="rp-month-picker" aria-label={fr ? 'Semaines à analyser' : 'Weeks to analyze'}>
              <legend>{fr ? 'Semaines à analyser · aucune sélection = toutes les semaines' : 'Weeks to analyze · none selected = all weeks'}</legend>
              <div>{weekOptions.map((week) => (
                <label key={week.start}>
                  <input type="checkbox" checked={selectedWeeks.has(week.start)} onChange={() => toggleWeek(week.start)} />
                  <span>{week.label}</span>
                </label>
              ))}</div>
            </fieldset>
          )}
          {hasReport && <SpecialDaysCalendar
            fr={fr}
            school={school}
            month={calendarMonth}
            dates={specialDays}
            onChange={changeSpecialDays}
            monthPicker={activeMonths.length > 1 && <label className="tc-month"><span>{fr ? 'Mois des jours spéciaux' : 'Special-day month'}</span>
              <select aria-label={fr ? 'Mois des jours spéciaux' : 'Special-day month'} value={calendarMonth} onChange={(event) => selectCalendarMonth(event.target.value)}>
                {activeMonths.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>}
            description={fr ? 'Cochez un ou plusieurs jours à exclure des irrégularités du rapport. Les jours spéciaux sont enregistrés pour le mois sélectionné.' : 'Select days to exclude from this report. Special days are saved for the selected month.'}
          />}
          <fieldset className="rp-columns">
            <legend><Columns3 size={14} aria-hidden="true" />{fr ? 'Colonnes à afficher dans le PDF' : 'Columns shown in the PDF'}</legend>
            <div className="rp-columns-list">
              {columnChoices.map((column) => (
                <label key={column.key} className={`rp-column-option ${draftKeys.includes(column.key) ? 'rp-column-on' : ''}`}>
                  <input type="checkbox" checked={draftKeys.includes(column.key)} onChange={() => toggleColumn(column.key)} />
                  <span>{columnLabel(column, fr)}</span>
                </label>
              ))}
            </div>
            <div className="rp-columns-actions">
              <button type="button" className="primary-button" disabled={!columnsPending || !draftKeys.length} onClick={refreshPreview}><RefreshCw size={15} />{fr ? 'Actualiser la visualisation' : 'Refresh preview'}</button>
              <p className={`rp-columns-status ${columnsPending ? 'rp-columns-pending' : ''}`} role="status">
                {!draftKeys.length
                  ? (fr ? 'Cochez au moins une colonne.' : 'Tick at least one column.')
                  : columnsPending
                    ? (fr ? 'Choix modifiés : cliquez sur « Actualiser la visualisation » pour voir le résultat avant de télécharger.' : 'Choices changed: refresh the preview before downloading.')
                    : (fr ? `Aperçu à jour · ${shownColumns.length} colonne(s).` : `Preview up to date · ${shownColumns.length} column(s).`)}
              </p>
            </div>
          </fieldset>
          <h3 className="rp-preview-title">{normalizedTitle}</h3>
          <div className="table-scroll rp-preview-table" tabIndex={0} role="region" aria-label={fr ? 'Aperçu du document' : 'Document preview'}>
            <ReportTable groups={visible} columns={shownColumns} fr={fr} />
          </div>
          <div className="rp-preview-actions">
            <button type="button" className="secondary-button" onClick={() => setPreviewOpen(false)}>{fr ? 'Fermer' : 'Close'}</button>
            <button type="button" className="primary-button" disabled={!canExport} onClick={printPdf}><FileText size={15} />{fr ? 'Télécharger le PDF' : 'Download PDF'}</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
