import { describe, expect, it } from 'vitest'
import { DEFAULT_RULES, buildCandidates, eligibilityText, groupBonuses, isChecked, punctualityEligibility, selectionSummary } from '../utils/bonuses'
import { buildBonusReportHtml } from '../utils/bonusReport'

const stats = (code, name, punctualityRate, extra = {}) => ({ code, name, punctualityRate, eligibleDays: 4, punctualDays: 4, absentDays: 0, ...extra })
const ranking = [stats('A', 'ALPHA', 100), stats('B', 'BETA', 95), stats('C', 'GAMMA', 100, { absentDays: 1 }), stats('D', 'DELTA', 100, { eligibleDays: 1 })]
const staff = [{ code: 'A', name: 'ALPHA', className: '6E', subject: 'MATHS' }, { code: 'E', name: 'EPSILON', subject: 'Secrétariat' }]

describe('Éligibilité à la prime de ponctualité', () => {
  it('donne le montant et la raison', () => {
    expect(punctualityEligibility(ranking[0], DEFAULT_RULES)).toEqual({ eligible: true, amount: 15000, reason: 'full' })
    expect(punctualityEligibility(ranking[1], DEFAULT_RULES)).toEqual({ eligible: true, amount: 7500, reason: 'partial' })
    expect(punctualityEligibility(ranking[2], DEFAULT_RULES).reason).toBe('absence')
    expect(punctualityEligibility(ranking[3], DEFAULT_RULES).reason).toBe('fewDays')
    expect(punctualityEligibility(null, DEFAULT_RULES).reason).toBe('noData')
    expect(punctualityEligibility(ranking[0], DEFAULT_RULES, true).reason).toBe('rewarded')
    expect(punctualityEligibility(stats('X', 'X', 80), DEFAULT_RULES).reason).toBe('belowThreshold')
  })

  it('explique la raison en clair', () => {
    expect(eligibilityText({ reason: 'fewDays' }, ranking[3], DEFAULT_RULES)).toBe('Moins de 2 jours de cours')
    expect(eligibilityText({ reason: 'partial' }, ranking[1], DEFAULT_RULES)).toBe('Éligible (partiel) : 95 %')
  })
})

describe('Bénéficiaires possibles', () => {
  it('ponctualité : éligibles cochés d’office, déjà primés bloqués, personnel hors EDT inclus', () => {
    const list = buildCandidates({ staff, ranking, type: 'PUNCTUALITY', monthBonuses: [{ staffCode: 'B', bonusType: 'PUNCTUALITY', title: 'x' }] })
    const by = Object.fromEntries(list.map((item) => [item.code, item]))
    expect(list[0].code).toBe('A')
    expect([by.A.defaultChecked, by.A.defaultAmount, by.A.detail, by.A.isTeacher]).toEqual([true, 15000, '6E · MATHS', true])
    expect([by.B.locked, isChecked(by.B, { B: true })]).toEqual([true, false])
    expect(by.E).toMatchObject({ isTeacher: false, defaultChecked: false, detail: 'Secrétariat' })
  })

  it('autre prime : personne n’est coché, montant commun, doublon d’intitulé signalé', () => {
    const list = buildCandidates({ staff, ranking, type: 'PERFORMANCE', amount: '20000', title: 'Projet', monthBonuses: [{ staffCode: 'A', bonusType: 'PERFORMANCE', title: 'Projet' }] })
    expect(list.every((item) => !item.defaultChecked && item.defaultAmount === 20000)).toBe(true)
    expect(list.find((item) => item.code === 'A').alreadyHasTitle).toBe(true)
  })

  it('récapitulatif : total, montants saisis et montants manquants', () => {
    const list = buildCandidates({ staff, ranking, type: 'PUNCTUALITY' })
    const summary = selectionSummary(list, { C: true, E: true }, { E: '3000' })
    expect(summary.items.map((item) => [item.code, item.amount])).toEqual([['A', 15000], ['B', 7500], ['C', 0], ['E', 3000]])
    expect(summary.total).toBe(25500)
    expect(summary.invalid).toEqual(['C'])
    expect(selectionSummary(list, { A: false, B: false }, {}).items).toEqual([])
  })
})

describe('Historique groupé par prime', () => {
  it('regroupe par intitulé et type, du plus récent au plus ancien', () => {
    const groups = groupBonuses([
      { id: 1, title: 'Projet', bonusType: 'PERFORMANCE', amount: '20000.00', awardedOn: '2026-10-31' },
      { id: 2, title: 'Projet', bonusType: 'PERFORMANCE', amount: '10000.00', awardedOn: '2026-10-31' },
      { id: 3, title: 'Projet', bonusType: 'SPECIAL', amount: '5000.00', awardedOn: '2026-09-30' },
    ])
    expect(groups.map((group) => [group.title, group.bonusType, group.count, group.total])).toEqual([['Projet', 'PERFORMANCE', 2, 30000], ['Projet', 'SPECIAL', 1, 5000]])
    expect(groupBonuses([])).toEqual([])
  })
})

describe('Prime de ponctualité par séances', () => {
  it('le libellé précise la base « séances »', () => {
    const row = { eligibleDays: 4, absentDays: 0, punctualityRate: 75, sessionPunctualityRate: 100 }
    const rules = { ...DEFAULT_RULES, basis: 'sessions' }
    const eligibility = punctualityEligibility(row, rules)
    expect(eligibility).toEqual({ eligible: true, amount: DEFAULT_RULES.fullAmount, reason: 'full' })
    expect(eligibilityText(eligibility, row, rules)).toBe('Éligible : 100 % ponctuel (séances)')
    expect(punctualityEligibility({ ...row, sessionPunctualityRate: null }, rules).reason).toBe('noData')
  })
})

describe('Rapport imprimable des primes', () => {
  it('inclut les totaux, le filtre et les bénéficiaires', () => {
    const html = buildBonusReportHtml({
      fr: true,
      school: 'NCIL',
      month: '2026-10',
      periodLabel: 'octobre 2026',
      filtersLabel: 'Permanent · Ponctualité',
      bonuses: [
        { staffCode: 'A', staffName: 'ALPHA', bonusType: 'PUNCTUALITY', title: 'Prime octobre', amount: '15000', awardedOn: '2026-10-31', note: '100 %' },
        { staffCode: 'B', staffName: 'BETA', bonusType: 'PERFORMANCE', title: 'Projet', amount: '20000', awardedOn: '2026-10-31', note: '' },
      ],
      printedAt: new Date('2026-11-22T07:00:00Z'),
    })
    expect(html).toContain('Rapport des primes')
    expect(html).toContain('35')
    expect(html).toContain('ALPHA')
    expect(html).toContain('Ponctualité')
    expect(html).toContain('Filtres')
  })
})
