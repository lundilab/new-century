/* Primes : regles et calculs purs (testables sans interface). */

export const BONUS_TYPES = {
  PUNCTUALITY: { fr: 'Ponctualité', en: 'Punctuality', hintFr: 'Calculée sur le classement de ponctualité du mois.', hintEn: 'Computed from the monthly punctuality ranking.' },
  ATTENDANCE: { fr: 'Assiduité', en: 'Attendance', hintFr: 'Présence régulière et absence maîtrisée.', hintEn: 'Regular attendance and controlled absence.' },
  PERFORMANCE: { fr: 'Performance', en: 'Performance', hintFr: 'Résultats, projets et qualité du travail.', hintEn: 'Results, projects and work quality.' },
  RESPONSIBILITY: { fr: 'Charges supplémentaires', en: 'Additional duties', hintFr: 'Mission, remplacement ou responsabilité assumée.', hintEn: 'Assignment, replacement or responsibility.' },
  DEVELOPMENT: { fr: 'Développement professionnel', en: 'Professional development', hintFr: 'Formation suivie et mise en pratique.', hintEn: 'Training completed and applied.' },
  TEAMWORK: { fr: 'Esprit d’équipe', en: 'Teamwork', hintFr: 'Conduite professionnelle, coopération et suivi.', hintEn: 'Professional conduct, cooperation and follow-through.' },
  SPECIAL: { fr: 'Prime exceptionnelle', en: 'Special bonus', hintFr: 'Événement, remplacement, mission ponctuelle…', hintEn: 'Event, replacement, one-off mission…' },
}

/* basis : taux de ponctualite retenu, par jours de cours ('days') ou par seances ('sessions'). */
export const DEFAULT_RULES = { fullAmount: 15000, partialAmount: 7500, partialThreshold: 90, minDays: 2, noAbsence: true, basis: 'days' }

export function punctualityRateFor(row, rules = DEFAULT_RULES) {
  if (!row) return null
  return rules.basis === 'sessions' ? row.sessionPunctualityRate ?? null : row.punctualityRate
}

function punctualityAmount(rate, rules) {
  if (rate === 100) return rules.fullAmount
  return rate >= rules.partialThreshold ? rules.partialAmount : 0
}

/* Eligibilite d'un enseignant a la prime de ponctualite, avec la raison affichee.
   reason : full | partial | rewarded | noData | fewDays | absence | belowThreshold */
export function punctualityEligibility(row, rules, rewarded = false) {
  if (rewarded) return { eligible: false, amount: 0, reason: 'rewarded' }
  if (!row) return { eligible: false, amount: 0, reason: 'noData' }
  if ((row.eligibleDays || 0) < rules.minDays) return { eligible: false, amount: 0, reason: 'fewDays' }
  if (rules.noAbsence && row.absentDays) return { eligible: false, amount: 0, reason: 'absence' }
  const rate = punctualityRateFor(row, rules)
  if (rate == null) return { eligible: false, amount: 0, reason: 'noData' }
  const amount = punctualityAmount(rate, rules)
  if (!amount) return { eligible: false, amount: 0, reason: 'belowThreshold' }
  return { eligible: true, amount, reason: rate === 100 ? 'full' : 'partial' }
}

export function eligibilityText(eligibility, row, rules, fr = true) {
  const value = punctualityRateFor(row, rules)
  // Base « jours » par defaut : libelles inchanges ; base « seances » precisee.
  const unit = rules.basis === 'sessions' ? (fr ? ' (séances)' : ' (lessons)') : ''
  const rate = value == null ? '' : `${String(value).replace('.', fr ? ',' : '.')} %`
  const texts = {
    full: fr ? `Éligible : ${rate} ponctuel${unit}` : `Eligible: ${rate} on time${unit}`,
    partial: fr ? `Éligible (partiel) : ${rate}${unit}` : `Eligible (partial): ${rate}${unit}`,
    rewarded: fr ? 'Déjà primé(e) ce mois' : 'Already rewarded this month',
    noData: fr ? 'Pas de cours évalués ce mois' : 'No evaluated lesson this month',
    fewDays: fr ? `Moins de ${rules.minDays} jours de cours` : `Fewer than ${rules.minDays} course days`,
    absence: fr ? `Non éligible : ${row?.absentDays} absence(s) non justifiée(s)` : 'Not eligible: unjustified absence',
    belowThreshold: fr ? `Non éligible : ${rate} (< ${rules.partialThreshold} %)${unit}` : `Not eligible: ${rate}${unit}`,
  }
  return texts[eligibility.reason] || ''
}

