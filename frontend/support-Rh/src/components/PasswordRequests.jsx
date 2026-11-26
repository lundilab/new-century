import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, KeyRound, RefreshCw, ShieldAlert, X } from 'lucide-react'
import { notifyError, notifySuccess } from '../utils/notify'
import { apiGet, apiSend } from '../api/client'
import { isWeakCode as isWeak, randomCode } from '../utils/passwordReset'
import { Modal } from './Modal'

function call(url, method = 'GET', body) {
  return method === 'GET' ? apiGet(url) : apiSend(url, { method, json: body || {} })
}

function since(iso, fr) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  if (minutes < 60) return fr ? `il y a ${minutes} min` : `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? (fr ? `il y a ${hours} h` : `${hours} h ago`) : new Date(iso).toLocaleDateString(fr ? 'fr-FR' : 'en-GB')
}

/* Le Fondateur choisit le code (propose au hasard), puis le voit une seule fois. */
function ApproveDialog({ fr, item, onClose, onDone }) {
  const [code, setCode] = useState(randomCode)
  // Identifiant partagé par plusieurs écoles : le Fondateur choisit le compte.
  const [userId, setUserId] = useState(null)
  const needsAccount = item.candidates?.length > 1
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [copied, setCopied] = useState(false)
  const valid = /^\d{4}$/.test(code) && !isWeak(code)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const data = await call(`/api/auth/password-reset/requests/${item.id}/approve/`, 'POST', needsAccount ? { code, userId } : { code })
      setResult(data)
      onDone(data.request)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    try { await navigator.clipboard.writeText(result.code); setCopied(true) } catch { setCopied(false) }
  }

  return (
    <Modal onClose={onClose} closable={!result} labelledBy="pr-title" className="dialog-panel pw-dialog">
        <div className="dialog-heading">
          <span className="dialog-icon"><KeyRound size={18} /></span>
          <div><h2 id="pr-title">{fr ? 'Code provisoire' : 'Temporary code'}</h2><p>{item.name || item.username} · @{item.username}{item.role ? ` · ${item.role}` : ''}</p></div>
          {!result && <button className="icon-button dialog-close" type="button" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}><X size={18} /></button>}
        </div>
        {!result ? (
          <form className="pr-form" onSubmit={submit}>
            {needsAccount && (
              <fieldset className="pr-accounts">
                <legend>{fr ? `Plusieurs comptes « ${item.username} »${item.school ? '' : ' (école non précisée)'} : lequel ?` : 'Several accounts: which one?'}</legend>
                {item.candidates.map((account) => (
                  <label key={account.id}>
                    <input type="radio" name="account" value={account.id} checked={userId === account.id} disabled={!account.active} onChange={() => setUserId(account.id)} />
                    <span>{account.name}{account.role ? ` · ${account.role}` : ''} · {account.schools.join(', ') || (fr ? 'toutes les écoles' : 'all schools')}{account.active ? '' : (fr ? ' · désactivé' : ' · disabled')}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <label className="pr-code-field">
              <span>{fr ? 'Code à 4 chiffres' : '4-digit code'}</span>
              <input value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" autoComplete="off" maxLength={4} aria-describedby="pr-code-help" autoFocus />
            </label>
            <button type="button" className="link-button" onClick={() => setCode(randomCode())}><RefreshCw size={13} />{fr ? 'Autre code' : 'Another code'}</button>
            <p id="pr-code-help" className={`pr-help ${code.length === 4 && !valid ? 'pr-help-bad' : ''}`}>
              {code.length === 4 && !valid
                ? (fr ? 'Code trop facile à deviner (0000, 1234…) : choisissez-en un autre.' : 'Too easy to guess.')
                : (fr ? 'Proposé au hasard ; vous pouvez le modifier. L’ancien mot de passe ne fonctionnera plus.' : 'Random suggestion; you can change it.')}
            </p>
            <p className="pr-warning" role="note">{fr
              ? `Le code s’affichera sur l’appareil qui a fait la demande${item.ip ? ` (adresse ${item.ip})` : ''}. Assurez-vous que c’est bien ${item.name || item.username} qui la demande.`
              : 'The code will be shown on the requesting device: make sure it is really this person.'}</p>
            {error && <p className="login-error" role="alert">{error}</p>}
            <div className="dialog-actions">
              <button className="secondary-button" type="button" onClick={onClose}>{fr ? 'Annuler' : 'Cancel'}</button>
              <button className="primary-button" type="submit" disabled={!valid || busy || (needsAccount && !userId)}>{busy ? '…' : (fr ? 'Autoriser avec ce code' : 'Approve with this code')}</button>
            </div>
          </form>
        ) : (
          <>
            <p className="pw-temp" aria-label={fr ? 'Code provisoire' : 'Temporary code'}><code>{result.code}</code></p>
            <ul className="pw-temp-notes">
              <li>{fr ? 'Il s’affiche aussi dans « Consulter ma demande au Fondateur » sur l’appareil de la personne.' : 'It is also shown on the person’s request page.'}</li>
              <li>{fr ? 'Il est valable 48 h et annulé après 5 essais erronés.' : 'Valid 48 h, cancelled after 5 wrong attempts.'}</li>
              <li>{fr ? 'À la connexion, elle devra choisir son propre mot de passe.' : 'They must choose their own password at sign-in.'}</li>
            </ul>
            <div className="dialog-actions">
              <button className="secondary-button" type="button" onClick={copy}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? (fr ? 'Copié' : 'Copied') : (fr ? 'Copier' : 'Copy')}</button>
              <button className="primary-button" type="button" onClick={onClose}>{fr ? 'C’est noté' : 'Done'}</button>
            </div>
          </>
        )}
    </Modal>
  )
}

/* Module Comptes (Fondateur) : demandes « mot de passe oublie ». */
export function PasswordRequests({ fr, onPendingChange }) {
  const [state, setState] = useState({ loading: true, items: [], error: '' })
  const [approving, setApproving] = useState(null)
  const [rejecting, setRejecting] = useState(null)
  const [note, setNote] = useState('')

  const load = useCallback(() => {
    call('/api/auth/password-reset/requests/')
      .then((data) => {
        setState({ loading: false, items: data.requests, error: '' })
        onPendingChange?.(data.pending)
      })
      .catch((err) => setState({ loading: false, items: [], error: err.message }))
  }, [onPendingChange])

  useEffect(() => { load() }, [load])

  async function reject(item) {
    try {
      await call(`/api/auth/password-reset/requests/${item.id}/reject/`, 'POST', { note })
      notifySuccess(fr ? `Demande de @${item.username} refusée.` : 'Request rejected.')
      setRejecting(null)
      setNote('')
      load()
    } catch (err) {
      notifyError(err.message)
    }
  }

  if (!state.loading && !state.error && !state.items.length) return null
  return (
    <section className="panel pr-panel" aria-labelledby="pr-panel-title">
      <div className="panel-heading">
        <div>
          <h2 id="pr-panel-title"><ShieldAlert size={16} aria-hidden="true" /> {fr ? 'Demandes « mot de passe oublié »' : 'Forgotten password requests'} {state.items.length > 0 && <span className="pr-count">{state.items.length}</span>}</h2>
          <p>{fr ? 'Vérifiez l’identité de la personne avant d’autoriser : le code lui donne accès à son compte.' : 'Check identity before approving.'}</p>
        </div>
      </div>
      {state.error && <p className="app-error" role="alert">{state.error}</p>}
      <ul className="pr-list">
        {state.items.map((item) => (
          <li key={item.id} className="pr-item">
            <div className="pr-who">
              <strong>{item.accountFound ? (item.name || item.username) : item.candidates?.length > 1 ? (fr ? `${item.candidates.length} comptes « ${item.username} »` : `${item.candidates.length} accounts`) : (fr ? 'Identifiant inconnu' : 'Unknown username')}</strong>
              <small>@{item.username}{item.school ? ` · ${item.school}` : ''}{item.role ? ` · ${item.role}` : ''}{item.accountFound && !item.active ? (fr ? ' · compte désactivé' : ' · disabled') : ''} · {since(item.createdAt, fr)}{item.ip ? ` · ${fr ? 'depuis' : 'from'} ${item.ip}` : ''}</small>
              {item.message && <p className="pr-message">« {item.message} »</p>}
            </div>
            {rejecting === item.id ? (
              <div className="pr-reject">
                <input value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} placeholder={fr ? 'Message (facultatif) : ex. passez me voir' : 'Optional note'} aria-label={fr ? 'Message de refus' : 'Rejection note'} />
                <button type="button" className="secondary-button" onClick={() => { setRejecting(null); setNote('') }}>{fr ? 'Annuler' : 'Cancel'}</button>
                <button type="button" className="danger-button" onClick={() => reject(item)}>{fr ? 'Refuser' : 'Reject'}</button>
              </div>
            ) : (
              <div className="pr-actions">
                <button type="button" className="secondary-button" onClick={() => setRejecting(item.id)}>{fr ? 'Refuser' : 'Reject'}</button>
                <button type="button" className="primary-button" disabled={item.candidates?.length > 1 ? false : (!item.accountFound || !item.active)} onClick={() => setApproving(item)}><KeyRound size={14} />{fr ? 'Autoriser' : 'Approve'}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {approving && <ApproveDialog fr={fr} item={approving} onClose={() => { setApproving(null); load() }} onDone={() => notifySuccess(fr ? `Code provisoire défini pour @${approving.username}.` : 'Temporary code set.')} />}
    </section>
  )
}
