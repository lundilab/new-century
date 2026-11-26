"""Tests logiciels : l'application complete via HTTP, avec les vrais fichiers.

Contrairement aux tests d'API (client de test Django, CSRF desactive), ces
tests demarrent un vrai serveur (LiveServerTestCase) et le pilotent comme le
navigateur : cookie de session, jeton CSRF, JSON. Les donnees sont les vrais
exports de DATA_POINTEUSE (pointeuse NCIL / NCILII, fichier des grades) et les
vrais emplois du temps, lus sans jamais etre modifies.

Ignores si DATA_POINTEUSE est absent (ex. machine d'integration sans donnees).
"""
import http.cookiejar
import json
import unittest
import urllib.error
import urllib.request
from datetime import date
from pathlib import Path
from unittest import mock

from django.conf import settings
from django.contrib.auth.models import Group, User
from django.core.cache import cache
from django.test import LiveServerTestCase, override_settings

from .helpers import FAST_HASHERS, PASSWORD

DATA = Path(settings.BASE_DIR).parent.parent / 'DATA_POINTEUSE'


def latest_export(folder):
    """Export de la pointeuse depose dans le dossier (le nom change a chaque export)."""
    files = sorted((path for path in folder.glob('*.xls*') if not path.name.startswith('~')), key=lambda path: path.stat().st_mtime)
    return files[-1] if files else folder / 'absent.xls'


PUNCH_FILES = {school: latest_export(DATA / f'Pointeuse {school}') for school in ('NCIL', 'NCILII')}
GRADE_FILE = DATA / 'Grade COLLABORATEUR' / 'perm_vaccat.xlsx'
HAS_DATA = all(path.is_file() for path in [*PUNCH_FILES.values(), GRADE_FILE])


def read_punch_file(path):
    """Lecture du .xls comme le navigateur (SheetJS, raw: false) : texte nettoye."""
    import xlrd

    sheet = xlrd.open_workbook(str(path)).sheet_by_index(0)
    return [[str(sheet.cell_value(row, col)).strip() for col in range(sheet.ncols)] for row in range(sheet.nrows)]


def read_grade_file(path):
    from openpyxl import load_workbook

    sheet = load_workbook(path, read_only=True, data_only=True).active
    return [['' if value is None else str(value).strip() for value in row] for row in sheet.iter_rows(values_only=True)]


class BrowserSession:
    """Client HTTP minimal avec cookies et jeton CSRF, comme le frontend."""

    def __init__(self, base_url):
        self.base_url = base_url
        self.cookies = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cookies))

    def csrf(self):
        return self.request('GET', '/api/auth/csrf/')[1]['csrfToken']

    def request(self, method, path, body=None, csrf=True):
        headers = {'Accept': 'application/json'}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers['Content-Type'] = 'application/json'
        if method != 'GET' and csrf:
            headers['X-CSRFToken'] = self.csrf()
        request = urllib.request.Request(self.base_url + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(request, timeout=60) as response:
                return response.status, json.loads(response.read() or b'{}')
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b'{}')

    def get(self, path):
        return self.request('GET', path)

    def post(self, path, body, csrf=True):
        return self.request('POST', path, body, csrf)


@unittest.skipUnless(HAS_DATA, 'DATA_POINTEUSE absent : fichiers reels indisponibles')
# STATIC_URL / MEDIA_URL : requis par le serveur de test de Django (le projet n'en sert pas).
@override_settings(PASSWORD_HASHERS=FAST_HASHERS, TIMETABLE_DIR=str(DATA), ALLOWED_HOSTS=['*'],
                   STATIC_URL='/static/', MEDIA_URL='/media/')
