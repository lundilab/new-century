import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ForgotPassword } from '../components/ForgotPassword.jsx'
import { PasswordRequests } from '../components/PasswordRequests.jsx'
import { isWeakCode, randomCode, readResetToken } from '../utils/passwordReset'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
let fetchMock
let statusBody
let requests
beforeEach(() => {
  try { window.localStorage.clear() } catch { /* ignore */ }
  statusBody = { status: 'pending', username: 'awa', createdAt: '2026-10-23T08:00:00Z', decidedAt: null, note: '' }
  requests = [
    { id: 1, username: 'awa', accountFound: true, name: 'Awa Diop', role: 'DRH', active: true, message: 'Je suis à l’accueil', status: 'pending', createdAt: new Date().toISOString(), ip: '192.168.1.20' },
    { id: 2, username: 'inconnu', accountFound: false, name: '', role: null, active: false, message: '', status: 'pending', createdAt: new Date().toISOString() },
  ]
  fetchMock = vi.fn(async (url, init) => {
    if (url === '/api/auth/csrf/') return json({ csrfToken: 'tok' })
    if (url === '/api/auth/password-reset/' && init?.method === 'POST') return json({ token: 'jeton-123', status: 'pending', message: 'ok' }, 201)
    if (url.startsWith('/api/auth/password-reset/status/')) return json(statusBody)
    if (url === '/api/auth/password-reset/requests/') return json({ requests, pending: requests.length })
    if (url.endsWith('/approve/')) {
      const { code } = JSON.parse(init.body)
      requests = requests.filter((item) => item.id !== 1)
      return json({ request: { id: 1, status: 'approved' }, code })
    }
    if (url.endsWith('/reject/')) { requests = requests.filter((item) => item.id !== 1); return json({ request: { id: 1, status: 'rejected' } }) }
    return json({}, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(cleanup)

describe('codes à 4 chiffres', () => {
  it('codes faibles refusés, codes générés valides', () => {
    for (const code of ['0000', '7777', '1234', '4321', '7890', '0123']) expect(isWeakCode(code)).toBe(true)
    for (const code of ['4821', '1357', '9024']) expect(isWeakCode(code)).toBe(false)
    for (let index = 0; index < 50; index += 1) {
      const code = randomCode()
      expect(code).toMatch(/^\d{4}$/)
      expect(isWeakCode(code)).toBe(false)
    }
  })
})

describe('écran « Mot de passe oublié »', () => {
  it('envoie la demande au Fondateur puis affiche le suivi (le lien est mémorisé)', async () => {
    const onBack = vi.fn()
    render(<ForgotPassword fr initialUsername="awa" onBack={onBack} />)
    expect(screen.getByLabelText('Identifiant').value).toBe('awa')
    fireEvent.change(screen.getByLabelText('Message au Fondateur (facultatif)'), { target: { value: 'Bureau 3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer la demande au Fondateur' }))
    expect(await screen.findByText('Demande en attente')).toBeTruthy()
    const post = fetchMock.mock.calls.find(([url, init]) => url === '/api/auth/password-reset/' && init?.method === 'POST')
    expect(JSON.parse(post[1].body)).toEqual({ username: 'awa', school: '', message: 'Bureau 3' })
    expect(post[1].headers['X-CSRFToken']).toBe('tok')
    expect(readResetToken()).toBe('jeton-123')
    fireEvent.click(screen.getByRole('button', { name: 'Retour à la connexion' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('acceptée : le code apparaît, avec copie, échéance et connexion préremplie', async () => {
    window.localStorage.setItem('ncil-reset-token', 'jeton-123')
    statusBody = { ...statusBody, status: 'approved', code: '4821', codeExpiresAt: '2026-10-25T08:00:00Z' }
    const onUseCode = vi.fn()
    render(<ForgotPassword fr onBack={() => {}} onUseCode={onUseCode} />)
    expect(await screen.findByText('Demande acceptée')).toBeTruthy()
    expect(screen.getByLabelText('Code provisoire').textContent).toBe('4821')
    expect(screen.getByText(/Valable jusqu’au/)).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/password-reset/status/?token=jeton-123')
    fireEvent.click(screen.getByRole('button', { name: 'Me connecter avec ce code' }))
    expect(onUseCode).toHaveBeenCalledWith({ username: 'awa', code: '4821' })
  })

  it('en attente : aucun code', async () => {
    window.localStorage.setItem('ncil-reset-token', 'jeton-123')
    render(<ForgotPassword fr onBack={() => {}} />)
    expect(await screen.findByText('Demande en attente')).toBeTruthy()
    expect(screen.queryByLabelText('Code provisoire')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Me connecter avec ce code' })).toBeNull()
  })

  it('refusée : message du Fondateur ; nouvelle demande efface le lien', async () => {
    window.localStorage.setItem('ncil-reset-token', 'jeton-123')
    statusBody = { ...statusBody, status: 'rejected', note: 'Passez me voir' }
    render(<ForgotPassword fr onBack={() => {}} />)
    expect(await screen.findByText('Demande refusée')).toBeTruthy()
    expect(screen.getByText(/Passez me voir/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Nouvelle demande' }))
    expect(screen.getByRole('button', { name: 'Envoyer la demande au Fondateur' })).toBeTruthy()
    expect(readResetToken()).toBe('')
  })

  it('erreur (trop de demandes) affichée', async () => {
    fetchMock.mockImplementation(async (url) => (url === '/api/auth/csrf/' ? json({ csrfToken: 'tok' }) : json({ error: 'Trop de demandes.' }, 429)))
    render(<ForgotPassword fr onBack={() => {}} />)
    fireEvent.change(screen.getByLabelText('Identifiant'), { target: { value: 'awa' } })
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer la demande au Fondateur' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Trop de demandes.')
  })
})

describe('identifiant partagé par plusieurs écoles (ex. « proviseur »)', () => {
  it('la demande peut préciser l’école', async () => {
    render(<ForgotPassword fr initialUsername="proviseur" onBack={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Votre école (facultatif)'), { target: { value: 'NCILII' } })
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer la demande au Fondateur' }))
    await screen.findByText('Demande en attente')
    const post = fetchMock.mock.calls.find(([url, init]) => url === '/api/auth/password-reset/' && init?.method === 'POST')
    expect(JSON.parse(post[1].body)).toEqual({ username: 'proviseur', school: 'NCILII', message: '' })
  })

  it('le Fondateur choisit le compte concerné avant d’autoriser', async () => {
    requests = [{
      id: 1, username: 'proviseur', school: '', accountFound: false, name: '', role: null, active: false, message: '', status: 'pending', createdAt: new Date().toISOString(),
      candidates: [
        { id: 7, name: 'Proviseur NCIL', role: 'Proviseur', schools: ['NCIL'], active: true },
        { id: 8, name: 'Proviseur NCILII', role: 'Proviseur', schools: ['NCILII'], active: true },
      ],
    }]
    render(<PasswordRequests fr />)
    expect(await screen.findByText('2 comptes « proviseur »')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Autoriser' }))
    const dialog = screen.getByRole('dialog')
    const submit = within(dialog).getByRole('button', { name: 'Autoriser avec ce code' })
    expect(submit.disabled).toBe(true)
    fireEvent.click(within(dialog).getByRole('radio', { name: /Proviseur NCILII · Proviseur · NCILII/ }))
    expect(submit.disabled).toBe(false)
    fireEvent.click(submit)
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/approve/'))).toBe(true))
    const approve = fetchMock.mock.calls.find(([url]) => url.endsWith('/approve/'))
    expect(JSON.parse(approve[1].body).userId).toBe(8)
  })
})

describe('Fondateur : demandes en attente', () => {
  it('liste, autorisation avec un code choisi, code affiché une seule fois', async () => {
    const onPending = vi.fn()
    render(<PasswordRequests fr onPendingChange={onPending} />)
    const awa = (await screen.findByText('Awa Diop')).closest('li')
    expect(onPending).toHaveBeenCalledWith(2)
    expect(within(awa).getByText('« Je suis à l’accueil »')).toBeTruthy()
    expect(within(awa).getByText(/depuis 192\.168\.1\.20/)).toBeTruthy()
    // Identifiant inconnu : impossible d'autoriser.
    const unknown = screen.getByText('Identifiant inconnu').closest('li')
    expect(within(unknown).getByRole('button', { name: 'Autoriser' }).disabled).toBe(true)

    fireEvent.click(within(awa).getByRole('button', { name: 'Autoriser' }))
    const dialog = screen.getByRole('dialog', { name: 'Code provisoire' })
    // Avertissement : le code sera visible sur l'appareil qui a fait la demande.
    expect(within(dialog).getByRole('note').textContent).toContain('192.168.1.20')
    const input = within(dialog).getByLabelText('Code à 4 chiffres')
    expect(input.value).toMatch(/^\d{4}$/)
    fireEvent.change(input, { target: { value: '12a34' } })
    expect(input.value).toBe('1234')
    expect(within(dialog).getByText(/trop facile à deviner/)).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Autoriser avec ce code' }).disabled).toBe(true)
    fireEvent.change(input, { target: { value: '4821' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Autoriser avec ce code' }))
    expect(await within(dialog).findByText('4821')).toBeTruthy()
    expect(within(dialog).getByText(/valable 48 h/)).toBeTruthy()
    const post = fetchMock.mock.calls.find(([url]) => url.endsWith('/approve/'))
    expect(JSON.parse(post[1].body)).toEqual({ code: '4821' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'C’est noté' }))
    await waitFor(() => expect(screen.queryByText('Awa Diop')).toBeNull())
  })

  it('refus avec message', async () => {
    render(<PasswordRequests fr />)
    const awa = (await screen.findByText('Awa Diop')).closest('li')
    fireEvent.click(within(awa).getByRole('button', { name: 'Refuser' }))
    fireEvent.change(within(awa).getByLabelText('Message de refus'), { target: { value: 'Passez me voir' } })
    fireEvent.click(within(awa).getAllByRole('button', { name: 'Refuser' }).at(-1))
    await waitFor(() => expect(screen.queryByText('Awa Diop')).toBeNull())
    const post = fetchMock.mock.calls.find(([url]) => url.endsWith('/reject/'))
    expect(JSON.parse(post[1].body)).toEqual({ note: 'Passez me voir' })
  })

  it('rien à traiter : panneau masqué', async () => {
    requests = []
    const { container } = render(<PasswordRequests fr />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await waitFor(() => expect(container.querySelector('.pr-panel')).toBeNull())
  })
})
