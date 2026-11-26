"""Identifiants partages entre ecoles (16/11/2026).

Deux proviseurs peuvent tous deux se connecter avec « proviseur » s'ils sont
rattaches a des ecoles differentes (NCIL, NCILII) ; jamais dans la meme ecole.
"""
from django.contrib.auth.models import User

from accounts.login_names import login_name_of
from accounts.models import PasswordResetRequest

from .helpers import ApiTestCase

PWD_NCIL = 'Proviseur-Ncil-2026!'
PWD_NCILII = 'Proviseur-Ncilii-2026!'


class SharedLoginNameTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.founder = self.make_user('fondateur', 'Fondateur', superuser=True)
        self.client.force_login(self.founder)

    def create(self, schools, password, username='proviseur', role='Proviseur'):
        return self.api('post', '/api/auth/users/', {'username': username, 'password': password, 'role': role, 'schools': schools})

    def login(self, password, username='proviseur', school=None):
        self.client.logout()
        payload = {'username': username, 'password': password}
        if school:
            payload['school'] = school
        return self.api('post', '/api/auth/login/', payload)

    def two_proviseurs(self, second_password=PWD_NCILII):
        first = self.create(['NCIL'], PWD_NCIL)
        second = self.create(['NCILII'], second_password)
        self.assertEqual((first.status_code, second.status_code), (201, 201))
        return User.objects.get(pk=first.json()['user']['id']), User.objects.get(pk=second.json()['user']['id'])

    def test_same_login_in_two_different_schools(self):
        ncil, ncilii = self.two_proviseurs()
        # Meme identifiant affiche ; cle interne Django unique.
        self.assertEqual((login_name_of(ncil), login_name_of(ncilii)), ('proviseur', 'proviseur'))
        self.assertNotEqual(ncil.username, ncilii.username)
        listed = [user for user in self.api('get', '/api/auth/users/').json()['users'] if user['username'] == 'proviseur']
        self.assertEqual(sorted(user['schools'] for user in listed), [['NCIL'], ['NCILII']])

    def test_same_login_refused_in_the_same_school(self):
        self.two_proviseurs()
        response = self.create(['NCIL', 'NCBS'], 'Autre-Proviseur-2026!')
        self.assertEqual(response.status_code, 409)
        self.assertIn('déjà utilisé à NCIL', response.json()['error'])
        # Casse ignoree : « Proviseur » = « proviseur ».
        self.assertEqual(self.create(['NCILII'], 'Autre-Proviseur-2026!', username='Proviseur').status_code, 409)

    def test_account_without_school_keeps_a_unique_login(self):
        self.create(['NCIL'], PWD_NCIL)
        # Collaborateur sans ecole = toutes les ecoles : conflit avec tout compte du meme identifiant.
        response = self.create([], 'Collab-Proviseur-2026!', role='Collaborateur')
        self.assertEqual(response.status_code, 409)
        self.assertIn('écoles différentes', response.json()['error'])

    def test_moving_a_shared_login_into_the_other_school_is_refused(self):
        _ncil, ncilii = self.two_proviseurs()
        response = self.api('patch', f'/api/auth/users/?id={ncilii.pk}', {'schools': ['NCILII', 'NCIL']})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(sorted(ncilii.schools_link.values_list('school__code', flat=True)), ['NCILII'])
        # Changer d'ecole sans chevauchement reste possible.
        self.assertEqual(self.api('patch', f'/api/auth/users/?id={ncilii.pk}', {'schools': ['NCBS']}).status_code, 200)

    def test_each_proviseur_logs_in_with_his_own_password(self):
        ncil, ncilii = self.two_proviseurs()
        for password, expected in ((PWD_NCIL, ncil), (PWD_NCILII, ncilii)):
            response = self.login(password)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['user']['id'], expected.pk)
            self.assertEqual(response.json()['user']['username'], 'proviseur')
        self.assertEqual(self.login('mauvais-mot-de-passe').status_code, 401)
        # La cle interne ne sert pas d'identifiant.
        self.assertEqual(self.login(PWD_NCILII, username=ncilii.username).status_code, 401)

    def test_same_password_asks_for_the_school(self):
        ncil, _ncilii = self.two_proviseurs(second_password=PWD_NCIL)
        response = self.login(PWD_NCIL)
        self.assertEqual(response.status_code, 409)
        self.assertEqual((response.json()['needSchool'], response.json()['schools']), (True, ['NCIL', 'NCILII']))
        response = self.login(PWD_NCIL, school='NCIL')
        self.assertEqual((response.status_code, response.json()['user']['id']), (200, ncil.pk))

    def test_forgotten_password_with_shared_login(self):
        _ncil, ncilii = self.two_proviseurs()
        self.client.logout()
        # Sans ecole : reponse identique, le Fondateur choisira le compte.
        response = self.api('post', '/api/auth/password-reset/', {'username': 'proviseur'})
        self.assertEqual(response.status_code, 201)
        item = PasswordResetRequest.objects.get()
        self.assertIsNone(item.user)
        self.client.force_login(self.founder)
        listed = self.api('get', '/api/auth/password-reset/requests/').json()['requests'][0]
        self.assertEqual(sorted(candidate['schools'] for candidate in listed['candidates']), [['NCIL'], ['NCILII']])
        url = f'/api/auth/password-reset/requests/{item.pk}/approve/'
        self.assertEqual(self.api('post', url, {'code': '4826'}).status_code, 400)
        self.assertEqual(self.api('post', url, {'code': '4826', 'userId': ncilii.pk}).status_code, 200)
        response = self.login('4826', school='NCILII')
        self.assertEqual((response.status_code, response.json()['user']['id']), (200, ncilii.pk))

    def test_forgotten_password_with_school_targets_the_right_account(self):
        _ncil, ncilii = self.two_proviseurs()
        self.client.logout()
        self.assertEqual(self.api('post', '/api/auth/password-reset/', {'username': 'proviseur', 'school': 'NCILII'}).status_code, 201)
        self.assertEqual(PasswordResetRequest.objects.get().user, ncilii)
