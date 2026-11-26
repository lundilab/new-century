"""Scenario de bout en bout (test systeme) avec le vrai flux CSRF.

Fondateur cree une DRH -> la DRH se connecte -> regle la ponctualite ->
importe le releve -> consulte, corrige -> classement -> prime -> rapport.
"""
import json

from django.test import Client

from .helpers import MONDAY, MONTH_HEADERS, TUESDAY, ApiTestCase, month_row

ORIGIN = 'http://localhost:5173'


class BrowserLikeClient:
    """Client qui se comporte comme le frontend : cookie CSRF + en-tete X-CSRFToken."""

    def __init__(self):
        self.client = Client(enforce_csrf_checks=True)
        self.client.get('/api/auth/csrf/')

    def call(self, method, url, payload=None):
        headers = {'HTTP_ORIGIN': ORIGIN}
        if method != 'get':
            headers['HTTP_X_CSRFTOKEN'] = self.client.cookies['csrftoken'].value
        kwargs = {'content_type': 'application/json', 'data': json.dumps(payload)} if payload is not None else {}
        response = getattr(self.client, method)(url, **kwargs, **headers)
        return response.status_code, (response.json() if response['Content-Type'] == 'application/json' else None)


class EndToEndScenarioTests(ApiTestCase):
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True

    def test_full_monthly_cycle(self):
        self.make_user('fondateur', 'Fondateur')

        founder = BrowserLikeClient()
        status, _ = founder.call('post', '/api/auth/login/', {'username': 'fondateur', 'password': 'TestPassword-2026!'})
        self.assertEqual(status, 200)
        status, body = founder.call('post', '/api/auth/users/', {
            'username': 'awa.diop', 'firstName': 'Awa', 'lastName': 'Diop',
            'email': 'awa.diop@ncil.sn', 'password': 'Drh-Solide-2026!', 'role': 'DRH',
            'schools': ['NCIL'],
        })
        self.assertEqual(status, 201, body)

        drh = BrowserLikeClient()
        status, body = drh.call('post', '/api/auth/login/', {'username': 'awa.diop', 'password': 'Drh-Solide-2026!'})
        self.assertEqual((status, body['user']['role'], body['user']['mustChangePassword']), (200, 'DRH', True))
        # Mot de passe provisoire : l'API RH est fermee tant qu'il n'est pas change.
        status, body = drh.call('get', '/api/rh/weekly-imports/')
        self.assertEqual((status, body['code']), (403, 'password_change_required'))
        status, body = drh.call('post', '/api/auth/password/', {'currentPassword': 'Drh-Solide-2026!', 'newPassword': 'Awa-Personnel-2026!'})
        self.assertEqual((status, body['user']['mustChangePassword']), (200, False))

        status, _ = drh.call('patch', '/api/rh/punctuality-policy/', {'standardStart': '07:30', 'graceMinutes': 10})
        self.assertEqual(status, 200)

        # Enseignants permanents sur leurs jours de cours (retards controles).
        self.make_permanents([('T-01', 'Ngantcha Alain'), ('T-02', 'John Doe')])
        status, body = drh.call('post', '/api/rh/weekly-imports/', {
            'department': 'NCIL', 'filename': 'ncil-111026-Punch+Record.xls', 'weekStart': '2026-10-01',
            'rows': [
                ['Staff Code', 'Name', *MONTH_HEADERS],
                # Cours le lundi 07:30 : absent le 5, 20 min de retard le 12.
                month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-12': '07:50\n15:30'}, default='07:25\n15:30'),
                month_row('T-02', 'John Doe', default='07:15\n15:30'),
            ],
        })
        self.assertEqual(status, 201, body)
        import_id = body['import']['id']
        self.assertEqual((body['summary']['absent'], body['summary']['late']), (1, 1))

        status, body = drh.call('get', '/api/rh/irregularities/?department=NCIL')
        statuses = {(i['staffCode'], i['date']): i['status'] for i in body['irregularities']}
        self.assertEqual(statuses[('T-01', MONDAY)], 'ABSENT')
        self.assertEqual(statuses[('T-01', '2026-10-12')], 'LATE')

        status, _ = drh.call('post', '/api/rh/irregularities/', {
            'importId': import_id, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'Certificat médical',
        })
        self.assertEqual(status, 200)

        status, body = drh.call('get', '/api/rh/punctuality/?year=2026')
        ranking = [r['code'] for r in body['ranking']]
        self.assertEqual(ranking, ['T-02', 'T-01'])

        status, body = drh.call('post', '/api/rh/bonuses/', {
            'staffCode': 'T-02', 'bonusType': 'PUNCTUALITY', 'title': 'Ponctualité octobre', 'amount': '15000', 'awardedOn': '2026-10-31',
        })
        self.assertEqual(status, 201, body)

        status, body = drh.call('get', f'/api/rh/weekly-imports/{import_id}/report/')
        self.assertEqual((status, body['summary']['filename']), (200, 'ncil-111026-Punch+Record.xls'))

        # Le Surveillant voit les irregularites mais ne peut pas les corriger.
        self.make_user('surveillant', 'Surveillant')
        sv = BrowserLikeClient()
        sv.call('post', '/api/auth/login/', {'username': 'surveillant', 'password': 'TestPassword-2026!'})
        self.assertEqual(sv.call('get', '/api/rh/irregularities/')[0], 200)
        self.assertEqual(sv.call('post', '/api/rh/irregularities/', {'importId': import_id, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'PRESENT'})[0], 403)

        status, _ = drh.call('post', '/api/auth/logout/')
        self.assertEqual(drh.call('get', '/api/rh/bonuses/')[0], 401)

    def test_mutations_without_csrf_token_are_rejected(self):
        self.make_user('drh', 'DRH')
        client = Client(enforce_csrf_checks=True)
        client.force_login(self.make_user('drh2', 'DRH'))
        response = client.post('/api/rh/bonuses/', data='{}', content_type='application/json', HTTP_ORIGIN=ORIGIN)
        self.assertEqual(response.status_code, 403)


