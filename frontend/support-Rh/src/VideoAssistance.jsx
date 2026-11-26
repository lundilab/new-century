import { Video } from 'lucide-react'

/* Module Video assistance (27/10/2026) : remplace Performance, contenu a venir. */
export function VideoAssistanceView({ language }) {
  const fr = language === 'fr'
  return (
    <section className="panel video-module">
      <div className="accounts-empty">
        <Video size={28} aria-hidden="true" />
        <p>{fr ? 'Module Vidéo assistance : contenu à venir.' : 'Video assistance module: coming soon.'}</p>
      </div>
    </section>
  )
}
