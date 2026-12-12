"""Module Suivi : evolution par ecole et categorie, delai de retard choisi (2026-11-05)."""
from accounts.models import WeeklyImport

from .helpers import ApiTestCase, month_row

DAY = '07:20\n15:00'  # journée normale : arrivée et départ


class FollowUpTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        # Vacataire (défaut) : cours lundi et mardi à 07:30, soit 8 jours attendus en octobre.
        response = self.import_month([
            month_row('T-02', 'John Doe', {
                '2026-10-05': '07:50\n15:00',   # lundi : 20 min après le début du cours
                '2026-10-06': '',               # mardi : absent
            }, default=DAY),
        ])
        self.assertEqual(response.status_code, 201, response.content)

    def get(self, expected_status=200, **params):
        query = '&'.join(f'{key}={value}' for key, value in {'school': 'NCIL', **params}.items())
        response = self.client.get(f'/api/rh/followup/?{query}')
        self.assertEqual(response.status_code, expected_status, response.content)
        return response.json()

    def person(self, data, code='T-02'):
        return next(item for item in data['staff'] if item['staffCode'] == code)

    def test_month_rates_with_default_late_delay(self):
        data = self.get(period='month', month='2026-10')
        self.assertEqual(data['lateMinutes'], data['defaultLateMinutes'])
        person = self.person(data)
        self.assertEqual((person['expected'], person['present'], person['absent'], person['late']), (8, 7, 1, 1))
        self.assertEqual((person['presenceRate'], person['absenceRate'], person['lateRate']), (87.5, 12.5, 12.5))
        self.assertEqual([item['date'] for item in person['absences']], ['2026-10-06'])
        self.assertEqual(person['lates'][0], {'date': '2026-10-05', 'minutes': 20, 'arrival': '07:50', 'expectedAt': '07:30'})
        # Évolution semaine par semaine : le retard et l'absence tombent en semaine 2.
        week = next(item for item in data['buckets'] if item['start'] <= '2026-10-05' <= item['end'])
        self.assertEqual((week['expected'], week['absent'], week['late']), (2, 1, 1))
        self.assertEqual((data['totals']['staff'], data['totals']['absentStaff'], data['totals']['lateStaff']), (1, 1, 1))

    def test_custom_late_delay(self):
        person = self.person(self.get(period='month', month='2026-10', lateMinutes=30))
        self.assertEqual((person['late'], person['lates'], person['present']), (0, [], 7))
        self.assertEqual(self.get(period='month', month='2026-10', lateMinutes=181, expected_status=400)['error'][:18], 'Délai de retard in')

    def test_school_year_by_month(self):
        data = self.get(period='year', year=2026)
        self.assertEqual(data['years'], [2026])
        self.assertEqual([item['key'] for item in data['buckets']][:3], ['2026-09', '2026-10', '2026-11'])
        october = next(item for item in data['buckets'] if item['key'] == '2026-10')
        self.assertTrue(october['available'])
        self.assertEqual((october['expected'], october['absenceRate']), (8, 12.5))
        self.assertEqual(self.person(data)['buckets']['2026-10']['lateRate'], 12.5)

    def test_module_permission(self):
        self.login_as('Surveillant')
        self.get(period='month', expected_status=403)

    def test_special_days_are_not_counted(self):
        response = self.api('put', '/api/rh/reports/special-days/?school=NCIL&month=2026-10', {'dates': ['2026-10-06']})
        self.assertEqual(response.status_code, 200, response.content)
        data = self.get(period='month', month='2026-10')
        self.assertEqual(data['specialDays'], ['2026-10-06'])
        person = self.person(data)
        self.assertEqual((person['expected'], person['absent'], person['absences']), (7, 0, []))

    def test_decision_reaches_every_module(self):
        """« Erreur : présent à l'heure » sur l'absence : Suivi, Rapports et Vue d'ensemble suivent."""
        report = WeeklyImport.objects.get(status='active', month='2026-10')
        response = self.api('post', '/api/rh/irregularities/', {
            'importId': report.pk, 'staffCode': 'T-02', 'date': '2026-10-06', 'status': 'PRESENT', 'reason': 'Badge oublié',
        })
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(self.person(self.get(period='month', month='2026-10'))['absent'], 0)
        rows = self.client.get('/api/rh/reports/observations/?school=NCIL&month=2026-10&personnelType=collaborator').json()['rows']
        self.assertNotIn('2026-10-06', {row['date'] for row in rows})
        imports = self.client.get('/api/rh/weekly-imports/?includePending=1').json()['imports']
        overview = next(item for item in imports if item['id'] == report.pk)
        self.assertEqual(overview['pendingIrregularCounts']['absent'], 0)
        self.assertEqual(overview['irregularStaff'], ['T-02'])  # toujours en retard le 05/10

    def test_justification_reaches_every_module(self):
        """Absence JUSTIFIÉE (pas seulement « présent ») : Rapports, Suivi, Vue d'ensemble l'écartent."""
        report = WeeklyImport.objects.get(status='active', month='2026-10')
        response = self.api('post', '/api/rh/irregularities/', {
            'importId': report.pk, 'staffCode': 'T-02', 'date': '2026-10-06', 'status': 'JUSTIFIED', 'reason': 'Certificat',
        })
        self.assertEqual(response.status_code, 200, response.content)
        rows = self.client.get('/api/rh/reports/observations/?school=NCIL&month=2026-10&personnelType=collaborator').json()['rows']
        self.assertNotIn(('T-02', '2026-10-06'), {(row['staffCode'], row['date']) for row in rows})
        imports = self.client.get('/api/rh/weekly-imports/?includePending=1').json()['imports']
        overview = next(item for item in imports if item['id'] == report.pk)
        self.assertEqual(overview['pendingIrregularCounts']['absent'], 0)
        person = self.client.get('/api/rh/followup/person/?school=NCIL&personnelType=collaborator&month=2026-10&staffCode=T-02').json()
        day = next(item for item in person['days'] if item['date'] == '2026-10-06')
        self.assertEqual((day['observations'], day['decision']['status']), ([], 'JUSTIFIED'))

    def test_person_global_view(self):
        """Vue globale : identité, emploi du temps, pointages du mois, irrégularités et décision."""
        report = WeeklyImport.objects.get(status='active', month='2026-10')
        self.api('post', '/api/rh/irregularities/', {
            'importId': report.pk, 'staffCode': 'T-02', 'date': '2026-10-06', 'status': 'JUSTIFIED', 'reason': 'Certificat médical',
        })
        response = self.client.get('/api/rh/followup/person/?school=NCIL&personnelType=collaborator&month=2026-10&staffCode=T-02')
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        person = data['person']
        self.assertEqual((person['name'], person['employment']), ('John Doe', 'vacataire'))
        self.assertEqual(sorted(person['classes']), ['1B', '2A'])
        self.assertEqual(sorted(person['subjects']), ['CHEMISTRY', 'PHYSICS'])
        self.assertEqual(data['school']['code'], 'NCIL')
        self.assertEqual((data['rates']['expected'], data['rates']['present'], data['rates']['justified'], data['rates']['late']), (8, 7, 1, 1))
        days = {day['date']: day for day in data['days']}
        self.assertEqual(days['2026-10-05']['scans'], ['07:50', '15:00'])
        self.assertEqual(days['2026-10-05']['employment'], 'vacataire')
        self.assertEqual([item['type'] for item in days['2026-10-05']['observations']], ['LATE'])
        # Absence justifiée : plus une irrégularité, la décision reste affichée.
        self.assertEqual(days['2026-10-06']['observations'], [])
        decision = days['2026-10-06']['decision']
        self.assertEqual((decision['status'], decision['reason'], decision['decidedBy']['role']), ('JUSTIFIED', 'Certificat médical', 'DRH'))
        self.assertEqual(days['2026-10-07']['observations'], [])  # mercredi sans cours

    def test_person_global_view_unknown_code(self):
        response = self.client.get('/api/rh/followup/person/?school=NCIL&month=2026-10&staffCode=NOPE')
        self.assertEqual(response.status_code, 404)
