"""Retour en arriere : primes retirees, decision annulee, import annule, EDT restaure ; recherche des primes."""
from django.core.files.uploadedfile import SimpleUploadedFile

from accounts import timetable
from accounts.models import AttendanceCorrection, DecisionLog, StaffBonus, UserSchool, WeeklyImport

from .helpers import MONDAY, ApiTestCase, month_row
from .test_timetable_replace import class_workbook, day_workbook


class BonusSearchAndUndoTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')
        self.make_staff('A', 'Alpha One', 'NCIL')
        self.make_staff('B', 'Beta Two', 'NCIL')
        self.make_staff('Z', 'Zed Other', 'NCILII')
        items = [
            {'staffCode': 'A', 'bonusType': 'PERFORMANCE', 'title': 'Projet sciences', 'amount': '20000', 'awardedOn': '2026-10-31'},
            {'staffCode': 'B', 'bonusType': 'PERFORMANCE', 'title': 'Projet sciences', 'amount': '20000', 'awardedOn': '2026-10-31'},
            {'staffCode': 'A', 'bonusType': 'PUNCTUALITY', 'title': 'Prime de ponctualité 2026-09', 'amount': '15000', 'awardedOn': '2026-09-30'},
            {'staffCode': 'Z', 'bonusType': 'SPECIAL', 'title': 'Autre école', 'amount': '5000', 'awardedOn': '2026-10-31'},
        ]
        self.created = self.api('post', '/api/rh/bonuses/', {'items': items}).json()['created']

    def get(self, query):
        return self.client.get(f'/api/rh/bonuses/?department=NCIL&{query}').json()

    def test_search_by_particular_bonus_type_teacher_and_text(self):
        self.assertEqual(sorted(b['staffCode'] for b in self.get('title=Projet sciences')['bonuses']), ['A', 'B'])
        self.assertEqual([b['title'] for b in self.get('type=PUNCTUALITY')['bonuses']], ['Prime de ponctualité 2026-09'])
        self.assertEqual(len(self.get('staff=A')['bonuses']), 2)
        self.assertEqual([b['staffCode'] for b in self.get('q=beta')['bonuses']], ['B'])
        self.assertEqual(self.get('title=Projet sciences')['amountTotal'], '40000.00')

    def test_catalog_of_bonuses_and_months_ignores_the_filters(self):
        data = self.get('year=2026&type=SPECIAL')
        self.assertEqual(data['bonuses'], [])
        self.assertEqual([(t['title'], t['count']) for t in data['titles']], [('Prime de ponctualité 2026-09', 1), ('Projet sciences', 2)])
        self.assertEqual(data['months'], ['2026-10', '2026-09'])

    def test_delete_removes_bonuses_and_is_scoped(self):
        ids = [item['id'] for item in self.created[:2]]
        response = self.client.delete(f'/api/rh/bonuses/?ids={ids[0]},{ids[1]}')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()['deleted']), 2)
        self.assertFalse(StaffBonus.objects.filter(pk__in=ids).exists())
        self.assertEqual(self.client.delete('/api/rh/bonuses/?ids=999999').status_code, 404)
        self.assertEqual(self.client.delete('/api/rh/bonuses/?ids=abc').status_code, 400)
        self.client.logout()
        drh = self.login_as('DRH')
        UserSchool.objects.filter(user=drh).delete()
        UserSchool.objects.create(user=drh, school=self.school('NCIL'))
        other = self.created[3]['id']
        self.assertEqual(self.client.delete(f'/api/rh/bonuses/?ids={other}').status_code, 404)
        self.assertTrue(StaffBonus.objects.filter(pk=other).exists())

    def test_delete_requires_manage_bonuses(self):
        self.client.logout()
        self.login_as('Proviseur')
        self.assertEqual(self.client.delete(f"/api/rh/bonuses/?ids={self.created[0]['id']}").status_code, 403)


class DecisionUndoTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.import_id = self.import_month([month_row('T-01', 'Ngantcha Alain', {MONDAY: ''}, default='07:20\n15:00')]).json()['import']['id']

    def test_undo_returns_the_case_to_pending_and_is_logged(self):
        correction = self.api('post', '/api/rh/irregularities/', {'importId': self.import_id, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'x'}).json()
        response = self.api('delete', '/api/rh/irregularities/', {'id': correction['id']})
        self.assertEqual(response.status_code, 200)
        self.assertFalse(AttendanceCorrection.objects.exists())
        last = DecisionLog.objects.last()
        self.assertEqual((last.previous_status, last.status, last.reason), ('JUSTIFIED', 'PENDING', 'Décision annulée'))
        weeks = self.client.get('/api/rh/irregularities/weeks/?school=NCIL').json()['weeks']
        monday = next(item for week in weeks for item in week['irregularities'] if item['date'] == MONDAY)
        self.assertEqual(monday['status'], 'PENDING')
        self.assertEqual(self.api('delete', '/api/rh/irregularities/', {'id': correction['id']}).status_code, 404)


class ImportRollbackTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.v1 = self.import_month([month_row('T-01', 'Ngantcha Alain', {MONDAY: ''}, default='07:20\n15:00')]).json()['import']['id']
        self.api('post', '/api/rh/irregularities/', {'importId': self.v1, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'Certificat'})
        self.v2 = self.import_month([month_row('T-01', 'Ngantcha Alain', {MONDAY: ''}, default='07:20\n15:00'), month_row('T-02', 'Nouveau')]).json()['import']['id']

    def test_rollback_reactivates_the_previous_version_with_its_justifications(self):
        response = self.client.post(f'/api/rh/weekly-imports/{self.v2}/rollback/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual((response.json()['cancelled']['status'], response.json()['import']['id']), ('cancelled', self.v1))
        self.assertEqual(WeeklyImport.objects.get(pk=self.v1).status, 'active')
        self.assertEqual(AttendanceCorrection.objects.get().weekly_import_id, self.v1)
        self.assertEqual([item['id'] for item in self.client.get('/api/rh/weekly-imports/').json()['imports']], [self.v1])
        # Plus active : une seconde annulation est refusee.
        self.assertEqual(self.client.post(f'/api/rh/weekly-imports/{self.v2}/rollback/').status_code, 409)

    def test_rollback_of_a_first_import_leaves_the_month_empty(self):
        self.client.post(f'/api/rh/weekly-imports/{self.v2}/rollback/')
        response = self.client.post(f'/api/rh/weekly-imports/{self.v1}/rollback/')
        self.assertIsNone(response.json()['import'])
        self.assertEqual(self.client.get('/api/rh/weekly-imports/').json()['imports'], [])
        # Un nouvel import du mois reste possible (version suivante).
        again = self.import_month([month_row('T-01', 'Ngantcha Alain')])
        self.assertEqual(again.json()['import']['version'], 3)

    def test_rollback_needs_the_import_right(self):
        self.client.logout()
        self.login_as('Surveillant')
        self.assertEqual(self.client.post(f'/api/rh/weekly-imports/{self.v2}/rollback/').status_code, 403)


class TimetableRestoreTests(ApiTestCase):
    url = '/api/rh/timetable/archives/?school=NCILII'

    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')
        self.client.post('/api/rh/timetable/replace/?school=NCILII', {'scope': 'all', 'files': [SimpleUploadedFile('edt.xlsx', class_workbook())]})
        self.replace = self.client.post('/api/rh/timetable/replace/?school=NCILII', {'scope': 'day', 'day': 'mardi', 'files': [SimpleUploadedFile('mardi.xlsx', day_workbook([['07:30-08:15', 'CHIMIE (NOUVEAU PROF)', '']]))]}).json()

    def test_archives_are_listed_and_restoring_brings_the_day_back(self):
        archives = self.client.get(self.url).json()['archives']
        self.assertEqual(archives[0]['name'], self.replace['archive'])
        self.assertEqual(archives[0]['days'], ['mardi'])
        response = self.api('post', self.url, {'archive': self.replace['archive']})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['restored'], ['mardi'])
        self.assertIn('MASSEMBLA', timetable.read_day_grid('mardi', 'NCILII')['slots'][0]['cells']['5E'])
        # La restauration est elle-meme annulable : la version remplacee est archivee.
        backup = response.json()['backup']
        self.api('post', self.url, {'archive': backup})
        self.assertEqual(timetable.read_day_grid('mardi', 'NCILII')['slots'][0]['cells']['6E'], 'CHIMIE (NOUVEAU PROF)')

    def test_invalid_archive_names_are_rejected(self):
        for name in ('../../etc', '20260101-000000', '', None):
            with self.subTest(name=name):
                self.assertEqual(self.api('post', self.url, {'archive': name}).status_code, 400)

    def test_restore_needs_the_timetable_right(self):
        self.client.logout()
        self.login_as('Surveillant')
        self.assertEqual(self.api('post', self.url, {'archive': self.replace['archive']}).status_code, 403)
