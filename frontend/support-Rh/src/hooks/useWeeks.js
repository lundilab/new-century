import { useEffect, useState } from 'react'
import { apiGet } from '../api/client'

/* Releve actif de l'ecole decoupe par semaine.
   module : 'attendance' (Pointages) ou 'irregularities' (Irregularites). */
export function useWeeks(module, school, month, reloadKey = 0, personnelType = 'collaborator') {
  const requestKey = `${module}|${school}|${month}|${reloadKey}|${personnelType}`
  const dataScope = `${module}|${school}|${month}|${personnelType}`
  const [state, setState] = useState({ key: '', scope: '', data: null, error: '' })

  useEffect(() => {
    if (!school) return undefined
    let cancelled = false
    const params = new URLSearchParams({ school })
    if (month) params.set('month', month)
    if (personnelType && personnelType !== 'collaborator') params.set('personnelType', personnelType)
    apiGet(`/api/rh/${module}/weeks/?${params}`)
      .then((data) => { if (!cancelled) setState({ key: requestKey, scope: dataScope, data, error: '' }) })
      .catch((err) => { if (!cancelled) setState({ key: requestKey, scope: dataScope, data: null, error: err.message }) })
    return () => { cancelled = true }
  }, [module, school, month, personnelType, requestKey, dataScope])

  const loading = Boolean(school) && state.key !== requestKey
  // Garder les données pendant un rechargement du même relevé, sans exposer
  // celles d'une autre école, d'un mois ou d'une catégorie.
  return {
    data: state.key === requestKey || state.scope === dataScope ? state.data : null,
    loading,
    error: state.key === requestKey ? state.error : '',
  }
}

/* Semaine a afficher par defaut : la derniere semaine evaluee (complete ou en cours). */
export function defaultWeek(weeks) {
  const evaluated = weeks.filter((week) => week.state !== 'upcoming')
  return (evaluated.at(-1) || weeks[0])?.index ?? 1
}
