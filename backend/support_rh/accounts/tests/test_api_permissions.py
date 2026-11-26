"""Matrice d'acces : chaque role x chaque endpoint (lecture et ecriture)."""
from .helpers import ROLES, ApiTestCase

ALL = set(ROLES)

# Endpoints GET -> roles autorises (permissions par defaut de roles.py).
READ_MATRIX = {
    '/api/rh/departments/': ALL,
    '/api/rh/staff/': {'Fondateur', 'DRH', 'Proviseur'},
    '/api/rh/weekly-imports/': {'Fondateur', 'DRH', 'Proviseur', 'Surveillant'},
    '/api/rh/irregularities/': {'Fondateur', 'DRH', 'Proviseur', 'Surveillant'},
    '/api/rh/punctuality/': {'Fondateur', 'DRH', 'Proviseur'},
    '/api/rh/punctuality-policy/': {'Fondateur', 'DRH', 'Proviseur'},
    '/api/rh/bonuses/': {'Fondateur', 'DRH'},
    '/api/rh/salary/?department=NCIL&month=2026-10': {'Fondateur', 'DRH'},
    '/api/rh/timetable/': {'Fondateur', 'DRH', 'Proviseur', 'Surveillant'},
    '/api/rh/timetable/lundi/': {'Fondateur', 'DRH', 'Proviseur', 'Surveillant'},
    '/api/auth/users/': {'Fondateur', 'Admin'},
    '/api/auth/roles/': {'Fondateur'},
}

# Ecritures : (methode, url, payload) -> roles qui passent le controle d'acces.
# Les payloads sont volontairement invalides : un role autorise recoit 400,
# un role refuse recoit 403 avant toute validation.
WRITE_MATRIX = [
    ('post', '/api/rh/weekly-imports/', {}, {'Fondateur', 'DRH'}),
    ('post', '/api/rh/irregularities/', {}, {'Fondateur', 'DRH'}),
    ('patch', '/api/rh/staff/', {}, {'Fondateur', 'DRH'}),
    ('patch', '/api/rh/punctuality-policy/', {'standardStart': 'x'}, {'Fondateur', 'DRH'}),
    ('post', '/api/rh/bonuses/', {}, {'Fondateur', 'DRH'}),
    ('post', '/api/rh/salary/', {}, {'Fondateur', 'DRH'}),
    ('post', '/api/rh/salary/rates/', {}, {'Fondateur', 'DRH'}),
    ('post', '/api/rh/salary/validate/', {}, {'Fondateur', 'DRH'}),
    ('patch', '/api/rh/timetable/lundi/cell/', {}, {'Fondateur', 'DRH', 'Proviseur'}),
    ('post', '/api/rh/timetable/lundi/upload/', {}, {'Fondateur', 'DRH', 'Proviseur'}),
    ('patch', '/api/auth/roles/', {}, {'Fondateur'}),
    ('post', '/api/auth/users/', {}, {'Fondateur', 'Admin'}),
]


class AnonymousAccessTests(ApiTestCase):
    def test_every_protected_endpoint_returns_401(self):
        for url in READ_MATRIX:
            with self.subTest(url=url):
                self.assertEqual(self.client.get(url).status_code, 401)
        for method, url, payload, _ in WRITE_MATRIX:
            with self.subTest(method=method, url=url):
                self.assertEqual(self.api(method, url, payload).status_code, 401)

    def test_public_endpoints(self):
        self.assertEqual(self.client.get('/api/health/').json(), {'status': 'ok'})
        self.assertIn('csrfToken', self.client.get('/api/auth/csrf/').json())


class RoleReadMatrixTests(ApiTestCase):
    def test_read_access_per_role(self):
        for role in ROLES:
            self.client.force_login(self.make_user(f'u-{role}', role))
            for url, allowed in READ_MATRIX.items():
                expected = 200 if role in allowed else 403
                with self.subTest(role=role, url=url):
                    self.assertEqual(self.client.get(url).status_code, expected)
            self.client.logout()


class RoleWriteMatrixTests(ApiTestCase):
    def test_write_access_per_role(self):
        for role in ROLES:
            self.client.force_login(self.make_user(f'u-{role}', role))
            for method, url, payload, allowed in WRITE_MATRIX:
                status = self.api(method, url, payload).status_code
                with self.subTest(role=role, method=method, url=url, status=status):
                    if role in allowed:
                        self.assertNotIn(status, (401, 403))
                    else:
                        self.assertEqual(status, 403)
            self.client.logout()


class ModuleOverrideTests(ApiTestCase):
    def test_founder_can_grant_a_module_and_it_applies_immediately(self):
        self.client.force_login(self.make_user('founder', 'Fondateur'))
        self.assertEqual(self.api('patch', '/api/auth/roles/', {'role': 'Surveillant', 'modules': ['overview', 'bonuses']}).status_code, 200)
        self.client.force_login(self.make_user('sv', 'Surveillant'))
        self.assertEqual(self.client.get('/api/rh/bonuses/').status_code, 200)
        # Retirer un module retire l'acces...
        self.assertEqual(self.client.get('/api/rh/timetable/').status_code, 403)

    def test_granting_a_module_does_not_grant_its_write_actions(self):
        self.client.force_login(self.make_user('founder', 'Fondateur'))
        self.api('patch', '/api/auth/roles/', {'role': 'Surveillant', 'modules': ['overview', 'bonuses']})
        self.client.force_login(self.make_user('sv', 'Surveillant'))
        self.assertEqual(self.api('post', '/api/rh/bonuses/', {}).status_code, 403)

    def test_role_payload_validation(self):
        self.client.force_login(self.make_user('founder', 'Fondateur'))
        for payload in (
            {'role': 'Inconnu', 'modules': []},
            {'role': 'DRH', 'modules': 'overview'},
            {'role': 'DRH', 'modules': ['overview', 'overview']},
            {'role': 'DRH', 'modules': ['overview', 'pirate']},
            {'role': 'DRH', 'modules': [1]},
        ):
            with self.subTest(payload=payload):
                self.assertEqual(self.api('patch', '/api/auth/roles/', payload).status_code, 400)

    def test_superuser_without_group_is_founder(self):
        self.client.force_login(self.make_user('root', superuser=True))
        self.assertEqual(self.client.get('/api/auth/roles/').status_code, 200)

    def test_user_with_two_roles_is_locked_out_everywhere(self):
        from django.contrib.auth.models import Group

        user = self.make_user('double', 'DRH')
        user.groups.add(Group.objects.get(name='Admin'))
        self.client.force_login(user)
        self.assertEqual(self.client.get('/api/rh/departments/').status_code, 403)
        self.assertEqual(self.client.get('/api/auth/me/').status_code, 403)
        # /me/ deconnecte un compte sans role valide.
        self.assertEqual(self.client.get('/api/auth/me/').status_code, 401)
