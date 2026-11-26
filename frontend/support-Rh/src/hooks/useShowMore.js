import { useState } from 'react'

/* Pagination « Voir plus » : affiche `step` lignes de plus a chaque clic.
   La remise a zero suit `resetKey` (filtre, semaine…) sans effet de bord. */
export function useShowMore(items, step = 15, resetKey = '') {
  const [state, setState] = useState({ key: resetKey, count: step })
  const count = state.key === resetKey ? state.count : step
  return {
    visible: items.slice(0, count),
    remaining: Math.max(items.length - count, 0),
    total: items.length,
    more: () => setState({ key: resetKey, count: count + step }),
    reset: () => setState({ key: resetKey, count: step }),
    expanded: count > step,
  }
}
