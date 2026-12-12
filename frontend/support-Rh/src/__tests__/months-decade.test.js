import { describe, expect, it } from 'vitest'
import { groupBySchoolYear, recentMonths, schoolYearLabel, schoolYearOf } from '../utils/months'

describe('Mois sur plus d’une décennie', () => {
  it('année scolaire septembre -> août', () => {
    expect(schoolYearOf('2026-09')).toBe(2026)
    expect(schoolYearOf('2027-08')).toBe(2026)
    expect(schoolYearOf('2038-01')).toBe(2037)
    expect(schoolYearLabel(2037)).toBe('Année scolaire 2037–2038')
  })

  it('12 ans de mois regroupés par année scolaire, la plus récente d’abord', () => {
    const months = recentMonths('2038-08', 144)
    const groups = groupBySchoolYear(months)
    expect(groups).toHaveLength(12)
    expect(groups[0]).toEqual(expect.objectContaining({ year: 2037, label: 'Année scolaire 2037–2038' }))
    expect(groups[0].months[0]).toBe('2038-08')
    expect(groups.every((group) => group.months.length === 12)).toBe(true)
    expect(groups.at(-1).months.at(-1)).toBe('2026-09')
  })

  it('les 12 derniers mois traversent les changements d’année', () => {
    expect(recentMonths('2031-02', 3)).toEqual(['2031-02', '2031-01', '2030-12'])
  })
})
