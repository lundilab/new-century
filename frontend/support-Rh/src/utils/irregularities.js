/* Tuiles de la Vue d'ensemble : nombre d'enseignants concernés, pas le nombre de cas. */
export function countIrregularPeople(imports) {
  const people = new Set()
  imports.forEach((item) => (item.irregularStaff ?? item.pendingIrregularStaff ?? []).forEach((code) => {
    if (code) people.add(`${item.personnelType || 'collaborator'}:${code}`)
  }))
  return people.size
}

/* « 7:30 - 8:25 » -> « 07:30 » ; '' si illisible. */
function startClock(label) {
  const match = /(\d{1,2})[:h](\d{2})/.exec(label || '')
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : ''
}

/* Cas du module Irrégularités -> observation du module Rapports (même libellé, même heure). */
function observationOf(item) {
  const scans = item.scans || []
  if (item.type === 'ABSENT') return { type: 'ABSENT', time: startClock(item.firstLesson) }
  if (item.type === 'MISSED_LESSON') return { type: 'MISSED_LESSON', time: startClock(item.lessonTime) }
  if (item.type === 'LATE') return { type: 'LATE', time: item.firstScan || '' }
  if (item.type === 'EARLY_LEAVE') return { type: 'EARLY_LEAVE', time: item.lastScan || '' }
  const single = scans.length === 1 || (!scans.length && /un seul pointage/i.test(item.detail || ''))
  return { type: single ? 'SINGLE_PUNCH' : 'NO_END', time: scans.join(' – ') || item.firstScan || '' }
}

const OBSERVATION_ORDER = ['ABSENT', 'MISSED_LESSON', 'LATE', 'EARLY_LEAVE', 'SINGLE_PUNCH', 'NO_END']

/* Vue agrégée, comme le module Rapports : une ligne par personne et par
   observation, toutes ses dates regroupées. Un jour = une entrée (les cours
   manqués d'un même jour sont réunis) ; la décision s'applique au jour. */
export function aggregateIrregularities(items) {
  const groups = new Map()
  items.forEach((item) => {
    const { type, time } = observationOf(item)
    const key = `${item.staffCode}|${type}`
    if (!groups.has(key)) {
      groups.set(key, { key, staffCode: item.staffCode, name: item.staffName, employment: item.employment, workDays: item.workDays, type, entries: [] })
    }
    const group = groups.get(key)
    const existing = group.entries.find((entry) => entry.date === item.date)
    if (existing) {
      if (time && !existing.time.split(', ').includes(time)) existing.time = existing.time ? `${existing.time}, ${time}` : time
      existing.detail = [existing.detail, item.detail].filter(Boolean).join(' ')
      return
    }
    group.entries.push({ date: item.date, time, scans: item.scans || [], detail: item.detail || '', item })
  })
  return [...groups.values()]
    .map((group) => ({ ...group, entries: group.entries.sort((a, b) => a.date.localeCompare(b.date)) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr') || OBSERVATION_ORDER.indexOf(a.type) - OBSERVATION_ORDER.indexOf(b.type))
}
