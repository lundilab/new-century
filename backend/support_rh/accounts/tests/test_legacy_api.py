import json
from datetime import date

from django.contrib.auth.models import Group, User
from django.core.cache import cache
from django.test import override_settings

from accounts.models import AttendanceCorrection, Department, StaffBonus, StaffMember, WeeklyImport

from .helpers import ApiTestCase


@override_settings(CSRF_TRUSTED_ORIGINS=['http://localhost:5173'])
class SessionAuthenticationTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        Group.objects.get_or_create(name='Fondateur')
        Group.objects.get_or_create(name='DRH')
        self.founder = User.objects.create_user(username='founder', password='TestPassword-2026!')
        self.founder.groups.add(Group.objects.get(name='Fondateur'))
        self.hr_user = User.objects.create_user(username='hr', password='TestPassword-2026!')
        self.hr_user.groups.add(Group.objects.get(name='DRH'))
        self.client = self.client_class(enforce_csrf_checks=True)

    def tearDown(self):
        cache.clear()

    def csrf_headers(self):
        self.client.get('/api/auth/csrf/')
        return {
            'HTTP_X_CSRFTOKEN': self.client.cookies['csrftoken'].value,
            'HTTP_ORIGIN': 'http://localhost:5173',
        }

    def test_login_sets_session_and_returns_role_permissions(self):
        headers = self.csrf_headers()
        response = self.client.post(
            '/api/auth/login/',
            data=json.dumps({'username': 'founder', 'password': 'TestPassword-2026!'}),
            content_type='application/json',
            **headers,
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['user']['role'], 'Fondateur')
        self.assertIn('manage_roles', response.json()['user']['permissions']['actions'])
        self.assertEqual(self.client.get('/api/auth/me/').json()['user']['username'], 'founder')

    def test_role_matrix_is_restricted_to_founder_or_admin(self):
        headers = self.csrf_headers()
        self.client.post(
            '/api/auth/login/',
            data=json.dumps({'username': 'hr', 'password': 'TestPassword-2026!'}),
            content_type='application/json',
            **headers,
        )

        self.assertEqual(self.client.get('/api/auth/roles/').status_code, 403)

    def test_login_rejects_users_without_an_assigned_role(self):
        User.objects.create_user(username='unassigned', password='TestPassword-2026!')
        headers = self.csrf_headers()
        response = self.client.post(
            '/api/auth/login/',
            data=json.dumps({'username': 'unassigned', 'password': 'TestPassword-2026!'}),
            content_type='application/json',
            **headers,
        )

        self.assertEqual(response.status_code, 403)

    def test_login_requires_csrf_token(self):
        response = self.client.post(
            '/api/auth/login/',
            data=json.dumps({'username': 'founder', 'password': 'TestPassword-2026!'}),
            content_type='application/json',
            HTTP_ORIGIN='http://localhost:5173',
        )

        self.assertEqual(response.status_code, 403)

    def test_founder_can_list_roles_and_create_accounts(self):
        headers = self.csrf_headers()
        self.client.post(
            '/api/auth/login/',
            data=json.dumps({'username': 'founder', 'password': 'TestPassword-2026!'}),
            content_type='application/json',
            **headers,
        )

        roles_response = self.client.get('/api/auth/roles/')
        self.assertEqual(roles_response.status_code, 200)
        self.assertEqual(len(roles_response.json()['roles']), 6)

        users_response = self.client.get('/api/auth/users/')
        self.assertEqual(users_response.status_code, 200)
        self.assertEqual(len(users_response.json()['roles']), 5)

        response = self.client.post(
            '/api/auth/users/',
            data=json.dumps({
                'username': 'new-teacher',
                'firstName': 'New',
                'lastName': 'Teacher',
                'password': 'AnotherStrong-2026!x',
                'role': 'DRH',
                'schools': ['NCIL'],
            }),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()['user']['role'], 'DRH')
        self.assertEqual(response.json()['user']['firstName'], 'New')
        self.assertEqual(response.json()['user']['lastName'], 'Teacher')

    def test_admin_cannot_create_founder_accounts(self):
        Group.objects.get_or_create(name='Admin')
        admin_user = User.objects.create_user(username='admin', password='TestPassword-2026!')
        admin_user.groups.add(Group.objects.get(name='Admin'))
        self.client.force_login(admin_user)
        headers = self.csrf_headers()
        response = self.client.post(
            '/api/auth/users/',
            data=json.dumps({'username': 'new-founder', 'password': 'AnotherStrong-2026!x', 'role': 'Fondateur'}),
            content_type='application/json',
            **headers,
        )
        self.assertEqual(response.status_code, 403)

    def test_admin_cannot_edit_founder_account(self):
        Group.objects.get_or_create(name='Admin')
        admin_user = User.objects.create_user(username='admin', password='TestPassword-2026!')
        admin_user.groups.add(Group.objects.get(name='Admin'))
        self.client.force_login(admin_user)
        response = self.client.patch(
            f'/api/auth/users/?id={self.founder.pk}',
            data=json.dumps({'firstName': 'Unauthorized'}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 403)

    def test_regular_founder_cannot_create_another_founder(self):
        self.client.force_login(self.founder)
        response = self.client.post(
            '/api/auth/users/',
            data=json.dumps({'username': 'second-founder', 'password': 'AnotherStrong-2026!x', 'role': 'Fondateur'}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 403)

    def test_hr_cannot_list_user_accounts(self):
        headers = self.csrf_headers()
        self.client.post(
            '/api/auth/login/',
            data=json.dumps({'username': 'hr', 'password': 'TestPassword-2026!'}),
            content_type='application/json',
            **headers,
        )

        self.assertEqual(self.client.get('/api/auth/users/').status_code, 403)

    def test_rate_limit_is_isolated_per_username(self):
        from accounts import views

        victim = User.objects.create_user(username='victim', password='Victim-Password-2026!')
        victim.groups.add(Group.objects.get(name='DRH'))
        failed_login = lambda username, password: self.client.post(
            '/api/auth/login/',
            data=json.dumps({'username': username, 'password': password}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        try:
            for _ in range(views.LOGIN_RATE_LIMIT):
                self.assertEqual(failed_login('founder', 'WrongPassword-2026!').status_code, 401)
            self.assertEqual(failed_login('founder', 'WrongPassword-2026!').status_code, 429)
            # un autre compte n'est pas impacté par les échecs d'un autre nom
            other = failed_login('victim', 'Victim-Password-2026!')
            self.assertEqual(other.status_code, 200)
        finally:
            cache.clear()

    def test_founder_can_update_and_delete_an_account(self):
        target = User.objects.create_user(username='target', password='Target-Password-2026!')
        target.groups.add(Group.objects.get(name='DRH'))
        self.client.force_login(self.founder)

        response = self.client.patch(
            f'/api/auth/users/?id={target.pk}',
            data=json.dumps({'firstName': 'Updated', 'role': 'Collaborateur'}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 200, response.content)
        target.refresh_from_db()
        self.assertEqual(target.first_name, 'Updated')
        self.assertEqual(list(target.groups.values_list('name', flat=True)), ['Collaborateur'])

        response = self.client.delete(f'/api/auth/users/?id={target.pk}', **self.csrf_headers())
        self.assertEqual(response.status_code, 200)
        self.assertFalse(User.objects.filter(pk=target.pk).exists())

    def test_founder_cannot_delete_self_or_superuser(self):
        self.client.force_login(self.founder)
        self.assertEqual(self.client.delete(f'/api/auth/users/?id={self.founder.pk}', **self.csrf_headers()).status_code, 403)

        response = self.client.patch(
            f'/api/auth/users/?id={self.founder.pk}',
            data=json.dumps({'active': False}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 403)

        superuser = User.objects.create_superuser(username='root', password='Root-Password-2026!')
        self.assertEqual(self.client.delete(f'/api/auth/users/?id={superuser.pk}', **self.csrf_headers()).status_code, 403)

    def test_founder_can_edit_own_information_but_not_another_founder(self):
        other_founder = User.objects.create_user(username='other-founder', password='Other-Founder-2026!')
        other_founder.groups.add(Group.objects.get(name='Fondateur'))
        self.client.force_login(self.founder)

        self_response = self.client.patch(
            f'/api/auth/users/?id={self.founder.pk}',
            data=json.dumps({'firstName': 'Updated Founder'}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(self_response.status_code, 200)

        other_response = self.client.patch(
            f'/api/auth/users/?id={other_founder.pk}',
            data=json.dumps({'firstName': 'Not Allowed'}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(other_response.status_code, 403)

    def test_superuser_can_edit_another_founder(self):
        other_founder = User.objects.create_user(username='other-founder', password='Other-Founder-2026!')
        other_founder.groups.add(Group.objects.get(name='Fondateur'))
        superuser = User.objects.create_superuser(username='root', password='Root-Password-2026!')
        self.client.force_login(superuser)

        response = self.client.patch(
            f'/api/auth/users/?id={other_founder.pk}',
            data=json.dumps({'firstName': 'Root Updated'}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 200)

    def test_founder_can_save_module_assignments(self):
        self.client.force_login(self.founder)
        response = self.client.patch(
            '/api/auth/roles/',
            data=json.dumps({'role': 'DRH', 'modules': ['overview', 'attendance', 'accounts']}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['modules'], ['overview', 'attendance', 'accounts'])

        self.client.force_login(self.hr_user)
        current_user = self.client.get('/api/auth/me/').json()['user']
        self.assertEqual(current_user['permissions']['views'], ['overview', 'attendance', 'accounts'])
        self.assertEqual(self.client.get('/api/auth/users/').status_code, 200)

    def test_only_superuser_can_create_a_founder_account(self):
        superuser = User.objects.create_superuser(username='root', password='Root-Password-2026!')
        self.client.force_login(superuser)
        response = self.client.post(
            '/api/auth/users/',
            data=json.dumps({'username': 'second-founder', 'password': 'AnotherStrong-2026!x', 'role': 'Fondateur'}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()['user']['role'], 'Fondateur')
        self.assertFalse(response.json()['user']['protected'])

    def test_non_founder_cannot_change_module_assignments(self):
        self.client.force_login(self.hr_user)
        response = self.client.patch(
            '/api/auth/roles/',
            data=json.dumps({'role': 'DRH', 'modules': ['overview']}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 403)

    def test_founder_cannot_remove_essential_admin_modules(self):
        self.client.force_login(self.founder)
        response = self.client.patch(
            '/api/auth/roles/',
            data=json.dumps({'role': 'Fondateur', 'modules': ['overview']}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 400)

    def test_official_departments_are_seeded_and_import_creates_none(self):
        # Seules les quatre écoles canoniques sont disponibles.
        self.assertEqual(set(Department.objects.values_list('code', flat=True)), {'NCBS', 'NCIIBS', 'NCILII', 'NCIL'})
        self.client.force_login(self.founder)
        day_headers = [f'10-{day:02d}' for day in range(1, 32)]
        payload = {
            'department': 'NCIL',
            'filename': 'ncil-111026-Punch+Record.xls',
            'weekStart': '2026-10-01',
            'rows': [
                ['Staff Code', 'Name', *day_headers],
                ['MI-01', 'ERVIS ACHEBODT', *(['7:45' + chr(10) + '8:30'] + [''] * 30)],
            ],
        }
        response = self.client.post(
            '/api/rh/weekly-imports/',
            data=json.dumps(payload),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(Department.objects.count(), 4)

    def test_monthly_import_archives_real_export_shape_and_versions_reimport(self):
        self.client.force_login(self.founder)
        day_headers = [f'10-{day:02d}' for day in range(1, 32)]
        row_one = ['MI-01', 'ERVIS ACHEBODT', '7:45' + chr(10) + '8:30', '8:00' + chr(10) + '8:45'] + [''] * 29
        row_two = ['MI-02', 'MICHEL AJANG', '7:45' + chr(10) + '8:30', '', '8:15' + chr(10) + '9:00'] + [''] * 28
        payload = {
            'department': 'NCIL',
            'filename': 'ncil-111026-Punch+Record.xls',
            'weekStart': '2026-10-01',
            'rows': [
                ['Staff Code', 'Name', *day_headers],
                row_one,
                row_two,
            ],
        }
        response = self.client.post(
            '/api/rh/weekly-imports/',
            data=json.dumps(payload),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 201, response.content)
        report_id = response.json()['import']['id']
        self.assertEqual(StaffMember.objects.count(), 2)
        report = WeeklyImport.objects.get(pk=report_id)
        self.assertEqual(report.rows[0]['days'][0]['date'], '2026-10-01')
        self.assertEqual(report.rows[0]['days'][0]['firstScan'], '07:45')
        self.assertEqual(report.rows[1]['days'][1]['status'], 'ABSENT')

        # Reimport du meme mois : mise a jour versionnee (plus de 409).
        update = self.client.post(
            '/api/rh/weekly-imports/',
            data=json.dumps(payload),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(update.status_code, 201)
        self.assertEqual(update.json()['import']['version'], 2)

        detail = self.client.get(f'/api/rh/weekly-imports/{report_id}/')
        self.assertEqual(detail.status_code, 200)
        self.assertTrue(detail.json()['readOnly'])

    def test_absence_correction_does_not_edit_weekly_source(self):
        department, _ = Department.objects.get_or_create(code='NCIL', defaults={'name': 'NCIL', 'language': '', 'level': ''})
        staff = StaffMember.objects.create(staff_code='MI-01', name='Staff One', school=department)
        report = WeeklyImport.objects.create(
            school=department,
            week_start=date(2026, 10, 1),
            original_filename='week.xlsx',
            imported_by=self.founder,
            rows=[{'code': 'MI-01', 'name': 'Staff One', 'days': [
                {'date': '2026-10-01', 'scans': [], 'firstScan': None, 'status': 'ABSENT'},
            ]}],
        )
        self.client.force_login(self.founder)
        response = self.client.post(
            '/api/rh/irregularities/',
            data=json.dumps({'importId': report.pk, 'staffCode': staff.staff_code, 'date': '2026-10-01', 'status': 'JUSTIFIED', 'reason': 'Certificat reçu'}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(AttendanceCorrection.objects.count(), 1)
        report.refresh_from_db()
        self.assertEqual(report.rows[0]['days'][0]['status'], 'ABSENT')
        detail = self.client.get(f'/api/rh/weekly-imports/{report.pk}/').json()
        self.assertEqual(detail['rows'][0]['days'][0]['status'], 'ABSENT')
        self.assertEqual(detail['rows'][0]['days'][0]['effectiveStatus'], 'JUSTIFIED')

    def test_punctuality_ranking_uses_configurable_grace_after_lesson_start(self):
        # JOHN DOE (EDT factice) a cours le lundi a 07:30 ; arrivee 07:38.
        department, _ = Department.objects.get_or_create(code='NCIL', defaults={'name': 'NCIL', 'language': '', 'level': ''})
        john = StaffMember.objects.create(staff_code='MI-01', name='John Doe', school=department)
        # Retard mesure : permanent le lundi (le defaut, vacataire, n'a pas de retard).
        from accounts import employment
        employment.set_employment(john, 'permanent', date(2000, 1, 1), work_days=['lundi'])
        WeeklyImport.objects.create(
            school=department,
            week_start=date(2026, 10, 1),
            month='2026-10',
            original_filename='week.xlsx',
            imported_by=self.founder,
            rows=[{'code': 'MI-01', 'name': 'John Doe', 'days': [
                {'date': '2026-10-05', 'scans': ['07:38', '15:00'], 'firstScan': '07:38', 'status': 'PRESENT'},
            ]}],
        )
        self.client.force_login(self.founder)

        def ranking_with_grace(grace):
            response = self.client.patch(
                '/api/rh/punctuality-policy/',
                data=json.dumps({'standardStart': '08:00', 'graceMinutes': grace}),
                content_type='application/json',
                **self.csrf_headers(),
            )
            self.assertEqual(response.status_code, 200)
            return self.client.get('/api/rh/punctuality/?year=2026').json()['ranking'][0]

        self.assertEqual((ranking_with_grace(10)['punctualityRate'], ranking_with_grace(10)['eligibleDays']), (100.0, 1))
        late = ranking_with_grace(5)
        self.assertEqual((late['punctualityRate'], late['averageLateMinutes']), (0, 8.0))

    def test_founder_can_award_bonus_and_list_it(self):
        department, _ = Department.objects.get_or_create(code='NCIL', defaults={'name': 'NCIL', 'language': '', 'level': ''})
        staff = StaffMember.objects.create(staff_code='MI-01', name='Staff One', school=department)
        self.client.force_login(self.founder)
        response = self.client.post(
            '/api/rh/bonuses/',
            data=json.dumps({'staffCode': 'MI-01', 'bonusType': 'PUNCTUALITY', 'title': 'Ponctualité annuelle', 'amount': '50000', 'awardedOn': '2026-10-08', 'note': 'Excellent suivi'}),
            content_type='application/json',
            **self.csrf_headers(),
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(StaffBonus.objects.count(), 1)
        self.assertEqual(self.client.get('/api/rh/bonuses/').json()['bonuses'][0]['staffCode'], staff.staff_code)


class LoginRateLimitTests(ApiTestCase):
    """Brute-force protection: repeated failed logins are throttled.

    Uses the real CSRF cookie flow (no enforce_csrf_checks) so the rate
    limiter itself is what we are measuring.
    """

    def setUp(self):
        super().setUp()
        group, _ = Group.objects.get_or_create(name='DRH')
        user = User.objects.create_user(username='hr', password='TestPassword-2026!')
        user.groups.add(group)
        self.hr_password = 'TestPassword-2026!'

    def login(self, password):
        return self.client.post(
            '/api/auth/login/',
            data=json.dumps({'username': 'hr', 'password': password}),
            content_type='application/json',
            HTTP_ORIGIN='http://localhost:5173',
        )

    def test_repeated_failed_logins_eventually_return_429(self):
        from accounts import views

        try:
            for _ in range(views.LOGIN_RATE_LIMIT):
                response = self.login('WrongPassword-2026!')
                self.assertEqual(response.status_code, 401)
            throttled = self.login(self.hr_password)
            self.assertEqual(throttled.status_code, 429)
        finally:
            cache.clear()

    def test_successful_login_after_failures_is_not_blocked(self):

        try:
            self.assertEqual(self.login('WrongPassword-2026!').status_code, 401)
            self.assertEqual(self.login(self.hr_password).status_code, 200)
            self.assertEqual(self.client.get('/api/auth/me/').status_code, 200)
        finally:
            cache.clear()


class BonusValidationTests(ApiTestCase):
    """Règles métier des primes : montants, types, collaborateur."""

    def setUp(self):
        super().setUp()
        Group.objects.get_or_create(name='Fondateur')
        self.founder = User.objects.create_user(username='founder', password='TestPassword-2026!')
        self.founder.groups.add(Group.objects.get(name='Fondateur'))
        self.client.force_login(self.founder)
        department, _ = Department.objects.get_or_create(code='NCIL', defaults={'name': 'NCIL', 'language': '', 'level': ''})
        self.staff = StaffMember.objects.create(staff_code='MI-01', name='Staff One', school=department)

    def award(self, payload):
        return self.client.post(
            '/api/rh/bonuses/',
            data=json.dumps(payload),
            content_type='application/json',
        )

    def test_negative_amount_is_rejected(self):
        response = self.award({'staffCode': 'MI-01', 'bonusType': 'PUNCTUALITY', 'title': 'Prime négative', 'amount': '-100', 'awardedOn': '2026-10-08'})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(StaffBonus.objects.count(), 0)

    def test_unknown_bonus_type_is_rejected(self):
        response = self.award({'staffCode': 'MI-01', 'bonusType': 'UNKNOWN', 'title': 'Type inconnu', 'amount': '100', 'awardedOn': '2026-10-08'})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(StaffBonus.objects.count(), 0)

    def test_unknown_staff_code_returns_400(self):
        response = self.award({'staffCode': 'XX-99', 'bonusType': 'SPECIAL', 'title': 'Prime mystère', 'amount': '100', 'awardedOn': '2026-10-08'})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(StaffBonus.objects.count(), 0)

    def test_empty_title_is_rejected(self):
        response = self.award({'staffCode': 'MI-01', 'bonusType': 'SPECIAL', 'title': '   ', 'amount': '100', 'awardedOn': '2026-10-08'})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(StaffBonus.objects.count(), 0)


class AccountWorkflowTests(ApiTestCase):
    """Account creation/update edge cases around username uniqueness."""

    def setUp(self):
        super().setUp()
        Group.objects.get_or_create(name='Fondateur')
        self.founder = User.objects.create_user(username='founder', password='TestPassword-2026!')
        self.founder.groups.add(Group.objects.get(name='Fondateur'))
        self.client.force_login(self.founder)

    def test_creating_account_with_existing_username_returns_409(self):
        response = self.client.post(
            '/api/auth/users/',
            data=json.dumps({'username': 'founder', 'password': 'AnotherStrong-2026!x', 'role': 'DRH'}),
            content_type='application/json',
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(User.objects.count(), 1)

    def test_updating_account_password_saves_it_in_one_request(self):
        target = User.objects.create_user(username='target', password='Target-Password-2026!')
        target.groups.add(Group.objects.get(name='DRH'))
        response = self.client.patch(
            f'/api/auth/users/?id={target.pk}',
            data=json.dumps({'password': 'Renewed-Password-2026!'}),
            content_type='application/json',
        )
        self.assertEqual(response.status_code, 200, response.content)
        target.refresh_from_db()
        self.assertTrue(target.check_password('Renewed-Password-2026!'))
