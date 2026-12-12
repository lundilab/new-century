/* Salaires par défaut d'une école, par catégorie ET statut (module Salaire,
   2026-12-01) : salaire MENSUEL pour les salaires fixes (permanents,
   administration, chauffeurs, entretien permanent / vacant), TAUX HORAIRE pour
   les personnes payées à l'heure (vacataires de NCIL / NCIL2 et anciens taux
   conservés pour NCBS / NC2BS). La valeur s'applique automatiquement à chaque
   personne qui n'a pas de montant ou de taux propre ; elle reste modifiable par personne. */
import { useState } from 'react'
import { Save } from 'lucide-react'
import { apiSend } from '../api/client'
import { employmentLabel } from '../utils/employment'
import { notifyError, notifySuccess } from '../utils/notify'
import { personnelTypeLabel } from '../utils/personnelTypes'

const formatMoney = (value, fr = true) => `${new Intl.NumberFormat(fr ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 2 }).format(Number(value) || 0)} FCFA`
const slotKey = (item) => `${item.personnelType}|${item.employment || ''}`

function slotLabel(item, fr = true) {
  const category = personnelTypeLabel(item.personnelType, fr)
  return item.employment ? `${category} · ${employmentLabel(item.employment, fr, item.personnelType)}` : category
}

export function DefaultSalaries({ fr, school, defaults, canManage, onChanged }) {
  const [drafts, setDrafts] = useState({})
  const [busy, setBusy] = useState('')

  async function save(item) {
    const key = slotKey(item)
    const amount = drafts[key] ?? item.amount ?? ''
    setBusy(key)
    try {
      await apiSend('/api/rh/salary/defaults/', { method: 'POST', json: { department: school, personnelType: item.personnelType, employment: item.employment || '', amount } })
      const what = item.kind === 'hourly' ? (fr ? 'Taux horaire par défaut' : 'Default hourly rate') : (fr ? 'Salaire mensuel par défaut' : 'Default monthly salary')
      notifySuccess(amount
        ? `${what} · ${slotLabel(item, fr)} · ${school} : ${formatMoney(amount, fr)}${item.kind === 'hourly' ? (fr ? ' / heure' : ' / hour') : ''}.`
        : (fr ? `${what} ${slotLabel(item, fr)} retiré.` : `${what} removed.`))
      setDrafts((current) => { const next = { ...current }; delete next[key]; return next })
      onChanged?.()
    } catch (error) {
      notifyError(error.message)
    } finally {
      setBusy('')
    }
  }

  return (
    <details className="panel p-4 sm:p-5">
      <summary className="cursor-pointer text-sm font-bold text-ink">
        {fr ? `Salaires par défaut · ${school}` : `Default salaries · ${school}`}
      </summary>
      <p className="mt-2 text-xs text-muted">
        {fr
          ? `Une valeur par catégorie et par statut. Salaire mensuel : pré-remplit le salaire fixe du mois. Taux horaire : s’applique aux personnes payées à l’heure.${['NCBS', 'NCIIBS', 'NC2BS'].includes(String(school).toUpperCase()) ? ' Les anciens taux horaires de cette école sont conservés, mais ne servent plus au calcul des salaires fixes.' : ''} Les deux restent modifiables pour chaque personne dans le tableau.`
          : `One value per category and status: monthly salary (fixed pay) or hourly rate (hourly pay), editable per person.${['NCBS', 'NCIIBS', 'NC2BS'].includes(String(school).toUpperCase()) ? ' Legacy hourly rates are retained but are no longer used for fixed salary calculations.' : ''}`}
      </p>
      <table className="mt-3 w-full max-w-3xl border-collapse text-left text-xs">
        <thead className="text-[10px] uppercase tracking-wide text-muted">
          <tr><th className="py-2 pr-3">{fr ? 'Catégorie · statut' : 'Category · status'}</th><th className="py-2 pr-3">{fr ? 'Nature' : 'Kind'}</th><th className="py-2 pr-3">{fr ? 'Montant par défaut' : 'Default amount'}</th><th className="py-2 pr-3">{fr ? 'Personnes actives' : 'Active people'}</th>{canManage && <th />}</tr>
        </thead>
        <tbody>
          {defaults.map((item) => {
            const key = slotKey(item)
            const value = drafts[key] ?? item.amount ?? ''
            const changed = String(value) !== String(item.amount ?? '')
            const label = slotLabel(item, fr)
            return (
              <tr key={key} className="border-t border-line/70">
                <td className="py-2 pr-3 font-semibold text-ink">{label}</td>
                <td className="py-2 pr-3 text-muted">{item.kind === 'hourly' ? (fr ? 'Taux horaire' : 'Hourly rate') : (fr ? 'Salaire mensuel' : 'Monthly salary')}</td>
                <td className="py-2 pr-3">{canManage
                  ? <span className="inline-flex items-center gap-1"><input aria-label={fr ? `Montant par défaut ${label}` : `Default amount ${label}`} type="number" min="1" step="0.01" placeholder={fr ? 'Aucun' : 'None'} className="min-h-9 w-40 rounded-lg border border-line bg-white px-2 text-xs font-semibold tabular-nums text-ink" value={value} onChange={(event) => setDrafts((current) => ({ ...current, [key]: event.target.value }))} /><span className="text-muted">{item.kind === 'hourly' ? (fr ? 'FCFA / h' : 'FCFA / h') : (fr ? 'FCFA / mois' : 'FCFA / month')}</span></span>
                  : <span className="tabular-nums">{item.amount ? `${formatMoney(item.amount, fr)}${item.kind === 'hourly' ? ' / h' : ''}` : '—'}</span>}</td>
                <td className="py-2 pr-3 tabular-nums text-muted">{item.staffCount}</td>
                {canManage && <td className="py-2 text-right">
                  <button type="button" className="secondary-button !min-h-8 !px-2 !text-[11px]" aria-label={fr ? `Enregistrer ${label}` : `Save ${label}`} disabled={!changed || Boolean(busy)} onClick={() => save(item)}><Save size={13} />{fr ? 'Enregistrer' : 'Save'}</button>
                </td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </details>
  )
}
