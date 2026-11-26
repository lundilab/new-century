"""Garde-fous entre modules (campagne de tests du 2026-11-02).

- Mot de passe provisoire : toute l'API est fermee (routes NCSS et comptes
  compris), sauf de quoi se connecter et changer de mot de passe.
- Alias d'ecole NCIL2 -> NCILII : dossier EDT, nom d'export, controle d'acces.
- EDT illisible : les modules repondent en JSON et la cause est journalisee.
- Import NCSS : un archivage rate apres un import reussi n'est pas un 500.
- Les tests n'ecrivent jamais dans le vrai dossier uploads/.
"""
from pathlib import Path
from unittest import mock

from django.conf import settings
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, override_settings

from accounts import timetable
from accounts.middleware import PASSWORD_CHANGE_OPEN_PATHS
from accounts.models import WeeklyImport
from accounts.ncss_import import SCHOOL_PATTERN
from accounts.schools import canonical_school_code
from accounts.views import set_password_flag

from .helpers import MONTH_HEADERS, PASSWORD, ApiTestCase, month_row

NCSS_CSV = (
    '﻿Ecole;Departement;Code;Nom;day-2026-11-01;day-2026-11-02\n'
    'NCIL;Teachers;TEACHER-01;Teacher One;07:15;-\n'
).encode()


class TemporaryPasswordLocksWholeApiTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.user = self.make_user('drh-temp', 'DRH')
        set_password_flag(self.user, True)
        self.client.force_login(self.user)

    def assert_locked(self, response):
        self.assertEqual(response.status_code, 403, response.content)
        self.assertEqual(response.json()['code'], 'password_change_required')

    def test_ncss_routes_are_locked(self):
        for url in ('/api/pointages?mois=2026-10', '/api/ecoles', '/api/mois', '/api/departements'):
            with self.subTest(url=url):
                self.assert_locked(self.client.get(url))
        upload = SimpleUploadedFile('TOUT_2026-11.csv', NCSS_CSV, content_type='text/csv')
        self.assert_locked(self.client.post('/api/import/', {'file': upload}))
        self.assertEqual(WeeklyImport.objects.count(), 0)

    def test_account_and_role_management_are_locked(self):
        admin = self.make_user('admin-temp', 'Admin')
        set_password_flag(admin, True)
        self.client.force_login(admin)
        for url in ('/api/auth/users/', '/api/auth/roles/'):
            with self.subTest(url=url):
                self.assert_locked(self.client.get(url))
        created = self.api('post', '/api/auth/users/', {'username': 'intrus', 'role': 'DRH', 'password': 'Xx-123456789!'})
        self.assert_locked(created)

    def test_founder_reset_queue_is_locked(self):
        founder = self.make_user('fondateur-temp', 'Fondateur')
        set_password_flag(founder, True)
        self.client.force_login(founder)
        self.assert_locked(self.client.get('/api/auth/password-reset/requests/'))

    def test_session_and_password_change_stay_open(self):
        me = self.client.get('/api/auth/me/')
        self.assertEqual(me.status_code, 200)
        self.assertTrue(me.json()['user']['mustChangePassword'])
        self.assertEqual(self.client.get('/api/auth/csrf/').status_code, 200)
        self.assertEqual(self.client.get('/api/health/').status_code, 200)
        changed = self.api('post', '/api/auth/password/', {'currentPassword': PASSWORD, 'newPassword': 'Nouveau-Mot-2026!'})
        self.assertEqual(changed.status_code, 200, changed.content)
        # Une fois change, toute l'API se rouvre.
        self.assertEqual(self.client.get('/api/ecoles').status_code, 200)
        self.assertEqual(self.client.get('/api/rh/departments/').status_code, 200)

    def test_open_paths_all_exist(self):
        from django.urls import resolve

        for path in PASSWORD_CHANGE_OPEN_PATHS:
            with self.subTest(path=path):
                resolve(path)


