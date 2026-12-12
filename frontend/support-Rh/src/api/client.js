/* Client unique de l'API Django : lecture JSON, erreurs lisibles, jeton CSRF.

   - apiGet(url)                       GET, renvoie le JSON
   - apiSend(url, { method, json })    ecriture avec jeton CSRF (corps JSON)
   - apiSend(url, { body: formData })  ecriture multipart (fichiers)
   Une reponse en erreur leve une ApiError au message toujours affichable :
   celui du serveur ({ error }) s'il est sans detail technique (erreurs 4xx),
   sinon un message neutre invitant a actualiser la page (5xx, page HTML,
   reseau coupe) : l'ecran ne parle jamais du serveur ni d'un code d'erreur. */

export class ApiError extends Error {
  constructor(message, status, data = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.data = data
  }
}

/* Le cookie csrftoken est lisible (CSRF_COOKIE_HTTPONLY = False) : pas
   d'aller-retour supplementaire avant chaque ecriture. A defaut (premier
   appel, cookie bloque), le jeton est demande au serveur. */
function readCookie(name) {
  try {
    const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`))
    return match ? decodeURIComponent(match[1]) : ''
  } catch {
    return ''
  }
}

export async function csrfToken() {
  return readCookie('csrftoken') || (await apiGet('/api/auth/csrf/')).csrfToken
}

/* Messages affichés à l'utilisateur : jamais de détail technique (trace, chemin
   de fichier, page HTML, nom de table…). Les erreurs 5xx et les réponses non
   JSON sont toujours remplacées par un message générique ; le message d'une
   erreur 4xx n'est repris que s'il est court et sans contenu technique. */
const STATUS_MESSAGES = {
  0: ['Connexion impossible. Vérifiez votre connexion internet, puis actualisez la page.', 'Connection lost. Check your internet connection, then refresh the page.'],
  400: ['Requête invalide.', 'Invalid request.'],
  401: ['Votre session a expiré. Reconnectez-vous.', 'Your session has expired. Please sign in again.'],
  403: ['Accès refusé.', 'Access denied.'],
  404: ['Élément introuvable.', 'Not found.'],
  408: ['La demande a pris trop de temps. Actualisez la page puis réessayez.', 'The request took too long. Refresh the page and try again.'],
  413: ['Fichier ou données trop volumineux.', 'File or data too large.'],
  429: ['Trop de tentatives. Patientez quelques minutes avant de réessayer.', 'Too many attempts. Wait a few minutes before trying again.'],
}
const TECHNICAL_DETAIL = /<\/?[a-z!]|traceback|errno|exception|file "|\bat [\w.$]+\(|(?:^|[\s'"(])(?:\/[\w.-]+){2,}|[a-z]:\\|\bsql\b|psycopg|django|serveur|server|stack/i
const MAX_MESSAGE_LENGTH = 300
const GATEWAY_STATUSES = new Set([502, 503, 504])

function preferredFrench() {
  try { return window.localStorage.getItem('ncil-language') !== 'en' } catch { return true }
}

// Message neutre : jamais « serveur », ni code d'erreur, ni nom de technologie.
const GENERIC_MESSAGE = [
  'Une erreur est survenue. Actualisez la page puis réessayez ; si cela continue, prévenez l’administrateur.',
  'Something went wrong. Refresh the page and try again; if it keeps happening, contact the administrator.',
]

export function statusMessage(status, fr = preferredFrench()) {
  const known = status < 500 ? STATUS_MESSAGES[status] : null
  return (known || GENERIC_MESSAGE)[fr ? 0 : 1]
}

/* Message du serveur affichable tel quel, ou null s'il contient un détail technique. */
export function safeServerMessage(value) {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  if (!text || text.length > MAX_MESSAGE_LENGTH || TECHNICAL_DETAIL.test(text)) return null
  return text
}

/* JSON de la reponse, ou ApiError. fr : langue des messages génériques ;
   fallback : message si l'erreur 4xx n'en donne pas d'affichable. */
export async function readResponse(response, { fr = preferredFrench(), fallback } = {}) {
  const text = await response.text()
  let data
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    throw new ApiError(statusMessage(response.status, fr), response.status)
  }
  if (!response.ok) {
    // 502/503/504 : service externe indisponible (pointeuse NCSS...) ; son
    // message métier est affiché s'il est sûr. 500 : toujours générique.
    const message = response.status >= 500
      ? (GATEWAY_STATUSES.has(response.status) && safeServerMessage(data?.error)) || statusMessage(response.status, fr)
      : safeServerMessage(data?.error) || fallback || statusMessage(response.status, fr)
    throw new ApiError(message, response.status, data)
  }
  return data
}

/* fetch sans exception technique : réseau coupé / backend arrêté -> ApiError(0). */
async function request(url, init, fr) {
  try {
    return init ? await fetch(url, init) : await fetch(url)
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    throw new ApiError(statusMessage(0, fr ?? preferredFrench()), 0)
  }
}

export async function apiGet(url, options = {}) {
  const { fr, fallback, ...init } = options
  // Sans option : fetch(url) seul, comme un lien (en-tetes par defaut du navigateur).
  const response = await request(url, Object.keys(init).length ? init : undefined, fr)
  return readResponse(response, { fr, fallback })
}

export async function apiSend(url, { method = 'POST', json, body, fr, fallback, headers = {} } = {}) {
  const init = { method, headers: { ...headers, 'X-CSRFToken': await csrfToken() } }
  if (json !== undefined) {
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(json)
  } else if (body !== undefined) {
    init.body = body
  }
  return readResponse(await request(url, init, fr), { fr, fallback })
}
