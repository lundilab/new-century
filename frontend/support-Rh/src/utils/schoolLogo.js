/* Logo imprimé sur les documents (rapport PDF). Un seul logo fourni pour
   l'instant (New Century Institute of Learning) : il sert à toutes les écoles.
   Pour un logo propre à une école, ajouter le fichier dans assets/ et l'entrée
   ici (ex. NCBS: ncbsLogo). */
import ncilLogo from '../assets/ncil-logo.png'

const SCHOOL_LOGOS = { NCIL: ncilLogo }

export function schoolLogoUrl(school) {
  return SCHOOL_LOGOS[school] || ncilLogo
}