class Ncil2AliasTests(ApiTestCase):
    def test_canonical_code(self):
        for raw in ('ncil2', ' NCIL2 ', 'NCILII'):
            self.assertEqual(canonical_school_code(raw), 'NCILII')
        self.assertEqual(canonical_school_code('NCIL'), 'NCIL')

    def test_ncss_pattern_reads_ncil2_as_its_own_school(self):
        self.assertEqual(SCHOOL_PATTERN.search('NCIL2').group(1).upper(), 'NCIL2')
        self.assertEqual(SCHOOL_PATTERN.search('NCIL').group(1), 'NCIL')

    def test_timetable_folder_named_ncil2_belongs_to_ncilii(self):
        folder = self.timetable_dir / 'Emploi de temps NCIL2'
        folder.mkdir()
        (folder / 'lundi.xlsx').write_bytes((self.timetable_dir / 'lundi.xlsx').read_bytes())
        self.assertEqual(timetable.timetable_dir('NCILII'), folder)
        # NCIL garde son propre EDT : pas de confusion entre les deux écoles.
        self.assertNotEqual(timetable.timetable_dir('NCIL'), folder)

    def test_alias_does_not_bypass_school_scope(self):
        drh = self.make_user('drh-ncil', 'DRH', schools=['NCIL'])
        self.client.force_login(drh)
        payload = {
            'filename': 'r.xls', 'weekStart': '2026-10-01',
            'rows': [['Staff Code', 'Name', *MONTH_HEADERS], month_row('MI-01', 'Alpha')],
        }
        for code in ('ncil2', 'NCIL2', 'NCILII'):
            with self.subTest(code=code):
                response = self.api('post', '/api/rh/weekly-imports/', {**payload, 'department': code})
                self.assertEqual(response.status_code, 403)
                response = self.client.get(f'/api/rh/attendance/weeks/?school={code}')
                self.assertEqual(response.status_code, 403)
        self.assertEqual(WeeklyImport.objects.count(), 0)


class UnreadableTimetableTests(ApiTestCase):
    """Un EDT corrompu ne casse aucun module et laisse une trace exploitable."""

    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')
        self.import_month([month_row('T-01', 'NGANTCHA ALAIN', {'2026-10-05': ['07:20', '12:00']})])
        (self.timetable_dir / 'lundi.xlsx').write_bytes(b'pas un classeur')

    def test_modules_answer_json_and_log_the_cause(self):
        # (Rapports : instantanés figés à leur génération, l'EDT n'y est pas relu.)
        urls = (
            '/api/rh/attendance/weeks/?school=NCIL',
            '/api/rh/irregularities/weeks/?school=NCIL',
            '/api/rh/punctuality/?department=NCIL',
            '/api/rh/teachers/?school=NCIL',
            '/api/rh/staff/employment/?school=NCIL',
        )
        for url in urls:
            with self.subTest(url=url):
                with self.assertLogs('accounts', level='ERROR') as logs:
                    response = self.client.get(url)
                self.assertEqual(response.status_code, 200, response.content)
                self.assertEqual(response['Content-Type'], 'application/json')
                self.assertTrue(any('illisible' in line for line in logs.output), logs.output)

    def test_timetable_listing_flags_the_broken_day(self):
        with self.assertLogs('accounts.timetable', level='ERROR'):
            response = self.client.get('/api/rh/timetable/?school=NCIL')
        self.assertEqual(response.status_code, 200, response.content)
        monday = next(day for day in response.json()['days'] if day['day'] == 'lundi')
        self.assertEqual(monday['slots'], 0)


class NcssUploadArchiveTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')

    def upload(self):
        upload = SimpleUploadedFile('TOUT_2026-11.csv', NCSS_CSV, content_type='text/csv')
        return self.client.post('/api/import/', {'file': upload})

    def test_archive_failure_after_import_is_a_warning_not_a_500(self):
        with mock.patch('accounts.pointages.shutil.move', side_effect=OSError('disque plein')), self.assertLogs('accounts.pointages', level='ERROR'):
            response = self.upload()
        self.assertEqual(response.status_code, 201, response.content)
        self.assertIn('archivé', response.json()['warning'])
        self.assertTrue(WeeklyImport.objects.filter(school__code='NCIL').exists())

    def test_normal_import_has_no_warning_and_archives_in_the_test_folder(self):
        response = self.upload()
        self.assertEqual(response.status_code, 201, response.content)
        self.assertNotIn('warning', response.json())
        self.assertEqual(len(list((self.upload_dir / 'processed').glob('*.csv'))), 1)


class TestIsolationTests(ApiTestCase):
    def test_upload_dir_is_temporary(self):
        real = Path(settings.BASE_DIR) / 'uploads'
        self.assertNotEqual(Path(settings.NCSS_UPLOAD_DIR), real)
        self.assertEqual(Path(settings.NCSS_UPLOAD_DIR), self.upload_dir)


@override_settings(TIMETABLE_DIR='/nonexistent-ncil-test')
class MissingTimetableFolderTests(SimpleTestCase):
    def test_school_without_timetable_has_no_lessons(self):
        from accounts import attendance_analysis as aa

        self.assertEqual(aa.build_timetable_index('NCBS'), {})
