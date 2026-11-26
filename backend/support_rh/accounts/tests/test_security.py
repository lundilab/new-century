"""Securite : isolation par ecole, comptes, connexion, configuration."""
import json
import os
import stat
import tempfile
from pathlib import Path
from unittest import mock

from django.contrib.auth.models import User
from django.test import SimpleTestCase, override_settings

from accounts import views
from accounts.models import UserSchool, WeeklyImport

from .helpers import MONDAY, PASSWORD, ApiTestCase, month_row


class SchoolIsolationTests(ApiTestCase):
    """DRH attribue a NCILII : aucune donnee NCIL lisible ni modifiable."""

    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')
        self.ncil_import = self.import_month([month_row('T-01', 'Ngantcha Alain', {MONDAY: ''}, default='07:20\n15:00')]).json()['import']['id']
        self.client.logout()
        self.drh = self.login_as('DRH')
        UserSchool.objects.filter(user=self.drh).delete()
        UserSchool.objects.create(user=self.drh, school=self.school('NCILII'))

    def test_explicit_school_parameter_of_another_school_is_refused(self):
        for url in (
            '/api/rh/attendance/weeks/?school=NCIL',
            '/api/rh/irregularities/weeks/?school=ncil',
            '/api/rh/teachers/?school=NCIL',
            '/api/rh/reports/weekly/?school=NCIL',
            '/api/rh/timetable/?school=NCIL',
            '/api/rh/bonuses/?department=NCIL',
            '/api/rh/punctuality/?department=NCIL',
        ):
            with self.subTest(url=url):
                response = self.client.get(url)
                self.assertEqual(response.status_code, 403)
                self.assertEqual(response.json()['error'], 'Cette école ne vous est pas attribuée.')

    def test_own_school_stays_accessible(self):
        self.assertEqual(self.client.get('/api/rh/attendance/weeks/?school=NCILII').status_code, 200)

    def test_default_timetable_school_is_checked_too(self):
        # Sans ?school= l'EDT est celui de NCIL (fichiers historiques).
        self.assertEqual(self.client.get('/api/rh/timetable/').status_code, 403)

    def test_writes_targeting_another_school_are_refused(self):
        response = self.import_month([month_row('X-1', 'Intrus')], department='NCIL')
        self.assertEqual(response.status_code, 403)
        bonus = self.api('post', '/api/rh/bonuses/', {'items': [{'staffCode': 'T-01', 'department': 'NCIL', 'bonusType': 'PERFORMANCE', 'title': 'x', 'amount': '1', 'awardedOn': '2026-10-31'}]})
        self.assertEqual(bonus.status_code, 403)

    def test_bonus_for_staff_of_another_school_without_department_is_refused(self):
        response = self.api('post', '/api/rh/bonuses/', {'staffCode': 'T-01', 'bonusType': 'PERFORMANCE', 'title': 'x', 'amount': '1', 'awardedOn': '2026-10-31'})
        self.assertEqual(response.status_code, 400)
        self.assertIn('pas attribuée', response.json()['error'])

    def test_objects_of_another_school_are_invisible_by_id(self):
        for url in (
            f'/api/rh/weekly-imports/{self.ncil_import}/',
            f'/api/rh/weekly-imports/{self.ncil_import}/report/',
            f'/api/rh/weekly-imports/{self.ncil_import}/export/',
        ):
            with self.subTest(url=url):
                self.assertEqual(self.client.get(url).status_code, 404)

    def test_justification_on_another_school_import_is_refused(self):
        response = self.api('post', '/api/rh/irregularities/', {'importId': self.ncil_import, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'x'})
        self.assertEqual(response.status_code, 404)

    def test_lists_are_filtered(self):
        self.assertEqual(self.client.get('/api/rh/weekly-imports/').json()['imports'], [])
        self.assertEqual([item['code'] for item in self.client.get('/api/rh/departments/').json()['departments']], ['NCILII'])
        self.assertEqual(self.client.get('/api/rh/punctuality/').json()['ranking'], [])

    def test_current_user_lists_assigned_schools(self):
        self.assertEqual(self.client.get('/api/auth/me/').json()['user']['schools'], ['NCILII'])

    def test_drh_without_assignment_has_no_school_access(self):
        UserSchool.objects.filter(user=self.drh).delete()
        self.assertEqual(self.client.get(f'/api/rh/weekly-imports/{self.ncil_import}/').status_code, 404)
        self.assertEqual(self.client.get('/api/auth/me/').json()['user']['schools'], [])
        self.assertEqual(self.client.get('/api/rh/departments/').json()['departments'], [])

    def test_founder_always_sees_every_school(self):
        founder = User.objects.get(username='user-fondateur')
        UserSchool.objects.create(user=founder, school=self.school('NCILII'))
        self.client.force_login(founder)
        self.assertEqual(self.client.get('/api/rh/attendance/weeks/?school=NCIL').status_code, 200)


class AccountSchoolsTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')

    def create(self, **extra):
        return self.api('post', '/api/auth/users/', {'username': 'proviseur2', 'password': 'Kola-Bambou-4821!', 'role': 'Proviseur', **extra})

    def test_schools_are_assigned_at_creation_and_returned(self):
        response = self.create(schools=['ncil', 'NCILBS', 'NCILBSII', 'NCILII'])
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()['user']['schools'], ['NCBS', 'NCIIBS', 'NCIL', 'NCILII'])

    def test_unknown_or_malformed_schools_are_rejected(self):
        self.assertEqual(self.create(schools=['NOPE']).status_code, 400)
        self.assertEqual(self.create(schools='NCIL').status_code, 400)
        self.assertFalse(User.objects.filter(username='proviseur2').exists())

    def test_drh_and_principal_must_have_at_least_one_school(self):
        for role in ('DRH', 'Proviseur'):
            with self.subTest(role=role):
                self.assertEqual(self.create(role=role).status_code, 400)
                self.assertEqual(self.create(role=role, schools=[]).status_code, 400)
        self.assertFalse(User.objects.filter(username='proviseur2').exists())

    def test_required_school_assignment_cannot_be_cleared(self):
        user_id = self.create(schools=['NCIL']).json()['user']['id']
        updated = self.api('patch', f'/api/auth/users/?id={user_id}', {'schools': ['NCILII']})
        self.assertEqual(updated.json()['user']['schools'], ['NCILII'])
        cleared = self.api('patch', f'/api/auth/users/?id={user_id}', {'schools': []})
        self.assertEqual(cleared.status_code, 400)
        self.assertEqual(cleared.json()['error'], 'Un compte DRH ou Proviseur doit être attribué à au moins une école.')
        untouched = self.api('patch', f'/api/auth/users/?id={user_id}', {'firstName': 'Awa'})
        self.assertEqual(untouched.json()['user']['schools'], ['NCILII'])

    def test_promoting_to_a_required_role_needs_a_school(self):
        user = self.make_user('collaborateur', 'Collaborateur')
        url = f'/api/auth/users/?id={user.pk}'
        self.assertEqual(self.api('patch', url, {'role': 'DRH'}).status_code, 400)
        assigned = self.api('patch', url, {'role': 'DRH', 'schools': ['NCILII']})
        self.assertEqual(assigned.status_code, 200)
        self.assertEqual(assigned.json()['user']['schools'], ['NCILII'])

    def test_password_shorter_than_ten_characters_is_rejected(self):
        response = self.create(password='Ab1-xyz9')
        self.assertEqual(response.status_code, 400)


class LoginProtectionTests(ApiTestCase):
    def login(self, username, password, ip='10.0.0.1'):
        return self.client.post('/api/auth/login/', data=json.dumps({'username': username, 'password': password}), content_type='application/json', REMOTE_ADDR=ip)

    def test_success_clears_previous_failures(self):
        self.make_user('drh', 'DRH')
        for _ in range(views.LOGIN_RATE_LIMIT - 1):
            self.assertEqual(self.login('drh', 'mauvais-mot-de-passe').status_code, 401)
        self.assertEqual(self.login('drh', PASSWORD).status_code, 200)
        self.client.logout()
        for _ in range(views.LOGIN_RATE_LIMIT - 1):
            self.assertEqual(self.login('drh', 'mauvais-mot-de-passe').status_code, 401)
        self.assertEqual(self.login('drh', PASSWORD).status_code, 200)

    def test_one_ip_cannot_spray_many_usernames(self):
        for index in range(views.LOGIN_IP_RATE_LIMIT):
            self.login(f'inconnu{index}', 'x', ip='10.9.9.9')
        self.make_user('drh', 'DRH')
        self.assertEqual(self.login('drh', PASSWORD, ip='10.9.9.9').status_code, 429)
        self.assertEqual(self.login('drh', PASSWORD, ip='10.9.9.8').status_code, 200)

    def test_username_limit_is_case_insensitive(self):
        for _ in range(views.LOGIN_RATE_LIMIT):
            self.login('DRH', 'x')
        self.assertEqual(self.login('drh', 'x').status_code, 429)


