import { useEffect, useState } from 'react'
import { ArrowLeft, Check, CheckCircle2, Clock3, Copy, KeyRound, LogIn, RefreshCw, XCircle } from 'lucide-react'
import { readResetToken, storeResetToken } from '../utils/passwordReset'
import { apiGet, apiSend } from '../api/client'
import { OFFICIAL_DEPARTMENTS } from '../utils/school'


const STATUS = {
  pending: { icon: Clock3, tone: 'pending', fr: ['Demande en attente', 'Le Fondateur n’a pas encore traité votre demande. Revenez consulter ce lien un peu plus tard.'], en: ['Pending', 'The Founder has not handled your request yet.'] },
  approved: { icon: CheckCircle2, tone: 'ok', fr: ['Demande acceptée', 'Connectez-vous avec votre identifiant et ce code provisoire, puis choisissez votre nouveau mot de passe.'], en: ['Approved', 'Sign in with your username and this temporary code, then choose a new password.'] },
  used: { icon: CheckCircle2, tone: 'ok', fr: ['Code utilisé', 'Votre code a servi à vous connecter. Si vous avez de nouveau oublié votre mot de passe, faites une nouvelle demande.'], en: ['Code used', 'Your code was used to sign in.'] },
  rejected: { icon: XCircle, tone: 'bad', fr: ['Demande refusée', 'Adressez-vous directement au Fondateur.'], en: ['Rejected', 'Please contact the Founder directly.'] },
  expired: { icon: XCircle, tone: 'bad', fr: ['Code expiré ou annulé', 'Le code n’est plus valable (délai dépassé ou trop d’essais). Faites une nouvelle demande.'], en: ['Expired', 'The code is no longer valid. Make a new request.'] },
}

/* Code provisoire en grand, avec copie et echeance. */
function CodeBox({ fr, code, expiresAt }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try { await navigator.clipboard.writeText(code); setCopied(true) } catch { setCopied(false) }
  }
  return (
    <div className="fp-code">
      <span>{fr ? 'Votre code provisoire' : 'Your temporary code'}</span>
      <code aria-label={fr ? 'Code provisoire' : 'Temporary code'}>{code}</code>
      <button type="button" className="link-button" onClick={copy}>{copied ? <Check size={13} /> : <Copy size={13} />}{copied ? (fr ? 'Copié' : 'Copied') : (fr ? 'Copier' : 'Copy')}</button>
      {expiresAt && <small>{fr ? 'Valable jusqu’au' : 'Valid until'} {new Date(expiresAt).toLocaleString(fr ? 'fr-FR' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })} · {fr ? '5 essais au maximum' : '5 attempts max'}</small>}
    </div>
  )
}

/* Suivi d'une demande (lien « Consulter ma demande ») : statut, et le code une fois accepte. */
function RequestStatus({ fr, token, onNew, onUseCode }) {
  const [state, setState] = useState({ loading: true, data: null, error: '' })
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let cancelled = false
    apiGet(`/api/auth/password-reset/status/?token=${encodeURIComponent(token)}`)
      .then((data) => { if (!cancelled) setState({ loading: false, data, error: '' }) })
      .catch((err) => { if (!cancelled) setState({ loading: false, data: null, error: err.message }) })
    return () => { cancelled = true }
  }, [token, reload])

  if (state.loading) return <p className="fp-muted">{fr ? 'Chargement…' : 'Loading…'}</p>
  if (state.error) return <p className="login-error" role="alert">{state.error}</p>
  const meta = STATUS[state.data.status] || STATUS.pending
  const [title, text] = fr ? meta.fr : meta.en
  const Icon = meta.icon
  const done = ['used', 'rejected', 'expired'].includes(state.data.status)
  return (
    <div className={`fp-status fp-status-${meta.tone}`} role="status">
      <Icon size={20} aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        <p>{text}</p>
        {state.data.code && <CodeBox fr={fr} code={state.data.code} expiresAt={state.data.codeExpiresAt} />}
        {state.data.code && (
          <button type="button" className="login-submit fp-use-code" onClick={() => onUseCode({ username: state.data.username, code: state.data.code })}>
            {fr ? 'Me connecter avec ce code' : 'Sign in with this code'}<LogIn size={16} />
          </button>
        )}
        {state.data.note && <p className="fp-note">{fr ? 'Message du Fondateur' : 'Founder’s note'} : {state.data.note}</p>}
        <small>@{state.data.username} · {fr ? 'demandé le' : 'requested on'} {new Date(state.data.createdAt).toLocaleString(fr ? 'fr-FR' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })}</small>
      </div>
      <div className="fp-status-actions">
        {!done && <button type="button" className="link-button" onClick={() => setReload((value) => value + 1)}><RefreshCw size={13} />{fr ? 'Actualiser' : 'Refresh'}</button>}
        {done && <button type="button" className="link-button" onClick={onNew}>{fr ? 'Nouvelle demande' : 'New request'}</button>}
      </div>
    </div>
  )
}

