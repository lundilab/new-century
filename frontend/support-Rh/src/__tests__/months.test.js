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

describe('Mois global : toujours les 12 derniers mois', () => {
  it('recentMonths remonte 12 mois, en changeant d’année', async () => {
    const { recentMonths, monthOptions } = await import('../utils/months')
    const months = recentMonths('2026-12', 12)
    expect(months).toHaveLength(12)
    expect(months[0]).toBe('2026-12')
    expect(months.at(-1)).toBe('2026-01')
    expect(recentMonths('2026-02', 3)).toEqual(['2026-02', '2026-01', '2025-12'])
    // Sans relevé chargé, le sélecteur propose quand même les mois passés.
    expect(monthOptions('2026-12', recentMonths('2026-12', 12))).toContain('2026-10')
  })
})
