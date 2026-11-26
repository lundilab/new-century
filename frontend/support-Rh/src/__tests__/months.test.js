import { describe, expect, it } from 'vitest'
import { monthLabel, monthOptions } from '../utils/months'

describe('mois global (en-tête)', () => {
  it('propose le mois demandé et les mois ayant un relevé, du plus récent au plus ancien', () => {
    expect(monthOptions('2026-11', ['2026-10', '2026-11', '', undefined, '2026-09'])).toEqual(['2026-11', '2026-10', '2026-09'])
  })

  it('affiche un libellé lisible', () => {
    expect(monthLabel('2026-10')).toBe('octobre 2026')
    expect(monthLabel('2026-10', false)).toBe('October 2026')
    expect(monthLabel('')).toBe('')
  })
})
