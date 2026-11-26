import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, BadgeCheck, Calculator, Check, CheckSquare, ChevronDown, ChevronRight, Coins, Gift, History, LayoutList, Printer, Rows3, Search, Sparkles, Square, Trash2, Undo2, Users, X } from 'lucide-react'
import { EmploymentFilter } from './components/EmploymentFilter'
import { matchesEmployment } from './utils/employment'
import { ShowMore } from './components/ShowMore'
import { useShowMore } from './hooks/useShowMore'
import { formatIsoDate } from './utils/punchFile'
import { BONUS_TYPES, DEFAULT_RULES, amountOf, buildCandidates, eligibilityText, groupBonuses, isChecked, lastDayOfMonth, punctualityRateFor, selectionSummary } from './utils/bonuses'
import { apiGet, apiSend } from './api/client'
import { dismissNotification, notifyError, notifySuccess, runUndo } from './utils/notify'
import { printHtml } from './utils/timetablePrint'
import { buildBonusReportHtml } from './utils/bonusReport'
import { PERSONNEL_TYPES, personnelTypeLabel, readStoredPersonnelType, storePersonnelType } from './utils/personnelTypes'

const send = (url, method, json) => apiSend(url, { method, json })

const removeBonuses = (ids) => send(`/api/rh/bonuses/?ids=${ids.join(',')}`, 'DELETE')

function money(value, fr) {
  return `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 0 }).format(Number(value) || 0)} FCFA`
}

function monthLabel(month, fr) {
  if (!month) return '—'
  const [year, number] = month.split('-').map(Number)
  return new Intl.DateTimeFormat(fr ? 'fr-FR' : 'en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, number - 1, 15)))
}

const typeName = (type, fr) => BONUS_TYPES[type]?.[fr ? 'fr' : 'en'] || type
const thisMonth = () => new Date().toISOString().slice(0, 7)

/* Module Primes : attribuer (assistant en 3 etapes) et retrouver une prime (historique et recherche). */
export function BonusesView({ language, school, canManage, initialMonth = '', initialPersonnelType = 'collaborator', onPersonnelTypeChange }) {
  const fr = language !== 'en'
  const [tab, setTab] = useState(canManage ? 'award' : 'history')
  // Mois global (Vue d'ensemble) au départ ; un changement ici reste local au module.
  const [month, setMonth] = useState(initialMonth)
  const [personnelType, setPersonnelType] = useState(initialPersonnelType || readStoredPersonnelType())
  const [reloadKey, setReloadKey] = useState(0)
  const [base, setBase] = useState({ key: '', current: '', ranking: [], months: [], staff: [], monthBonuses: [], titles: [], bonusMonths: [], error: '' })
  const [preset, setPreset] = useState(null)
  const requestKey = `${school}|${personnelType}|${month}|${reloadKey}`

  useEffect(() => {
    setPersonnelType(initialPersonnelType || readStoredPersonnelType())
  }, [initialPersonnelType])

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams({ department: school, limit: '500' })
    params.set('personnelType', personnelType)
    if (month) params.set('month', month)
    apiGet(`/api/rh/punctuality/?${params}`)
      .catch(() => ({ ranking: [], months: [] }))
      .then(async (punctuality) => {
        const current = month || punctuality.months?.[0] || thisMonth()
        const bonusParams = new URLSearchParams({ department: school, month: current, limit: '2000' })
        bonusParams.set('category', personnelType)
        const [bonuses, staff] = await Promise.all([
          apiGet(`/api/rh/bonuses/?${bonusParams}`),
          apiGet(`/api/rh/staff/?department=${encodeURIComponent(school)}&personnelType=${encodeURIComponent(personnelType)}&limit=500`).catch(() => ({ staff: [] })),
        ])
        if (!cancelled) {
          setBase({
            key: requestKey, current, ranking: punctuality.ranking || [], months: punctuality.months || [], staff: staff.staff || [],
            monthBonuses: bonuses.bonuses || [], titles: bonuses.titles || [], bonusMonths: bonuses.months || [], error: '',
          })
        }
      })
      .catch((err) => { if (!cancelled) setBase((previous) => ({ ...previous, key: requestKey, error: err.message })) })
    return () => { cancelled = true }
  }, [school, personnelType, month, requestKey])

  const loading = base.key !== requestKey
  const current = month || base.current
  const monthOptions = useMemo(() => [...new Set([current, thisMonth(), ...base.months, ...base.bonusMonths].filter(Boolean))].sort().reverse(), [current, base.months, base.bonusMonths])
  const monthTotal = base.monthBonuses.reduce((sum, bonus) => sum + Number(bonus.amount), 0)
  const beneficiaries = new Set(base.monthBonuses.map((bonus) => bonus.staffCode)).size

  function refresh() {
    setReloadKey((key) => key + 1)
  }

  function showInHistory(filter) {
    setPreset({ ...filter, token: Date.now() })
    setTab('history')
  }

  return (
    <div className={`view-stack bq-module ${loading && base.key ? 'tc-refreshing' : ''}`}>
      <section className="panel tc-header">
        <div className="tc-report"><span>{school} · {fr ? 'primes de' : 'bonuses for'} <b>{monthLabel(current, fr)}</b></span></div>
        <label className="tc-month"><span>{fr ? 'Mois' : 'Month'}</span>
          <select value={current} onChange={(event) => { setMonth(event.target.value); setPreset(null) }}>
            {monthOptions.map((item) => <option key={item} value={item}>{monthLabel(item, fr)}</option>)}
          </select>
        </label>
      </section>

      {base.error && <p className="app-error" role="alert">{base.error}</p>}

      <div className="aw-kpis bq-kpis">
        <div className="tc-kpi"><span><Coins size={13} /> {fr ? 'Total du mois' : 'Month total'}</span><strong>{money(monthTotal, fr)}</strong><small>{base.monthBonuses.length} {fr ? 'prime(s)' : 'bonus(es)'}</small></div>
        <div className="tc-kpi"><span><Users size={13} /> {fr ? 'Bénéficiaires' : 'Beneficiaries'}</span><strong>{beneficiaries}</strong><small>{fr ? 'enseignants primés ce mois' : 'rewarded this month'}</small></div>
        <div className="tc-kpi"><span><BadgeCheck size={13} /> {fr ? 'Ponctualité' : 'Punctuality'}</span><strong>{base.monthBonuses.filter((bonus) => bonus.bonusType === 'PUNCTUALITY').length}</strong><small>{fr ? 'primes de ponctualité' : 'punctuality bonuses'}</small></div>
      </div>

      <div className="bq-tabs" role="tablist" aria-label={fr ? 'Primes' : 'Bonuses'}>
        {canManage && <button type="button" role="tab" aria-selected={tab === 'award'} className={tab === 'award' ? 'bq-tab-active' : ''} onClick={() => setTab('award')}><Gift size={15} />{fr ? 'Attribuer des primes' : 'Award bonuses'}</button>}
        <button type="button" role="tab" aria-selected={tab === 'history'} className={tab === 'history' ? 'bq-tab-active' : ''} onClick={() => setTab('history')}><History size={15} />{fr ? 'Historique et recherche' : 'History & search'}</button>
      </div>

      {tab === 'award' && canManage && !base.key && <section className="panel tt-loading" aria-busy="true"><span className="tt-skeleton" /><span className="tt-skeleton" /></section>}
      {tab === 'award' && canManage && base.key && (
        <AwardWizard
          key={`${school}|${current}`}
          fr={fr}
          school={school}
          month={current}
          base={base}
          loading={loading}
          onChanged={refresh}
          onShowHistory={showInHistory}
        />
      )}
      {tab === 'history' && (
        <BonusHistory
          key={`${school}|${current}`}
          fr={fr}
          school={school}
          canManage={canManage}
          month={current}
          months={monthOptions}
          titles={base.titles}
          preset={preset}
          reloadKey={reloadKey}
          onChanged={refresh}
        />
      )}
    </div>
  )
}

