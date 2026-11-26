"""Messages d'erreur sans detail technique et en-tetes de securite de l'API (2026-11-05)."""
from django.test import SimpleTestCase

from accounts.timetable_views import _timetable_error
from accounts.views import client_message

from .helpers import ApiTestCase


class ClientMessageTests(SimpleTestCase):
    def test_business_messages_are_kept(self):
        self.assertEqual(client_message(ValueError('Date d’effet invalide : 05/10/2026.'), 'x'), 'Date d’effet invalide : 05/10/2026.')

    def test_technical_details_are_hidden(self):
        for text in (
            "[Errno 2] No such file or directory: '/srv/ncil/DATA_POINTEUSE/lundi.xlsx'",
            'Traceback (most recent call last): ...',
            'relation "accounts_staff" does not exist (psycopg)',
            '<html><title>Server Error</title></html>',
            'x' * 400,
        ):
            with self.subTest(text=text[:30]), self.assertLogs('accounts.views', level='WARNING'):
                self.assertEqual(client_message(ValueError(text), 'Message générique.'), 'Message générique.')

    def test_missing_timetable_file_never_returns_its_path(self):
        with self.assertLogs('accounts.timetable_views', level='WARNING'):
            response = _timetable_error(FileNotFoundError(2, 'No such file or directory', '/srv/ncil/DATA_POINTEUSE/lundi.xlsx'))
        self.assertEqual(response.status_code, 404)
        self.assertNotIn(b'/srv/', response.content)
        self.assertNotIn(b'Errno', response.content)


class ApiSecurityHeadersTests(ApiTestCase):
    def test_api_responses_carry_security_headers(self):
        for url in ('/api/health/', '/api/rh/departments/'):
            with self.subTest(url=url):
                response = self.client.get(url)
                self.assertEqual(response['Cache-Control'], 'no-store')
                self.assertEqual(response['Content-Security-Policy'], "default-src 'none'; frame-ancestors 'none'")
                self.assertIn('camera=()', response['Permissions-Policy'])
                self.assertEqual(response['X-Content-Type-Options'], 'nosniff')
                self.assertEqual(response['X-Frame-Options'], 'DENY')

    def test_unknown_route_is_json_without_details(self):
        response = self.client.get('/api/rh/route-inexistante/')
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {'error': 'Ressource introuvable.'})
