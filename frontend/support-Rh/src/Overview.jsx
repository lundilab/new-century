import { useMemo, useState } from 'react'
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  Bus,
  FileSpreadsheet,
  History,
  Sparkles,
  School,
  Search,
  ShieldCheck,
  Upload,
  UsersRound,
  X,
  Undo2,
  RefreshCw,
} from 'lucide-react'
import { formatIsoDate, monthOfRows, readPunchFile, sniffPunchRows } from './utils/punchFile'
import { currentMonth, OFFICIAL_DEPARTMENTS, readStoredSchool, schoolFromFileName, storeSchool } from './utils/school'
import { ShowMore } from './components/ShowMore'
import { Modal } from './components/Modal'
import { useShowMore } from './hooks/useShowMore'
import { notify, notifyError, notifySuccess } from './utils/notify'
import { overtimeLabel } from './utils/employment'
import { apiGet, apiSend } from './api/client'
import { personnelTypesForSchool, personnelTypeLabel, readStoredPersonnelType, storePersonnelType } from './utils/personnelTypes'
import { countIrregularPeople } from './utils/irregularities'
import { LoadingProgress } from './components/LoadingProgress'

const notifyInfo = (text) => notify(text, 'info')

const ACCEPTED_FILES = '.xlsx,.xls,.xlsm,.csv,.ods'
const PERSONNEL_TYPE_ICONS = {
  collaborator: Check,
  aide: UsersRound,
  administration: ShieldCheck,
  driver: Bus,
  cleaning: Sparkles,
}

const STATUS_TEXT = {
  ABSENT: ['Absent', 'Absent'], MISSED_LESSON: ['Cours manqué', 'Missed lesson'], LATE: ['Retard', 'Late'],
  EARLY_LEAVE: ['Départ anticipé', 'Early leave'], MISSING_PUNCH: ['Oubli de pointage', 'Missing punch'],
}
const statusText = (status, fr) => (STATUS_TEXT[status] || [status, status])[fr ? 0 : 1]

