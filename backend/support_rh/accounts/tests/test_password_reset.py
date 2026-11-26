"""« Mot de passe oublie » : demande au Fondateur, code provisoire a 4 chiffres."""
from datetime import timedelta

from django.core.cache import cache
from django.utils import timezone

from accounts import password_reset as pr
from accounts.models import PasswordResetRequest

from .helpers import PASSWORD, ApiTestCase


class PasswordResetFlowTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.awa = self.make_user('awa', 'DRH', first_name='Awa', last_name='Diop')
        self.founder = self.make_user('fondateur', superuser=True)

    def ask(self, username='awa', message='J’ai oublié mon mot de passe'):
        self.client.logout()
        return self.api('post', '/api/auth/password-reset/', {'username': username, 'message': message})

    def login(self, username='awa', password=PASSWORD):
        self.client.logout()
        return self.api('post', '/api/auth/login/', {'username': username, 'password': password})

    def as_founder(self):
        self.client.force_login(self.founder)

    def approve(self, request_id, code=None):
        self.as_founder()
        return self.api('post', f'/api/auth/password-reset/requests/{request_id}/approve/', {'code': code} if code else {})

    def test_full_flow_request_approve_login_and_choose_password(self):
        response = self.ask()
        self.assertEqual(response.status_code, 201, response.content)
        token = response.json()['token']
        pending = self.api('get', f'/api/auth/password-reset/status/?token={token}').json()
        self.assertEqual((pending['status'], pending['code']), ('pending', ''))

        self.as_founder()
        listing = self.api('get', '/api/auth/password-reset/requests/').json()
        self.assertEqual(listing['pending'], 1)
        item = listing['requests'][0]
        self.assertEqual((item['username'], item['name'], item['role'], item['accountFound']), ('awa', 'Awa Diop', 'DRH', True))

        approved = self.approve(item['id'], '4821')
        self.assertEqual(approved.status_code, 200, approved.content)
        self.assertEqual(approved.json()['code'], '4821')
        # Le lien « Consulter ma demande » affiche le code une fois accepte.
        status = self.api('get', f'/api/auth/password-reset/status/?token={token}').json()
        self.assertEqual((status['status'], status['code']), ('approved', '4821'))
        self.assertTrue(status['codeExpiresAt'])
        # Le Fondateur voit d'ou vient la demande.
        self.assertEqual(approved.json()['request']['ip'], '127.0.0.1')

        # Ancien mot de passe refuse ; code accepte, mais changement obligatoire.
        self.assertEqual(self.login().status_code, 401)
        logged = self.login(password='4821')
        self.assertEqual(logged.status_code, 200, logged.content)
        self.assertTrue(logged.json()['user']['mustChangePassword'])
        self.assertEqual(self.api('get', '/api/rh/departments/').json()['code'], 'password_change_required')
        changed = self.api('post', '/api/auth/password/', {'currentPassword': '4821', 'newPassword': 'Awa-Nouveau-2026!'})
        self.assertEqual(changed.status_code, 200, changed.content)
        self.assertEqual(PasswordResetRequest.objects.get().status, 'used')
        used = self.api('get', f'/api/auth/password-reset/status/?token={token}').json()
        # Le code a servi : il n'est plus affiche ni conserve.
        self.assertEqual((used['status'], used['code']), ('used', ''))
        self.assertEqual(PasswordResetRequest.objects.get().code, '')

    def test_same_answer_for_unknown_account(self):
        known, unknown = self.ask(), self.ask(username='personne')
        self.assertEqual((known.status_code, unknown.status_code), (201, 201))
        self.assertEqual(known.json()['message'], unknown.json()['message'])
        self.as_founder()
        rows = {item['username']: item for item in self.api('get', '/api/auth/password-reset/requests/').json()['requests']}
        self.assertFalse(rows['personne']['accountFound'])
        self.assertEqual(self.approve(rows['personne']['id']).status_code, 400)

    def test_one_pending_request_per_username(self):
        first = self.ask().json()['token']
        second = self.ask(message='Relance').json()['token']
        self.assertEqual(first, second)
        self.assertEqual(PasswordResetRequest.objects.count(), 1)
        self.assertEqual(PasswordResetRequest.objects.get().message, 'Relance')

    def test_requests_are_rate_limited_per_ip(self):
        for index in range(pr.RESET_REQUESTS_PER_HOUR):
            self.assertEqual(self.ask(username=f'user{index}').status_code, 201)
        self.assertEqual(self.ask(username='encore').status_code, 429)

    def test_validation(self):
        self.client.logout()
        self.assertEqual(self.api('post', '/api/auth/password-reset/', {'username': '  '}).status_code, 400)
        self.assertEqual(self.api('post', '/api/auth/password-reset/', '{oops').status_code, 400)
        self.assertEqual(self.api('get', '/api/auth/password-reset/status/?token=faux').status_code, 404)

    def test_only_the_founder_handles_requests(self):
        request_id = PasswordResetRequest.objects.get(token=self.ask().json()['token']).pk
        self.assertEqual(self.api('get', '/api/auth/password-reset/requests/').status_code, 401)
        for role in ('DRH', 'Admin'):
            self.client.force_login(self.make_user(f'u-{role}', role))
            self.assertEqual(self.api('get', '/api/auth/password-reset/requests/').status_code, 403)
            self.assertEqual(self.api('post', f'/api/auth/password-reset/requests/{request_id}/approve/', {}).status_code, 403)

    def test_code_rules_and_generated_code(self):
        request_id = PasswordResetRequest.objects.get(token=self.ask().json()['token']).pk
        for bad in ('123', '12345', 'abcd', '0000', '1234', '4321', '7890'):
            with self.subTest(code=bad):
                self.assertEqual(self.approve(request_id, bad).status_code, 400)
        generated = self.approve(request_id).json()['code']
        self.assertRegex(generated, r'^\d{4}$')
        self.assertFalse(pr.is_weak_code(generated))
        self.assertEqual(self.approve(request_id).status_code, 409)

    def test_reject_with_note(self):
        token = self.ask().json()['token']
        self.as_founder()
        request_id = PasswordResetRequest.objects.get(token=token).pk
        response = self.api('post', f'/api/auth/password-reset/requests/{request_id}/reject/', {'note': 'Venez me voir'})
        self.assertEqual(response.status_code, 200)
        status = self.api('get', f'/api/auth/password-reset/status/?token={token}').json()
        self.assertEqual((status['status'], status['note'], status['code']), ('rejected', 'Venez me voir', ''))
        self.assertEqual(self.login().status_code, 200)  # mot de passe inchange

    def test_code_expires(self):
        request_id = PasswordResetRequest.objects.get(token=self.ask().json()['token']).pk
        self.approve(request_id, '4821')
        PasswordResetRequest.objects.filter(pk=request_id).update(code_expires_at=timezone.now() - timedelta(minutes=1))
        response = self.login(password='4821')
        self.assertEqual(response.status_code, 401)
        self.assertIn('expiré', response.json()['error'])
        self.assertEqual(PasswordResetRequest.objects.get().status, 'expired')
        self.assertEqual(PasswordResetRequest.objects.get().code, '')
        self.assertFalse(self.awa.__class__.objects.get(pk=self.awa.pk).has_usable_password())

    def test_code_is_cancelled_after_too_many_wrong_attempts(self):
        request_id = PasswordResetRequest.objects.get(token=self.ask().json()['token']).pk
        self.approve(request_id, '4821')
        for _ in range(pr.RESET_MAX_ATTEMPTS - 1):
            self.assertEqual(self.login(password='9999').status_code, 401)
        last = self.login(password='9999')
        self.assertIn('annulé', last.json()['error'])
        cache.clear()
        # Meme le bon code ne fonctionne plus : il faut refaire une demande.
        self.assertEqual(self.login(password='4821').status_code, 401)
        self.assertEqual(PasswordResetRequest.objects.get().status, 'expired')

    def test_founder_account_cannot_be_reset_this_way(self):
        request_id = PasswordResetRequest.objects.get(token=self.ask(username='fondateur').json()['token']).pk
        response = self.approve(request_id, '4821')
        self.assertEqual(response.status_code, 400)
        self.assertIn('changepassword', response.json()['error'])


    def test_code_hidden_once_expired_by_time(self):
        token = self.ask().json()['token']
        request_id = PasswordResetRequest.objects.get(token=token).pk
        self.approve(request_id, '4821')
        PasswordResetRequest.objects.filter(pk=request_id).update(code_expires_at=timezone.now() - timedelta(minutes=1))
        status = self.api('get', f'/api/auth/password-reset/status/?token={token}').json()
        self.assertEqual((status['status'], status['code']), ('expired', ''))
