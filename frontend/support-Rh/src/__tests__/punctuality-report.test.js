import { describe, expect, it } from 'vitest'
import { buildPunctualityReportHtml } from '../utils/punctualityReport'

describe('buildPunctualityReportHtml', () => {
  it('inclut la période, le critère choisi, les collaborateurs et échappe le contenu', () => {
    const html = buildPunctualityReportHtml({
      fr: true,
      school: 'NCIL',
      personnelType: 'collaborator',
      period: '2026-10',
      basis: 'attendance',
      filtersLabel: 'Absences non justifiées',
      logoUrl: '/logo.png',
      printedAt: new Date('2026-10-31T12:00:00Z'),
      rows: [{
        code: 'T-01',
        name: '<script>alert(1)</script>',
        employment: 'permanent',
        attendanceRate: 75,
        attendedDays: 3,
        courseDays: 4,
        punctualityRate: 80,
        lateDays: 2,
        lateMinutesTotal: 35,
        absentDays: 1,
        justifiedDays: 0,
        missedSessions: 1,
      }],
    })

    expect(html).toContain('NCIL · Collaborateur · 2026-10')
    expect(html).toContain('Présence attendue')
    expect(html).toContain('Absences non justifiées')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('75 %')
    expect(html).toContain('T-01')
  })

  it('affiche un état vide pour une sélection sans résultat', () => {
    const html = buildPunctualityReportHtml({
      school: 'NCIL',
      personnelType: 'collaborator',
      rows: [],
      logoUrl: '',
    })
    expect(html).toContain('Aucun collaborateur pour cette sélection.')
  })
})