/* Etape 1 : l'ecole d'abord. Chaque carte rappelle son dernier releve actif. */
function SchoolStep({ fr, schools, imports, school, personnelType, month, onSchool }) {
  return (
    <section className="panel overview-panel">
      <div className="panel-heading">
        <div>
          <h2><span className="overview-step">1</span>{fr ? 'Choisir l’école' : 'Choose the school'}</h2>
          <p>{fr ? 'Les données importées, l’analyse et l’historique ci-dessous concernent l’école et la catégorie choisies.' : 'Imported data, analysis and history below relate to the chosen school and category.'}</p>
        </div>
        <span className="metric-icon icon-green"><School size={17} /></span>
      </div>
      <div className="department-card-grid overview-school-grid" role="radiogroup" aria-label={fr ? 'École' : 'School'}>
        {schools.map((item) => {
          // Relevé du mois analysé seulement : un nouveau mois repart de zéro.
          const latest = imports.find((entry) => (
            entry.department === item.code && (entry.personnelType || 'collaborator') === personnelType
            && (entry.month || entry.weekStart?.slice(0, 7)) === month
          ))
          const active = item.code === school
          return (
            <button
              key={item.code}
              type="button"
              role="radio"
              aria-checked={active}
              className={`department-card ${active ? 'department-card-active' : ''}`}
              onClick={() => onSchool(item.code)}
            >
              <span className="department-card-code">{item.code}</span>
              <span className="department-card-name">{item.name}</span>
              <span className="department-card-meta">
                {latest
                  ? `${latest.month} · ${fr ? 'jusqu’au' : 'until'} ${formatIsoDate(latest.evaluatedUntil) || '—'}`
                  : (fr ? `Aucun relevé · ${month}` : `No report · ${month}`)}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

function PersonnelTypeStep({ fr, school, imports, personnelType, onPersonnelType }) {
  return (
    <section className="panel overview-panel overview-type-panel">
      <div className="panel-heading">
        <div>
          <h2><span className="overview-step">2</span>{fr ? 'Choisir le type de personnel' : 'Choose the personnel type'}</h2>
          <p>{fr ? 'La catégorie choisie s’applique à l’import et à son historique.' : 'The selected category applies to the import and its history.'}</p>
        </div>
      </div>
      <div className="overview-type-grid" role="radiogroup" aria-label={fr ? 'Type de personnel' : 'Personnel type'}>
        {personnelTypesForSchool(school).map(({ value }) => {
          const Icon = PERSONNEL_TYPE_ICONS[value]
          const cases = countIrregularPeople(imports.filter((item) => (item.personnelType || 'collaborator') === value))
          const active = personnelType === value
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-label={value === 'aide' ? personnelTypeLabel(value, fr) : undefined}
              aria-checked={active}
              className={`overview-type-card overview-type-${value} ${active ? 'overview-type-active' : ''}`}
              onClick={() => onPersonnelType(value)}
            >
              <span className="overview-type-icon"><Icon size={18} /></span>
              <strong>{personnelTypeLabel(value, fr)}</strong>
              <span className="overview-type-count" aria-label={fr ? `${cases} ${cases > 1 ? 'personnes irrégulières' : 'personne irrégulière'}` : `${cases} irregular ${cases === 1 ? 'person' : 'people'}`}>{cases}</span>
              <small>{fr ? `${cases > 1 ? 'personnes' : 'personne'} absente${cases > 1 ? 's' : ''} ou en retard` : `${cases === 1 ? 'person' : 'people'} absent or late`}</small>
            </button>
          )
        })}
      </div>
    </section>
  )
}

/* Etape 3 : import dans une fenetre modale ; la categorie vient de la tuile choisie. */
function ImportStep({ fr, school, fileSchool, onSwitchSchool, canImport, canReplace, replaceAll, onReplaceAll, fileName, rows, month, existing, busy, error, onFile, onMonth, onSubmit, onReset, personnelType, open, onOpen, onClose, confirmReimport, onAskReimport, onCancelReimport, onSync, syncing, syncError, syncMonth }) {
  const info = useMemo(() => sniffPunchRows(rows), [rows])
  const [dragging, setDragging] = useState(false)
  const disabled = !canImport || !school
  const typeLabel = personnelTypeLabel(personnelType, fr)
  return (
    <>
      <section className={`panel overview-panel ${school || canImport ? '' : 'overview-step-disabled'}`}>
        <div className="panel-heading">
          <div>
            <h2><span className="overview-step">3</span>{fr ? `Importer un fichier${school ? ` · ${school}` : ''}` : `Import a file${school ? ` · ${school}` : ''}`}</h2>
            <p>{!school
              ? (fr ? 'Choisissez d’abord une école.' : 'Choose a school first.')
              : canImport
              ? (fr ? 'La synchronisation NCSS met à jour les modules RH automatiquement. Un import manuel reste disponible en secours.' : 'NCSS sync updates the HR modules automatically. Manual file import remains available as a fallback.')
              : (fr ? 'Votre profil ne permet pas de lancer une synchronisation.' : 'Your profile cannot start a sync.')}</p>
          </div>
          <span className="metric-icon icon-green"><Upload size={17} /></span>
        </div>
        {!canImport && <p className="app-error" role="alert">{fr ? 'Votre profil ne permet pas d’importer (réservé au Fondateur et à la DRH).' : 'Your profile cannot import.'}</p>}
        {error && !open && <p className="app-error" role="alert">{error}</p>}
        {syncError && <p className="app-error" role="alert">{syncError}</p>}
        <div className="overview-sync" role="group" aria-label={fr ? 'Synchroniser la pointeuse NCSS' : 'Sync NCSS attendance'}>
          <p className="overview-sync-note">{fr ? `Pointeuse NCSS · mois ${syncMonth} (mois global choisi dans l’en-tête), tous les pointages du jour (arrivée et départ). La pointeuse fait foi : le mois est remplacé, les justifications sont conservées.` : `NCSS · month ${syncMonth}, every punch of the day. NCSS is the reference: the month is replaced, justifications are kept.`}</p>
          <button className="primary-button" type="button" disabled={!canImport || Boolean(syncing)} onClick={() => onSync({})}>
            <RefreshCw size={15} className={syncing === 'all' ? 'spin' : ''} />{syncing === 'all' ? (fr ? 'Synchronisation de toutes les écoles…' : 'Syncing all schools…') : (fr ? `Tout synchroniser · 4 écoles, catégories configurées · ${syncMonth}` : `Sync everything · 4 schools, configured categories · ${syncMonth}`)}
          </button>
          <button className="secondary-button" type="button" disabled={!canImport || !school || Boolean(syncing)} onClick={() => onSync({ ecole: school, personnelType })}>
            <RefreshCw size={15} className={syncing === 'school' ? 'spin' : ''} />{syncing === 'school' ? (fr ? 'Synchronisation…' : 'Syncing…') : (fr ? `Synchroniser ${school || '—'} · ${typeLabel} · ${syncMonth}` : `Sync ${school || '—'} · ${typeLabel} · ${syncMonth}`)}
          </button>
          {syncing && <LoadingProgress fr={fr} className="w-full" label={syncing === 'all' ? (fr ? 'Lecture de la pointeuse NCSS · 4 écoles, catégories configurées…' : 'Reading NCSS · 4 schools, configured categories…') : (fr ? `Lecture de la pointeuse NCSS · ${school} · ${typeLabel}…` : `Reading NCSS · ${school}…`)} estimatedSeconds={syncing === 'all' ? 35 : 12} />}
        </div>
        <button className="secondary-button" type="button" disabled={disabled} onClick={onOpen}>
          <Upload size={15} />{fr ? 'Importer un fichier' : 'Import a file'}
        </button>
      </section>
      {open && (
        <Modal onClose={onClose} closable={!busy} labelledBy="overview-import-title" className="dialog-panel overview-import-dialog">
          <div className="dialog-heading">
            <div>
              <span className="dialog-eyebrow">{school}</span>
              <h2 id="overview-import-title">{fr ? `Importer un relevé · ${typeLabel}` : `Import a report · ${typeLabel}`}</h2>
              <p>{fr ? 'Sélectionnez le fichier .xlsx, .xls, .csv ou .ods.' : 'Select an .xlsx, .xls, .csv or .ods file.'}</p>
            </div>
            <button type="button" className="icon-button" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}><X size={17} /></button>
          </div>
          <div className="overview-import-grid">
            <label
              className={`overview-drop ${dragging ? 'overview-drop-active' : ''}`}
              onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault()
                setDragging(false)
                const file = event.dataTransfer?.files?.[0]
                if (file) onFile(file)
              }}
            >
              <input type="file" accept={ACCEPTED_FILES} onChange={(event) => { const file = event.target.files?.[0]; if (file) onFile(file); event.target.value = '' }} hidden />
              <FileSpreadsheet size={22} />
              <strong>{fileName || (fr ? 'Glisser le fichier ici ou cliquer pour choisir…' : 'Drop the file here or click…')}</strong>
              {rows.length > 0 && <small>{info.staffCount} {fr ? 'lignes de personnel' : 'staff rows'} · {info.dayColumns.length} {fr ? 'jours' : 'days'}</small>}
            </label>
            <label className="filter-field">
              <span>{fr ? 'Mois du relevé' : 'Report month'}</span>
              <input type="month" value={month} onChange={(event) => onMonth(event.target.value)} />
            </label>
          </div>
          {existing && (
            <div className="timetable-hint overview-merge-hint" role="status">
              <p>{fr ? `Un relevé ${typeLabel} ${existing.department} · ${existing.month} (v${existing.version}) existe déjà. Vous pourrez choisir s’il s’agit d’une mise à jour ou d’un nouveau fichier.` : `A ${typeLabel} report for ${existing.department} · ${existing.month} (v${existing.version}) already exists. You will choose whether to update it or start a new file.`}</p>
              {canReplace && (
                <label className="timetable-check">
                  <input type="checkbox" checked={replaceAll} onChange={(event) => onReplaceAll(event.target.checked)} />
                  <span>{fr ? 'Même fichier : remplacer tout le mois (Fondateur, DRH)' : 'Same file: replace the whole month (Founder, HR)'}</span>
                </label>
              )}
            </div>
          )}
          {rows.length > 0 && !info.dayColumns.length && (
            <p className="app-error" role="alert">{fr ? 'En-tête inattendu : Code du personnel (ou Staff Code), Nom (ou Name), puis colonnes jour (ex : 10-01).' : 'Unexpected header: Staff Code, Name, then day columns (e.g. 10-01).'}</p>
          )}
          {fileSchool && fileSchool !== school && (
            <div className="timetable-hint overview-merge-hint" role="alert">
              <p>{fr ? `Ce fichier semble concerner l’école ${fileSchool} (nom du fichier), alors que l’école choisie est ${school}.` : `This file seems to belong to ${fileSchool}, but ${school} is selected.`}</p>
              {onSwitchSchool && <button className="secondary-button" type="button" onClick={() => onSwitchSchool(fileSchool)}>{fr ? `Importer dans ${fileSchool}` : `Import into ${fileSchool}`}</button>}
            </div>
          )}
          {error && <p className="app-error" role="alert">{error}</p>}
          <div className="overview-import-actions">
            {rows.length > 0 && <button className="secondary-button" type="button" onClick={onReset}>{fr ? 'Retirer le fichier' : 'Remove file'}</button>}
            <button className="primary-button" type="button" disabled={!rows.length || !info.dayColumns.length || !month || busy} onClick={existing ? onAskReimport : () => onSubmit('week')}>
              {busy ? (fr ? 'Analyse en cours…' : 'Analyzing…') : (existing ? (fr ? 'Continuer' : 'Continue') : (fr ? 'Analyser et importer' : 'Analyze and import'))}
            </button>
          </div>
        </Modal>
      )}
      {confirmReimport && (
        <Modal onClose={onCancelReimport} closable={!busy} labelledBy="overview-reimport-title" className="dialog-panel overview-reimport-dialog">
          <div className="dialog-heading">
            <div>
              <span className="dialog-eyebrow">{school} · {month} · {typeLabel}</span>
              <h2 id="overview-reimport-title">{fr ? 'Confirmer le réimport' : 'Confirm reimport'}</h2>
              <p>{fr ? `Un relevé existe déjà (${existing?.filename || ''}). Est-ce le même fichier ?` : `A report already exists (${existing?.filename || ''}). Is this the same file?`}</p>
            </div>
          </div>
          <div className="overview-reimport-actions">
            <button className="secondary-button" type="button" disabled={busy} onClick={() => onSubmit(replaceAll && canReplace ? 'replace' : 'week')}>
              {fr ? 'Oui, mettre à jour ce relevé' : 'Yes, update this report'}
            </button>
            <button className="primary-button" type="button" disabled={busy} onClick={() => onSubmit('new')}>
              {fr ? 'Non, nouveau fichier' : 'No, new file'}
            </button>
          </div>
          <button className="link-button" type="button" onClick={onCancelReimport}>{fr ? 'Retour au fichier' : 'Back to file'}</button>
        </Modal>
      )}
    </>
  )
}

/* Etape 3 : presents / absents / retards au regard de l'emploi du temps. */
function AnalysisResult({ fr, summary, onOpenIrregularities, onOpenArchive }) {
  const [filter, setFilter] = useState('ALL')
  const [query, setQuery] = useState('')
  const personnelLabel = personnelTypeLabel(summary.personnelType, fr)
  const list = summary.irregularities || []
  const visible = list.filter((item) => {
    if (filter !== 'ALL' && item.status !== filter) return false
    const needle = query.trim().toLowerCase()
    if (!needle) return true
    return `${item.staffName} ${item.staffCode}`.toLowerCase().includes(needle)
  })
  const pager = useShowMore(visible, 15, `${filter}|${query}`)
  const absents = list.filter((item) => item.status === 'ABSENT').length
  const lates = list.filter((item) => item.status === 'LATE').length
  return (
    <section className="panel overview-panel">
      <div className="panel-heading">
        <div>
          <h2><span className="overview-step">4</span>{fr ? `Résultat : ${summary.department} · ${summary.month} · ${personnelLabel}` : `Result: ${summary.department} · ${summary.month} · ${personnelLabel}`}{summary.version > 1 && <span className="sheet-tag overview-version">v{summary.version}</span>}</h2>
          <p>
            {summary.staffCount} {fr ? 'collaborateurs' : 'staff'}
            {' · '}
            {summary.evaluatedUntil
              ? (fr ? `évalué jusqu’au ${formatIsoDate(summary.evaluatedUntil)}` : `evaluated until ${formatIsoDate(summary.evaluatedUntil)}`)
              : (fr ? 'aucun pointage dans le fichier' : 'no punch in the file')}
            {summary.upcomingDays > 0 && (fr ? ` · ${summary.upcomingDays} jours à venir (non comptés)` : ` · ${summary.upcomingDays} upcoming days (not counted)`)}
            {summary.merge?.mode === 'week' && summary.merge.updatedFrom && (fr
              ? ` · mise à jour à partir du ${formatIsoDate(summary.merge.updatedFrom)}${summary.merge.keptUntil ? `, données conservées jusqu’au ${formatIsoDate(summary.merge.keptUntil)}` : ''}`
              : ` · updated from ${formatIsoDate(summary.merge.updatedFrom)}`)}
            {summary.merge?.mode === 'replace' && (fr ? ' · mois entièrement remplacé' : ' · whole month replaced')}
            {!summary.timetableMatched && (fr ? ' · emploi du temps indisponible' : ' · timetable unavailable')}
          </p>
        </div>
        <span className="metric-icon icon-orange"><ShieldCheck size={17} /></span>
      </div>
      <div className="metric-grid overview-metrics">
        <div className="metric-card"><span className="metric-top">{fr ? 'Présences (jours de cours)' : 'Attendances (course days)'}</span><span className="metric-value">{summary.present}</span></div>
        <div className="metric-card"><span className="metric-top">Absents</span><span className="metric-value">{absents}</span></div>
        <div className="metric-card"><span className="metric-top">{fr ? 'Retards' : 'Late'}</span><span className="metric-value">{lates}</span></div>
        <div className="metric-card"><span className="metric-top">{fr ? 'Taux de présence' : 'Attendance rate'}</span><span className="metric-value">{summary.rate} %</span></div>
        {summary.overtimeMinutes > 0 && <div className="metric-card"><span className="metric-top">{fr ? 'Heures supplémentaires' : 'Overtime'}</span><span className="metric-value">{overtimeLabel(summary.overtimeMinutes)}</span></div>}
      </div>
      {summary.timetableUnmatched?.length > 0 && (
        <details className="overview-unmatched">
          <summary>
            {fr
              ? `${summary.timetableUnmatched.length} collaborateur(s) introuvable(s) dans l’emploi du temps : jamais déclarés absents (personnel non enseignant ou nom à corriger dans l’EDT)`
              : `${summary.timetableUnmatched.length} staff not found in the timetable: never marked absent`}
          </summary>
          <p>{summary.timetableUnmatched.join(' · ')}</p>
        </details>
      )}
      <div className="overview-filters">
        <div className="overview-chips">
          {[['ALL', fr ? 'Tous' : 'All'], ['ABSENT', fr ? 'Absents' : 'Absent'], ['MISSED_LESSON', fr ? 'Cours manqués' : 'Missed lessons'], ['LATE', fr ? 'Retards' : 'Late']].map(([value, label]) => (
            <button key={value} type="button" className={`overview-chip ${filter === value ? 'overview-chip-active' : ''}`} onClick={() => setFilter(value)}>{label}</button>
          ))}
        </div>
        <label className="search-box"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Rechercher un collaborateur…' : 'Search staff…'} /></label>
      </div>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Tableau défilant"><table>
        <thead><tr><th>{fr ? 'Collaborateur' : 'Staff'}</th><th>{fr ? 'Jour' : 'Date'}</th><th>{fr ? 'Statut' : 'Status'}</th><th>{fr ? 'Motif (emploi du temps)' : 'Reason (timetable)'}</th><th>{fr ? 'Pointage' : 'Scan'}</th></tr></thead>
        <tbody>
          {pager.visible.map((item, index) => (
            <tr key={`${item.staffCode}-${item.date}-${index}`}>
              <td><strong>{item.staffName}</strong> <span className="muted-inline">{item.staffCode}</span></td>
              <td>{formatIsoDate(item.date)}</td>
              <td><span className={`weekly-pill weekly-pill-${item.status === 'ABSENT' || item.status === 'MISSED_LESSON' ? 'absent' : 'late'}`}>{statusText(item.status, fr)}</span></td>
              <td className="overview-reason">{item.reason}</td>
              <td>{item.firstScan || '—'}</td>
            </tr>
          ))}
          {visible.length === 0 && <tr><td colSpan={5} className="accounts-empty">{fr ? 'Aucun irrégulier : tout le personnel attendu a pointé à l’heure.' : 'No irregulars.'}</td></tr>}
        </tbody>
      </table></div>
      <ShowMore pager={pager} fr={fr} />
      <div className="overview-import-actions">
        {list.length > 0 && <p className="import-success"><Check size={15} /><span>{fr ? `${list.length} cas transmis au module Irrégularités.` : `${list.length} cases sent to Irregularities.`}</span></p>}
        {onOpenArchive && <button className="secondary-button" type="button" onClick={onOpenArchive}>{fr ? 'Détail journalier' : 'Daily detail'}</button>}
        {onOpenIrregularities && <button className="primary-button" type="button" onClick={onOpenIrregularities}>{fr ? 'Traiter dans Irrégularités' : 'Review in Irregularities'} <ArrowUpRight size={15} /></button>}
      </div>
    </section>
  )
}

/* Detail journalier issu du rapport fige. */
export function ReportDetail({ fr, report, onBack }) {
  const summary = report?.summary || {}
  const days = summary.dailySummary || []
  const list = summary.irregularities || []
  const dayPager = useShowMore(days, 10, report?.import?.id)
  const listPager = useShowMore(list, 15, report?.import?.id)
  return (
    <section className="panel overview-panel">
      <div className="panel-heading">
        <div>
          <h2>{fr ? 'Archive' : 'Archive'} · {report.import.department} · {report.import.month} · {personnelTypeLabel(report.import.personnelType, fr)}{report.import.version > 1 ? ` · v${report.import.version}` : ''}</h2>
          <p>{report.import.filename} · {fr ? 'importé' : 'imported'} {report.import.importedAt?.slice(0, 16).replace('T', ' ')} {fr ? 'par' : 'by'} {report.import.importedBy}{summary.evaluatedUntil ? ` · ${fr ? 'évalué jusqu’au' : 'evaluated until'} ${formatIsoDate(summary.evaluatedUntil)}` : ''}</p>
        </div>
        <button className="secondary-button" type="button" onClick={onBack}><X size={15} />{fr ? 'Fermer' : 'Close'}</button>
      </div>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Tableau défilant"><table>
        <thead><tr><th>{fr ? 'Jour' : 'Day'}</th><th>{fr ? 'Attendus' : 'Expected'}</th><th>{fr ? 'Présents' : 'Present'}</th><th>{fr ? 'Absents' : 'Absent'}</th><th>{fr ? 'Retards' : 'Late'}</th><th>{fr ? 'Taux' : 'Rate'}</th></tr></thead>
        <tbody>
          {dayPager.visible.map((day) => (
            <tr key={day.date}>
              <td><strong>{formatIsoDate(day.date)}</strong></td>
              <td>{day.expected}</td>
              <td>{day.present}</td>
              <td>{day.absent}</td>
              <td>{day.late}</td>
              <td>{day.rate} %</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <ShowMore pager={dayPager} fr={fr} step={10} />
      <h3 className="overview-sub">{fr ? `Irréguliers (${list.length})` : `Irregulars (${list.length})`}</h3>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Tableau défilant"><table>
        <thead><tr><th>{fr ? 'Collaborateur' : 'Staff'}</th><th>{fr ? 'Jour' : 'Date'}</th><th>{fr ? 'Statut' : 'Status'}</th><th>{fr ? 'Motif' : 'Reason'}</th></tr></thead>
        <tbody>
          {listPager.visible.map((item, index) => (
            <tr key={`${item.staffCode}-${item.date}-${index}`}>
              <td><strong>{item.staffName}</strong></td>
              <td>{formatIsoDate(item.date)}</td>
              <td>{statusText(item.status, fr)}</td>
              <td className="overview-reason">{item.reason}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <ShowMore pager={listPager} fr={fr} />
    </section>
  )
}

/* Vue d'ensemble : ecole -> categorie -> fichier de pointeuse -> analyse EDT. */
export function OverviewPipeline({ language, canImport, canReplace = false, schools, school: appSchool, onSchool, imports, onImported, onRolledBack = () => {}, onOpenIrregularities, personnelType: appPersonnelType, onPersonnelTypeChange, currentMonth: thisMonth = currentMonth(), analysisMonth: appAnalysisMonth, onAnalysisMonthChange }) {
  const fr = language !== 'en'
  const schoolList = schools?.length ? schools : OFFICIAL_DEPARTMENTS
  // Ecole pilotee par l'application (partagee par tous les modules) ;
  // sans onSchool, le composant gere seul son choix (memorise).
  const [localSchool, setLocalSchool] = useState(() => {
    const stored = readStoredSchool()
    return schoolList.some((item) => item.code === stored) ? stored : ''
  })
  const school = onSchool ? (appSchool || '') : localSchool
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState([])
  const [month, setMonth] = useState('')
  // Mois global : piloté par l'application (il s'applique à tous les modules) ;
  // repli local quand la Vue d'ensemble est utilisée seule.
  const [ownAnalysisMonth, setOwnAnalysisMonth] = useState('')
  const analysisMonth = onAnalysisMonthChange ? appAnalysisMonth : ownAnalysisMonth
  const setAnalysisMonth = onAnalysisMonthChange || setOwnAnalysisMonth
  const [localPersonnelType, setLocalPersonnelType] = useState(readStoredPersonnelType)
  const personnelType = appPersonnelType || localPersonnelType
  const [busy, setBusy] = useState(false)
  // '' | 'all' | 'school' : quelle synchronisation est en cours.
  const [syncing, setSyncing] = useState('')
  const [replaceAll, setReplaceAll] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [confirmReimport, setConfirmReimport] = useState(false)
  const [rollbackTarget, setRollbackTarget] = useState(null)
  const [error, setError] = useState('')
  const [syncError, setSyncError] = useState('')
  const [summary, setSummary] = useState(null)
  const [report, setReport] = useState(null)

  const schoolImports = useMemo(() => imports.filter((item) => item.department === school), [imports, school])
  const categoryImports = useMemo(
    () => schoolImports.filter((item) => (item.personnelType || 'collaborator') === personnelType),
    [schoolImports, personnelType],
  )
  // Mois analysables : le mois en cours (toujours, même vide) et chaque mois
  // ayant un relevé. Par défaut le mois en cours : chaque début de mois, les
  // compteurs repartent de zéro au lieu de montrer le mois précédent.
  const availableAnalysisMonths = useMemo(
    () => [...new Set([thisMonth, ...imports.map((item) => item.month || item.weekStart?.slice(0, 7)).filter(Boolean)])].sort().reverse(),
    [imports, thisMonth],
  )
  const selectedAnalysisMonth = availableAnalysisMonths.includes(analysisMonth) ? analysisMonth : thisMonth
  // Mois changé depuis l'en-tête : le résultat du dernier import / de la
  // dernière synchronisation portait sur l'ancien mois.
  const [shownMonth, setShownMonth] = useState(selectedAnalysisMonth)
  if (shownMonth !== selectedAnalysisMonth) {
    setShownMonth(selectedAnalysisMonth)
    setSummary(null)
    setReport(null)
  }
  const monthImports = useMemo(
    () => schoolImports.filter((item) => (item.month || item.weekStart?.slice(0, 7)) === selectedAnalysisMonth),
    [schoolImports, selectedAnalysisMonth],
  )
  const analysisCategoryImports = useMemo(
    () => categoryImports.filter((item) => (item.month || item.weekStart?.slice(0, 7)) === selectedAnalysisMonth),
    [categoryImports, selectedAnalysisMonth],
  )
  const existing = school && month ? categoryImports.find((item) => item.month === month) : null
  const historyPager = useShowMore(categoryImports, 6, `${school}|${personnelType}`)

  function chooseSchool(code) {
    if (onSchool) onSchool(code)
    else {
      setLocalSchool(code)
      storeSchool(code)
      if (!personnelTypesForSchool(code).some((item) => item.value === personnelType)) {
        setLocalPersonnelType('collaborator')
        storePersonnelType('collaborator')
      }
    }
    setSummary(null)
    setReport(null)
    setError('')
  }

  async function openReport(importId) {
    setError('')
    try {
      setReport(await apiGet(`/api/rh/weekly-imports/${importId}/report/`, { fr, fallback: 'Erreur' }))
    } catch (err) {
      setError(err.message)
    }
  }

  async function analyzeReport(item) {
    setError('')
    setAnalysisMonth(item.month || item.weekStart?.slice(0, 7) || '')
    try {
      const data = await apiGet(`/api/rh/weekly-imports/${item.id}/report/`, { fr, fallback: 'Erreur' })
      setSummary(data.summary)
      setReport(null)
    } catch (err) {
      setError(err.message)
    }
  }

  async function handleFile(file) {
    setError('')
    setSummary(null)
    setReport(null)
    try {
      const parsed = await readPunchFile(file)
      if (!parsed.length) throw new Error(fr ? 'Fichier vide.' : 'Empty file.')
      setRows(parsed)
      setFileName(file.name)
      const guessed = monthOfRows(parsed)
      if (guessed) setMonth(guessed)
    } catch (err) {
      setError(err.message || (fr ? 'Fichier illisible.' : 'Unreadable file.'))
      setRows([])
      setFileName('')
    }
  }

  // Retour en arriere : la version precedente du mois redevient active.
  async function rollback(item) {
    const data = await apiSend(`/api/rh/weekly-imports/${item.id}/rollback/`, { fr, fallback: 'Erreur' })
    setSummary((current) => (current && current.month === item.month && current.department === item.department ? null : current))
    onRolledBack(data.cancelled, data.import)
    return data
  }

  function rollbackText(item, data) {
    return data.import
      ? (fr ? `Import annulé : ${item.department} ${item.month} revient à la version v${data.import.version}.` : `Import undone: back to v${data.import.version}.`)
      : (fr ? `Import annulé : plus aucun relevé actif pour ${item.department} ${item.month}.` : 'Import undone.')
  }

  function askRollback(item) {
    setRollbackTarget(item)
  }

  async function confirmRollback() {
    if (!rollbackTarget) return
    try {
      const data = await rollback(rollbackTarget)
      notifyInfo(rollbackText(rollbackTarget, data))
      setRollbackTarget(null)
    } catch (err) {
      notifyError(err.message)
    }
  }

  async function handleSubmit(mode = 'week') {
    if (!school || !rows.length || !month) return
    setBusy(true)
    setError('')
    try {
      const data = await apiSend('/api/rh/weekly-imports/', {
        json: { department: school, filename: fileName || 'releve.xlsx', weekStart: `${month}-01`, rows, personnelType, mode },
        fr,
        fallback: 'Erreur',
      })
      setSummary(data.summary)
      const merge = data.summary?.merge
      const imported = data.import
      const personnelLabel = personnelType === 'administration'
        ? (fr ? 'Administration' : 'Administration')
        : (fr ? 'Collaborateur' : 'Staff')
      notifySuccess(fr
        ? `Relevé ${personnelLabel} ${school} ${month} importé (v${imported.version}) : ${data.rowsImported} personnes${merge?.updatedFrom ? `, semaine du ${formatIsoDate(merge.updatedFrom)} mise à jour` : ''}.`
        : `${personnelLabel} ${school} ${month} imported (v${imported.version}).`, {
        undoLabel: fr ? 'Annuler l’import' : 'Undo import',
        undo: () => rollback(imported).then((result) => notifyInfo(rollbackText(imported, result)), (err) => notifyError(err.message)),
      })
      setReplaceAll(false)
      setRows([])
      setFileName('')
      setImportOpen(false)
      setConfirmReimport(false)
      onImported(data.import)
      // L'analyse suit le mois qui vient d'être importé.
      if (imported?.month) setAnalysisMonth(imported.month)
    } catch (err) {
      setError(err.message)
      notifyError(err.message)
    } finally {
      setBusy(false)
    }
  }

  /* scope : {} = toutes les écoles et catégories ; { ecole, personnelType } =
     la catégorie choisie d'une école. Mois = le mois global de l'en-tête
     (le mois en cours par défaut), jamais celui d'un fichier choisi. */
  async function handleSync(scope = {}) {
    setSyncing(scope.ecole ? 'school' : 'all')
    setSyncError('')
    try {
      const data = await apiSend('/api/rh/pointages/synchroniser/', { json: { ...scope, mois: selectedAnalysisMonth }, fr, fallback: 'Erreur' })
      data.imports.forEach((item) => onImported(item.import))
      const updated = data.imports.filter((item) => !item.unchanged).length
      const unchanged = data.imports.length - updated
      const where = scope.ecole ? `${scope.ecole} · ${personnelTypeLabel(scope.personnelType, fr)}`
        : (fr ? 'toutes les écoles et catégories' : 'all schools and categories')
      notifySuccess(fr
        ? `Synchronisation NCSS (${where}) terminée pour ${data.month} : ${data.rowsImported} personnes, ${updated} relevé(s) actualisé(s), ${unchanged} inchangé(s).`
        : `NCSS sync (${where}) finished for ${data.month}: ${data.rowsImported} staff, ${updated} report(s) updated and ${unchanged} unchanged.`)
    } catch (err) {
      setSyncError(err.message)
      notifyError(err.message)
    } finally {
      setSyncing('')
    }
  }

  const totals = useMemo(() => ({
    imports: analysisCategoryImports.length,
    irregular: countIrregularPeople(analysisCategoryImports),
    rate: analysisCategoryImports.length ? Math.round(analysisCategoryImports.reduce((acc, item) => acc + (item.rate || 0), 0) / analysisCategoryImports.length * 10) / 10 : 0,
  }), [analysisCategoryImports])

  return (
    <div className="view-stack">
      <SchoolStep fr={fr} schools={schoolList} imports={imports} school={school} personnelType={personnelType} month={selectedAnalysisMonth} onSchool={chooseSchool} />
      {school && <PersonnelTypeStep
        fr={fr}
        school={school}
        imports={monthImports}
        personnelType={personnelType}
        onPersonnelType={(value) => {
          setLocalPersonnelType(value)
          onPersonnelTypeChange?.(value)
          storePersonnelType(value)
          setReplaceAll(false)
          setSummary(null)
          setReport(null)
          setError('')
          setConfirmReimport(false)
          setRows([])
          setFileName('')
          setMonth('')
          setImportOpen(false)
        }}
      />}
      <ImportStep
        fr={fr} school={school} fileSchool={schoolFromFileName(fileName, schoolList)} onSwitchSchool={chooseSchool} canImport={canImport} canReplace={canReplace} replaceAll={replaceAll} onReplaceAll={setReplaceAll} fileName={fileName} rows={rows}
        month={month} existing={existing} busy={busy} error={error} personnelType={personnelType}
        onSync={handleSync} syncing={syncing} syncError={syncError} syncMonth={selectedAnalysisMonth}
        open={importOpen} onOpen={() => { setError(''); setImportOpen(true) }} onClose={() => { setImportOpen(false); setConfirmReimport(false) }}
        confirmReimport={confirmReimport} onAskReimport={() => setConfirmReimport(true)} onCancelReimport={() => setConfirmReimport(false)}
        onFile={handleFile} onMonth={setMonth} onSubmit={handleSubmit}
        onReset={() => { setRows([]); setFileName('') }}
      />
      {summary && !report && (
        <AnalysisResult
          fr={fr}
          summary={summary}
          onOpenIrregularities={onOpenIrregularities ? () => onOpenIrregularities(summary.month, summary.personnelType) : null}
          onOpenArchive={() => { const current = categoryImports.find((item) => item.month === summary.month); if (current) openReport(current.id) }}
        />
      )}
      {report && <ReportDetail fr={fr} report={report} onBack={() => setReport(null)} />}
      {school && (
        <>
          <div className="metric-grid overview-metrics">
            <div className="metric-card"><span className="metric-top">{fr ? `Relevés · ${personnelTypeLabel(personnelType, fr)} · ${selectedAnalysisMonth || '—'}` : `${personnelTypeLabel(personnelType, fr)} reports · ${selectedAnalysisMonth || '—'}`}</span><span className="metric-value">{totals.imports}</span></div>
            {onOpenIrregularities
              ? <button className="metric-card metric-card-button" type="button" onClick={() => onOpenIrregularities(selectedAnalysisMonth, personnelType, 'all')}>
                <span className="metric-top">{fr ? `Personnes irrégulières · ${selectedAnalysisMonth || '—'}` : `Irregular people · ${selectedAnalysisMonth || '—'}`}</span>
                <span className="metric-value">{totals.irregular}</span>
              </button>
              : <div className="metric-card"><span className="metric-top">{fr ? `Personnes irrégulières · ${selectedAnalysisMonth || '—'}` : `Irregular people · ${selectedAnalysisMonth || '—'}`}</span><span className="metric-value">{totals.irregular}</span></div>}
            <div className="metric-card"><span className="metric-top">{fr ? `Présence moyenne · ${selectedAnalysisMonth || '—'}` : `Average attendance · ${selectedAnalysisMonth || '—'}`}</span><span className="metric-value">{totals.imports ? `${totals.rate} %` : '—'}</span></div>
          </div>
          {!totals.imports && (
            <p className="timetable-hint">{fr
              ? `Aucun relevé ${personnelTypeLabel(personnelType, fr)} pour ${school} en ${selectedAnalysisMonth} : les compteurs sont à zéro. ${selectedAnalysisMonth === thisMonth ? 'Synchronisez la pointeuse NCSS (étape 3) pour charger le mois en cours.' : ''}`
              : `No ${personnelTypeLabel(personnelType, fr)} report for ${school} in ${selectedAnalysisMonth}.`}</p>
          )}
          <section className="panel overview-panel">
            <div className="panel-heading">
              <div><h2>{fr ? `Historique des relevés · ${school} · ${personnelTypeLabel(personnelType, fr)}` : `Report history · ${school} · ${personnelTypeLabel(personnelType, fr)}`}</h2><p>{fr ? 'Cet historique, ses indicateurs et ses imports sont isolés pour la catégorie sélectionnée.' : 'This history, its indicators, and imports are isolated to the selected category.'}</p></div>
              <span className="metric-icon icon-green"><History size={17} /></span>
            </div>
            <div className="table-scroll" tabIndex={0} role="region" aria-label="Tableau défilant"><table>
              <thead><tr><th>{fr ? 'Mois' : 'Month'}</th><th>{fr ? 'Catégorie' : 'Category'}</th><th>{fr ? 'Version' : 'Version'}</th><th>{fr ? 'Évalué jusqu’au' : 'Evaluated until'}</th><th>{fr ? 'Fichier' : 'File'}</th><th>Abs.</th><th>{fr ? 'Ret.' : 'Late'}</th><th>{fr ? 'Taux' : 'Rate'}</th><th /></tr></thead>
              <tbody>
                {historyPager.visible.map((item) => (
                  <tr key={item.id}>
                    <td><strong>{item.month || item.weekStart?.slice(0, 7)}</strong></td>
                    <td><span className={`overview-category-pill overview-type-${item.personnelType || 'collaborator'}`}>{personnelTypeLabel(item.personnelType, fr)}</span></td>
                    <td>v{item.version ?? 1}</td>
                    <td>{formatIsoDate(item.evaluatedUntil) || '—'}</td>
                    <td className="overview-reason">{item.filename}</td>
                    <td>{item.pendingIrregularCounts?.absent ?? item.absent ?? '—'}</td>
                    <td>{item.pendingIrregularCounts?.late ?? item.late ?? '—'}</td>
                    <td>{item.rate ?? '—'} %</td>
                    <td className="overview-row-actions">
                      <button className="link-button" type="button" onClick={() => openReport(item.id)}><CalendarDays size={14} />{fr ? 'Ouvrir' : 'Open'}</button>
                      <button className="link-button" type="button" onClick={() => analyzeReport(item)}><ShieldCheck size={14} />{fr ? 'Analyser' : 'Analyze'}</button>
                      {canImport && <button className="link-button overview-undo" type="button" onClick={() => askRollback(item)} title={item.version > 1 ? (fr ? `Revenir à la version v${item.version - 1}` : 'Back to previous version') : (fr ? 'Annuler cet import' : 'Undo this import')}><Undo2 size={14} />{fr ? 'Annuler' : 'Undo'}</button>}
                    </td>
                  </tr>
                ))}
                {categoryImports.length === 0 && <tr><td colSpan={9} className="accounts-empty">{fr ? `Aucun relevé importé pour ${school} · ${personnelTypeLabel(personnelType, fr)}.` : `No report imported for ${school} · ${personnelTypeLabel(personnelType, fr)}.`}</td></tr>}
              </tbody>
            </table></div>
            <ShowMore pager={historyPager} fr={fr} step={6} />
          </section>
        </>
      )}
      {rollbackTarget && (
        <Modal onClose={() => setRollbackTarget(null)} labelledBy="overview-rollback-title" className="dialog-panel overview-reimport-dialog">
          <div className="dialog-heading">
            <div>
              <h2 id="overview-rollback-title">{fr ? 'Annuler cet import ?' : 'Undo this import?'}</h2>
              <p>{rollbackTarget.version > 1
                ? (fr ? `Annuler la version v${rollbackTarget.version} du relevé ${rollbackTarget.department} ${rollbackTarget.month} ? La version précédente redeviendra active, avec ses justifications.` : `Undo v${rollbackTarget.version}? The previous version becomes active again.`)
                : (fr ? `Annuler le relevé ${rollbackTarget.department} ${rollbackTarget.month} ? Il n’y aura plus de relevé actif pour cette catégorie.` : `Undo this report? There will be no active report for this category.`)}</p>
            </div>
          </div>
          <div className="overview-reimport-actions">
            <button className="secondary-button" type="button" onClick={() => setRollbackTarget(null)}>{fr ? 'Garder le relevé' : 'Keep report'}</button>
            <button className="primary-button" type="button" onClick={confirmRollback}>{fr ? 'Confirmer l’annulation' : 'Confirm undo'}</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