/* Beneficiaires possibles : personnel de l'ecole + enseignants classes (EDT).
   Ponctualite : les eligibles sont coches d'office, les deja primes bloques.
   Autres types : rien de coche, montant commun. */
export function buildCandidates({ staff = [], ranking = [], type, rules = DEFAULT_RULES, amount = 0, monthBonuses = [], title = '' }) {
  const byCode = new Map()
  ranking.forEach((row) => byCode.set(row.code, { code: row.code, name: row.name, detail: '', stats: row, isTeacher: true, employment: row.employment || 'vacataire', personnelType: row.personnelType || 'collaborator' }))
  staff.forEach((person) => {
    const detail = [person.className, person.subject].filter(Boolean).join(' · ')
    const current = byCode.get(person.code)
    const employment = person.employment || current?.employment || 'vacataire'
    const personnelType = person.personnelType || current?.personnelType || 'collaborator'
    byCode.set(person.code, current ? { ...current, detail, employment, personnelType } : { code: person.code, name: person.name, detail, stats: null, isTeacher: false, employment, personnelType })
  })
  const rewarded = new Set(monthBonuses.filter((bonus) => bonus.bonusType === 'PUNCTUALITY').map((bonus) => bonus.staffCode))
  const sameTitle = new Set(monthBonuses.filter((bonus) => title && bonus.title === title).map((bonus) => bonus.staffCode))
  return [...byCode.values()]
    .map((person) => {
      if (type === 'PUNCTUALITY') {
        const eligibility = punctualityEligibility(person.stats, rules, rewarded.has(person.code))
        return { ...person, eligibility, defaultAmount: eligibility.amount, defaultChecked: eligibility.eligible, locked: eligibility.reason === 'rewarded', alreadyHasTitle: false }
      }
      return { ...person, eligibility: null, defaultAmount: Number(amount) || 0, defaultChecked: false, locked: false, alreadyHasTitle: sameTitle.has(person.code) }
    })
    .sort((a, b) => Number(b.defaultChecked) - Number(a.defaultChecked) || Number(b.isTeacher) - Number(a.isTeacher) || a.name.localeCompare(b.name))
}

/* Selection courante : coche explicite sinon coche par defaut ; montant saisi sinon par defaut. */
export function isChecked(candidate, checked) {
  if (candidate.locked) return false
  return checked[candidate.code] ?? candidate.defaultChecked
}

export function amountOf(candidate, amounts) {
  const value = amounts[candidate.code]
  return value === undefined || value === '' ? candidate.defaultAmount : Number(value)
}

export function selectionSummary(candidates, checked, amounts) {
  const items = candidates.filter((candidate) => isChecked(candidate, checked)).map((candidate) => ({ ...candidate, amount: amountOf(candidate, amounts) }))
  return {
    items,
    total: items.reduce((sum, item) => sum + (Number.isFinite(item.amount) ? item.amount : 0), 0),
    invalid: items.filter((item) => !Number.isFinite(item.amount) || item.amount <= 0).map((item) => item.code),
  }
}

/* Historique regroupe par prime (intitule + type) : beneficiaires et total. */
export function groupBonuses(bonuses) {
  const groups = new Map()
  bonuses.forEach((bonus) => {
    const key = `${bonus.bonusType}|${bonus.title}`
    if (!groups.has(key)) groups.set(key, { key, title: bonus.title, bonusType: bonus.bonusType, items: [], total: 0, dates: new Set() })
    const group = groups.get(key)
    group.items.push(bonus)
    group.total += Number(bonus.amount) || 0
    group.dates.add(bonus.awardedOn)
  })
  return [...groups.values()]
    .map((group) => ({ ...group, count: group.items.length, dates: [...group.dates].sort() }))
    .sort((a, b) => b.dates.at(-1).localeCompare(a.dates.at(-1)) || b.total - a.total)
}

export function lastDayOfMonth(month) {
  const [year, number] = month.split('-').map(Number)
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10)
}
