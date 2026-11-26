import { ChevronDown, ChevronUp } from 'lucide-react'

/* Pied de tableau : « Voir plus (N restants) » et « Réduire ». */
export function ShowMore({ pager, fr = true, step = 15 }) {
  if (!pager.remaining && !pager.expanded) return null
  return (
    <div className="show-more">
      <span className="show-more-count">{fr ? `${pager.total - pager.remaining} / ${pager.total} affichés` : `${pager.total - pager.remaining} / ${pager.total} shown`}</span>
      {pager.remaining > 0 && (
        <button type="button" className="secondary-button" onClick={pager.more}>
          <ChevronDown size={15} />{fr ? `Voir plus (${Math.min(step, pager.remaining)} sur ${pager.remaining} restants)` : `Show more (${pager.remaining} left)`}
        </button>
      )}
      {pager.expanded && (
        <button type="button" className="link-button" onClick={pager.reset}><ChevronUp size={14} />{fr ? 'Réduire' : 'Collapse'}</button>
      )}
    </div>
  )
}
