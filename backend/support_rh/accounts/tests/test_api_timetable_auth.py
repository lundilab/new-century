"""API Emploi du temps + cas limites d'authentification."""
import json

from openpyxl import load_workbook

from .helpers import CLASSES, PASSWORD, ApiTestCase


class TimetableApiTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('Proviseur')

    def test_days_overview(self):
        data = self.client.get('/api/rh/timetable/').json()
        self.assertEqual([d['day'] for d in data['days']], ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'])
        self.assertEqual(data['directory'], str(self.timetable_dir))

    def test_day_grid(self):
        data = self.client.get('/api/rh/timetable/lundi/').json()
        self.assertEqual((data['english'], data['columns']), ('MONDAY', CLASSES))
        self.assertEqual(len(data['slots']), 4)

    def test_day_grid_returns_assigned_principal_name(self):
        principal = self.make_user(
            'proviseur-ncil',
            'Proviseur',
            first_name='Marie',
            last_name='Dupont',
            schools=['NCIL'],
        )
        # Le compte de setUp ne porte pas de nom : seul le principal affecté à NCIL doit être retourné.
        from accounts.models import UserSchool
        for link in principal.schools_link.all():
            self.assertEqual(link.school.code, 'NCIL')
        data = self.client.get('/api/rh/timetable/lundi/?school=NCIL').json()
        self.assertEqual(data['principalName'], 'Marie Dupont')

    def test_unknown_day_and_missing_file(self):
        self.assertEqual(self.client.get('/api/rh/timetable/dimanche/').status_code, 404)
        (self.timetable_dir / 'jeudi.xlsx').unlink()
        self.assertEqual(self.client.get('/api/rh/timetable/jeudi/').status_code, 404)

    def test_patch_cell_writes_file_and_returns_grid(self):
        response = self.api('patch', '/api/rh/timetable/lundi/cell/', {'slot': '07:30-08:25', 'classCode': '2A', 'value': 'SVT (JANE ROE)'})
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()['slots'][0]['cells']['2A'], 'SVT (JANE ROE)')
        ws = load_workbook(self.timetable_dir / 'lundi.xlsx').active
        self.assertEqual(ws['E2'].value, 'SVT (JANE ROE)')

    def test_patch_cell_validation(self):
        cases = [
            ({'classCode': '1A', 'value': 'X'}, 400),
            ({'slot': '07:30-08:25', 'value': 'X'}, 400),
            ({'slot': '07:30-08:25', 'classCode': '1A', 'value': 5}, 400),
            ({'slot': '07:30-08:25', 'classCode': '1A', 'value': 'x' * 501}, 400),
            ({'slot': '07:30-08:25', 'classCode': 'ZZ', 'value': 'X'}, 400),
            ({'slot': '99:99', 'classCode': '1A', 'value': 'X'}, 400),
        ]
        for payload, status in cases:
            with self.subTest(payload=payload):
                self.assertEqual(self.api('patch', '/api/rh/timetable/lundi/cell/', payload).status_code, status)
        self.assertEqual(self.api('patch', '/api/rh/timetable/lundi/cell/', 'pas du json').status_code, 400)

    def test_upload_rewrites_whole_day_and_is_readable_back(self):
        grid = {
            'columns': ['6A', '6B'],
            'slots': [
                {'time': '08:00-09:00', 'cells': {'6A': 'MATHS (A B C)', '6B': ''}},
                {'time': '09:00-10:00', 'cells': {'6A': 'HISTORY (D E F)', '6B': 'ART (G H I)'}},
            ],
        }
        response = self.api('post', '/api/rh/timetable/mercredi/upload/', grid)
        body = response.json()
        self.assertEqual({key: body[key] for key in ('ok', 'day', 'slots')}, {'ok': True, 'day': 'mercredi', 'slots': 2})
        # L'ancienne version du jour est archivee : l'enregistrement peut etre annule.
        self.assertTrue((self.timetable_dir / '_archives' / body['archive'] / 'mercredi.xlsx').exists())
        data = self.client.get('/api/rh/timetable/mercredi/').json()
        self.assertEqual(data['columns'], ['6A', '6B'])
        self.assertEqual(data['slots'][1]['cells'], {'6A': 'HISTORY (D E F)', '6B': 'ART (G H I)'})
        ws = load_workbook(self.timetable_dir / 'mercredi.xlsx').active
        self.assertEqual(ws.freeze_panes, 'C2')
        self.assertEqual(ws['A2'].value, 'WEDNESDAY')

    def test_category_timetable_is_written_and_read_in_its_own_directory(self):
        grid = {
            'columns': ['6A'],
            'slots': [{'time': '08:00-09:00', 'cells': {'6A': 'CONDUITE (A B)'}}],
        }
        response = self.api(
            'post', '/api/rh/timetable/lundi/upload/?personnelType=driver', grid,
        )
        self.assertEqual(response.status_code, 200, response.content)
        category_dir = self.timetable_dir / 'NCIL' / 'Personnel chauffeur'
        self.assertTrue((category_dir / 'lundi.xlsx').exists())
        self.assertEqual(
            self.client.get('/api/rh/timetable/lundi/?personnelType=driver').json()['slots'][0]['cells']['6A'],
            'CONDUITE (A B)',
        )
        self.assertEqual(
            self.client.get('/api/rh/timetable/lundi/').json()['columns'],
            CLASSES,
        )

    def test_upload_validation(self):
        self.assertEqual(self.api('post', '/api/rh/timetable/lundi/upload/', {'columns': [], 'slots': []}).status_code, 400)
        self.assertEqual(self.api('post', '/api/rh/timetable/lundi/upload/', {'columns': ['1A']}).status_code, 400)
        # Le fichier d'origine n'a pas ete touche.
        self.assertEqual(self.client.get('/api/rh/timetable/lundi/').json()['columns'], CLASSES)

    def test_surveillant_reads_but_cannot_edit(self):
        self.login_as('Surveillant')
        self.assertEqual(self.client.get('/api/rh/timetable/lundi/').status_code, 200)
        self.assertEqual(self.api('patch', '/api/rh/timetable/lundi/cell/', {'slot': '07:30-08:25', 'classCode': '1A', 'value': 'X'}).status_code, 403)


class AuthEdgeCaseTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.user = self.make_user('drh', 'DRH', first_name='Awa', last_name='Diop')

    def login(self, username='drh', password=PASSWORD, raw=None):
        body = raw if raw is not None else json.dumps({'username': username, 'password': password})
        return self.client.post('/api/auth/login/', data=body, content_type='application/json')

    def test_login_payload_validation(self):
        self.assertEqual(self.login(raw='{oops').status_code, 400)
        self.assertEqual(self.login(raw='[]').status_code, 400)
        self.assertEqual(self.login(username='  ', password='x').status_code, 400)
        self.assertEqual(self.login(raw=json.dumps({'username': 1, 'password': 2})).status_code, 400)

    def test_login_only_accepts_post(self):
        self.assertEqual(self.client.get('/api/auth/login/').status_code, 405)

    def test_username_is_trimmed(self):
        self.assertEqual(self.login(username='  drh  ').status_code, 200)

    def test_inactive_account_cannot_login(self):
        self.user.is_active = False
        self.user.save()
        self.assertEqual(self.login().status_code, 401)

    def test_me_payload_and_logout(self):
        self.login()
        me = self.client.get('/api/auth/me/').json()['user']
        self.assertEqual((me['name'], me['role'], me['canCreateFounder']), ('Awa Diop', 'DRH', False))
        self.assertIn('import_attendance', me['permissions']['actions'])
        self.assertEqual(self.client.post('/api/auth/logout/').json(), {'ok': True})
        self.assertEqual(self.client.get('/api/auth/me/').status_code, 401)

    def test_error_message_does_not_reveal_whether_user_exists(self):
        unknown = self.login(username='fantome').json()['error']
        wrong = self.login(password='Mauvais-2026!').json()['error']
        self.assertEqual(unknown, wrong)

    def test_session_and_security_headers(self):
        response = self.client.get('/api/health/')
        self.assertEqual(response['X-Frame-Options'], 'DENY')
        self.login()
        self.assertTrue(self.client.cookies['sessionid']['httponly'])


class AccountValidationTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.admin = self.login_as('Admin')

    def create(self, **payload):
        body = {'username': 'nouveau', 'password': 'Solide-Passw0rd-2026', 'role': 'Surveillant'}
        body.update(payload)
        return self.api('post', '/api/auth/users/', body)

    def test_admin_creates_non_founder_account(self):
        response = self.create(email='a@ncil.sn')
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()['user']['role'], 'Surveillant')

    def test_creation_validation(self):
        cases = [
            ({'email': 'pas-un-email'}, 400),
            ({'password': '123'}, 400),
            ({'password': 'nouveau'}, 400),
            ({'role': 'Pirate'}, 400),
            ({'username': ''}, 400),
            ({'username': 'x' * 151}, 400),
            ({'active': 'oui'}, 400),
            ({'firstName': 42}, 400),
        ]
        for payload, status in cases:
            with self.subTest(payload=payload):
                self.assertEqual(self.create(**payload).status_code, status)

    def test_cannot_change_own_role_or_deactivate_self(self):
        self.assertEqual(self.api('patch', f'/api/auth/users/?id={self.admin.pk}', {'role': 'DRH'}).status_code, 403)
        self.assertEqual(self.api('patch', f'/api/auth/users/?id={self.admin.pk}', {'active': False}).status_code, 403)

    def test_unknown_account_returns_404(self):
        self.assertEqual(self.api('patch', '/api/auth/users/?id=9999', {}).status_code, 404)
        self.assertEqual(self.api('delete', '/api/auth/users/?id=abc').status_code, 404)

    def test_admin_cannot_promote_to_founder(self):
        target = self.make_user('cible', 'DRH')
        self.assertEqual(self.api('patch', f'/api/auth/users/?id={target.pk}', {'role': 'Fondateur'}).status_code, 403)

    def test_rename_to_existing_username_is_409(self):
        target = self.make_user('cible', 'DRH')
        self.make_user('pris', 'DRH')
        self.assertEqual(self.api('patch', f'/api/auth/users/?id={target.pk}', {'username': 'pris'}).status_code, 409)

    def test_listing_hides_founder_role_for_non_superuser(self):
        roles = self.client.get('/api/auth/users/').json()['roles']
        self.assertNotIn('Fondateur', roles)


class TimetableAuthRequiredTests(ApiTestCase):
    """Chaque route EDT exige une session ; les ecritures refusent un JSON invalide."""

    def test_anonymous_requests_are_rejected(self):
        for method, url in (('get', '/api/rh/timetable/'), ('get', '/api/rh/timetable/lundi/'),
                            ('patch', '/api/rh/timetable/lundi/cell/'), ('post', '/api/rh/timetable/lundi/upload/'),
                            ('post', '/api/rh/timetable/replace/'), ('get', '/api/rh/timetable/archives/')):
            with self.subTest(url=url, method=method):
                self.assertIn(self.api(method, url).status_code, (401, 403))

    def test_invalid_json_on_cell_edit(self):
        self.login_as('Fondateur')
        self.assertEqual(self.api('patch', '/api/rh/timetable/lundi/cell/', '{oops').status_code, 400)
