import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, apiGet, apiSend, safeServerMessage } from '../api/client'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status })

function clearCsrfCookie() {
  document.cookie = 'csrftoken=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
}

describe('client API', () => {
  afterEach(clearCsrfCookie)

  it('GET : fetch(url) seul et JSON renvoye', async () => {
    const fetchMock = vi.fn(async () => json({ ok: 1 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await apiGet('/api/rh/staff/')).toEqual({ ok: 1 })
    expect(fetchMock).toHaveBeenCalledWith('/api/rh/staff/')
  })

  it('ecriture : jeton lu dans le cookie, sans aller-retour /csrf/', async () => {
    document.cookie = 'csrftoken=depuis-cookie; path=/'
    const fetchMock = vi.fn(async () => json({ saved: true }))
    vi.stubGlobal('fetch', fetchMock)
    await apiSend('/api/rh/bonuses/', { json: { a: 1 } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/rh/bonuses/')
    expect(init).toMatchObject({ method: 'POST', body: '{"a":1}', headers: { 'X-CSRFToken': 'depuis-cookie', 'Content-Type': 'application/json' } })
  })

  it('ecriture sans cookie : le jeton est demande au serveur', async () => {
    const fetchMock = vi.fn(async (url) => (url === '/api/auth/csrf/' ? json({ csrfToken: 'tok' }) : json({})))
    vi.stubGlobal('fetch', fetchMock)
    await apiSend('/api/rh/irregularities/', { method: 'DELETE', json: { id: 3 } })
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/csrf/', '/api/rh/irregularities/'])
    expect(fetchMock.mock.calls[1][1].headers['X-CSRFToken']).toBe('tok')
  })

  it('multipart : le navigateur fixe lui-meme le Content-Type', async () => {
    document.cookie = 'csrftoken=c; path=/'
    const fetchMock = vi.fn(async () => json({}))
    vi.stubGlobal('fetch', fetchMock)
    const form = new FormData()
    await apiSend('/api/rh/timetable/replace/', { body: form })
    const { headers, body } = fetchMock.mock.calls[0][1]
    expect(body).toBe(form)
    expect(headers['Content-Type']).toBeUndefined()
  })

  it('erreur JSON : message du serveur, statut conserve', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'Accès refusé.' }, 403)))
    const error = await apiGet('/api/rh/staff/').catch((err) => err)
    expect(error).toBeInstanceOf(ApiError)
    expect([error.message, error.status]).toEqual(['Accès refusé.', 403])
  })

  it('erreur sans message : repli fourni, sinon message lisible selon le statut', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({}, 400)))
    await expect(apiGet('/x', { fallback: 'La connexion a échoué.' })).rejects.toThrow('La connexion a échoué.')
    await expect(apiGet('/x')).rejects.toThrow('Requête invalide.')
  })

  it('page HTML (erreur 500, backend arrete) : message lisible', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Traceback</html>', { status: 500 })))
    await expect(apiGet('/x')).rejects.toThrow(/^Une erreur est survenue\. Actualisez la page/)
    await expect(apiGet('/x', { fr: false })).rejects.toThrow(/^Something went wrong\. Refresh the page/)
  })

  it('erreur 500 en JSON : jamais le texte technique du serveur', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'relation "accounts_staff" does not exist' }, 500)))
    const error = await apiGet('/x').catch((err) => err)
    expect(error.message).toMatch(/^Une erreur est survenue\. Actualisez la page/)
    expect(error.message).not.toMatch(/accounts_staff|serveur|500/)
  })

  it('erreur 4xx avec détail technique (chemin, trace) : message générique', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: "[Errno 2] No such file or directory: '/srv/ncil/DATA/lundi.xlsx'" }, 404)))
    await expect(apiGet('/x')).rejects.toThrow('Élément introuvable.')
  })

  it('réseau coupé ou backend arrêté : message clair, statut 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const error = await apiGet('/x').catch((err) => err)
    expect([error.message, error.status]).toEqual(['Connexion impossible. Vérifiez votre connexion internet, puis actualisez la page.', 0])
  })

  it('pointeuse indisponible (502 JSON) : message métier affiché', async () => {
    const text = 'La pointeuse NCSS ne répond pas pour le moment (réseau ou service indisponible). Réessayez dans quelques minutes.'
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: text }, 502)))
    await expect(apiGet('/x')).rejects.toThrow(text)
  })

  it('requête annulée : AbortError transmise telle quelle', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('aborted', 'AbortError') }))
    await expect(apiGet('/x', { signal: new AbortController().signal })).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('aucun message ne parle du serveur ni d’un code d’erreur', async () => {
    for (const status of [500, 502, 503, 504, 418]) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad Gateway</html>', { status })))
      const error = await apiGet('/x').catch((err) => err)
      expect(error.message).not.toMatch(/serveur|server|django|\d{3}/i)
    }
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'Erreur interne du serveur.' }, 400)))
    await expect(apiGet('/x')).rejects.toThrow('Requête invalide.')
  })

  it('messages métier conservés, contenu technique refusé', () => {
    expect(safeServerMessage('La date 05/10/2026 est hors du mois importé.')).toBe('La date 05/10/2026 est hors du mois importé.')
    expect(safeServerMessage('<script>alert(1)</script>')).toBeNull()
    expect(safeServerMessage('Traceback (most recent call last)')).toBeNull()
    expect(safeServerMessage('x'.repeat(400))).toBeNull()
    expect(safeServerMessage({ error: 'objet' })).toBeNull()
  })
})
