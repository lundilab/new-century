"""Mots de passe : changement par le titulaire, reinitialisation par un administrateur."""
import json

from django.contrib.auth.models import User
from django.test import Client

from accounts import views
from accounts.models import AccountSecurity

from .helpers import PASSWORD, ApiTestCase


class OwnPasswordTests(ApiTestCase):
    url = '/api/auth/password/'

    def setUp(self):
        super().setUp()
        self.user = self.login_as('DRH')

    def change(self, current, new):
        return self.api('post', self.url, {'currentPassword': current, 'newPassword': new})

    def test_change_keeps_the_session_and_replaces_the_password(self):
        response = self.change(PASSWORD, 'Nouveau-Secret-2026!')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get('/api/auth/me/').status_code, 200)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('Nouveau-Secret-2026!'))
        self.assertFalse(AccountSecurity.objects.get(user=self.user).must_change_password)

    def test_other_sessions_of_the_account_are_closed(self):
        other = Client()
        other.force_login(self.user)
        self.change(PASSWORD, 'Nouveau-Secret-2026!')
        self.assertEqual(other.get('/api/auth/me/').status_code, 401)

    def test_wrong_current_password_weak_or_identical_new_password(self):
        self.assertEqual(self.change('mauvais', 'Nouveau-Secret-2026!').json()['error'], 'Le mot de passe actuel est incorrect.')
        self.assertEqual(
            self.change(PASSWORD, 'ab').json()['error'],
            'Le nouveau mot de passe doit contenir au moins 3 caractères.',
        )
        self.assertIn('différent', self.change(PASSWORD, PASSWORD).json()['error'])
        self.assertEqual(self.api('post', self.url, {'newPassword': 'x'}).status_code, 400)

    def test_change_accepts_four_digits_or_letters(self):
        response = self.change(PASSWORD, '1234')
        self.assertEqual(response.status_code, 200, response.content)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('1234'))

        response = self.change('1234', 'abcd')
        self.assertEqual(response.status_code, 200, response.content)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('abcd'))

    def test_wrong_current_password_is_rate_limited(self):
        for _ in range(views.LOGIN_RATE_LIMIT):
            self.change('mauvais', 'Nouveau-Secret-2026!')
        self.assertEqual(self.change(PASSWORD, 'Nouveau-Secret-2026!').status_code, 429)

    def test_requires_authentication(self):
        self.client.logout()
        self.assertEqual(self.change(PASSWORD, 'Nouveau-Secret-2026!').status_code, 401)


class TemporaryPasswordTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')

    def test_created_account_must_choose_its_password_before_using_the_hr_api(self):
        created = self.api('post', '/api/auth/users/', {'username': 'awa', 'password': 'Provisoire-Kola-2026!', 'role': 'DRH', 'schools': ['NCIL']}).json()['user']
        client = Client()
        login = client.post('/api/auth/login/', data=json.dumps({'username': 'awa', 'password': 'Provisoire-Kola-2026!'}), content_type='application/json')
        self.assertTrue(login.json()['user']['mustChangePassword'])
        blocked = client.get('/api/rh/departments/')
        self.assertEqual((blocked.status_code, blocked.json()['code']), (403, 'password_change_required'))
        # La session et le changement de mot de passe restent accessibles.
        self.assertEqual(client.get('/api/auth/me/').status_code, 200)
        client.post('/api/auth/password/', data=json.dumps({'currentPassword': 'Provisoire-Kola-2026!', 'newPassword': 'Awa-Personnel-2026!'}), content_type='application/json')
        self.assertEqual(client.get('/api/rh/departments/').status_code, 200)
        self.assertEqual(created['username'], 'awa')

    def test_reset_by_an_administrator_is_temporary_but_own_change_is_not(self):
        target = self.make_user('prof', 'Proviseur')
        self.api('patch', f'/api/auth/users/?id={target.pk}', {'password': 'Provisoire-Kola-2026!'})
        self.assertTrue(AccountSecurity.objects.get(user=target).must_change_password)
        founder = User.objects.get(username='user-fondateur')
        self.api('patch', f'/api/auth/users/?id={founder.pk}', {'password': 'Kola-Bambou-Perso-77!'})
        self.assertFalse(AccountSecurity.objects.get(user=founder).must_change_password)

    def test_accounts_without_security_row_are_not_blocked(self):
        self.client.force_login(self.make_user('ancien', 'DRH'))
        self.assertEqual(self.client.get('/api/rh/departments/').status_code, 200)
        self.assertFalse(self.client.get('/api/auth/me/').json()['user']['mustChangePassword'])
