import { describe, expect, it } from 'vitest'
import { buildMonthlyPointagesHtml } from '../utils/monthlyPointagesPdf'

describe('PDF du relevé mensuel', () => {
  const rows = [
    { ecole: 'NCIL', departement: 'Administration', code: 'NC1-46', nom: 'Doe <Jane>', days: { '02': '07:05' }, pointages: { '02': ['07:05', '15:50'], '03': ['07:10'] } },
    { ecole: 'NCIL', departement: 'Cleaner Day', code: 'MI-47', nom: 'Martin', days: {} },
  ]

  it('contient tous les jours du mois, les personnes et les totaux', () => {
    const html = buildMonthlyPointagesHtml({ month: '2026-11', school: 'NCIL', rows, printedAt: new Date('2026-11-25T10:00:00Z') })
    expect(html).toContain('size: A4 landscape')
    expect(html).toContain('novembre 2026')
    expect(html).toContain('>30</th>')
    expect(html).not.toContain('>31</th>')
    expect(html).toContain('Doe &lt;Jane&gt;')
    expect(html).toContain('07:05')
    expect(html).toMatch(/<strong>2<\/strong><span>personne/)
    // Pas de retards ni d'absences : le relevé brut n'a pas de base de calcul.
    expect(html).not.toMatch(/Retards|Absences|retard\(s\)|absence\(s\)/)
  })

  it('affiche l\'école de chaque ligne quand toutes les écoles sont incluses', () => {
    const html = buildMonthlyPointagesHtml({ month: '2026-11', rows, fr: false })
    expect(html).toContain('All schools')
    expect(html).toContain('<small>NCIL · Administration</small>')
  })

  it('signale une liste vide', () => {
    expect(buildMonthlyPointagesHtml({ month: '2026-11', rows: [] })).toContain('Aucun pointage pour ces filtres.')
  })

  it('vue détaillée : tous les pointages du jour ; compacte : l\'arrivée seule', () => {
    const compact = buildMonthlyPointagesHtml({ month: '2026-11', school: 'NCIL', rows })
    expect(compact).not.toContain('15:50')
    expect(compact).toContain('Compact (heure d’arrivée)')
    const detailed = buildMonthlyPointagesHtml({ month: '2026-11', school: 'NCIL', rows, detailed: true })
    expect(detailed).toContain('07:05<br>15:50')
    expect(detailed).toContain('Détaillé (tous les pointages du jour)')
  })

  it('dayScans : arrivée du jour, ou premier pointage du relevé à défaut', async () => {
    const { dayScans } = await import('../utils/monthlyPointagesPdf')
    expect(dayScans(rows[0], '02')).toEqual(['07:05'])
    expect(dayScans(rows[0], '02', true)).toEqual(['07:05', '15:50'])
    expect(dayScans(rows[0], '03')).toEqual(['07:10'])
    expect(dayScans(rows[1], '02', true)).toEqual([])
  })
})
