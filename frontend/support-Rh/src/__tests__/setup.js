/* Preparation commune des tests : jsdom n'implemente ni le defilement ni
   l'impression ; on les neutralise pour garder une sortie de test lisible. */
window.scrollTo = () => {}

const createElement = document.createElement.bind(document)
document.createElement = (tag, options) => {
  const element = createElement(tag, options)
  if (String(tag).toLowerCase() === 'iframe') {
    // Fenetre d'impression : focus() et print() deviennent sans effet.
    element.addEventListener('load', () => {
      const win = element.contentWindow
      if (win) {
        win.focus = () => {}
        win.print = () => {}
      }
    }, { capture: true })
  }
  return element
}

/* findBy* / waitFor : 1 s par défaut ne suffit pas quand toute la suite
   tourne en parallèle sur une machine chargée (faux échecs aléatoires). */
import { configure } from '@testing-library/react'

configure({ asyncUtilTimeout: 5000 })
