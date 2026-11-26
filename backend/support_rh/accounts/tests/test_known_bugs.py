"""Anciens bugs connus, corriges le 18/10/2026 : tests de non-regression."""
import json

from accounts import views

from .helpers import PASSWORD, ApiTestCase


class FormerKnownBugTests(ApiTestCase):
    def test_successful_logins_do_not_consume_the_rate_limit(self):
        """Six connexions reussies en 5 min (ex. « Changer de compte ») restent acceptees."""
        self.make_user('drh', 'DRH')
        body = json.dumps({'username': 'drh', 'password': PASSWORD})
        for _ in range(views.LOGIN_RATE_LIMIT + 1):
            response = self.client.post('/api/auth/login/', data=body, content_type='application/json')
            self.client.post('/api/auth/logout/')
        self.assertEqual(response.status_code, 200)

    def test_drh_only_sees_staff_of_their_schools(self):
        from accounts.models import UserSchool

        self.make_staff('A', 'Alpha', 'NCIL')
        self.make_staff('B', 'Beta', 'NCILII')
        user = self.login_as('DRH')
        UserSchool.objects.filter(user=user).delete()
        UserSchool.objects.create(user=user, school=self.school('NCILII'))
        codes = [s['code'] for s in self.client.get('/api/rh/staff/').json()['staff']]
        self.assertEqual(codes, ['B'])
