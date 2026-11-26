import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'
import { DISMISS_EVENT, NOTIFY_EVENT } from '../utils/notify'

const DURATION = { success: 4500, info: 4500, error: 8000 }
// Le temps de changer d'avis : une notification avec « Annuler » reste plus longtemps.
const UNDO_DURATION = 10000
const ICONS = { success: CheckCircle2, error: AlertTriangle, info: Info }

/* Pile de notifications (en bas a droite ; pleine largeur sur telephone). */
export function Toaster({ fr = true }) {
  const [toasts, setToasts] = useState([])
  const timers = useRef(new Map())
  const nextId = useRef(0)

  useEffect(() => {
    const currentTimers = timers.current
    function onNotify(event) {
      nextId.current += 1
      const { text, tone = 'success', undo, undoLabel } = event.detail || {}
      const id = event.detail?.id ?? `local-${nextId.current}`
      setToasts((list) => [...list.filter((item) => item.text !== text), { id, text, tone, undo, undoLabel }].slice(-4))
      currentTimers.set(id, window.setTimeout(() => dismiss(id), undo ? UNDO_DURATION : (DURATION[tone] ?? 4500)))
    }
    function onDismiss(event) { dismiss(event.detail?.id) }
    window.addEventListener(NOTIFY_EVENT, onNotify)
    window.addEventListener(DISMISS_EVENT, onDismiss)
    return () => {
      window.removeEventListener(NOTIFY_EVENT, onNotify)
      window.removeEventListener(DISMISS_EVENT, onDismiss)
      currentTimers.forEach((timer) => window.clearTimeout(timer))
      currentTimers.clear()
    }
  }, [])

  function dismiss(id) {
    window.clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    setToasts((list) => list.filter((item) => item.id !== id))
  }

  return (
    <div className="toaster" aria-live="polite" aria-relevant="additions">
      {toasts.map((toast) => {
        const Icon = ICONS[toast.tone] || Info
        return (
          <div key={toast.id} className={`toast toast-${toast.tone}`} role={toast.tone === 'error' ? 'alert' : 'status'}>
            <Icon size={17} aria-hidden="true" />
            <span>{toast.text}</span>
            {toast.undo && <button type="button" className="toast-undo" onClick={() => { dismiss(toast.id); toast.undo() }}>{toast.undoLabel}</button>}
            <button type="button" className="toast-close" aria-label={fr ? 'Fermer la notification' : 'Dismiss'} onClick={() => dismiss(toast.id)}><X size={14} /></button>
          </div>
        )
      })}
    </div>
  )
}