/* ---------- Attribuer : type -> enseignants -> verification ---------- */

const STEPS = [['Type de prime', 'Bonus type'], ['Enseignants à primer', 'Who gets it'], ['Vérifier et valider', 'Review']]

function AwardWizard({ fr, school, month, base, loading, onChanged, onShowHistory }) {
  const [step, setStep] = useState(1)
  const [type, setType] = useState('PUNCTUALITY')
  const [rules, setRules] = useState(DEFAULT_RULES)
  const [title, setTitle] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [checked, setChecked] = useState({})
  const [amounts, setAmounts] = useState({})
  const [query, setQuery] = useState('')
  const [show, setShow] = useState('all')
  const [population, setPopulation] = useState('teachers')
  const [status, setStatus] = useState('ALL')
  const [category, setCategory] = useState('ALL')
  const [employment, setEmployment] = useState('ALL')
  const [presence, setPresence] = useState('ALL')
  const [absence, setAbsence] = useState('ALL')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null)

  const effectiveTitle = type === 'PUNCTUALITY' ? (title.trim() || (fr ? `Prime de ponctualité ${month}` : `Punctuality bonus ${month}`)) : title.trim()
  const candidates = useMemo(
    () => buildCandidates({ staff: base.staff, ranking: base.ranking, type, rules, amount, monthBonuses: base.monthBonuses, title: effectiveTitle }),
    [base.staff, base.ranking, base.monthBonuses, type, rules, amount, effectiveTitle],
  )
  const summary = useMemo(() => selectionSummary(candidates, checked, amounts), [candidates, checked, amounts])
  const hasTeachers = candidates.some((candidate) => candidate.isTeacher)
  const scoped = population === 'teachers' && hasTeachers ? candidates.filter((candidate) => candidate.isTeacher) : candidates
  const needle = query.trim().toLowerCase()
  const visible = scoped
    .filter((candidate) => !needle || `${candidate.name} ${candidate.code} ${candidate.detail}`.toLowerCase().includes(needle))
    .filter((candidate) => matchesEmployment(candidate, status))
    .filter((candidate) => category === 'ALL' || candidate.personnelType === category)
    .filter((candidate) => employment === 'ALL' || candidate.employment === employment)
    .filter((candidate) => {
      if (presence === 'ALL') return true
      const rate = candidate.stats ? punctualityRateFor(candidate.stats, rules) : null
      if (rate == null) return presence === 'NODATA'
      if (presence === 'PERFECT') return rate === 100
      if (presence === 'HIGH') return rate >= 95
      if (presence === 'MEDIUM') return rate >= 90
      if (presence === 'LOW') return rate < 90
      return true
    })
    .filter((candidate) => {
      if (absence === 'ALL') return true
      const absent = candidate.stats?.absentDays || 0
      if (absence === 'NONE') return absent === 0
      if (absence === 'ONE') return absent === 1
      if (absence === 'MULTIPLE') return absent >= 2
      return true
    })
    .filter((candidate) => show === 'all' || (show === 'checked' ? isChecked(candidate, checked) : candidate.eligibility?.eligible))
  const pager = useShowMore(visible, 25, `${type}|${show}|${population}|${status}|${category}|${employment}|${presence}|${absence}|${query}`)
  const step1Valid = type === 'PUNCTUALITY'
    ? [rules.fullAmount, rules.partialAmount, rules.partialThreshold, rules.minDays].every((value) => Number.isFinite(value) && value >= 0)
    : Boolean(title.trim()) && Number(amount) > 0
  const knownTitles = base.titles.filter((item) => item.bonusType === type)

  function chooseType(next) {
    setType(next)
    setChecked({})
    setAmounts({})
    setShow('all')
    setCategory('ALL')
    setEmployment('ALL')
    setPresence('ALL')
    setAbsence('ALL')
    if (next !== 'PUNCTUALITY' && title.startsWith('Prime de ponctualité')) setTitle('')
  }

  function setRule(key, value) {
    setRules((currentRules) => ({ ...currentRules, [key]: value }))
  }

  function toggle(candidate) {
    if (candidate.locked) return
    setChecked((currentChecked) => ({ ...currentChecked, [candidate.code]: !isChecked(candidate, currentChecked) }))
  }

  function setVisible(value) {
    setChecked((currentChecked) => ({ ...currentChecked, ...Object.fromEntries(visible.filter((candidate) => !candidate.locked).map((candidate) => [candidate.code, value])) }))
  }

  async function validate() {
    setSaving(true)
    setError('')
    try {
      const result = await send('/api/rh/bonuses/', 'POST', {
        items: summary.items.map((item) => ({
          staffCode: item.code,
          department: school,
          bonusType: type,
          title: effectiveTitle,
          amount: String(item.amount),
          awardedOn: lastDayOfMonth(month),
          note: type === 'PUNCTUALITY' && item.stats
            ? `${item.stats.punctualityRate} % (${item.stats.punctualDays}/${item.stats.eligibleDays} j) · ${item.stats.sessionPunctualityRate ?? '—'} % (${item.stats.onTimeSessions || 0}/${(item.stats.onTimeSessions || 0) + (item.stats.lateSessions || 0)} séances) · base ${rules.basis === 'sessions' ? 'séances' : 'jours'}, ${item.stats.absentDays || 0} absence(s) non justifiée(s)${note.trim() ? ` · ${note.trim()}` : ''}`
            : note.trim(),
        })),
      })
      const total = result.created.reduce((sum, bonus) => sum + Number(bonus.amount), 0)
      const text = fr
        ? `${result.created.length} prime(s) « ${effectiveTitle} » enregistrée(s) · ${money(total, fr)}${result.skipped.length ? ` · ${result.skipped.length} ignorée(s) (déjà primé ce mois)` : ''}.`
        : `${result.created.length} bonus(es) saved.`
      let toastId = null
      const undo = () => {
        dismissNotification(toastId)
        return runUndo(async () => {
          await removeBonuses(result.created.map((bonus) => bonus.id))
          setDone((currentDone) => (currentDone ? { ...currentDone, undone: true } : currentDone))
          onChanged()
        }, fr ? `Retour en arrière : ${result.created.length} prime(s) retirée(s).` : 'Bonuses removed.')
      }
      toastId = notifySuccess(text, result.created.length ? { undoLabel: fr ? 'Annuler' : 'Undo', undo } : undefined)
      setDone({ created: result.created, skipped: result.skipped, total, undone: false, undo: () => undo() })
      onChanged()
    } catch (err) {
      setError(err.message)
      notifyError(err.message)
    } finally {
      setSaving(false)
    }
  }

  function restart() {
    setDone(null)
    setStep(1)
    setChecked({})
    setAmounts({})
    setQuery('')
    setShow('all')
  }

  if (done) {
    return (
      <section className="panel bq-done" aria-live="polite">
        <span className="metric-icon icon-green">{done.undone ? <Undo2 size={17} /> : <Check size={17} />}</span>
        <div>
          <h2>{done.undone
            ? (fr ? 'Attribution annulée' : 'Award undone')
            : (fr ? `${done.created.length} prime(s) enregistrée(s) · ${money(done.total, fr)}` : `${done.created.length} bonus(es) saved`)}</h2>
          <p>{done.undone
            ? (fr ? 'Les primes de cette attribution ont été retirées.' : 'The bonuses were removed.')
            : (fr ? `« ${effectiveTitle} » · ${typeName(type, fr)} · ${monthLabel(month, fr)}` : effectiveTitle)}</p>
          {done.skipped.length > 0 && <p className="bq-warning">{fr ? `${done.skipped.length} ignorée(s) : prime de ponctualité déjà attribuée ce mois.` : `${done.skipped.length} skipped.`}</p>}
          <div className="bq-done-actions">
            {!done.undone && <button type="button" className="secondary-button" onClick={() => onShowHistory({ title: effectiveTitle, period: `month:${month}` })}><History size={15} />{fr ? 'Voir dans l’historique' : 'Show in history'}</button>}
            {!done.undone && done.created.length > 0 && <button type="button" className="secondary-button bq-undo" onClick={done.undo}><Undo2 size={15} />{fr ? 'Annuler cette attribution' : 'Undo this award'}</button>}
            <button type="button" className="primary-button" onClick={restart}><Gift size={15} />{fr ? 'Nouvelle attribution' : 'New award'}</button>
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="panel bq-wizard" aria-label={fr ? 'Attribuer des primes' : 'Award bonuses'}>
      <ol className="bq-steps">
        {STEPS.map((labels, index) => {
          const number = index + 1
          const state = number === step ? 'current' : number < step ? 'done' : 'todo'
          return (
            <li key={number} className={`bq-step bq-step-${state}`} aria-current={state === 'current' ? 'step' : undefined}>
              <button type="button" disabled={number >= step} onClick={() => setStep(number)}>
                <span className="bq-step-number">{state === 'done' ? <Check size={13} /> : number}</span>
                <span>{labels[fr ? 0 : 1]}</span>
              </button>
            </li>
          )
        })}
      </ol>

      {step === 1 && (
        <div className="bq-step-body">
          <fieldset className="bq-types">
            <legend>{fr ? 'Quelle prime voulez-vous attribuer ?' : 'Which bonus?'}</legend>
            {Object.entries(BONUS_TYPES).map(([key, meta]) => (
              <label key={key} className={`bq-type ${type === key ? 'bq-type-active' : ''}`}>
                <input type="radio" name="bonus-type" value={key} checked={type === key} onChange={() => chooseType(key)} />
                <span className="bq-type-icon">{key === 'PUNCTUALITY' ? <Calculator size={18} /> : key === 'PERFORMANCE' ? <Sparkles size={18} /> : <Gift size={18} />}</span>
                <span><strong>{meta[fr ? 'fr' : 'en']}</strong><small>{meta[fr ? 'hintFr' : 'hintEn']}</small></span>
              </label>
            ))}
          </fieldset>
          <p className="bq-help bq-literature">
            {fr
              ? 'Cadre recommandé : critères objectifs, publiés avant la période, pondérés et vérifiables (présence, ponctualité, performance/contextualisée, charges, formation, conduite et travail d’équipe), avec recours possible en cas d’erreur.'
              : 'Recommended framework: publish objective, weighted and verifiable criteria before the period (attendance, punctuality, contextual performance, extra duties, development, conduct and teamwork), with a correction route.'}
          </p>

          {type === 'PUNCTUALITY' ? (
            <div className="bq-params">
              <p className="bq-help">{fr ? `Les enseignants éligibles en ${monthLabel(month, fr)} seront cochés automatiquement à l’étape suivante. Vous pourrez en ajouter ou en retirer.` : 'Eligible teachers are pre-selected in the next step.'}</p>
              <div className="bq-rules">
                <label className="filter-field"><span>{fr ? 'Ponctualité calculée' : 'Punctuality basis'}</span><select value={rules.basis} onChange={(event) => setRule('basis', event.target.value)}><option value="days">{fr ? 'par jours de cours' : 'by course days'}</option><option value="sessions">{fr ? 'par séances' : 'by lessons'}</option></select></label>
                <label className="filter-field"><span>{fr ? 'Montant 100 % ponctuel' : 'Amount at 100%'}</span><input type="number" min="0" step="500" value={rules.fullAmount} onChange={(event) => setRule('fullAmount', Number(event.target.value))} /></label>
                <label className="filter-field"><span>{fr ? 'Montant partiel' : 'Partial amount'}</span><input type="number" min="0" step="500" value={rules.partialAmount} onChange={(event) => setRule('partialAmount', Number(event.target.value))} /></label>
                <label className="filter-field"><span>{fr ? 'Seuil du partiel (%)' : 'Partial threshold (%)'}</span><input type="number" min="0" max="100" value={rules.partialThreshold} onChange={(event) => setRule('partialThreshold', Number(event.target.value))} /></label>
                <label className="filter-field"><span>{fr ? 'Jours de cours minimum' : 'Min course days'}</span><input type="number" min="1" max="31" value={rules.minDays} onChange={(event) => setRule('minDays', Number(event.target.value))} /></label>
                <label className="timetable-check bq-check"><input type="checkbox" checked={rules.noAbsence} onChange={(event) => setRule('noAbsence', event.target.checked)} /><span>{fr ? 'Aucune absence non justifiée' : 'No unjustified absence'}</span></label>
              </div>
              <label className="filter-field"><span>{fr ? 'Intitulé (facultatif)' : 'Title (optional)'}</span><input maxLength={160} value={title} placeholder={fr ? `Prime de ponctualité ${month}` : `Punctuality bonus ${month}`} onChange={(event) => setTitle(event.target.value)} /></label>
            </div>
          ) : (
            <div className="bq-params bq-form">
              <label className="filter-field"><span>{fr ? 'Intitulé de la prime' : 'Bonus title'}</span>
                <input required maxLength={160} list="bq-known-titles" value={title} placeholder={fr ? 'ex. Projet sciences 3e trimestre' : 'e.g. Science project'} onChange={(event) => setTitle(event.target.value)} />
                <datalist id="bq-known-titles">{knownTitles.map((item) => <option key={item.title} value={item.title} />)}</datalist>
              </label>
              <label className="filter-field"><span>{fr ? 'Montant par enseignant (FCFA)' : 'Amount per teacher (FCFA)'}</span><input required type="number" min="0" step="500" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
              <label className="filter-field bq-note"><span>{fr ? 'Motif (facultatif)' : 'Reason (optional)'}</span><input maxLength={400} value={note} onChange={(event) => setNote(event.target.value)} /></label>
              <p className="bq-help">{fr ? 'Le montant pourra être ajusté enseignant par enseignant à l’étape suivante.' : 'The amount can be adjusted per teacher next.'}</p>
            </div>
          )}
          <div className="bq-wizard-actions">
            <span />
            <button type="button" className="primary-button" disabled={!step1Valid || loading} onClick={() => setStep(2)}>{fr ? 'Choisir les enseignants' : 'Choose teachers'}<ArrowRight size={15} /></button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="bq-step-body">
          <div className="bq-pick-toolbar">
            <label className="search-box tc-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Rechercher un enseignant…' : 'Search a teacher…'} aria-label={fr ? 'Rechercher un enseignant à primer' : 'Search a teacher'} /></label>
            <EmploymentFilter value={status} onChange={setStatus} items={scoped} fr={fr} />
            <label className="filter-field"><span>{fr ? 'Catégorie' : 'Category'}</span>
              <select value={category} onChange={(event) => setCategory(event.target.value)}>
                <option value="ALL">{fr ? 'Toutes catégories' : 'All categories'}</option>
                <option value="collaborator">{fr ? 'Collaborateurs / enseignants' : 'Staff / teachers'}</option>
                <option value="administration">{fr ? 'Administration' : 'Administration'}</option>
                <option value="driver">{fr ? 'Personnel chauffeur' : 'Drivers'}</option>
                <option value="cleaning">{fr ? 'Service d’entretien' : 'Cleaning staff'}</option>
              </select>
            </label>
            <label className="filter-field"><span>{fr ? 'Statut' : 'Status'}</span>
              <select value={employment} onChange={(event) => setEmployment(event.target.value)}>
                <option value="ALL">{fr ? 'Permanent et vacataire/vacant' : 'Permanent and part-time/vacant'}</option>
                <option value="permanent">{fr ? 'Permanent' : 'Permanent'}</option>
                <option value="vacataire">{fr ? 'Vacataire' : 'Vacant / part-time'}</option>
              </select>
            </label>
            <label className="filter-field"><span>{fr ? 'Niveau de présence' : 'Presence level'}</span>
              <select value={presence} onChange={(event) => setPresence(event.target.value)}>
                <option value="ALL">{fr ? 'Tous niveaux' : 'All levels'}</option>
                <option value="PERFECT">100 %</option>
                <option value="HIGH">≥ 95 %</option>
                <option value="MEDIUM">≥ 90 %</option>
                <option value="LOW">&lt; 90 %</option>
                <option value="NODATA">{fr ? 'Pas de donnée' : 'No data'}</option>
              </select>
            </label>
            <label className="filter-field"><span>{fr ? 'Absences' : 'Absences'}</span>
              <select value={absence} onChange={(event) => setAbsence(event.target.value)}>
                <option value="ALL">{fr ? 'Toutes' : 'All'}</option>
                <option value="NONE">{fr ? 'Aucune' : 'None'}</option>
                <option value="ONE">{fr ? '1 absence' : '1 absence'}</option>
                <option value="MULTIPLE">{fr ? '2 absences ou plus' : '2 absences or more'}</option>
              </select>
            </label>
            <div className="bq-chips" role="group" aria-label={fr ? 'Afficher' : 'Show'}>
              <button type="button" aria-pressed={show === 'all'} onClick={() => setShow('all')}>{fr ? 'Tous' : 'All'} · {scoped.length}</button>
              <button type="button" aria-pressed={show === 'checked'} onClick={() => setShow('checked')}>{fr ? 'Seront primés' : 'Selected'} · {summary.items.length}</button>
              {type === 'PUNCTUALITY' && <button type="button" aria-pressed={show === 'eligible'} onClick={() => setShow('eligible')}>{fr ? 'Éligibles' : 'Eligible'} · {scoped.filter((candidate) => candidate.eligibility?.eligible).length}</button>}
            </div>
            {hasTeachers && candidates.some((candidate) => !candidate.isTeacher) && (
              <label className="timetable-check bq-check"><input type="checkbox" checked={population === 'all'} onChange={(event) => setPopulation(event.target.checked ? 'all' : 'teachers')} /><span>{fr ? 'Inclure tout le personnel' : 'Include all staff'}</span></label>
            )}
            <div className="bq-bulk">
              <button type="button" className="text-action" onClick={() => setVisible(true)} disabled={!visible.length}><CheckSquare size={14} />{fr ? 'Cocher les affichés' : 'Check shown'}</button>
              <button type="button" className="text-action" onClick={() => setVisible(false)} disabled={!visible.length}><Square size={14} />{fr ? 'Tout décocher' : 'Uncheck shown'}</button>
            </div>
          </div>

          {type === 'PUNCTUALITY' && candidates.some((candidate) => candidate.locked) && (
            <p className="bq-help bq-locked-note">{fr
              ? `${candidates.filter((candidate) => candidate.locked).length} enseignant(s) ont déjà reçu leur prime de ponctualité de ${monthLabel(month, fr)} : leur case est bloquée. Pour la refaire, retirez-la d’abord dans « Historique et recherche ».`
              : `${candidates.filter((candidate) => candidate.locked).length} already rewarded this month.`}</p>
          )}
          <ul className="bq-pick-list">
            {pager.visible.map((candidate) => {
              const selected = isChecked(candidate, checked)
              const value = amounts[candidate.code] ?? (candidate.defaultAmount || '')
              const invalid = selected && !(amountOf(candidate, amounts) > 0)
              return (
                <li key={candidate.code} className={`bq-pick ${selected ? 'bq-pick-on' : ''} ${candidate.locked ? 'bq-pick-locked' : ''}`}>
                  <label className="bq-pick-check">
                    <input type="checkbox" checked={selected} disabled={candidate.locked} onChange={() => toggle(candidate)} aria-label={fr ? `${candidate.name} sera primé(e)` : `${candidate.name} gets the bonus`} />
                    <span className="bq-pick-badge">{candidate.locked ? (fr ? 'Déjà primé(e)' : 'Already rewarded') : selected ? (fr ? 'Sera primé(e)' : 'Gets the bonus') : (fr ? 'Ne sera pas primé(e)' : 'Not selected')}</span>
                  </label>
                  <button type="button" className="bq-pick-who" onClick={() => toggle(candidate)} disabled={candidate.locked}>
                    <strong>{candidate.name}</strong>
                    <small>{candidate.code}{candidate.detail ? ` · ${candidate.detail}` : ''}{!candidate.isTeacher ? (fr ? ' · personnel' : ' · staff') : ''}</small>
                  </button>
                  <span className={`bq-pick-info ${candidate.eligibility && !candidate.eligibility.eligible ? 'bq-pick-info-muted' : ''}`}>
                    {candidate.eligibility
                      ? eligibilityText(candidate.eligibility, candidate.stats, rules, fr)
                      : candidate.alreadyHasTitle ? (fr ? `A déjà reçu « ${effectiveTitle} » ce mois` : 'Already got this bonus') : (candidate.stats && punctualityRateFor(candidate.stats, rules) != null ? `${String(punctualityRateFor(candidate.stats, rules)).replace('.', ',')} % ${fr ? (rules.basis === 'sessions' ? 'des séances à l’heure' : 'des jours à l’heure') : 'on time'}` : '')}
                  </span>
                  <span className="bq-pick-amount">
                    <input type="number" min="0" step="500" value={value} disabled={!selected} aria-label={fr ? `Montant pour ${candidate.name}` : `Amount for ${candidate.name}`} aria-invalid={invalid || undefined} onChange={(event) => setAmounts((currentAmounts) => ({ ...currentAmounts, [candidate.code]: event.target.value }))} />
                    <span aria-hidden="true">FCFA</span>
                  </span>
                </li>
              )
            })}
            {!visible.length && <li className="bq-empty">{show === 'checked' ? (fr ? 'Aucun enseignant coché pour l’instant.' : 'Nobody selected yet.') : (fr ? 'Aucun enseignant ne correspond.' : 'No teacher matches.')}</li>}
          </ul>
          <ShowMore pager={pager} fr={fr} step={25} />

          <div className="bq-summary-bar" role="status">
            <span><Users size={15} /><b>{fr ? `${summary.items.length} enseignant(s) seront primé(s)` : `${summary.items.length} selected`}</b> · {money(summary.total, fr)}</span>
            {summary.invalid.length > 0 && <span className="bq-warning">{fr ? `${summary.invalid.length} montant(s) à compléter` : `${summary.invalid.length} amount(s) missing`}</span>}
            <div className="bq-wizard-actions">
              <button type="button" className="back-button" onClick={() => setStep(1)}><ArrowLeft size={15} />{fr ? 'Retour' : 'Back'}</button>
              <button type="button" className="primary-button" disabled={!summary.items.length || summary.invalid.length > 0} onClick={() => setStep(3)}>{fr ? 'Vérifier' : 'Review'}<ArrowRight size={15} /></button>
            </div>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="bq-step-body">
          <dl className="bq-recap">
            <div><dt>{fr ? 'Prime' : 'Bonus'}</dt><dd>{effectiveTitle}</dd></div>
            <div><dt>Type</dt><dd>{typeName(type, fr)}</dd></div>
            <div><dt>{fr ? 'Date' : 'Date'}</dt><dd>{formatIsoDate(lastDayOfMonth(month))}</dd></div>
            <div><dt>{fr ? 'Total' : 'Total'}</dt><dd><b>{money(summary.total, fr)}</b></dd></div>
            {note.trim() && <div><dt>{fr ? 'Motif' : 'Reason'}</dt><dd>{note.trim()}</dd></div>}
          </dl>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Tableau défilant">
            <table className="aw-table bq-recap-table">
              <thead><tr><th className="aw-name-col">{fr ? `Seront primés (${summary.items.length})` : `Selected (${summary.items.length})`}</th><th>{fr ? 'Montant' : 'Amount'}</th></tr></thead>
              <tbody>{summary.items.map((item) => <tr key={item.code}><th className="aw-name-col" scope="row"><strong>{item.name}</strong><small>{item.code}</small></th><td><b>{money(item.amount, fr)}</b></td></tr>)}</tbody>
            </table>
          </div>
          {error && <p className="app-error" role="alert">{error}</p>}
          <div className="bq-wizard-actions">
            <button type="button" className="back-button" onClick={() => setStep(2)} disabled={saving}><ArrowLeft size={15} />{fr ? 'Modifier la sélection' : 'Edit selection'}</button>
            <button type="button" className="primary-button" disabled={saving} onClick={validate}><BadgeCheck size={15} />{saving ? '…' : (fr ? `Valider ${summary.items.length} prime(s)` : `Confirm ${summary.items.length}`)}</button>
          </div>
        </div>
      )}
    </section>
  )
}