class HardeningTests(ApiTestCase):
    def test_admin_site_is_not_exposed(self):
        response = self.client.get('/admin/')
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {'error': 'Ressource introuvable.'})

    def test_unknown_api_route_answers_json(self):
        response = self.client.get('/api/rh/nexiste-pas/')
        self.assertEqual((response.status_code, response['Content-Type']), (404, 'application/json'))

    def test_security_headers(self):
        response = self.client.get('/api/health/')
        self.assertEqual(response['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(response['X-Frame-Options'], 'DENY')
        self.assertEqual(response['Referrer-Policy'], 'same-origin')
        self.assertEqual(response['Cross-Origin-Opener-Policy'], 'same-origin')

    def test_session_cookie_is_http_only(self):
        self.make_user('drh', 'DRH')
        response = self.client.post('/api/auth/login/', data=json.dumps({'username': 'drh', 'password': PASSWORD}), content_type='application/json')
        self.assertTrue(response.cookies['sessionid']['httponly'])

    @override_settings(DEBUG=False)
    def test_server_error_is_json_without_trace(self):
        from django.test import Client

        client = Client(raise_request_exception=False)
        client.force_login(self.make_user('drh', 'DRH'))
        with mock.patch('accounts.views.permissions_for_role', side_effect=RuntimeError('secret interne')):
            response = client.get('/api/rh/departments/')
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json(), {'error': 'Erreur interne du serveur.'})

    def test_timetable_upload_is_capped_and_never_writes_formulas(self):
        from openpyxl import load_workbook

        self.login_as('Fondateur')
        url = '/api/rh/timetable/lundi/upload/?school=NCIL'
        too_many = [{'time': f'{i:02d}:00-{i:02d}:30', 'cells': {}} for i in range(41)]
        self.assertEqual(self.api('post', url, {'columns': ['1A'], 'slots': too_many}).status_code, 400)
        response = self.api('post', url, {'columns': ['=1A'], 'slots': [{'time': '07:30-08:25', 'cells': {'=1A': '=HYPERLINK("http://x")'}}]})
        self.assertEqual(response.status_code, 200)
        sheet = load_workbook(self.timetable_dir / 'lundi.xlsx').active
        self.assertEqual((sheet.cell(row=1, column=3).data_type, sheet.cell(row=2, column=3).data_type), ('s', 's'))


class SecretKeyTests(SimpleTestCase):
    def test_environment_key_wins(self):
        from support_rh import settings as project_settings

        with mock.patch.dict(os.environ, {'DJANGO_SECRET_KEY': 'cle-de-production'}):
            self.assertEqual(project_settings.load_secret_key(), 'cle-de-production')

    def test_generated_key_is_private_and_stable(self):
        from support_rh import settings as project_settings

        with tempfile.TemporaryDirectory() as folder, mock.patch.dict(os.environ, {'DJANGO_SECRET_KEY': ''}), \
                mock.patch.object(project_settings, 'BASE_DIR', Path(folder)):
            first = project_settings.load_secret_key()
            key_file = Path(folder) / '.django_secret_key'
            self.assertEqual(stat.S_IMODE(key_file.stat().st_mode), 0o600)
            self.assertGreaterEqual(len(first), 50)
            self.assertEqual(project_settings.load_secret_key(), first)

    def test_debug_is_off_unless_requested(self):
        from support_rh import settings as project_settings

        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertFalse(project_settings.env_bool('DJANGO_DEBUG', False))
        with mock.patch.dict(os.environ, {'DJANGO_DEBUG': 'true'}):
            self.assertTrue(project_settings.env_bool('DJANGO_DEBUG', False))


class ImportOwnershipTests(ApiTestCase):
    def test_imports_keep_their_school(self):
        self.login_as('Fondateur')
        self.import_month([month_row('T-01', 'Ngantcha Alain')], department='NCILII')
        self.assertEqual(list(WeeklyImport.objects.values_list('school__code', flat=True)), ['NCILII'])


class CsrfFailureJsonTests(ApiTestCase):
    def test_missing_csrf_token_returns_json(self):
        from django.test import Client

        client = Client(enforce_csrf_checks=True)
        client.force_login(self.make_user('drh-csrf', 'DRH'))
        response = client.post('/api/rh/weekly-imports/', '{}', content_type='application/json')
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response['Content-Type'], 'application/json')
        self.assertIn('jeton de sécurité', response.json()['error'])
