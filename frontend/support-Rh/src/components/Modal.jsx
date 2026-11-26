import { useEffect, useRef, useState } from 'react'

/* Fenetre modale commune : fond cliquable, Echap, focus.

   - Echap et clic sur le fond ferment la fenetre (sauf closable = false,
     ex. enregistrement en cours ou mot de passe a noter).
   - Fenetres empilees : seule celle du dessus reagit a Echap.
   - A l'ouverture, le focus entre dans la fenetre (champ autoFocus, sinon
     premier element focusable) ; Tab reste a l'interieur ; a la fermeture,
     il revient a l'element qui l'avait ouverte. */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
const openModals = []

export function Modal({ onClose, closable = true, labelledBy, role = 'dialog', className = 'dialog-panel', backdropClassName = 'modal-backdrop', children }) {
  const panelRef = useRef(null)
  // Element actif au premier rendu (bouton d'ouverture) : lu avant qu'un champ
  // autoFocus de la fenetre ne prenne le focus.
  const [opener] = useState(() => document.activeElement)
  // Valeurs les plus recentes, lues par les ecouteurs installes une seule fois.
  const latest = useRef({ onClose, closable })
  useEffect(() => { latest.current = { onClose, closable } })

  useEffect(() => {
    const panel = panelRef.current
    const token = {}
    openModals.push(token)
    if (!panel.contains(document.activeElement)) (panel.querySelector(FOCUSABLE) || panel).focus()

    function onKeyDown(event) {
      if (openModals.at(-1) !== token) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        if (latest.current.closable) latest.current.onClose()
      } else if (event.key === 'Tab') {
        const items = [...panel.querySelectorAll(FOCUSABLE)].filter((item) => item.offsetParent !== null || item === document.activeElement)
        if (!items.length) return
        const first = items[0]
        const last = items.at(-1)
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      openModals.splice(openModals.indexOf(token), 1)
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [opener])

  return (
    <div className={backdropClassName} onMouseDown={(event) => { if (event.target === event.currentTarget && closable) onClose() }}>
      <section ref={panelRef} tabIndex={-1} className={className} role={role} aria-modal="true" aria-labelledby={labelledBy}>
        {children}
      </section>
    </div>
  )
}
