"""Export du releve a jour (module Rapports) : meme structure que l'import."""
from accounts.models import WeeklyImport

from .helpers import MONDAY, MONTH_HEADERS, TUESDAY, ApiTestCase, month_row


class ImportExportTests(ApiTestCase):
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True

    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.import_id = self.import_month([
            month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-12': '07:50\n15:00'}, default='07:20\n15:00'),
            month_row('T-02', 'Agent Administratif', {TUESDAY: '06:55\n17:05'}),
        ], filename='ncil-111026-Punch+Record.xls').json()['import']['id']
        self.api('post', '/api/rh/irregularities/', {'importId': self.import_id, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'Certificat médical'})

    def export(self):
        return self.client.get(f'/api/rh/weekly-imports/{self.import_id}/export/').json()

    def test_same_structure_and_extension_as_the_imported_file(self):
        data = self.export()
        self.assertEqual((data['filename'], data['extension'], data['school'], data['month']), ('ncil-111026-Punch+Record.xls', 'xls', 'NCIL', '2026-10'))
        self.assertEqual(data['header'], ['Staff Code', 'Name', *MONTH_HEADERS])
        alain = data['punches'][0]
        self.assertEqual(alain[:2], ['T-01', 'Ngantcha Alain'])
        self.assertEqual((alain[2 + 4], alain[2 + 11]), ('', '07:50\n15:00'))  # 05/10 vide, 12/10 deux pointages

    def test_status_sheet_reflects_justifications(self):
        statuses = self.export()['statuses'][0]
        self.assertEqual((statuses[2 + 4], statuses[2 + 11], statuses[2 + 3]), ('J', 'R', 'S'))  # 05 justifie, 12 retard, 04 pointage sans cours
        self.assertEqual(self.export()['statusLegend']['J'], 'JUSTIFIED')

    def test_irregularities_sheet_with_decision_and_author(self):
        rows = self.export()['irregularities']
        monday = next(row for row in rows if row['date'] == MONDAY)
        self.assertEqual((monday['type'], monday['status'], monday['reason']), ('ABSENT', 'JUSTIFIED', 'Certificat médical'))
        self.assertTrue(monday['decidedBy'])
        late = next(row for row in rows if row['type'] == 'LATE')
        self.assertEqual((late['date'], late['minutes'], late['decidedBy']), ('2026-10-12', 20, ''))

    def test_exported_file_can_be_reimported_as_is(self):
        data = self.export()
        self.client.force_login(self.make_user('fondateur', 'Fondateur'))
        response = self.api('post', '/api/rh/weekly-imports/', {
            'department': 'NCIL', 'filename': data['filename'], 'weekStart': '2026-10-01',
            'rows': [data['header'], *data['punches']], 'mode': 'replace',
        })
        self.assertEqual(response.status_code, 201, response.content)
        old, new = WeeklyImport.objects.order_by('version')
        self.assertEqual([[d['scans'] for d in r['days']] for r in new.rows], [[d['scans'] for d in r['days']] for r in old.rows])

    def test_export_of_a_replaced_version_gives_the_active_one(self):
        self.import_month([month_row('T-01', 'Ngantcha Alain', {'2026-10-12': '07:50\n15:00', '2026-10-13': '07:05\n15:00'})], filename='ncil-141026-Punch+Record.xls')
        data = self.export()  # ancien identifiant (version 1, remplacee)
        self.assertEqual((data['version'], data['filename']), (2, 'ncil-141026-Punch+Record.xls'))

    def test_permissions_and_unknown_import(self):
        self.assertEqual(self.client.get('/api/rh/weekly-imports/9999/export/').status_code, 404)
        self.login_as('Proviseur')
        self.assertEqual(self.client.get(f'/api/rh/weekly-imports/{self.import_id}/export/').status_code, 403)
        self.client.logout()
        self.assertEqual(self.client.get(f'/api/rh/weekly-imports/{self.import_id}/export/').status_code, 401)