class WeeklyCycleScenarioTests(ApiTestCase):
    """Semaine complete d'une ecole, en conditions reelles (CSRF, roles) :

    DRH importe -> Pointages (semaine) -> Irregularites : justifie et confirme
    -> fin de semaine : rapport date genere automatiquement -> decision tardive
    -> rapport a mettre a jour -> v2 -> Ponctualite -> prime validee -> isolation ecole.
    """
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True


    def test_week_from_import_to_report_and_bonus(self):
        self.make_user('awa', 'DRH')
        drh = BrowserLikeClient()
        self.assertEqual(drh.call('post', '/api/auth/login/', {'username': 'awa', 'password': 'TestPassword-2026!'})[0], 200)

        # Import : NGANTCHA (cours lundi 07:30) absent le 5 ; JOHN DOE (lundi + mardi) en retard le mardi 6.
        self.make_permanents([('T-01', 'Ngantcha Alain'), ('T-02', 'John Doe')])
        status, body = drh.call('post', '/api/rh/weekly-imports/', {
            'department': 'NCIL', 'filename': 'ncil-octobre.xls', 'weekStart': '2026-10-01',
            'rows': [
                ['Staff Code', 'Name', *MONTH_HEADERS],
                month_row('T-01', 'Ngantcha Alain', {MONDAY: ''}, default='07:20\n15:30'),
                month_row('T-02', 'John Doe', {TUESDAY: '07:55\n15:30'}, default='07:15\n15:30'),
            ],
        })
        self.assertEqual(status, 201, body)
        import_id = body['import']['id']

        # Pointages : semaine 2 (05 -> 11/10) avec arrivees et departs.
        status, weeks = drh.call('get', '/api/rh/attendance/weeks/?school=NCIL')
        week2 = weeks['weeks'][1]
        self.assertEqual((week2['start'], week2['state']), (MONDAY, 'complete'))
        john = next(p for p in week2['staff'] if p['code'] == 'T-02')
        self.assertEqual((john['stats']['lateDays'], john['stats']['averageDeparture']), (1, '15:30'))

        # Irregularites de la semaine 2 : une absence et un retard (25 min).
        status, irr = drh.call('get', '/api/rh/irregularities/weeks/?school=NCIL')
        cases = {(i['staffCode'], i['type'], i['minutes']) for i in irr['weeks'][1]['irregularities']}
        self.assertEqual(cases, {('T-01', 'ABSENT', 0), ('T-02', 'LATE', 25)})

        # La DRH justifie l'absence et confirme le retard.
        for code, day, decision, reason in (('T-01', MONDAY, 'JUSTIFIED', 'Certificat médical'), ('T-02', TUESDAY, 'LATE', 'Aucun motif')):
            status, _ = drh.call('post', '/api/rh/irregularities/', {'importId': import_id, 'staffCode': code, 'date': day, 'status': decision, 'reason': reason})
            self.assertEqual(status, 200)

        # Fin de semaine (« aujourd'hui » = 1er novembre) : rapport date, decisions conservees.
        status, reports = drh.call('get', '/api/rh/reports/weekly/?school=NCIL')
        report = next(r for r in reports['reports'] if r['weekStart'] == MONDAY)
        self.assertEqual((report['weekEnd'], report['version'], report['automatic'], report['outdated']), ('2026-10-11', 1, True, False))
        status, detail = drh.call('get', f"/api/rh/reports/weekly/{report['id']}/")
        decisions = [(d['staffCode'], d['status'], d['reason']) for d in detail['payload']['decisions']]
        self.assertEqual(decisions, [('T-01', 'JUSTIFIED', 'Certificat médical'), ('T-02', 'LATE', 'Aucun motif')])
        self.assertEqual((detail['payload']['summary']['justified'], detail['payload']['summary']['unjustified']), (1, 1))

        # Decision tardive : le rapport le signale ; la mise a jour cree la v2 et garde la v1.
        drh.call('post', '/api/rh/irregularities/', {'importId': import_id, 'staffCode': 'T-02', 'date': TUESDAY, 'status': 'EXCUSED', 'reason': 'Panne de bus'})
        status, reports = drh.call('get', '/api/rh/reports/weekly/?school=NCIL')
        self.assertTrue(next(r for r in reports['reports'] if r['weekStart'] == MONDAY)['outdated'])
        status, v2 = drh.call('post', f"/api/rh/reports/weekly/{report['id']}/regenerate/")
        self.assertEqual((status, v2['version'], v2['payload']['summary']['justified']), (201, 2, 2))
        status, old = drh.call('get', f"/api/rh/reports/weekly/{report['id']}/")
        self.assertEqual(old['payload']['summary']['justified'], 1)

        # Ponctualite du mois puis prime validee pour le plus ponctuel.
        status, ranking = drh.call('get', '/api/rh/punctuality/?department=NCIL&month=2026-10')
        best = ranking['ranking'][0]
        # Les deux sont a 100 % (retard de T-02 excuse, absence de T-01 justifiee) :
        # departage par le nombre de jours de cours evalues (T-02 a cours lundi et mardi).
        self.assertEqual([(r['code'], r['punctualityRate'], r['absentDays']) for r in ranking['ranking']], [('T-02', 100.0, 0), ('T-01', 100.0, 0)])
        status, bonus = drh.call('post', '/api/rh/bonuses/', {'items': [{
            'staffCode': best['code'], 'department': 'NCIL', 'bonusType': 'PUNCTUALITY', 'title': 'Ponctualité octobre',
            'amount': '15000', 'awardedOn': '2026-10-31',
        }]})
        self.assertEqual((status, len(bonus['created'])), (201, 1))
        status, again = drh.call('post', '/api/rh/bonuses/', {'items': [{
            'staffCode': best['code'], 'department': 'NCIL', 'bonusType': 'PUNCTUALITY', 'title': 'Doublon',
            'amount': '15000', 'awardedOn': '2026-10-31',
        }]})
        self.assertEqual((len(again['created']), len(again['skipped'])), (0, 1))

        # Isolation : rien de NCIL ne remonte pour NCILII.
        for url in ('/api/rh/attendance/weeks/?school=NCILII', '/api/rh/reports/weekly/?school=NCILII', '/api/rh/teachers/?school=NCILII'):
            status, data = drh.call('get', url)
            self.assertEqual(status, 200)
            self.assertFalse(data.get('weeks') or data.get('reports') or data.get('teachers'), url)
        status, bonuses = drh.call('get', '/api/rh/bonuses/?department=NCILII')
        self.assertEqual(bonuses['bonuses'], [])

        # Un Proviseur ne peut ni justifier ni lire les rapports.
        self.make_user('prov', 'Proviseur')
        prov = BrowserLikeClient()
        prov.call('post', '/api/auth/login/', {'username': 'prov', 'password': 'TestPassword-2026!'})
        self.assertEqual(prov.call('post', '/api/rh/irregularities/', {'importId': import_id, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'ABSENT'})[0], 403)
        self.assertEqual(prov.call('get', '/api/rh/reports/weekly/?school=NCIL')[0], 403)