/* ---------- Historique : retrouver une prime precise ---------- */

const EMPTY_FILTERS = (month) => ({ q: '', type: '', title: '', staff: null, category: '', employment: '', subject: '', className: '', period: `month:${month}` })

function BonusHistory({ fr, school, canManage, month, months, titles, preset, reloadKey, onChanged }) {
  const [filters, setFilters] = useState(() => ({ ...EMPTY_FILTERS(month), ...(preset || {}) }))
  const [presetToken, setPresetToken] = useState(preset?.token)
  const [query, setQuery] = useState(filters.q)
  const [view, setView] = useState('group')
  const [state, setState] = useState({ key: '', bonuses: [], amountTotal: '0', error: '' })
  const [removed, setRemoved] = useState(() => new Set())
  const [openGroups, setOpenGroups] = useState(() => new Set())

  // Arrivee depuis « Voir dans l'historique » : les filtres proposes remplacent les actuels.
  if (preset && preset.token !== presetToken) {
    setPresetToken(preset.token)
    setFilters({ ...EMPTY_FILTERS(month), ...preset })
    setQuery('')
  }

  useEffect(() => {
    const timer = window.setTimeout(() => setFilters((current) => (current.q === query ? current : { ...current, q: query })), 250)
    return () => window.clearTimeout(timer)
  }, [query])

  const params = useMemo(() => {
    const result = new URLSearchParams({ department: school, limit: '2000' })
    const [kind, value] = filters.period.split(':')
    if (kind === 'month' && value) result.set('month', value)
    if (kind === 'year' && value) result.set('year', value)
    if (filters.type) result.set('type', filters.type)
    if (filters.title) result.set('title', filters.title)
    if (filters.staff) result.set('staff', filters.staff.code)
    if (filters.category) result.set('category', filters.category)
    if (filters.employment) result.set('employment', filters.employment)
    if (filters.subject) result.set('subject', filters.subject)
    if (filters.className) result.set('class', filters.className)
    if (filters.q.trim()) result.set('q', filters.q.trim())
    return result.toString()
  }, [school, filters])
  const requestKey = `${params}|${reloadKey}`

  useEffect(() => {
    let cancelled = false
    apiGet(`/api/rh/bonuses/?${params}`)
      .then((data) => { if (!cancelled) setState({ key: requestKey, bonuses: data.bonuses || [], amountTotal: data.amountTotal || '0', error: '' }) })
      .catch((err) => { if (!cancelled) setState((current) => ({ ...current, key: requestKey, error: err.message })) })
    return () => { cancelled = true }
  }, [params, requestKey])

  const loading = state.key !== requestKey
  const bonuses = useMemo(() => state.bonuses.filter((bonus) => !removed.has(bonus.id)), [state.bonuses, removed])
  const total = bonuses.reduce((sum, bonus) => sum + Number(bonus.amount), 0)
  const groups = useMemo(() => groupBonuses(bonuses), [bonuses])
  const listPager = useShowMore(bonuses, 25, `${requestKey}|list`)
  const groupPager = useShowMore(groups, 10, `${requestKey}|group`)
  const years = [...new Set(months.map((item) => item.slice(0, 4)))]
  const activeFilters = Boolean(filters.q || filters.type || filters.title || filters.staff || filters.category || filters.employment || filters.subject || filters.className || filters.period !== `month:${month}`)

  function update(patch) {
    setFilters((current) => ({ ...current, ...patch }))
  }

  function reset() {
    setFilters(EMPTY_FILTERS(month))
    setQuery('')
  }

  function toggleGroup(key) {
    setOpenGroups((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  async function remove(bonus) {
    if (!window.confirm(fr ? `Retirer la prime « ${bonus.title} » de ${bonus.staffName} (${money(bonus.amount, fr)}) ?` : `Remove this bonus from ${bonus.staffName}?`)) return
    try {
      await removeBonuses([bonus.id])
      setRemoved((current) => new Set([...current, bonus.id]))
      notifySuccess(fr ? `Prime retirée : ${bonus.staffName} · ${bonus.title}.` : 'Bonus removed.', {
        undoLabel: fr ? 'Annuler' : 'Undo',
        undo: () => runUndo(async () => {
          await send('/api/rh/bonuses/', 'POST', { items: [{ staffCode: bonus.staffCode, department: school, bonusType: bonus.bonusType, title: bonus.title, amount: bonus.amount, awardedOn: bonus.awardedOn, note: bonus.note }] })
          onChanged()
        }, fr ? `Retour en arrière : prime de ${bonus.staffName} rétablie.` : 'Bonus restored.'),
      })
      onChanged()
    } catch (err) {
      notifyError(err.message)
    }
  }

  function printReport() {
    if (!bonuses.length) return
    const activeLabels = []
    if (filters.category) activeLabels.push(`${fr ? 'Catégorie' : 'Category'}: ${filters.category}`)
    if (filters.employment) activeLabels.push(`${fr ? 'Statut' : 'Status'}: ${filters.employment}`)
    if (filters.type) activeLabels.push(`${fr ? 'Type' : 'Type'}: ${typeName(filters.type, fr)}`)
    if (filters.title) activeLabels.push(`${fr ? 'Prime' : 'Bonus'}: ${filters.title}`)
    if (filters.staff) activeLabels.push(`${fr ? 'Collaborateur' : 'Staff'}: ${filters.staff.name}`)
    if (query.trim()) activeLabels.push(`${fr ? 'Recherche' : 'Search'}: ${query.trim()}`)
    printHtml(buildBonusReportHtml({
      fr,
      school,
      month,
      bonuses,
      periodLabel: filters.period === 'all'
        ? (fr ? 'Toutes les périodes' : 'All periods')
        : filters.period.replace('month:', '').replace('year:', fr ? 'Année ' : 'Year '),
      filtersLabel: activeLabels.join(' · '),
      printedAt: new Date(),
    }))
  }

  const byTeacher = (bonus) => (
    <button type="button" className="text-action bq-who" onClick={() => update({ staff: { code: bonus.staffCode, name: bonus.staffName } })} title={fr ? 'Voir toutes ses primes' : 'All bonuses of this person'}>
      <strong>{bonus.staffName}</strong><small>{bonus.staffCode}</small>
    </button>
  )
  const removeButton = (bonus) => canManage && (
    <button type="button" className="icon-button bq-remove" aria-label={fr ? `Retirer la prime de ${bonus.staffName}` : `Remove ${bonus.staffName}'s bonus`} title={fr ? 'Retirer cette prime' : 'Remove'} onClick={() => remove(bonus)}><Trash2 size={14} /></button>
  )

  return (
    <section className={`panel bq-history ${loading && state.key ? 'tc-refreshing' : ''}`} aria-label={fr ? 'Historique des primes' : 'Bonus history'}>
      <div className="bq-filters">
        <label className="search-box tc-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={fr ? 'Enseignant, intitulé, motif…' : 'Teacher, title, reason…'} aria-label={fr ? 'Rechercher une prime' : 'Search bonus'} /></label>
        <label className="filter-field"><span>{fr ? 'Prime' : 'Bonus'}</span>
          <select value={filters.title} onChange={(event) => update({ title: event.target.value })} aria-label={fr ? 'Rechercher une prime particulière' : 'Particular bonus'}>
            <option value="">{fr ? 'Toutes les primes' : 'All bonuses'}</option>
            {filters.title && !titles.some((item) => item.title === filters.title) && <option value={filters.title}>{filters.title}</option>}
            {titles.map((item) => <option key={`${item.bonusType}|${item.title}`} value={item.title}>{item.title} ({item.count})</option>)}
          </select>
        </label>
        <label className="filter-field"><span>{fr ? 'Période' : 'Period'}</span>
          <select value={filters.period} onChange={(event) => update({ period: event.target.value })}>
            {months.map((item) => <option key={item} value={`month:${item}`}>{monthLabel(item, fr)}</option>)}
            {years.map((year) => <option key={year} value={`year:${year}`}>{fr ? `Toute l’année ${year}` : `Whole ${year}`}</option>)}
            <option value="all">{fr ? 'Toutes les périodes' : 'All periods'}</option>
          </select>
        </label>
        <label className="filter-field"><span>{fr ? 'Catégorie' : 'Category'}</span>
          <select value={filters.category} onChange={(event) => update({ category: event.target.value })}>
            <option value="">{fr ? 'Toutes' : 'All'}</option>
            <option value="collaborator">{fr ? 'Collaborateurs / enseignants' : 'Staff / teachers'}</option>
            <option value="administration">{fr ? 'Administration' : 'Administration'}</option>
            <option value="driver">{fr ? 'Chauffeurs' : 'Drivers'}</option>
            <option value="cleaning">{fr ? 'Entretien' : 'Cleaning'}</option>
          </select>
        </label>
        <label className="filter-field"><span>{fr ? 'Statut' : 'Status'}</span>
          <select value={filters.employment} onChange={(event) => update({ employment: event.target.value })}>
            <option value="">{fr ? 'Permanent / vacataire / vacant' : 'Permanent / part-time / vacant'}</option>
            <option value="permanent">{fr ? 'Permanent' : 'Permanent'}</option>
            <option value="vacataire">{fr ? 'Vacataire / vacant' : 'Vacant / part-time'}</option>
          </select>
        </label>
        <div className="bq-chips" role="group" aria-label={fr ? 'Type de prime' : 'Bonus type'}>
          <button type="button" aria-pressed={!filters.type} onClick={() => update({ type: '' })}>{fr ? 'Tous types' : 'All types'}</button>
          {Object.keys(BONUS_TYPES).map((key) => <button key={key} type="button" aria-pressed={filters.type === key} onClick={() => update({ type: filters.type === key ? '' : key })}>{typeName(key, fr)}</button>)}
        </div>
      </div>

      {(filters.staff || activeFilters) && (
        <div className="bq-active-filters">
          {filters.staff && <span className="bq-filter-chip">{fr ? 'Enseignant' : 'Teacher'} : <b>{filters.staff.name}</b><button type="button" aria-label={fr ? 'Retirer le filtre enseignant' : 'Remove teacher filter'} onClick={() => update({ staff: null })}><X size={12} /></button></span>}
          {filters.title && <span className="bq-filter-chip">{fr ? 'Prime' : 'Bonus'} : <b>{filters.title}</b><button type="button" aria-label={fr ? 'Retirer le filtre prime' : 'Remove bonus filter'} onClick={() => update({ title: '' })}><X size={12} /></button></span>}
          {filters.category && <span className="bq-filter-chip">{fr ? 'Catégorie' : 'Category'} : <b>{filters.category}</b><button type="button" aria-label={fr ? 'Retirer le filtre catégorie' : 'Remove category filter'} onClick={() => update({ category: '' })}><X size={12} /></button></span>}
          {filters.employment && <span className="bq-filter-chip">{fr ? 'Statut' : 'Status'} : <b>{filters.employment}</b><button type="button" aria-label={fr ? 'Retirer le filtre statut' : 'Remove status filter'} onClick={() => update({ employment: '' })}><X size={12} /></button></span>}
          {activeFilters && <button type="button" className="back-button" onClick={reset}><Undo2 size={14} />{fr ? 'Réinitialiser les filtres' : 'Reset filters'}</button>}
        </div>
      )}

      <div className="bq-history-head">
        <p className="bq-result" role="status">{loading && !state.key ? (fr ? 'Chargement…' : 'Loading…') : (fr ? `${bonuses.length} prime(s) · ${new Set(bonuses.map((bonus) => bonus.staffCode)).size} bénéficiaire(s) · ${money(total, fr)}` : `${bonuses.length} bonus(es) · ${money(total, fr)}`)}</p>
        <div className="bq-history-actions">
          <button type="button" className="secondary-button" disabled={!bonuses.length || loading} onClick={printReport}><Printer size={15} />{fr ? 'Imprimer le rapport' : 'Print report'}</button>
          <div className="tt-view-toggle" role="group" aria-label={fr ? 'Affichage' : 'Display'}>
            <button type="button" aria-pressed={view === 'group'} className={view === 'group' ? 'tt-toggle-active' : ''} onClick={() => setView('group')}><Rows3 size={15} /><span>{fr ? 'Par prime' : 'By bonus'}</span></button>
            <button type="button" aria-pressed={view === 'list'} className={view === 'list' ? 'tt-toggle-active' : ''} onClick={() => setView('list')}><LayoutList size={15} /><span>{fr ? 'Liste' : 'List'}</span></button>
          </div>
        </div>
      </div>
      {state.error && <p className="app-error" role="alert">{state.error}</p>}

      {view === 'group' ? (
        <>
          <ul className="bq-groups">
            {groupPager.visible.map((group) => {
              const open = openGroups.has(group.key) || groups.length === 1
              return (
                <li key={group.key} className="bq-group">
                  <div className="bq-group-head">
                    <button type="button" className="bq-group-toggle" aria-expanded={open} onClick={() => toggleGroup(group.key)}>
                      {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      <span><strong>{group.title}</strong><small>{typeName(group.bonusType, fr)} · {group.dates.map((value) => formatIsoDate(value)).join(', ')}</small></span>
                    </button>
                    <span className="bq-group-figures"><b>{money(group.total, fr)}</b><small>{group.count} {fr ? 'bénéficiaire(s)' : 'beneficiaries'}</small></span>
                    {filters.title !== group.title && <button type="button" className="text-action" onClick={() => update({ title: group.title })}>{fr ? 'Seulement cette prime' : 'Only this bonus'}</button>}
                  </div>
                  {open && (
                    <ul className="bq-group-items">
                      {group.items.map((bonus) => (
                        <li key={bonus.id}>
                          {byTeacher(bonus)}
                          <span className="bq-reason">{bonus.note || '—'}</span>
                          <b>{money(bonus.amount, fr)}</b>
                          {removeButton(bonus)}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
            {!groups.length && !loading && <li className="bq-empty">{activeFilters ? (fr ? 'Aucune prime ne correspond à ces filtres.' : 'No bonus matches.') : (fr ? 'Aucune prime pour ce mois.' : 'No bonus this month.')}</li>}
          </ul>
          <ShowMore pager={groupPager} fr={fr} step={10} />
        </>
      ) : (
        <>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Tableau défilant">
            <table className="aw-table">
              <thead><tr><th className="aw-name-col">{fr ? 'Enseignant' : 'Teacher'}</th><th>{fr ? 'Prime' : 'Bonus'}</th><th>Type</th><th>{fr ? 'Montant' : 'Amount'}</th><th>{fr ? 'Date' : 'Date'}</th><th>{fr ? 'Motif' : 'Reason'}</th><th>{fr ? 'Par' : 'By'}</th>{canManage && <th><span className="sr-only">{fr ? 'Actions' : 'Actions'}</span></th>}</tr></thead>
              <tbody>
                {listPager.visible.map((bonus) => (
                  <tr key={bonus.id}>
                    <th className="aw-name-col" scope="row">{byTeacher(bonus)}</th>
                    <td><button type="button" className="text-action" onClick={() => update({ title: bonus.title })} title={fr ? 'Voir tous les bénéficiaires de cette prime' : 'All beneficiaries'}>{bonus.title}</button></td>
                    <td>{typeName(bonus.bonusType, fr)}</td>
                    <td><b>{money(bonus.amount, fr)}</b></td>
                    <td>{formatIsoDate(bonus.awardedOn)}</td>
                    <td className="bq-reason">{bonus.note || '—'}</td>
                    <td>{bonus.awardedBy}</td>
                    {canManage && <td>{removeButton(bonus)}</td>}
                  </tr>
                ))}
                {!bonuses.length && !loading && <tr><td colSpan={canManage ? 8 : 7} className="accounts-empty">{fr ? 'Aucune prime ne correspond.' : 'No bonus matches.'}</td></tr>}
              </tbody>
            </table>
          </div>
          <ShowMore pager={listPager} fr={fr} step={25} />
        </>
      )}
    </section>
  )
}
