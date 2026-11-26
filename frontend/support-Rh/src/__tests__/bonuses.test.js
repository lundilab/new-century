import { describe, expect, it } from 'vitest'
import { punctualityEligibility } from '../utils/bonuses'

const row = (code, punctualityRate, extra = {}) => ({ code, eligibleDays: 4, absentDays: 0, punctualityRate, ...extra })

describe('punctualityEligibility — règles de la prime de ponctualité', () => {
  const rules = { fullAmount: 15000, partialAmount: 7500, partialThreshold: 90, minDays: 2, noAbsence: true }

  it('attribue le montant plein à 100 % et le partiel exactement au seuil', () => {
    expect(punctualityEligibility(row('A', 100), rules)).toEqual({ eligible: true, amount: 15000, reason: 'full' })
    expect(punctualityEligibility(row('B', 90), rules)).toEqual({ eligible: true, amount: 7500, reason: 'partial' })
  })

  it('refuse sous le seuil partiel', () => {
    expect(punctualityEligibility(row('C', 89), rules)).toMatchObject({ eligible: false, amount: 0, reason: 'belowThreshold' })
  })

  it('refuse un collaborateur déjà récompensé même s’il est parfait', () => {
    expect(punctualityEligibility(row('A', 100), rules, true).reason).toBe('rewarded')
  })

  it('respecte la borne basse de minDays (éligible jour égal)', () => {
    expect(punctualityEligibility(row('A', 100, { eligibleDays: 2 }), rules).eligible).toBe(true)
    expect(punctualityEligibility(row('B', 100, { eligibleDays: 1 }), rules).reason).toBe('fewDays')
  })

  it('exclut les absences seulement si la règle noAbsence est active', () => {
    const withAbsence = row('A', 100, { absentDays: 1 })
    expect(punctualityEligibility(withAbsence, { ...rules, noAbsence: true }).reason).toBe('absence')
    expect(punctualityEligibility(withAbsence, { ...rules, noAbsence: false }).eligible).toBe(true)
  })

  it('sans ligne de classement : pas de données', () => {
    expect(punctualityEligibility(null, rules).reason).toBe('noData')
  })
})
