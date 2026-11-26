import { useId, useState } from 'react'
import { Check, Copy, Eye, EyeOff, KeyRound, LogOut, ShieldCheck, X } from 'lucide-react'
import { passwordProblems } from '../utils/passwords'
import { apiSend } from '../api/client'
import { Modal } from './Modal'

function SecretInput({ label, value, onChange, autoComplete, autoFocus, fr, invalid, describedBy }) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  const toggle = fr ? (visible ? 'Masquer' : 'Afficher') : (visible ? 'Hide' : 'Show')
  return (
    <div className="pw-field">
      <label htmlFor={id}>{label}</label>
      <div className="pw-input">
        <input id={id} type={visible ? 'text' : 'password'} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={autoComplete} autoFocus={autoFocus} required aria-invalid={invalid || undefined} aria-describedby={describedBy} />
        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setVisible((current) => !current)} aria-label={`${toggle} — ${label}`} aria-pressed={visible}>{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button>
      </div>
    </div>
  )
}

/* Changer son mot de passe : ancien + nouveau (x2). Utilise en fenetre et en ecran obligatoire. */
export function ChangePasswordForm({ fr, username, onDone, onCancel, submitLabel }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const hintId = useId()
  const problems = next ? passwordProblems(next, { current }, fr) : []
  const mismatch = confirm !== '' && confirm !== next
  const ready = current && next && confirm && !problems.length && !mismatch

  async function submit(event) {
    event.preventDefault()
    if (!ready) return
    setBusy(true)
    setError('')
    try {
      const data = await apiSend('/api/auth/password/', { json: { currentPassword: current, newPassword: next } })
      onDone(data.user)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="pw-form" onSubmit={submit} noValidate>
      <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
      <SecretInput fr={fr} label={fr ? 'Mot de passe actuel' : 'Current password'} value={current} onChange={setCurrent} autoComplete="current-password" autoFocus />
      <SecretInput fr={fr} label={fr ? 'Nouveau mot de passe' : 'New password'} value={next} onChange={setNext} autoComplete="new-password" invalid={problems.length > 0} describedBy={hintId} />
      <p id={hintId} className={`pw-hint ${problems.length ? 'pw-hint-bad' : next ? 'pw-hint-ok' : ''}`}>
        {problems.length
          ? (fr ? `À corriger : ${problems.join(', ')}.` : `Fix: ${problems.join(', ')}.`)
          : next ? <><Check size={13} aria-hidden="true" />{fr ? 'Mot de passe valable.' : 'Password OK.'}</> : (fr ? '3 caractères minimum.' : 'At least 3 characters.')}
      </p>
      <SecretInput fr={fr} label={fr ? 'Confirmer le nouveau mot de passe' : 'Confirm new password'} value={confirm} onChange={setConfirm} autoComplete="new-password" invalid={mismatch} />
      {mismatch && <p className="pw-hint pw-hint-bad">{fr ? 'Les deux mots de passe ne correspondent pas.' : 'Passwords do not match.'}</p>}
      {error && <p className="login-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        {onCancel}
        <button className="primary-button" type="submit" disabled={!ready || busy}><KeyRound size={15} />{busy ? '…' : (submitLabel || (fr ? 'Changer le mot de passe' : 'Change password'))}</button>
      </div>
    </form>
  )
}

export function ChangePasswordDialog({ fr, username, onClose, onDone }) {
  return (
    <Modal onClose={onClose} labelledBy="pw-title" className="dialog-panel pw-dialog">
        <div className="dialog-heading">
          <span className="dialog-icon"><KeyRound size={18} /></span>
          <div><h2 id="pw-title">{fr ? 'Changer mon mot de passe' : 'Change my password'}</h2><p>{fr ? 'Vos autres sessions ouvertes seront déconnectées.' : 'Your other sessions will be signed out.'}</p></div>
          <button className="icon-button dialog-close" type="button" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}><X size={18} /></button>
        </div>
        <ChangePasswordForm fr={fr} username={username} onDone={onDone} onCancel={<button className="secondary-button" type="button" onClick={onClose}>{fr ? 'Annuler' : 'Cancel'}</button>} />
    </Modal>
  )
}

/* Ecran obligatoire apres une creation / reinitialisation par un administrateur. */
export function ForcedPasswordScreen({ fr, user, onDone, onLogout }) {
  return (
    <main className="pw-forced">
      <section className="panel pw-forced-panel" aria-labelledby="pw-forced-title">
        <span className="dialog-icon"><ShieldCheck size={20} /></span>
        <h1 id="pw-forced-title">{fr ? `Bienvenue, ${user.name}` : `Welcome, ${user.name}`}</h1>
        <p>{fr ? 'Votre mot de passe actuel est provisoire (créé ou réinitialisé par un administrateur). Choisissez votre mot de passe personnel pour accéder à l’application.' : 'Your password is temporary. Choose your own password to continue.'}</p>
        <ChangePasswordForm
          fr={fr}
          username={user.username}
          onDone={onDone}
          submitLabel={fr ? 'Enregistrer et continuer' : 'Save and continue'}
          onCancel={<button className="secondary-button" type="button" onClick={onLogout}><LogOut size={15} />{fr ? 'Se déconnecter' : 'Sign out'}</button>}
        />
      </section>
    </main>
  )
}

/* Mot de passe provisoire affiche une seule fois apres une reinitialisation. */
export function TemporaryPasswordDialog({ fr, account, password, onClose }) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(password)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <Modal onClose={onClose} closable={false} labelledBy="pw-temp-title" className="dialog-panel pw-dialog">
        <div className="dialog-heading">
          <span className="dialog-icon"><KeyRound size={18} /></span>
          <div><h2 id="pw-temp-title">{fr ? 'Mot de passe provisoire' : 'Temporary password'}</h2><p>{account.name} · @{account.username}</p></div>
        </div>
        <p className="pw-temp" aria-label={fr ? 'Mot de passe provisoire' : 'Temporary password'}><code>{password}</code></p>
        <ul className="pw-temp-notes">
          <li>{fr ? 'Il n’est affiché qu’une seule fois : notez-le ou copiez-le maintenant.' : 'Shown only once: copy it now.'}</li>
          <li>{fr ? 'Remettez-le en main propre à la personne (pas par e-mail en clair).' : 'Hand it over in person.'}</li>
          <li>{fr ? 'Elle devra choisir son propre mot de passe à sa prochaine connexion.' : 'They must choose their own password at next sign-in.'}</li>
        </ul>
        <div className="dialog-actions">
          <button className="secondary-button" type="button" onClick={copy}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? (fr ? 'Copié' : 'Copied') : (fr ? 'Copier' : 'Copy')}</button>
          <button className="primary-button" type="button" onClick={onClose}>{fr ? 'C’est noté' : 'Done'}</button>
        </div>
    </Modal>
  )
}
