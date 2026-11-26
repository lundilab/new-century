from unittest import mock

from accounts.models import Staff, WeeklyImport

from .helpers import ApiTestCase, month_row


class StaffAlignmentPreviewTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')
        self.import_month(
            [month_row('PUNCH-NCIL', 'PUNCHED NCIL', default='07:30')],
            department='NCIL',
        )
        self.import_month(
            [month_row('PUNCH-NCIL2', 'PUNCHED NCIL2', default='07:30')],
            department='NCILII',
        )
        self.make_staff('STALE-NCIL', 'ABSENT BOTH NCIL', 'NCIL')
        self.make_staff('TIMETABLE-NCIL', 'TIMETABLE ONLY NCIL', 'NCIL')
        self.make_staff('STALE-NCIL2', 'ABSENT BOTH NCIL2', 'NCILII')

    def test_preview_uses_code_and_exact_timetable_names_without_writing(self):
        timetable_names = {
            'NCIL': {'timetable only ncil': {'lundi': []}},
            'NCILII': {'unrelated timetable name': {'lundi': []}},
        }
        with mock.patch(
            'accounts.teacher_views.build_timetable_index',
            side_effect=lambda school, _personnel_type: timetable_names[school],
        ):
            response = self.client.get('/api/rh/staff/alignment-preview/?month=2026-10')

        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        self.assertTrue(data['previewOnly'])
        self.assertFalse(data['written'])
        by_school = {item['school']: item for item in data['schools']}
        self.assertEqual(
            [item['staffCode'] for item in by_school['NCIL']['candidates']],
            ['STALE-NCIL'],
        )
        self.assertEqual(
            [item['staffCode'] for item in by_school['NCILII']['candidates']],
            ['STALE-NCIL2'],
            by_school,
        )
        self.assertTrue(Staff.objects.get(staff_code='STALE-NCIL').is_active)
        self.assertTrue(Staff.objects.get(staff_code='STALE-NCIL2').is_active)
        self.assertEqual(WeeklyImport.objects.filter(status='active').count(), 2)

    def test_missing_month_or_timetable_fails_closed(self):
        Staff.objects.filter(staff_code='STALE-NCIL').update(is_active=True)
        with mock.patch('accounts.teacher_views.build_timetable_index', return_value={}):
            response = self.client.get('/api/rh/staff/alignment-preview/?month=2026-10')
        ncil = next(item for item in response.json()['schools'] if item['school'] == 'NCIL')
        self.assertFalse(ncil['verifiable'])
        self.assertEqual(ncil['candidates'], [])
        self.assertTrue(Staff.objects.get(staff_code='STALE-NCIL').is_active)

    def test_rejects_users_without_both_school_accesses(self):
        drh = self.make_user('limited-drh', 'DRH', schools=['NCIL'])
        self.client.force_login(drh)
        response = self.client.get('/api/rh/staff/alignment-preview/?month=2026-10')
        self.assertEqual(response.status_code, 403)

    def test_apply_deactivates_timetable_only_and_punch_only_staff(self):
        Staff.objects.filter(staff_code='TIMETABLE-NCIL').update(name='TIMETABLE ONLY NCIL')
        timetable_names = {
            'NCIL': {'timetable only ncil': {'lundi': []}},
            'NCILII': {'unrelated timetable name': {'lundi': []}},
        }
        with mock.patch(
            'accounts.teacher_views.build_timetable_index',
            side_effect=lambda school, _personnel_type: timetable_names[school],
        ):
            response = self.api(
                'post',
                '/api/rh/staff/alignment/',
                {'month': '2026-10'},
            )

        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        self.assertTrue(data['written'])
        ncil = next(item for item in data['schools'] if item['school'] == 'NCIL')
        self.assertTrue(ncil['processed'])
        self.assertTrue(Staff.objects.get(staff_code='STALE-NCIL').is_active)
        self.assertFalse(Staff.objects.get(staff_code='TIMETABLE-NCIL').is_active)
        self.assertFalse(Staff.objects.get(staff_code='PUNCH-NCIL').is_active)
