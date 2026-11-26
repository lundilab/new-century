"""Auteur des décisions d'irrégularité : nom, rôle au moment de la décision, date (2026-11-05)."""
from accounts.models import AttendanceCorrection, DecisionLog, WeeklyImport

from .helpers import ApiTestCase, month_row

DAY = '07:20\n15:00'


class DecisionAuthorTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.drh = self.login_as('DRH')
        self.drh.first_name, self.drh.last_name = 'Awa', 'Diop'
        self.drh.save()
        response = self.import_month([month_row('T-02', 'John Doe', {'2026-10-06': ''}, default=DAY)])
        self.assertEqual(response.status_code, 201, response.content)
        self.report = WeeklyImport.objects.get(status='active', month='2026-10')

    def decide(self, status='JUSTIFIED'):
        response = self.api('post', '/api/rh/irregularities/', {
            'importId': self.report.pk, 'staffCode': 'T-02', 'date': '2026-10-06', 'status': status, 'reason': 'Certificat',
        })
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def test_decision_records_author_and_role(self):
        body = self.decide()
        self.assertEqual((body['decidedBy']['name'], body['decidedBy']['role']), ('Awa Diop', 'DRH'))
        self.assertTrue(body['decidedBy']['at'])
        correction = AttendanceCorrection.objects.get()
        self.assertEqual(correction.updated_by_role, 'DRH')
        self.assertEqual(DecisionLog.objects.get().decided_by_role, 'DRH')

    def test_irregularities_show_who_decided(self):
        self.decide()
        weeks = self.client.get('/api/rh/irregularities/weeks/?school=NCIL&month=2026-10').json()['weeks']
        item = next(entry for week in weeks for entry in week['irregularities'] if entry['date'] == '2026-10-06')
        self.assertEqual(item['status'], 'JUSTIFIED')
        self.assertEqual((item['decidedBy']['name'], item['decidedBy']['role']), ('Awa Diop', 'DRH'))

    def test_role_kept_from_decision_time(self):
        """Le rôle affiché est celui du moment de la décision, même si le compte change de rôle."""
        self.decide()
        founder = self.make_user('fondateur', 'Fondateur')
        self.client.force_login(founder)
        self.decide('ABSENT')
        correction = AttendanceCorrection.objects.get()
        self.assertEqual((correction.updated_by, correction.updated_by_role), (founder, 'Fondateur'))
        self.assertEqual([log.decided_by_role for log in DecisionLog.objects.order_by('pk')], ['DRH', 'Fondateur'])
