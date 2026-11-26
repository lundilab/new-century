import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Modal } from '../components/Modal'

const escape = () => fireEvent.keyDown(window, { key: 'Escape' })

function Opener({ closable = true }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Ouvrir</button>
      {open && (
        <Modal onClose={() => setOpen(false)} closable={closable} labelledBy="t">
          <h2 id="t">Titre</h2>
          <input aria-label="Champ" />
        </Modal>
      )}
    </>
  )
}

describe('Modal', () => {
  afterEach(cleanup)

  it('Echap ferme la fenetre et rend le focus au bouton d’ouverture', () => {
    render(<Opener />)
    const button = screen.getByRole('button', { name: 'Ouvrir' })
    button.focus()
    fireEvent.click(button)
    expect(screen.getByRole('dialog', { name: 'Titre' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('Champ'))
    escape()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('closable = false : ni Echap ni clic sur le fond ne ferment', () => {
    const onClose = vi.fn()
    const { container } = render(<Modal onClose={onClose} closable={false} labelledBy="x"><h2 id="x">Enregistrement</h2></Modal>)
    escape()
    fireEvent.mouseDown(container.querySelector('.modal-backdrop'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('clic sur le fond ferme, clic dans la fenetre non', () => {
    const onClose = vi.fn()
    const { container } = render(<Modal onClose={onClose} labelledBy="x"><h2 id="x">Titre</h2></Modal>)
    fireEvent.mouseDown(screen.getByRole('heading'))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.mouseDown(container.querySelector('.modal-backdrop'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('fenetres empilees : Echap ne ferme que celle du dessus', () => {
    const below = vi.fn()
    const above = vi.fn()
    render(
      <>
        <Modal onClose={below} labelledBy="a"><h2 id="a">Dessous</h2></Modal>
        <Modal onClose={above} labelledBy="b"><h2 id="b">Dessus</h2></Modal>
      </>,
    )
    escape()
    expect(above).toHaveBeenCalledTimes(1)
    expect(below).not.toHaveBeenCalled()
  })

  it('role alertdialog conserve pour une confirmation', () => {
    render(<Modal onClose={() => {}} role="alertdialog" labelledBy="c"><h2 id="c">Supprimer ?</h2></Modal>)
    expect(screen.getByRole('alertdialog', { name: 'Supprimer ?' })).toBeTruthy()
  })
})