class RealFilesSoftwareTests(LiveServerTestCase):
    def setUp(self):
        super().setUp()
        cache.clear()
        # Fin octobre revolue : tout le mois est evaluable, quel que soit le jour d'execution.
        self.enterContext(mock.patch('accounts.attendance_analysis.today_local', return_value=date(2026, 11, 1)))
        for role in ('DRH', 'Proviseur'):
            user = User.objects.create_user(username=role.lower(), password=PASSWORD)
            user.groups.add(Group.objects.get_or_create(name=role)[0])
        self.browser = BrowserSession(self.live_server_url)

    def login(self, username):
        status, body = self.browser.post('/api/auth/login/', {'username': username, 'password': PASSWORD})
        self.assertEqual(status, 200, body)
        return body['user']

    def import_punches(self, school):
        path = PUNCH_FILES[school]
        return self.browser.post('/api/rh/weekly-imports/', {
            'department': school, 'filename': path.name, 'weekStart': '2026-10-01',
            'rows': read_punch_file(path), 'mode': 'week',
        })

    def test_server_is_up_and_protected(self):
        self.assertEqual(self.browser.get('/api/health/'), (200, {'status': 'ok'}))
        self.assertEqual(self.browser.get('/api/rh/teachers/?school=NCIL')[0], 401)
        # Sans jeton CSRF, une ecriture est refusee meme une fois connecte.
        self.login('drh')
        status, body = self.browser.post('/api/rh/weekly-imports/', {'department': 'NCIL'}, csrf=False)
        self.assertEqual(status, 403)
        self.assertIn('jeton de sécurité', body['error'])

    def test_full_month_workflow_with_real_files(self):
        self.login('drh')

        # 1. Les deux exports de la pointeuse (en-tete francais) s'importent tels quels.
        for school in ('NCIL', 'NCILII'):
            status, body = self.import_punches(school)
            self.assertEqual(status, 201, body)
            self.assertEqual(body['rowsImported'], len(read_punch_file(PUNCH_FILES[school])) - 1)
            self.assertEqual(body['summary']['month'], '2026-10')
            self.assertTrue(body['summary']['timetableMatched'])

        # 2. Fichier des grades : 20 lignes, 16 enseignants presents dans l'export
        # d'octobre. Absents de l'export : Kenfack Tamegue Sandio (seul « KENFACK
        # VERLIN » pointe) et l'administration (Principal, VP, SCLC).
        status, body = self.browser.post('/api/rh/staff/employment/import/', {
            'school': 'NCIL', 'filename': GRADE_FILE.name, 'rows': read_grade_file(GRADE_FILE)})
        self.assertEqual(status, 200, body)
        self.assertEqual(body['entries'], 20)
        # Tout le monde est vacataire par defaut : 14 passent permanents, 2 restent vacataires.
        self.assertEqual((len(body['applied']), len(body['unchanged'])), (14, 2))
        self.assertEqual(sorted(item['name'] for item in body['unmatched']),
                         ['David Nanyowe Tama', 'Kenfack Tamegue Sandio', 'Mrs. Tabe Yvonne Oneke', 'Tem Albert Chi'])
        vacataires = sorted(item['staffCode'] for item in body['unchanged'] if item['employment'] == 'vacataire')
        self.assertEqual(len(vacataires), 2)

        status, listing = self.browser.get('/api/rh/staff/employment/?school=NCIL')
        self.assertEqual(status, 200)
        self.assertEqual((listing['counts']['permanent'], listing['counts']['vacataire']), (14, 63 - 14))
        # Le fichier ne donne pas les jours : 14 permanents a completer par la DRH.
        self.assertEqual(listing['counts']['daysMissing'], 14)

        # 3. Les modules lisent le statut : cartes, irregularites, semaines, ponctualite.
        status, teachers = self.browser.get('/api/rh/teachers/?school=NCIL')
        self.assertEqual(status, 200)
        by_code = {item['staffCode']: item for item in teachers['teachers'] if item['staffCode']}
        self.assertTrue(any(by_code.get(code, {}).get('employment') == 'vacataire' for code in vacataires))

        status, irregularities = self.browser.get('/api/rh/irregularities/?department=NCIL&limit=500')
        self.assertEqual(status, 200)
        self.assertTrue(all('employment' in item for item in irregularities['irregularities']))
        vacataire_items = [item for item in irregularities['irregularities'] if item['employment'] == 'vacataire']
        self.assertTrue(all(item['detail'].startswith(('Vacataire', 'Absent')) for item in vacataire_items))

        for path in ('/api/rh/attendance/weeks/?school=NCIL', '/api/rh/irregularities/weeks/?school=NCILII',
                     '/api/rh/punctuality/?department=NCIL', '/api/rh/teachers/?school=NCILII'):
            with self.subTest(path=path):
                self.assertEqual(self.browser.get(path)[0], 200)

        # 4. La DRH change un statut a une date : historique conserve.
        person = next(item for item in listing['staff'] if item['code'] == vacataires[0])
        status, body = self.browser.post(f"/api/rh/staff/{person['id']}/employment/", {
            'employment': 'permanent', 'workDays': ['lundi', 'mercredi'], 'effectiveFrom': '2026-10-15', 'comment': 'Passage en permanent'})
        self.assertEqual(status, 200, body)
        self.assertEqual(body['staff']['employment'], 'permanent')
        self.assertEqual([item['employment'] for item in body['staff']['history']], ['vacataire', 'permanent'])

        # 5. Reimport du meme mois : version suivante, statuts conserves.
        status, body = self.import_punches('NCIL')
        self.assertEqual(status, 201, body)
        self.assertEqual(body['import']['version'], 2)
        status, listing = self.browser.get('/api/rh/staff/employment/?school=NCIL')
        self.assertEqual(listing['counts']['permanent'], 15)

        # 6. Export du releve a jour (module Rapports).
        status, export = self.browser.get(f"/api/rh/weekly-imports/{body['import']['id']}/export/")
        self.assertEqual(status, 200)

    def test_permanent_contract_days_on_real_data(self):
        """NGANTCHA ALAIN, permanent lundi / mercredi / jeudi (export d'octobre).

        Il ne pointe jamais un jeudi : jeudis 1, 8 et 15 absents (jours dus).
        Le vendredi est hors contrat : aucune presence n'est exigee, et le temps
        pointe hors cours compte en heures supplementaires.
        """
        self.login('drh')
        self.assertEqual(self.import_punches('NCIL')[0], 201)
        status, listing = self.browser.get('/api/rh/staff/employment/?school=NCIL')
        alain = next(item for item in listing['staff'] if item['code'] == 'NC3-000')
        status, body = self.browser.post(f"/api/rh/staff/{alain['id']}/employment/", {
            'employment': 'permanent', 'workDays': ['lundi', 'mercredi', 'jeudi'], 'effectiveFrom': '2026-09-01'})
        self.assertEqual(status, 200, body)
        self.assertEqual(body['staff']['workDays'], ['lundi', 'mercredi', 'jeudi'])

        status, detail = self.browser.get('/api/rh/teachers/detail/?school=NCIL&teacher=NC3-000')
        self.assertEqual(status, 200, detail)
        self.assertEqual(detail['teacher']['workDays'], ['lundi', 'mercredi', 'jeudi'])
        days = {day['date']: day for day in detail['days']}
        for thursday in ('2026-10-01', '2026-10-08', '2026-10-15'):
            with self.subTest(day=thursday):
                self.assertTrue(days[thursday]['contractDay'])
                self.assertEqual(days[thursday]['status'], 'ABSENT')
        fridays = [days[value] for value in ('2026-10-02', '2026-10-09', '2026-10-16')]
        self.assertTrue(all(day['contractDay'] is False and day['firstScan'] for day in fridays))
        self.assertEqual(detail['teacher']['stats']['overtimeMinutes'], sum(day['overtimeMinutes'] for day in detail['days']))
        self.assertGreater(detail['teacher']['stats']['overtimeMinutes'], 0)

        # Les jeudis manques sont des absences a traiter ; les vendredis n'en sont pas.
        status, irregularities = self.browser.get('/api/rh/irregularities/?department=NCIL&limit=500')
        mine = {(item['date'], item['type']) for item in irregularities['irregularities'] if item['staffCode'] == 'NC3-000'}
        self.assertIn(('2026-10-08', 'ABSENT'), mine)
        self.assertFalse({item for item in mine if item[0] in ('2026-10-02', '2026-10-09')})

    def test_proviseur_reads_but_cannot_change_status(self):
        self.login('drh')
        self.assertEqual(self.import_punches('NCIL')[0], 201)
        self.browser = BrowserSession(self.live_server_url)
        self.login('proviseur')
        self.assertEqual(self.browser.get('/api/rh/staff/employment/?school=NCIL')[0], 200)
        status, _ = self.browser.post('/api/rh/staff/employment/import/', {'school': 'NCIL', 'rows': read_grade_file(GRADE_FILE)})
        self.assertEqual(status, 403)
