import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Toaster } from '../components/Toaster.jsx'
import { dismissNotification, notify, notifyError, notifySuccess } from '../utils/notify'

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('Notifications de confirmation', () => {
  it('affiche la confirmation, annoncée aux lecteurs d’écran, puis la retire après quelques secondes', () => {
    vi.useFakeTimers()
    render(<Toaster />)
    act(() => notifySuccess('Délai de grâce enregistré : 10 min.'))
    expect(screen.getByRole('status').textContent).toBe('Délai de grâce enregistré : 10 min.')
    expect(document.querySelector('.toaster').getAttribute('aria-live')).toBe('polite')
    act(() => vi.advanceTimersByTime(4600))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('erreur en alerte, fermeture manuelle, doublons fusionnés, 4 au maximum', () => {
    render(<Toaster />)
    act(() => notifyError('Réseau indisponible'))
    expect(screen.getByRole('alert').textContent).toBe('Réseau indisponible')
    fireEvent.click(screen.getByRole('button', { name: 'Fermer la notification' }))
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => { ['a', 'b', 'b', 'c', 'd', 'e'].forEach((text) => notify(text)) })
    expect(screen.getAllByRole('status').map((node) => node.textContent)).toEqual(['b', 'c', 'd', 'e'])
  })

  it('action réversible : bouton « Annuler » qui exécute le retour en arrière et ferme la notification', () => {
    const undo = vi.fn()
    render(<Toaster />)
    act(() => notifySuccess('Prime retirée.', { undo, undoLabel: 'Annuler' }))
    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }))
    expect(undo).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('le retour en arrière ne s’exécute qu’une fois et une notification peut être fermée par son identifiant', () => {
    const undo = vi.fn()
    const notices = []
    const listener = (event) => notices.push(event.detail)
    window.addEventListener('ncil-notify', listener)
    render(<Toaster />)
    let id
    act(() => { id = notifySuccess('Primes enregistrées.', { undo }) })
    notices[0].undo()
    notices[0].undo()
    expect(undo).toHaveBeenCalledTimes(1)
    act(() => dismissNotification(id))
    expect(screen.queryByRole('status')).toBeNull()
    window.removeEventListener('ncil-notify', listener)
  })

  it('une notification avec « Annuler » reste plus longtemps (10 s)', () => {
    vi.useFakeTimers()
    render(<Toaster />)
    act(() => notifySuccess('Case enregistrée.', { undo: () => {} }))
    act(() => vi.advanceTimersByTime(6000))
    expect(screen.getByRole('status')).toBeTruthy()
    act(() => vi.advanceTimersByTime(4100))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('ignore un message vide', () => {
    render(<Toaster />)
    act(() => notify(''))
    expect(screen.queryByRole('status')).toBeNull()
  })
})
