import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TimetablePrintDialog } from '../TimetablePrint.jsx'
import { buildTimetablePrintHtml, collectClasses, escapeHtml, printHtml } from '../utils/timetablePrint'

const MONDAY = {
  columns: ['1A', '1B'],
  slots: [
    { time: '07:30-08:25', kind: 'course', cells: { '1A': 'MATHS\n(NGANTCHA ALAIN)', '1B': '' } },
    { time: '10:00-10:20', kind: 'break', label: 'SHORT BREAK', cells: {} },
    { time: '10:20-11:15', kind: 'empty', label: '', cells: {} },
  ],
}
const TUESDAY = { columns: ['1A', '2A'], slots: [{ time: '07:30-08:25', kind: 'course', cells: { '2A': 'CHEMISTRY (JOHN DOE)' } }] }
const DAYS = [
  { day: 'lundi', label: 'Lundi', english: 'MONDAY' },
  { day: 'mardi', label: 'Mardi', english: 'TUESDAY' },
  { day: 'mercredi', label: 'Mercredi', english: 'WEDNESDAY' },
]

function parse(html) {
  return new DOMParser().parseFromString(html, 'text/html')
}

describe('buildTimetablePrintHtml', () => {
  const build = (extra = {}) => parse(buildTimetablePrintHtml({
    title: 'NCIL — Emploi du temps',
    pages: [{ heading: 'Lundi (MONDAY)', grid: MONDAY }, { heading: 'Mardi (TUESDAY)', grid: TUESDAY }],
    generatedAt: new Date('2026-10-17T09:00:00Z'),
    ...extra,
  }))

  it('produit une page par jour, en A4 paysage', () => {
    const doc = build()
    expect([...doc.querySelectorAll('section.page h2')].map((h) => h.textContent)).toEqual(['Lundi (MONDAY)', 'Mardi (TUESDAY)'])
    expect(doc.querySelector('style').textContent).toContain('size: A4 landscape')
    expect(doc.querySelector('header').textContent).toContain('17 octobre 2026')
  })

  it('imprime le logo sur chaque page et la signature du principal une seule fois à la fin', () => {
    const doc = build()
    expect(doc.querySelectorAll('header img')).toHaveLength(2)
    expect(doc.querySelector('header img').getAttribute('src')).toContain('ncil-logo')
    expect(doc.querySelectorAll('.signature')).toHaveLength(1)
    expect(doc.querySelectorAll('.page')[0].querySelector('.signature')).toBeNull()
    expect(doc.querySelectorAll('.page')[1].querySelector('.signature').textContent).toContain('LE PRINCIPAL')
    expect(doc.querySelector('.signature').textContent).not.toContain('NGAH AKONGO Pascal')
    expect(doc.querySelector('.signature').textContent).toContain('PLEG H.E')
  })

  it('utilise le nom du proviseur transmis pour l’établissement', () => {
    const doc = build({ principalName: 'DUPONT Marie' })
    expect(doc.querySelector('.signature').textContent).toContain('DUPONT Marie')
    expect(doc.querySelector('.signature').textContent).not.toContain('NGAH AKONGO Pascal')
  })

  it('affiche matière et enseignant, et les pauses en bandeau', () => {
    const rows = build().querySelectorAll('section.page')[0].querySelectorAll('tbody tr')
    expect(rows[0].querySelector('td strong').textContent).toBe('MATHS')
    expect(rows[0].querySelector('td small').textContent).toBe('(NGANTCHA ALAIN)')
    const breakCell = rows[1].querySelectorAll('td')[1]
    expect([breakCell.textContent, breakCell.getAttribute('colspan')]).toEqual(['SHORT BREAK', '2'])
    expect(rows[2].className).toBe('empty')
  })

  it('une classe sur un jour : une seule colonne', () => {
    const doc = build({ classFilter: '1A', pages: [{ heading: 'Lundi', grid: MONDAY }] })
    expect([...doc.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['Heure', '1A'])
    expect(build({ classFilter: '2A', pages: [{ heading: 'Lundi', grid: MONDAY }] }).body.textContent).toContain('Classe absente de ce jour.')
  })

  it('une classe sur la semaine : une seule page, jours en colonnes', () => {
    const tuesday = { columns: ['1A'], slots: MONDAY.slots.map((slot, i) => (i === 0 ? { ...slot, cells: { '1A': 'PHY (JOHN DOE)' } } : slot)) }
    const doc = build({ classFilter: '1A', pages: [{ heading: 'Lundi', grid: MONDAY }, { heading: 'Mardi', grid: tuesday }] })
    expect(doc.querySelectorAll('section.page')).toHaveLength(1)
    expect(doc.querySelector('h2').textContent).toBe('Classe 1A')
    expect([...doc.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['Heure', 'Lundi', 'Mardi'])
    const first = doc.querySelectorAll('tbody tr')[0].querySelectorAll('td')
    expect([first[1].textContent, first[2].textContent]).toEqual(['MATHS(NGANTCHA ALAIN)', 'PHY (JOHN DOE)'])
    // Meme pause les deux jours : bandeau.
    expect(doc.querySelector('tr.break td[colspan="2"]').textContent).toBe('SHORT BREAK')
  })

  it('jours aux horaires différents : un tableau par grille horaire', () => {
    const saturday = { columns: ['1A'], slots: [{ time: '07:30-08:10', kind: 'course', cells: { '1A': 'SPORT (X Y Z)' } }] }
    const doc = build({ classFilter: '1A', pages: [{ heading: 'Lundi', grid: MONDAY }, { heading: 'Samedi', grid: saturday }] })
    const tables = doc.querySelectorAll('table')
    expect(tables).toHaveLength(2)
    expect(tables[1].querySelector('td.time').textContent).toBe('07:30-08:10')
  })

  it('omet et signale les jours sans cours pour la classe', () => {
    const doc = build({ classFilter: '1A' })
    expect([...doc.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['Heure', 'Lundi (MONDAY)'])
    expect(doc.querySelector('.note').textContent).toBe('Pas de cours : Mardi (TUESDAY)')
  })

  it('pause identique tous les jours : bandeau sur toute la ligne', () => {
    const withBreak = (grid) => ({ ...grid, slots: [...grid.slots, { time: '12:00', kind: 'break', label: 'LONG BREAK', cells: {} }] })
    const tuesday = { ...MONDAY, cells: {} }
    const doc = build({ classFilter: '1A', pages: [{ heading: 'L', grid: withBreak(MONDAY) }, { heading: 'M', grid: withBreak(tuesday) }] })
    const row = [...doc.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes('LONG BREAK'))
    expect([row.className, row.querySelectorAll('td')[1].getAttribute('colspan')]).toEqual(['break', '2'])
  })

  it('échappe le contenu des cases (pas d’injection HTML)', () => {
    const grid = { columns: ['<b>X</b>'], slots: [{ time: '08:00', kind: 'course', cells: { '<b>X</b>': '<img src=x onerror=alert(1)>' } }] }
    const doc = build({ pages: [{ heading: 'Lundi', grid }] })
    // Le logo de l'en-tête est la seule image : rien n'est injecté dans les cases.
    expect(doc.querySelector('table img')).toBeNull()
    expect(doc.querySelectorAll('img')).toHaveLength(1)
    expect(doc.querySelector('tbody td strong').textContent).toBe('<img src=x onerror=alert(1)>')
    expect(escapeHtml(`"'&`)).toBe('&quot;&#39;&amp;')
  })

  it('traduit les libellés en anglais', () => {
    const doc = build({ fr: false })
    expect(doc.documentElement.lang).toBe('en')
    expect(doc.querySelector('th').textContent).toBe('Time')
  })
})

describe('collectClasses', () => {
  it('fusionne les classes de tous les jours sans doublon', () => {
    expect(collectClasses([MONDAY, null, TUESDAY])).toEqual(['1A', '1B', '2A'])
  })
})

describe('printHtml', () => {
  it('imprime via une iframe hors écran, la retire après l’impression', () => {
    const frame = printHtml('<p>ok</p>')
    expect(frame.srcdoc).toBe('<p>ok</p>')
    // Taille réelle hors écran (un cadre de 0 px s'imprime vide dans certains navigateurs).
    expect(frame.style.width).toBe('297mm')
    expect(frame.style.visibility).not.toBe('hidden')
    const listeners = {}
    const print = vi.fn()
    Object.defineProperty(frame, 'contentWindow', { value: { focus: vi.fn(), print, addEventListener: (name, fn) => { listeners[name] = fn } } })
    vi.useFakeTimers()
    frame.onload()
    expect(print).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(5000)
    expect(document.body.contains(frame)).toBe(true) // la boîte d'impression lit encore le document
    listeners.afterprint()
    vi.advanceTimersByTime(0)
    expect(document.body.contains(frame)).toBe(false)
    vi.useRealTimers()
  })

  it('un nouvel envoi remplace l’ancien cadre ; une impression refusée est signalée', () => {
    const first = printHtml('<p>1</p>')
    const second = printHtml('<p>2</p>')
    expect(document.body.contains(first)).toBe(false)
    const onError = vi.fn()
    const third = printHtml('<p>3</p>', document, { onError })
    expect(document.body.contains(second)).toBe(false)
    Object.defineProperty(third, 'contentWindow', { value: { focus: vi.fn(), print: () => { throw new Error('bloqué') } } })
    third.onload()
    expect(onError).toHaveBeenCalledOnce()
    expect(document.body.contains(third)).toBe(false)
  })
})

describe('TimetablePrintDialog', () => {
  let fetchMock

  beforeEach(() => {
    fetchMock = vi.fn(async (url) => {
      if (url.includes('/mardi/')) return new Response(JSON.stringify(TUESDAY), { status: 200 })
      return new Response(JSON.stringify({ error: 'Fichier introuvable : mercredi.xlsx' }), { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(cleanup)

  const open = (props = {}) => render(
    <TimetablePrintDialog fr activeDay="lundi" days={DAYS} currentGrid={MONDAY} dirty={false} onClose={() => {}} {...props} />,
  )
  const preview = () => parse(screen.getByTitle('Aperçu avant impression').getAttribute('srcdoc'))

  it('visualise le jour affiché sans appel réseau', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: /Visualiser/ }))
    expect([...preview().querySelectorAll('h2')].map((h) => h.textContent)).toEqual(['Lundi (MONDAY)'])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('charge la semaine, ignore les fichiers absents et les signale', async () => {
    open()
    fireEvent.click(screen.getByLabelText(/Emploi du temps global/))
    await screen.findByText(/Fichiers absents, ignorés : Mercredi/)
    // Le jour affiché n'est pas relu : la grille à l'écran est réutilisée.
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/rh/timetable/mardi/', '/api/rh/timetable/mercredi/'])
    fireEvent.click(screen.getByRole('button', { name: /Visualiser/ }))
    expect([...preview().querySelectorAll('h2')].map((h) => h.textContent)).toEqual(['Lundi (MONDAY)', 'Mardi (TUESDAY)'])
  })

  it('filtre par classe sur toute la semaine', async () => {
    open()
    fireEvent.click(screen.getByLabelText(/Emploi du temps global/))
    await waitFor(() => expect(screen.getByRole('option', { name: '2A' })).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Classe'), { target: { value: '2A' } })
    fireEvent.click(screen.getByRole('button', { name: /Visualiser/ }))
    expect(preview().querySelector('header').textContent).toContain('Classe 2A')
    expect(preview().querySelectorAll('section.page')).toHaveLength(1)
  })

  it('prévient que les modifications non enregistrées seront imprimées', () => {
    open({ dirty: true })
    expect(screen.getByText(/modifications non enregistrées/)).toBeTruthy()
  })

  it('affiche une erreur serveur', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'Ce module ne vous est pas attribué.' }), { status: 403 }))
    open()
    fireEvent.click(screen.getByLabelText(/Emploi du temps global/))
    expect((await screen.findByRole('alert')).textContent).toBe('Ce module ne vous est pas attribué.')
  })

  it('lance l’impression', () => {
    const appendChild = vi.spyOn(document.body, 'appendChild')
    open()
    fireEvent.click(screen.getByRole('button', { name: /^Imprimer/ }))
    const frame = appendChild.mock.calls.map((c) => c[0]).find((node) => node.tagName === 'IFRAME')
    expect(parse(frame.srcdoc).querySelector('h1').textContent).toBe('NCIL — Emploi du temps du jour')
  })
})
