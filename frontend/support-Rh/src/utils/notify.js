/* Notifications globales : tout module annonce « enregistré » via notify(),
   le composant <Toaster /> (rendu par App) les affiche. Decouple : un module
   rendu seul (tests) peut notifier sans Toaster.
   Une action reversible passe { undo } : la notification propose « Annuler ». */
export const NOTIFY_EVENT = 'ncil-notify'
export const DISMISS_EVENT = 'ncil-notify-dismiss'
let lastId = 0

/* Retourne l'identifiant de la notification (pour la fermer avec dismissNotification). */
export function notify(text, tone = 'success', options = {}) {
  if (!text || typeof window === 'undefined') return null
  lastId += 1
  const detail = { id: lastId, text: String(text), tone }
  if (typeof options.undo === 'function') {
    // Un retour en arriere ne s'execute qu'une fois (bouton de la notification ou de l'ecran).
    let done = false
    detail.undo = () => {
      if (done) return undefined
      done = true
      return options.undo()
    }
    detail.undoLabel = options.undoLabel || 'Annuler'
  }
  window.dispatchEvent(new CustomEvent(NOTIFY_EVENT, { detail }))
  return lastId
}

export function dismissNotification(id) {
  if (id && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DISMISS_EVENT, { detail: { id } }))
}

export const notifySuccess = (text, options) => notify(text, 'success', options)
export const notifyError = (text) => notify(text, 'error')

/* Execute un retour en arriere puis confirme (ou signale l'echec). */
export async function runUndo(action, doneText) {
  try {
    await action()
    notify(doneText, 'info')
  } catch (err) {
    notify(err?.message || 'Retour en arrière impossible.', 'error')
  }
}
