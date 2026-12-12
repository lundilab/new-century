/* Définition du retard par école et catégorie (décision du 2026-12-01).

   Règles en cascade : école + catégorie, sinon école (toutes catégories),
   sinon règle générale. Enseignants de NCIL / NCILII : le retard se mesure
   au début de chaque cours, seul le délai de grâce compte ; ailleurs, heure
   de début de journée + délai de grâce. */
import { useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { apiGet, apiSend } from '../api/client'
import { notifyError, notifySuccess } from '../utils/notify'
import { personnelTypeLabel } from '../utils/personnelTypes'
import { schoolHasTimetable } from '../utils/school'

function sourceLabel(rule, fr) {
  if (!rule) return ''
  if (rule.source === 'category') return `${rule.school} · ${personnelTypeLabel(rule.personnelType, fr)}`
  if (rule.source === 'school') return fr ? `${rule.school} · toutes catégories` : `${rule.school} · all categories`
  return fr ? 'Règle générale' : 'General rule'
}

export function LatenessRule({ fr, school, personnelType, onSaved }) {
  const [state, setState] = useState({ key: '', data: null, error: '' })
  const [target, setTarget] = useState('category')
  const [start, setStart] = useState('')
  const [grace, setGrace] = useState('')
  // Enseignants avec EDT : vacataires N minutes avant LEUR 1er cours ;
  // permanents à une heure fixe (optionnelle), comme l'administration.
  const [lead, setLead] = useState('0')
  const [fixedForPermanents, setFixedForPermanents] = useState(false)
  const [saving, setSaving] = useState(false)
  const key = `${school}|${personnelType}`
  const lessonBased = personnelType === 'collaborator' && schoolHasTimetable(school)

  useEffect(() => {
    let cancelled = false
    apiGet(`/api/rh/punctuality-policy/?${new URLSearchParams({ school, personnelType })}`)
      .then((data) => {
        if (cancelled) return
        setState({ key, data, error: '' })
        setStart(data.standardStart)
        setGrace(String(data.graceMinutes))
        setLead(String(data.leadMinutes ?? 0))
        setFixedForPermanents(Boolean(data.permanentFixedStart))
        setTarget(data.source === 'school' ? 'school' : 'category')
      })
      .catch((error) => { if (!cancelled) setState({ key, data: null, error: error.message }) })
    return () => { cancelled = true }
  }, [key, school, personnelType])

  const data = state.key === key ? state.data : null
  const scope = target === 'school' ? { school, personnelType: '' } : { school, personnelType }
  const ownRule = data && ((target === 'school' && data.source === 'school') || (target === 'category' && data.source === 'category'))
  const scopeText = target === 'school'
    ? (fr ? `toute l’école ${school}` : `all of ${school}`)
    : `${school} · ${personnelTypeLabel(personnelType, fr)}`

  async function send(method, json) {
    setSaving(true)
    try {
      const saved = await apiSend('/api/rh/punctuality-policy/', { method, json })
      setState({ key, data: saved, error: '' })
      setStart(saved.standardStart)
      setGrace(String(saved.graceMinutes))
      setLead(String(saved.leadMinutes ?? 0))
      setFixedForPermanents(Boolean(saved.permanentFixedStart))
      notifySuccess(method === 'DELETE'
        ? (fr ? `Règle retirée : ${scopeText} suit maintenant « ${sourceLabel(saved, fr)} ».` : `Rule removed: now follows "${sourceLabel(saved, fr)}".`)
        : (fr ? `Règle du retard enregistrée pour ${scopeText}.` : `Lateness rule saved for ${scopeText}.`))
      onSaved?.()
    } catch (error) {
      notifyError(error.message)
    } finally {
      setSaving(false)
    }
  }

  function save(event) {
    event.preventDefault()
    send('PATCH', { ...scope, standardStart: start, graceMinutes: Number(grace), ...(lessonBased ? { leadMinutes: Number(lead) || 0, permanentFixedStart: fixedForPermanents } : {}) })
  }

  if (state.error && state.key === key) return <p className="app-error" role="alert">{state.error}</p>
  if (!data) return null
  const others = (data.rules || []).filter((rule) => rule.school === school)

  return (
    <details className="panel pq-policy-details" open>
      <summary>
        <ShieldCheck size={15} />{fr ? 'Définition du retard' : 'Lateness rule'} · {school} · {personnelTypeLabel(personnelType, fr)}
        <strong>{lessonBased
          ? (fr
            ? `Permanents : ${data.permanentFixedStart ? data.standardStart : 'début du cours'} · Vacataires : ${data.leadMinutes ? `${data.leadMinutes} min avant le cours` : 'début du cours'} · +${data.graceMinutes} min`
            : `Permanent: ${data.permanentFixedStart ? data.standardStart : 'lesson start'} · Part-time: ${data.leadMinutes ? `${data.leadMinutes} min before` : 'lesson start'} · +${data.graceMinutes} min`)
          : `${data.standardStart} + ${data.graceMinutes} min`}</strong>
      </summary>
      <p className="mt-2 text-[11px] text-muted">
        {fr ? 'Règle appliquée : ' : 'Applied rule: '}<b className="text-ink">{sourceLabel(data, fr)}</b>
        {lessonBased
          ? (fr ? '. Permanents : heure d’arrivée fixe (comme l’administration) ou, à défaut, début de leur 1er cours. Vacataires : selon leur propre emploi du temps, N minutes avant leur 1er cours. Dans les deux cas, le délai de grâce s’ajoute.' : '. Permanent: fixed arrival time or first lesson start. Part-time: N minutes before their own first lesson. Grace is added in both cases.')
          : (fr ? '. Sans emploi du temps : retard si l’arrivée dépasse l’heure de début + le délai de grâce.' : '. No timetable: late after start time + grace.')}
      </p>
      <form onSubmit={save} className="mt-2 flex flex-wrap items-end gap-3">
        <fieldset className="flex flex-wrap gap-3 border-0 p-0 text-xs" aria-label={fr ? 'Appliquer la règle à' : 'Apply rule to'}>
          <label className="inline-flex items-center gap-1.5"><input type="radio" name="lateness-target" checked={target === 'category'} onChange={() => setTarget('category')} />{school} · {personnelTypeLabel(personnelType, fr)}</label>
          <label className="inline-flex items-center gap-1.5"><input type="radio" name="lateness-target" checked={target === 'school'} onChange={() => setTarget('school')} />{fr ? `Toute l’école ${school}` : `All of ${school}`}</label>
        </fieldset>
        {lessonBased && (
          <fieldset className="flex flex-wrap items-end gap-2 rounded-lg border border-line px-3 py-2 text-xs" aria-label={fr ? 'Permanents' : 'Permanent staff'}>
            <legend className="px-1 text-[11px] font-bold text-ink">{fr ? 'Permanents' : 'Permanent staff'}</legend>
            <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={fixedForPermanents} onChange={(event) => setFixedForPermanents(event.target.checked)} />{fr ? 'Heure d’arrivée fixe' : 'Fixed arrival time'}</label>
            {fixedForPermanents
              ? <input type="time" aria-label={fr ? 'Heure d’arrivée des permanents' : 'Permanent arrival time'} value={start} onChange={(event) => setStart(event.target.value)} required className="h-8 rounded-md border border-line px-2" />
              : <span className="text-muted">{fr ? 'sinon : début de leur 1er cours' : 'otherwise: their first lesson start'}</span>}
          </fieldset>
        )}
        {lessonBased && (
          <fieldset className="flex flex-wrap items-end gap-2 rounded-lg border border-line px-3 py-2 text-xs" aria-label={fr ? 'Vacataires' : 'Part-time staff'}>
            <legend className="px-1 text-[11px] font-bold text-ink">{fr ? 'Vacataires' : 'Part-time staff'}</legend>
            <label className="filter-field"><span>{fr ? 'Pointer avant le cours (min)' : 'Punch before lesson (min)'}</span>
              <input type="number" min="0" max="180" aria-label={fr ? 'Minutes de pointage avant le cours des vacataires' : 'Minutes before lesson for part-time staff'} value={lead} onChange={(event) => setLead(event.target.value)} />
            </label>
          </fieldset>
        )}
        {!lessonBased && (
          <label className="filter-field"><span>{fr ? 'Heure de début' : 'Start time'}</span>
            <input type="time" aria-label={fr ? 'Heure de début de journée' : 'Day start time'} value={start} onChange={(event) => setStart(event.target.value)} required />
          </label>
        )}
        <label className="filter-field"><span>{fr ? 'Délai de grâce (min)' : 'Grace (min)'}</span>
          <input type="number" min="0" max="120" aria-label={fr ? 'Délai de grâce en minutes' : 'Grace minutes'} value={grace} onChange={(event) => setGrace(event.target.value)} required />
        </label>
        {lessonBased && (
          <p className="m-0 w-full text-[11px] text-muted" aria-live="polite">{(() => {
            const before = Math.max(0, Number(lead) || 0)
            const at = (lesson) => { const minutes = lesson - before; return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}` }
            const permanent = fixedForPermanents ? (fr ? `permanents attendus à ${start || '—'}` : `permanent staff at ${start || '—'}`) : (fr ? 'permanents attendus au début de leur 1er cours' : 'permanent staff at first lesson start')
            return fr
              ? `Exemple : ${permanent} ; un vacataire qui a cours à 10:00 doit pointer avant ${at(600)} (cours à 07:30 → ${at(450)}), puis ${Number(grace) || 0} min de grâce.`
              : `Example: ${permanent}; a part-time teacher with a 10:00 lesson must punch by ${at(600)} (07:30 → ${at(450)}), then ${Number(grace) || 0} min grace.`
          })()}</p>
        )}
        <button className="secondary-button" type="submit" disabled={saving}>{fr ? `Enregistrer pour ${scopeText}` : `Save for ${scopeText}`}</button>
        {ownRule && (
          <button className="link-button" type="button" disabled={saving} onClick={() => send('DELETE', scope)}>
            {fr ? 'Retirer cette règle' : 'Remove this rule'}
          </button>
        )}
      </form>
      {others.length > 0 && (
        <ul className="mb-0 mt-2 grid gap-0.5 pl-4 text-[11px] text-muted" aria-label={fr ? `Règles de ${school}` : `${school} rules`}>
          {others.map((rule) => (
            <li key={rule.id}><b className="text-ink">{sourceLabel(rule, fr)}</b> : {rule.standardStart} + {rule.graceMinutes} min{rule.updatedBy ? ` · ${rule.updatedBy}` : ''}</li>
          ))}
          <li>{fr ? 'Règle générale' : 'General rule'} : {data.general.standardStart} + {data.general.graceMinutes} min</li>
        </ul>
      )}
    </details>
  )
}
