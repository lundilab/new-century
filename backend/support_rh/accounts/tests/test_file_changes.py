"""Modifications d'un releve (reimports, decisions) rangees selon l'emploi du temps."""
from .helpers import MONDAY, ApiTestCase, month_row


class FileChangesTests(ApiTestCase):
    # Permanent sur ses jours de cours : absence et retard detectes a la journee.
    permanent_teachers = True

    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        # v1 : NGANTCHA absent le lundi 5 ; le lundi 12 n'est pas encore dans le fichier.
        self.first = self.import_month([month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-10': '07:20\n12:00'})]).json()['import']['id']

    def changes(self, import_id):
        response = self.client.get(f'/api/rh/weekly-imports/{import_id}/changes/')
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def test_first_import_without_decision_has_no_change(self):
        data = self.changes(self.first)
        self.assertEqual((data['total'], data['people'], [v['version'] for v in data['versions']]), (0, [], [1]))

    def test_reimport_and_decision_by_person_month_week_day_with_lessons(self):
        self.api('post', '/api/rh/irregularities/', {'importId': self.first, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'Certificat'})
        second = self.import_month([month_row('T-01', 'Ngantcha Alain', {'2026-10-12': '07:50\n15:00'})]).json()['import']['id']
        data = self.changes(second)
        self.assertEqual(data['total'], 2)
        [person] = data['people']
        self.assertEqual((person['code'], person['isTeacher'], person['changeCount']), ('T-01', True, 2))
        [month] = person['months']
        self.assertEqual(month['month'], '2026-10')
        self.assertEqual([(w['index'], w['start'], w['end']) for w in month['weeks']], [(2, MONDAY, '2026-10-11'), (3, '2026-10-12', '2026-10-18')])
        monday = month['weeks'][0]['days'][0]
        self.assertEqual([(lesson['time'], lesson['subject'], lesson['class']) for lesson in monday['lessons']], [('07:30-08:25', 'MATHS', '1A')])
        [decision] = monday['changes']
        self.assertEqual((decision['kind'], decision['before'], decision['after'], decision['reason']), ('decision', 'PENDING', 'JUSTIFIED', 'Certificat'))
        late = month['weeks'][1]['days'][0]
        [punches] = late['changes']
        self.assertEqual((punches['kind'], punches['version'], punches['before'], punches['after']), ('punches', 2, [], ['07:50', '15:00']))
        self.assertEqual((punches['statusBefore'], punches['statusAfter'], late['status']), ('ABSENT', 'LATE', 'LATE'))
        self.assertEqual(late['lessons'][0]['result'], 'late')

    def test_permissions_and_unknown_import(self):
        self.assertEqual(self.client.get('/api/rh/weekly-imports/999/changes/').status_code, 404)
        self.login_as('Surveillant')
        self.assertEqual(self.client.get(f'/api/rh/weekly-imports/{self.first}/changes/').status_code, 403)
