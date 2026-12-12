import json
from unittest import mock
from urllib.parse import parse_qs

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings

from accounts.models import NcssDepartment, NcssPunch, School, Staff, WeeklyImport
from accounts.ncss_import import NcssClient, NcssSyncError, discover_departments

from .helpers import ApiTestCase


class NcssDepartmentDiscoveryTests(ApiTestCase):
    def test_discovers_school_aliases_as_canonical_ncss_codes(self):
        found = discover_departments({
            'data': [
                {'name': 'NCIL2', 'children': [{'id': 1, 'name': 'Teachers'}]},
                {'name': 'NC2BS', 'children': [{'id': 2, 'name': 'Primary'}]},
                {'name': 'NCILBS', 'children': [{'id': 3, 'name': 'Administration'}]},
            ],
        })
        self.assertEqual(
            {(item['school'], item['department']) for item in found},
            {('NCILII', 'Teachers'), ('NCIIBS', 'Primary'), ('NCBS', 'Administration')},
        )

    def test_discovers_targets_and_classifies_only_matching_department_names(self):
        found = discover_departments({
            'data': [
                {'name': 'NCBS', 'children': [
                    {'id': 7451, 'name': 'Administration'},
                    {'id': 8093, 'name': 'Cleaner'},
                    {'id': 3000, 'name': 'Finance'},
                ]},
                {'name': 'NCIL', 'children': [
                    {'id': 7455, 'name': 'Teachers'},
                    {'id': 7472, 'name': 'Cleaner Night'},
                    {'id': 7470, 'name': 'Driver'},
                ]},
                {'name': 'NCIIBS', 'children': [
                    {'id': 7456, 'name': 'Primary'},
                ]},
                {'name': 'NCILII', 'children': [
                    {'id': 22480, 'name': 'Enseignant'},
                ]},
            ],
        })
        self.assertEqual(
            {(item['school'], item['department'], item['personnelType']) for item in found},
            {
                ('NCBS', 'Administration', 'administration'),
                ('NCBS', 'Cleaner', 'cleaning'),
                ('NCIL', 'Teachers', 'collaborator'),
                ('NCIL', 'Cleaner Night', 'cleaning'),
                ('NCIL', 'Driver', 'driver'),
                ('NCIIBS', 'Primary', 'collaborator'),
                ('NCILII', 'Enseignant', 'collaborator'),
            },
        )

    def test_discovers_nursery_primary_and_aides_only_for_ncbs_and_nciibs(self):
        found = discover_departments({
            'data': [
                {'name': 'NCBS', 'children': [
                    {'id': 100, 'name': 'Nursery'},
                    {'id': 101, 'name': 'Primary'},
                    {'id': 102, 'name': 'Kindergarden'},
                    {'id': 103, 'name': 'Auxillary'},
                ]},
                {'name': 'NC2BS', 'children': [
                    {'id': 200, 'name': 'Nursery'},
                    {'id': 201, 'name': 'Primary'},
                    {'id': 202, 'name': 'Kindergarten'},
                    {'id': 203, 'name': 'Auxiliary'},
                ]},
                {'name': 'NCIL', 'children': [
                    {'id': 300, 'name': 'Nursery'},
                    {'id': 301, 'name': 'Kindergarden'},
                ]},
            ],
        })
        self.assertEqual(
            {(item['school'], item['department'], item['personnelType']) for item in found},
            {
                ('NCBS', 'Nursery', 'collaborator'),
                ('NCBS', 'Primary', 'collaborator'),
                ('NCBS', 'Kindergarden', 'aide'),
                ('NCBS', 'Auxillary', 'aide'),
                ('NCIIBS', 'Nursery', 'collaborator'),
                ('NCIIBS', 'Primary', 'collaborator'),
                ('NCIIBS', 'Kindergarten', 'aide'),
                ('NCIIBS', 'Auxiliary', 'aide'),
            },
        )

    def test_fetch_paginates_279_rows_in_batches_and_uses_the_active_month_id(self):
        calls = []

        def fake_request(client, path, data=None, *, content_type='application/json'):
            calls.append((path, data))
            if path == 'cardRecord/monthIndex':
                return b'<select id="fq-monthDataId"><option value="72138" selected>2026-11</option></select>'
            if path == 'department/list':
                return json.dumps({'data': [{'name': 'NCIL', 'children': [{'id': 7455, 'name': 'Teachers'}]}]}).encode()
            offset = int(dict(data)['offset'])
            count = min(50, 279 - offset)
            rows = [
                {'staffNumber': f'N-{index:03d}', 'staffName': f'Name {index}', 'day-2026-11-01': '07:30'}
                for index in range(offset, offset + count)
            ]
            return json.dumps({'total': 279, 'rows': rows}).encode()

        with (
            override_settings(NCSS_USERNAME='', NCSS_PASSWORD='', NCSS_SESSION_COOKIE=''),
            mock.patch.object(NcssClient, '_request', fake_request),
        ):
            records, month, month_id = NcssClient().fetch()

        query_calls = [data for path, data in calls if path == 'cardRecord/queryForMonth']
        self.assertEqual([int(dict(data)['offset']) for data in query_calls], [0, 50, 100, 150, 200, 250])
        self.assertTrue(all(dict(data)['limit'] == '50' for data in query_calls))
        self.assertTrue(all(dict(data)['monthDataId'] == '72138' for data in query_calls))
        self.assertTrue(all(dict(data)['departmentIds'] == '7455' for data in query_calls))
        self.assertTrue(all('departmentIds[]' not in dict(data) for data in query_calls))
        self.assertEqual((len(records), month, month_id), (279, '2026-11', '72138'))

    def test_login_redirect_reports_missing_or_expired_ncss_session(self):
        class LoginResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def geturl(self):
                return 'http://www.yunatt.com:82/login/toLogin'

            def read(self):
                return b'<html>login</html>'

        with (
            override_settings(
                NCSS_SESSION_COOKIE='',
            ),
        ):
            client = NcssClient()
            with (
                mock.patch.object(client.opener, 'open', return_value=LoginResponse()),
                self.assertRaisesMessage(NcssSyncError, 'NCSS_SESSION_COOKIE'),
            ):
                client._request('cardRecord/monthIndex')

    def test_configured_credentials_are_posted_to_the_ncss_login_form(self):
        class LoginResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def geturl(self):
                return 'http://www.yunatt.com:82/cardRecord/monthIndex'

            def read(self):
                return b'ok'

        with (
            override_settings(
                NCSS_USERNAME='ncss-user@example.test',
                NCSS_PASSWORD='test-password',
                NCSS_SESSION_COOKIE='old-session=stale',
            ),
        ):
            client = NcssClient()
            with mock.patch.object(client.opener, 'open', return_value=LoginResponse()) as open_request:
                client._login()

            request = open_request.call_args.args[0]
            self.assertEqual(request.full_url, 'http://www.yunatt.com:82/login/emailLogin')
            self.assertEqual(request.get_header('Content-type'), 'application/x-www-form-urlencoded; charset=UTF-8')
            self.assertEqual(
                parse_qs(request.data.decode()),
                {'email': ['ncss-user@example.test'], 'password': ['test-password']},
            )
            self.assertIsNone(request.get_header('Cookie'))
            self.assertTrue(client.authenticated)

    def test_timeout_is_retried_once_then_reported_clearly(self):
        class OkResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def geturl(self):
                return 'http://www.yunatt.com:82/cardRecord/monthIndex'

            def read(self):
                return b'ok'

        client = NcssClient()
        with (
            mock.patch('accounts.ncss_import.sleep'),
            mock.patch.object(client.opener, 'open', side_effect=[TimeoutError('timed out'), OkResponse()]) as opened,
        ):
            self.assertEqual(client._request('cardRecord/monthIndex'), b'ok')
        self.assertEqual(opened.call_count, 2)

        with (
            mock.patch('accounts.ncss_import.sleep'),
            mock.patch.object(client.opener, 'open', side_effect=TimeoutError('timed out')),
            self.assertLogs('accounts.ncss_import', level='WARNING'),
            self.assertRaisesMessage(NcssSyncError, 'La pointeuse NCSS ne répond pas'),
        ):
            client._request('cardRecord/monthIndex')

    def test_login_requires_both_credentials(self):
        with override_settings(
            NCSS_USERNAME='ncss-user@example.test',
            NCSS_PASSWORD='',
        ):
            client = NcssClient()
            with self.assertRaisesMessage(NcssSyncError, 'Configurez ensemble'):
                client._login()


class NcssImportApiTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')

    def upload(self, first_arrival='07:15'):
        content = (
            '\ufeffEcole;Departement;Code;Nom;day-2026-11-01;day-2026-11-02\n'
            f'NCIL;Teachers;TEACHER-01;Teacher One;{first_arrival};-\n'
            'NCIIBS;Primary;NCIIBS-01;Primary One;08:00;08:05\n'
            'NCIL;Finance;SKIP-01;Ignored Department;08:00;08:00\n'
        ).encode()
        return self.client.post(
            '/api/import',
            {'file': SimpleUploadedFile('TOUT_2026-11.csv', content, content_type='text/csv')},
        )

    def test_import_and_monthly_filter_normalize_school_alias(self):
        content = (
            '\ufeffEcole;Departement;Code;Nom;day-2026-11-01\n'
            'NCIL2;Teachers;NCILII-01;Teacher Two;07:20\n'
        ).encode()
        response = self.client.post(
            '/api/import/',
            {'file': SimpleUploadedFile('TOUT_2026-11.csv', content, content_type='text/csv')},
        )
        self.assertEqual(response.status_code, 201, response.content)
        person = Staff.objects.get(staff_code='NCILII-01')
        self.assertEqual(person.school.code, 'NCILII')
        listing = self.client.get('/api/pointages?mois=2026-11&ecole=NCIL2')
        self.assertEqual(listing.status_code, 200, listing.content)
        self.assertEqual(listing.json()['rows'][0]['ecole'], 'NCILII')
        self.assertEqual(set(School.objects.values_list('code', flat=True)), {'NCBS', 'NCIIBS', 'NCIL', 'NCILII'})

    def test_upload_imports_targets_and_logs_skipped_rows(self):
        with self.assertLogs('accounts.ncss_import', level='WARNING') as logs:
            response = self.upload()
        self.assertEqual(response.status_code, 201, response.content)
        self.assertIn('Ligne 4 ignoree', logs.output[0])
        self.assertEqual(response.json()['month'], '2026-11')
        self.assertEqual(response.json()['rowsImported'], 2)
        self.assertEqual(
            set(WeeklyImport.objects.values_list('school__code', flat=True)),
            {'NCIL', 'NCIIBS'},
        )
        self.assertEqual(School.objects.get(code='NCIL').source_system, 'ncss')
        staff = Staff.objects.get(staff_code='TEACHER-01')
        self.assertEqual(staff.ncss_department.name, 'Teachers')
        self.assertEqual(
            NcssPunch.objects.filter(staff=staff, month_id='').count(),
            30,
        )
        self.assertEqual(NcssPunch.objects.get(staff=staff, date='2026-11-01').heure_arrivee.isoformat(), '07:15:00')
        self.assertIsNone(NcssPunch.objects.get(staff=staff, date='2026-11-02').heure_arrivee)
        self.assertIn('NCIL', {item['code'] for item in self.client.get('/api/ecoles').json()['ecoles']})
        departments = self.client.get('/api/departements?ecole=NCIL').json()['departements']
        self.assertIn('Teachers', {item['nom'] for item in departments})
        self.assertIn('2026-11', self.client.get('/api/mois').json()['mois'])

    def test_upload_imports_ncbs_and_nc2bs_nursery_primary_and_aide_categories(self):
        content = (
            '\ufeffEcole;Departement;Code;Nom;day-2026-11-01\n'
            'NCBS;Nursery;NCBS-N-01;Nursery Staff;07:00\n'
            'NCBS;Primary;NCBS-P-01;Primary Staff;07:05\n'
            'NCBS;Kindergarden;NCBS-A-01;Kindergarten Aide;07:10\n'
            'NCBS;Auxillary;NCBS-A-02;Auxiliary Aide;07:15\n'
            'NC2BS;Nursery;NC2BS-N-01;Nursery Staff Two;07:20\n'
            'NC2BS;Primary;NC2BS-P-01;Primary Staff Two;07:25\n'
            'NC2BS;Kindergarten;NC2BS-A-01;Kindergarten Aide Two;07:30\n'
            'NC2BS;Auxiliary;NC2BS-A-02;Auxiliary Aide Two;07:35\n'
            'NCIL;Nursery;NCIL-N-01;Out of Scope;07:40\n'
        ).encode()
        response = self.client.post(
            '/api/import/',
            {'file': SimpleUploadedFile('TOUT_2026-11.csv', content, content_type='text/csv')},
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()['rowsImported'], 8)
        self.assertEqual(
            set(Staff.objects.values_list('school__code', 'personnel_type')),
            {
                ('NCBS', 'collaborator'),
                ('NCBS', 'aide'),
                ('NCIIBS', 'collaborator'),
                ('NCIIBS', 'aide'),
            },
        )
        self.assertFalse(Staff.objects.filter(staff_code='NCIL-N-01').exists())
        aides = self.client.get('/api/pointages/?mois=2026-11&ecole=NCBS&personnelType=aide')
        self.assertEqual(
            {row['code'] for row in aides.json()['rows']},
            {'NCBS-A-01', 'NCBS-A-02'},
        )
        collaborators = self.client.get(
            '/api/pointages/?mois=2026-11&ecole=NCBS&personnelType=collaborator'
        )
        self.assertEqual(
            {row['code'] for row in collaborators.json()['rows']},
            {'NCBS-N-01', 'NCBS-P-01'},
        )
        invalid_category = self.client.get('/api/pointages/?mois=2026-11&personnelType=unknown')
        self.assertEqual(invalid_category.status_code, 400)

    def test_reimport_upserts_existing_employee_date_and_search_returns_all_80_rows(self):
        self.assertEqual(self.upload().status_code, 201)
        self.assertEqual(self.upload('06:45').status_code, 201)
        staff = Staff.objects.get(staff_code='TEACHER-01')
        self.assertEqual(NcssPunch.objects.get(staff=staff, date='2026-11-01').heure_arrivee.isoformat(), '06:45:00')
        self.assertEqual(NcssPunch.objects.filter(staff=staff, date='2026-11-01').count(), 1)

        school = School.objects.get(code='NCIL')
        school.source_system = 'ncss'
        school.save(update_fields=['source_system'])
        department = NcssDepartment.objects.get(school=school, name='Teachers')
        people = [
            Staff(
                staff_code=f'NCIL-{index:03d}',
                name=f'Bulk Staff {index}',
                school=school,
                ncss_department=department,
            )
            for index in range(80)
        ]
        Staff.objects.bulk_create(people)
        NcssPunch.objects.bulk_create([
            NcssPunch(staff=person, date='2026-11-01', month='2026-11')
            for person in people
        ])
        response = self.client.get('/api/pointages?mois=2026-11&ecole=NCIL&departement=Teachers')
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual((response.json()['total'], len(response.json()['rows'])), (81, 81))
        filtered = self.client.get(
            '/api/pointages?mois=2026-11&ecole=NCIL&departement=Teachers&search=NCIL-079'
        )
        self.assertEqual(filtered.json()['total'], 1)
        eighty_rows = self.client.get(
            '/api/pointages?mois=2026-11&ecole=NCIL&departement=Teachers&search=Bulk Staff'
        )
        self.assertEqual((eighty_rows.json()['total'], len(eighty_rows.json()['rows'])), (80, 80))
        first_page = self.client.get(
            '/api/pointages?mois=2026-11&ecole=NCIL&departement=Teachers&search=Bulk Staff&limit=50&offset=0'
        ).json()
        second_page = self.client.get(
            '/api/pointages?mois=2026-11&ecole=NCIL&departement=Teachers&search=Bulk Staff&limit=50&offset=50'
        ).json()
        self.assertEqual((first_page['total'], len(first_page['rows']), len(second_page['rows'])), (80, 50, 30))

    def test_reimport_removes_stale_punches_only_from_replaced_school_and_category(self):
        first = (
            '\ufeffEcole;Departement;Code;Nom;day-2026-11-01\n'
            'NCIL;Teachers;TEACHER-01;Teacher One;07:15\n'
            'NCIL;Teachers;TEACHER-02;Teacher Two;07:30\n'
            'NCIIBS;Primary;PRIMARY-01;Primary One;08:00\n'
        ).encode()
        second = (
            '\ufeffEcole;Departement;Code;Nom;day-2026-11-01\n'
            'NCIL;Teachers;TEACHER-01;Teacher One;07:20\n'
        ).encode()
        for content in (first, second):
            response = self.client.post(
                '/api/import/',
                {'file': SimpleUploadedFile('TOUT_2026-11.csv', content, content_type='text/csv')},
            )
            self.assertEqual(response.status_code, 201, response.content)

        self.assertTrue(Staff.objects.filter(staff_code='TEACHER-02').exists())
        self.assertFalse(NcssPunch.objects.filter(staff__staff_code='TEACHER-02', month='2026-11').exists())
        self.assertTrue(NcssPunch.objects.filter(staff__staff_code='TEACHER-01', month='2026-11').exists())
        self.assertTrue(NcssPunch.objects.filter(staff__staff_code='PRIMARY-01', month='2026-11').exists())

    def test_identical_scrape_is_idempotent_for_monthly_module_versions(self):
        first = self.upload()
        second = self.upload()
        self.assertEqual((first.status_code, second.status_code), (201, 201))
        self.assertEqual(WeeklyImport.objects.filter(status='active').count(), 2)
        self.assertTrue(all(report.ncss_checksum for report in WeeklyImport.objects.all()))
        self.assertTrue(all(item.get('unchanged') for item in second.json()['imports']))

    def test_rejects_invalid_month_and_unexpected_file_type(self):
        response = self.client.get('/api/pointages?mois=2026-13')
        self.assertEqual(response.status_code, 400)
        response = self.client.post(
            '/api/import/',
            {'file': SimpleUploadedFile('data.xls', b'fake', content_type='application/octet-stream')},
        )
        self.assertEqual(response.status_code, 400)

    def test_existing_monthly_import_route_keeps_school_scope_for_ncss_schools(self):
        drh = self.login_as('DRH')
        # NCBS existe déjà (migration 0036) : on retire au DRH son rattachement.
        drh.schools_link.filter(school__code='NCBS').delete()
        response = self.api('post', '/api/rh/weekly-imports/', {
            'department': 'NCBS',
            'filename': 'releve.csv',
            'weekStart': '2026-11-01',
            'rows': [['Staff Code', 'Name', '11-01'], ['X-01', 'Person', '07:00']],
        })
        self.assertEqual(response.status_code, 403)
        self.assertEqual(WeeklyImport.objects.count(), 0)
