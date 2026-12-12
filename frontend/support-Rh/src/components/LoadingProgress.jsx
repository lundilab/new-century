/* Indicateur de chargement pour les opérations longues (lecture de la
   pointeuse NCSS, synchronisation, génération de rapports…).

   La durée réelle n'est pas connue : la barre avance selon une durée estimée
   (courbe qui ralentit, plafonnée à 95 %) et affiche le temps écoulé, pour que
   l'utilisateur voie que le travail continue. */
import { useEffect, useState } from 'react'
import { simulatedProgress } from '../utils/loadingProgress'

export function LoadingProgress({ label, estimatedSeconds = 5, hint = '', fr = true, className = '' }) {
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    const started = Date.now()
    const timer = window.setInterval(() => setElapsed((Date.now() - started) / 1000), 250)
    return () => window.clearInterval(timer)
  }, [])

  const percent = simulatedProgress(elapsed, estimatedSeconds)
  const seconds = Math.floor(elapsed)
  return (
    <div className={`grid gap-1.5 rounded-lg border border-emerald-100 bg-emerald-50/60 px-3 py-2.5 ${className}`} role="status" aria-live="polite">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <strong className="text-emerald-900">{label}</strong>
        <span className="tabular-nums text-muted">
          {seconds} s{estimatedSeconds >= 10 ? ` · ${fr ? 'environ' : 'about'} ${Math.round(estimatedSeconds)} s` : ''}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-white ring-1 ring-emerald-100" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out" style={{ width: `${percent}%` }} />
      </div>
      {hint && <small className="text-[11px] text-muted">{hint}</small>}
    </div>
  )
}