/* Ecran « Mot de passe oublie » : demande au Fondateur puis suivi. */
export function ForgotPassword({ fr, initialUsername = '', onBack, onUseCode = onBack }) {
  const [token, setToken] = useState(readResetToken)
  const [mode, setMode] = useState(() => (readResetToken() ? 'status' : 'form'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    const form = event.currentTarget
    setBusy(true)
    setError('')
    try {
      const data = await apiSend('/api/auth/password-reset/', { json: { username: form.elements.username.value, school: form.elements.school.value, message: form.elements.message.value } })
      storeResetToken(data.token)
      setToken(data.token)
      setMode('status')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  function newRequest() {
    storeResetToken('')
    setToken('')
    setMode('form')
  }

  return (
    <div className="login-form fp-panel">
      <button type="button" className="link-button fp-back" onClick={() => onBack()}><ArrowLeft size={14} />{fr ? 'Retour à la connexion' : 'Back to sign in'}</button>
      <span className="login-lock"><KeyRound size={19} /></span>
      <h2>{fr ? 'Mot de passe oublié' : 'Forgot password'}</h2>
      {mode === 'form' ? (
        <form className="fp-form" onSubmit={submit}>
          <p>{fr ? 'Votre demande est envoyée au Fondateur. S’il l’accepte, votre code provisoire à 4 chiffres apparaît ici, dans « Consulter ma demande au Fondateur ».' : 'Your request goes to the Founder; once approved, your 4-digit code appears here.'}</p>
          <label className="login-field"><span>{fr ? 'Identifiant' : 'Username'}</span><input name="username" autoComplete="username" defaultValue={initialUsername} required autoFocus /></label>
          {/* Un identifiant comme « proviseur » peut exister dans plusieurs écoles. */}
          <label className="login-field"><span>{fr ? 'Votre école (facultatif)' : 'Your school (optional)'}</span>
            <select name="school" defaultValue="">
              <option value="">{fr ? 'Non précisée' : 'Not specified'}</option>
              {OFFICIAL_DEPARTMENTS.map(({ code }) => <option key={code} value={code}>{code}</option>)}
            </select>
          </label>
          <label className="login-field"><span>{fr ? 'Message au Fondateur (facultatif)' : 'Message (optional)'}</span><textarea name="message" rows={3} maxLength={300} placeholder={fr ? 'Ex : je suis à l’accueil jusqu’à 16 h' : 'e.g. where to find you'} /></label>
          {error && <p className="login-error" role="alert">{error}</p>}
          <button className="login-submit" type="submit" disabled={busy}>{busy ? (fr ? 'Envoi…' : 'Sending…') : (fr ? 'Envoyer la demande au Fondateur' : 'Send to the Founder')}</button>
        </form>
      ) : (
        <>
          <p>{fr ? 'Suivi de votre demande au Fondateur. Ce lien reste disponible sur cet appareil depuis l’écran de connexion.' : 'Your request status. This link stays available on this device.'}</p>
          <RequestStatus fr={fr} token={token} onNew={newRequest} onUseCode={onUseCode} />
        </>
      )}
    </div>
  )
}
