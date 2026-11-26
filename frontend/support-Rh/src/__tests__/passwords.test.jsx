import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChangePasswordForm, TemporaryPasswordDialog } from '../components/PasswordDialogs.jsx'
import { generateTemporaryPassword, passwordProblems } from '../utils/passwords'

afterEach(cleanup)

describe('Mot de passe provisoire', () => {
  it('4 groupes sans caractère ambigu, avec majuscule, minuscule et chiffre', () => {
    for (let i = 0; i < 50; i += 1) {
      const value = generateTemporaryPassword()
      expect(value).toMatch(/^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/)
      expect(value).not.toMatch(/[01OIl]/)
      expect(value).toMatch(/[A-Z]/)
      expect(value).toMatch(/[a-z]/)
      expect(value).toMatch(/[2-9]/)
      expect(passwordProblems(value)).toEqual([])
    }
  })

  it('utilise la source aléatoire cryptographique', () => {
    const source = vi.fn((count) => Uint32Array.from({ length: count }, (_, i) => i * 7))
    expect(generateTemporaryPassword(source)).toBe(generateTemporaryPassword(source))
    expect(source).toHaveBeenCalledWith(16)
  })

  it('contrôles avant envoi', () => {
    expect(passwordProblems('ab')).toEqual(['au moins 3 caractères'])
    expect(passwordProblems('1234')).toEqual([])
    expect(passwordProblems('abcd')).toEqual([])
    expect(passwordProblems('Secret-2026!!', { current: 'Secret-2026!!' })).toEqual(['différent de l’actuel'])
  })
})

describe('Changer son mot de passe', () => {
  it('vérifie la confirmation puis envoie l’ancien et le nouveau', async () => {
    const fetchMock = vi.fn(async (url) => new Response(JSON.stringify(url === '/api/auth/csrf/' ? { csrfToken: 'tok' } : { user: { id: 2, mustChangePassword: false } })))
    vi.stubGlobal('fetch', fetchMock)
    const onDone = vi.fn()
    render(<ChangePasswordForm fr username="awa" onDone={onDone} />)
    const button = screen.getByRole('button', { name: 'Changer le mot de passe' })
    fireEvent.change(screen.getByLabelText('Mot de passe actuel'), { target: { value: 'Ancien-Secret-26' } })
    fireEvent.change(screen.getByLabelText('Nouveau mot de passe'), { target: { value: 'ab' } })
    expect(screen.getByText('À corriger : au moins 3 caractères.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Nouveau mot de passe'), { target: { value: 'Nouveau-Secret-26' } })
    fireEvent.change(screen.getByLabelText('Confirmer le nouveau mot de passe'), { target: { value: 'Nouveau-Secret-2' } })
    expect(screen.getByText('Les deux mots de passe ne correspondent pas.')).toBeTruthy()
    expect(button.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Confirmer le nouveau mot de passe'), { target: { value: 'Nouveau-Secret-26' } })
    expect(button.disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Afficher — Nouveau mot de passe' }))
    expect(screen.getByLabelText('Nouveau mot de passe').type).toBe('text')
    fireEvent.click(button)
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ id: 2, mustChangePassword: false }))
    const post = fetchMock.mock.calls.find(([url]) => url === '/api/auth/password/')
    expect(JSON.parse(post[1].body)).toEqual({ currentPassword: 'Ancien-Secret-26', newPassword: 'Nouveau-Secret-26' })
  })

  it('accepte un nouveau mot de passe composé uniquement de quatre chiffres', async () => {
    const fetchMock = vi.fn(async (url) => new Response(JSON.stringify(url === '/api/auth/csrf/' ? { csrfToken: 'tok' } : { user: { id: 2 } })))
    vi.stubGlobal('fetch', fetchMock)
    render(<ChangePasswordForm fr username="awa" onDone={() => {}} />)
    fireEvent.change(screen.getByLabelText('Mot de passe actuel'), { target: { value: 'ancien' } })
    fireEvent.change(screen.getByLabelText('Nouveau mot de passe'), { target: { value: '1234' } })
    fireEvent.change(screen.getByLabelText('Confirmer le nouveau mot de passe'), { target: { value: '1234' } })
    const button = screen.getByRole('button', { name: 'Changer le mot de passe' })
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/auth/password/')).toBe(true))
  })

  it('affiche l’erreur du serveur', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (url === '/api/auth/csrf/'
      ? new Response(JSON.stringify({ csrfToken: 'tok' }))
      : new Response(JSON.stringify({ error: 'Le mot de passe actuel est incorrect.' }), { status: 400 }))))
    render(<ChangePasswordForm fr username="awa" onDone={() => {}} />)
    fireEvent.change(screen.getByLabelText('Mot de passe actuel'), { target: { value: 'faux-faux-faux' } })
    fireEvent.change(screen.getByLabelText('Nouveau mot de passe'), { target: { value: 'Nouveau-Secret-26' } })
    fireEvent.change(screen.getByLabelText('Confirmer le nouveau mot de passe'), { target: { value: 'Nouveau-Secret-26' } })
    fireEvent.click(screen.getByRole('button', { name: 'Changer le mot de passe' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Le mot de passe actuel est incorrect.')
  })

  it('le mot de passe provisoire est affiché une fois et peut être copié', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    render(<TemporaryPasswordDialog fr account={{ name: 'Awa Diop', username: 'awa' }} password="Kq7m-Xr4t-9pWe-Hn3z" onClose={() => {}} />)
    expect(screen.getByText('Kq7m-Xr4t-9pWe-Hn3z')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Copier' }))
    await screen.findByRole('button', { name: 'Copié' })
    expect(writeText).toHaveBeenCalledWith('Kq7m-Xr4t-9pWe-Hn3z')
  })
})
