"""Module Rapports : tableau des observations de la pointeuse (2026-11-03)."""
from datetime import date

from accounts import employment as emp
from accounts.models import AttendanceCorrection, ReportSpecialDays, Staff

from .helpers import ApiTestCase, month_row

DAY = '07:20\n15:00'  # journée normale : arrivée et départ


class ReportObservationsTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.drh = self.login_as('DRH')
        response = self.import_month([
            # Permanent, présent lundi et mercredi (lundi : cours à 07:30).
            month_row('T-01', 'Ngantcha Alain', {
                '2026-10-05': '',               # lundi : absent
                '2026-10-07': '12:00',          # mercredi : une seule fois
                '2026-10-14': '07:29\n07:30',   # mercredi : double badge, pas de fin
                '2026-10-21': '',               # mercredi sans cours : il doit venir
            }, default=DAY),
            # Vacataire (défaut) : cours lundi et mardi à 07:30.
            month_row('T-02', 'John Doe', {
                '2026-10-06': '',               # mardi : absent à son cours
                '2026-10-12': '07:31',          # un seul pointage : pas une faute pour lui
            }, default=DAY),
            # Personne sans irrégularité : doit rester disponible dans le filtre global.
            month_row('T-03', 'Comptable Test', default=DAY),
            # Personne sans aucun pointage : exclue du filtre global.
            month_row('T-04', 'Sans Pointage'),
        ])
        self.assertEqual(response.status_code, 201, response.content)
        emp.set_employment(Staff.objects.get(staff_code='T-01'), 'permanent', date(2026, 10, 1),
                           work_days=['lundi', 'mercredi'], user=self.drh)

    def get(self, **params):
        query = '&'.join(f'{key}={value}' for key, value in {'school': 'NCIL', 'month': '2026-10', **params}.items())
        response = self.client.get(f'/api/rh/reports/observations/?{query}')
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    @staticmethod
    def by_day(data, code):
        return {row['date']: row for row in data['rows'] if row['staffCode'] == code}

    def test_permanent_days_and_punch_anomalies(self):
        rows = self.by_day(self.get(personnelType='collaborator', employment='permanent'), 'T-01')
        self.assertEqual(set(rows), {'2026-10-05', '2026-10-07', '2026-10-14', '2026-10-21'})
        self.assertEqual(rows['2026-10-05']['types'], ['ABSENT'])
        self.assertIn('aucun pointage', rows['2026-10-05']['observation'])
        self.assertEqual(rows['2026-10-07']['types'], ['SINGLE_PUNCH'])
        self.assertIn('Pointé 1 seule fois à 12:00', rows['2026-10-07']['observation'])
        self.assertEqual(rows['2026-10-14']['types'], ['NO_END'])
        self.assertIn('07:29 – 07:30', rows['2026-10-14']['observation'])
        self.assertIn('sans heure de fin', rows['2026-10-14']['observation'])
        self.assertIn('jour de présence du permanent', rows['2026-10-21']['observation'])
        self.assertEqual((rows['2026-10-05']['employment'], rows['2026-10-05']['workDays']), ('permanent', ['lundi', 'mercredi']))
        # Un mardi (ni jour de présence, ni cours) n'est jamais une absence.
        self.assertNotIn('2026-10-06', rows)

    def test_each_observation_carries_its_time(self):
        rows = self.by_day(self.get(personnelType='collaborator'), 'T-01')
        events = lambda day: [(e['type'], e['time']) for e in rows[day]['events']]  # noqa: E731
        self.assertEqual(events('2026-10-05'), [('ABSENT', '07:30')])      # heure attendue : 1er cours
        self.assertEqual(events('2026-10-07'), [('SINGLE_PUNCH', '12:00')])
        self.assertEqual(events('2026-10-14'), [('NO_END', '07:29 – 07:30')])
        self.assertEqual(events('2026-10-21'), [('ABSENT', '')])           # jour de présence sans cours
        self.assertTrue(all(e['detail'] for day in rows for e in rows[day]['events']))

    def test_vacataire_is_judged_on_lessons_only(self):
        data = self.get(personnelType='collaborator', employment='vacataire')
        self.assertEqual({row['staffCode'] for row in data['rows']}, {'T-02'})
        rows = self.by_day(data, 'T-02')
        self.assertEqual(rows['2026-10-06']['types'], ['ABSENT'])
        self.assertIn('1 cours prévu(s)', rows['2026-10-06']['observation'])
        # Pointé une seule fois à l'heure de son cours : rien à signaler.
        self.assertNotIn('2026-10-12', rows)

    def test_all_collaborators_and_counts(self):
        data = self.get(personnelType='collaborator')
        self.assertEqual({row['staffCode'] for row in data['rows']}, {'T-01', 'T-02'})
        self.assertEqual({person['staffCode'] for person in data['staff']}, {'T-01', 'T-02', 'T-03', 'T-04'})
        punches = {person['staffCode']: person['hasPunch'] for person in data['staff']}
        self.assertEqual(punches, {'T-01': True, 'T-02': True, 'T-03': True, 'T-04': False})
        punched_dates = {person['staffCode']: person['punchedDates'] for person in data['staff']}
        self.assertIn('2026-10-07', punched_dates['T-01'])
        self.assertIn('2026-10-14', punched_dates['T-02'])
        self.assertEqual(punched_dates['T-04'], [])
        self.assertTrue(all(person['inLatestRoster'] for person in data['staff']))
        self.assertEqual(data['staff'], sorted(data['staff'], key=lambda person: (person['name'].casefold(), person['staffCode'])))
        self.assertEqual(data['counts']['people'], 2)
        self.assertEqual(data['counts']['byType']['NO_END'], 1)
        self.assertEqual((data['import']['evaluatedUntil'], data['month'], data['mode']), ('2026-10-31', '2026-10', 'timetable'))
        # Tri : nom puis date.
        self.assertEqual([row['name'] for row in data['rows']], sorted((row['name'] for row in data['rows']), key=str.casefold))

    def test_selecting_multiple_months_combines_observations_for_the_same_staff(self):
        self.today.return_value = date(2026, 11, 30)
        headers = [f'11-{day:02d}' for day in range(1, 31)]
        november_row = ['T-02', 'John Doe', *[
            '' if day == 3 else DAY for day in range(1, 31)
        ]]
        response = self.api('post', '/api/rh/weekly-imports/', {
            'department': 'NCIL',
            'filename': 'novembre.xls',
            'weekStart': '2026-11-01',
            'rows': [['Staff Code', 'Name', *headers], november_row],
            'personnelType': 'collaborator',
            'mode': 'replace',
        })
        self.assertEqual(response.status_code, 201, response.content)

        data = self.get(personnelType='collaborator', months='2026-10,2026-11')
        absences = [row['date'] for row in data['rows'] if row['staffCode'] == 'T-02' and 'ABSENT' in row['types']]
        self.assertEqual(absences, ['2026-10-06', '2026-11-03'])
        self.assertEqual([item['month'] for item in data['imports']], ['2026-10', '2026-11'])
        self.assertEqual(data['counts']['byType']['ABSENT'], 4)
        roster_status = {person['staffCode']: person['inLatestRoster'] for person in data['staff']}
        self.assertFalse(roster_status['T-01'])
        self.assertTrue(roster_status['T-02'])

    def test_multiple_month_selection_rejects_invalid_months(self):
        response = self.client.get('/api/rh/reports/observations/?school=NCIL&months=2026-10,2026-1')
        self.assertEqual(response.status_code, 400)

    def test_user_special_days_exclude_all_observations_for_selected_dates(self):
        response = self.api('put', '/api/rh/reports/special-days/?school=NCIL&month=2026-10', {
            'dates': ['2026-10-07', '2026-10-05', '2026-10-07'],
        })
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()['dates'], ['2026-10-05', '2026-10-07'])
        self.assertEqual(ReportSpecialDays.objects.get().user, self.drh)

        data = self.get(personnelType='collaborator')
        self.assertEqual(data['specialDays'], ['2026-10-05', '2026-10-07'])
        self.assertNotIn('2026-10-05', {row['date'] for row in data['rows']})
        self.assertNotIn('2026-10-07', {row['date'] for row in data['rows']})
        self.assertEqual(data['counts']['byType']['ABSENT'], 2)

        other_user = self.make_user('other-drh', 'DRH', schools=['NCIL'])
        self.client.force_login(other_user)
        other_data = self.client.get('/api/rh/reports/observations/?school=NCIL&month=2026-10').json()
        self.assertEqual(other_data['specialDays'], [])
        self.assertIn('2026-10-05', {row['date'] for row in other_data['rows']})

        self.client.force_login(self.drh)
        cleared = self.api('put', '/api/rh/reports/special-days/?school=NCIL&month=2026-10', {'dates': []})
        self.assertEqual((cleared.status_code, cleared.json()['dates']), (200, []))
        self.assertFalse(ReportSpecialDays.objects.exists())

    def test_special_days_validate_month_and_calendar_dates(self):
        url = '/api/rh/reports/special-days/?school=NCIL&month=2026-10'
        for dates in (['2026-09-30'], ['2026-10-32'], ['2026-10-5'], '2026-10-05'):
            with self.subTest(dates=dates):
                response = self.api('put', url, {'dates': dates})
                self.assertEqual(response.status_code, 400)
        self.assertFalse(ReportSpecialDays.objects.exists())

    def test_regularized_days_leave_the_report(self):
        # 2026-12-01 : justifiée, excusée ou « présent » -> plus dans le rapport.
        report = self.get(personnelType='collaborator')['import']
        self.assertIn('2026-10-05', self.by_day(self.get(personnelType='collaborator'), 'T-01'))
        for status in ('JUSTIFIED', 'EXCUSED', 'PRESENT'):
            with self.subTest(status=status):
                AttendanceCorrection.objects.update_or_create(
                    weekly_import_id=report['id'], staff_member=Staff.objects.get(staff_code='T-01'), date='2026-10-05',
                    defaults={'status': status, 'reason': 'Formation', 'updated_by': self.drh, 'updated_by_role': 'DRH'})
                self.assertNotIn('2026-10-05', self.by_day(self.get(personnelType='collaborator'), 'T-01'))
        # Décision « absent confirmé » : l'irrégularité reste.
        AttendanceCorrection.objects.filter(date='2026-10-05').update(status='ABSENT')
        self.assertIn('2026-10-05', self.by_day(self.get(personnelType='collaborator'), 'T-01'))

    def test_administration_every_working_day(self):
        self.import_month([month_row('AD-01', 'Agent Administratif', {
            '2026-10-05': '', '2026-10-06': '07:50', '2026-10-10': '', '2026-10-11': '',
        }, default='07:45\n17:00')], personnel_type='administration')
        data = self.get(personnelType='administration')
        rows = self.by_day(data, 'AD-01')
        self.assertEqual({key: row['types'] for key, row in rows.items()}, {'2026-10-05': ['ABSENT'], '2026-10-06': ['SINGLE_PUNCH']})
        self.assertIn('jour ouvré', rows['2026-10-05']['observation'])
        self.assertEqual((rows['2026-10-05']['employment'], data['mode']), ('', 'daily'))
        staff = data['staff'][0]
        self.assertEqual(
            {key: staff[key] for key in ('staffCode', 'name', 'employment', 'workDays', 'hasPunch')},
            {'staffCode': 'AD-01', 'name': 'Agent Administratif', 'employment': '', 'workDays': [], 'hasPunch': True},
        )
        self.assertEqual(len(staff['punchedDates']), 28)
        self.assertNotIn('2026-10-05', staff['punchedDates'])
        self.assertNotIn('2026-10-10', staff['punchedDates'])
        self.assertNotIn('2026-10-11', staff['punchedDates'])

    def test_drivers_expected_every_working_day(self):
        # Regle du 17/11/2026 : chauffeurs attendus du lundi au vendredi, comme l'Administration.
        self.import_month([month_row('CH-01', 'Chauffeur Un', {'2026-10-05': '06:10', '2026-10-06': ''}, default='06:00\n18:00')],
                          personnel_type='driver')
        rows = self.by_day(self.get(personnelType='driver'), 'CH-01')
        self.assertEqual({key: row['types'] for key, row in rows.items()}, {'2026-10-05': ['SINGLE_PUNCH'], '2026-10-06': ['ABSENT']})
        self.assertEqual([person['staffCode'] for person in self.get(personnelType='driver')['staff']], ['CH-01'])

    def test_global_staff_roster_covers_cleaning_and_employment_filters(self):
        self.import_month([month_row('CL-01', 'Nettoyeur Un', default=DAY)], personnel_type='cleaning')
        cleaning = self.get(personnelType='cleaning')
        self.assertEqual(cleaning['rows'], [])
        staff = cleaning['staff'][0]
        self.assertEqual(
            {key: staff[key] for key in ('staffCode', 'name', 'employment', 'workDays', 'hasPunch')},
            {'staffCode': 'CL-01', 'name': 'Nettoyeur Un', 'employment': 'vacataire', 'workDays': [], 'hasPunch': True},
        )
        self.assertEqual(len(staff['punchedDates']), 31)

        permanent = self.get(personnelType='collaborator', employment='permanent')
        self.assertEqual([person['staffCode'] for person in permanent['staff']], ['T-01'])
        vacataires = self.get(personnelType='collaborator', employment='vacataire')
        self.assertEqual({person['staffCode'] for person in vacataires['staff']}, {'T-02', 'T-03', 'T-04'})

    def test_empty_category_and_validation(self):
        data = self.client.get('/api/rh/reports/observations/?school=NCIL&personnelType=cleaning').json()
        self.assertEqual((data['rows'], data['staff'], data['import'], data['months']), ([], [], None, []))
        bad = (
            'personnelType=autre',
            'personnelType=collaborator&employment=cdi',
            'personnelType=administration&employment=permanent',
        )
        for query in bad:
            with self.subTest(query=query):
                self.assertEqual(self.client.get(f'/api/rh/reports/observations/?school=NCIL&{query}').status_code, 400)
        empty = self.client.get('/api/rh/reports/observations/?school=NCIL&personnelType=collaborator&month=2026-11').json()
        self.assertEqual((empty['rows'], empty['import'], empty['month'], empty['months']), ([], None, '2026-11', ['2026-10']))
        # Mois sans relevé : la liste actuelle de la pointeuse, sans aucun pointage.
        self.assertTrue(empty['staff'])
        self.assertTrue(all(person['inCurrentRoster'] and not person['hasPunch'] for person in empty['staff']))
        self.assertEqual(self.client.get('/api/rh/reports/observations/?school=NCIL&month=2026-1').status_code, 400)

    def test_permissions(self):
        drh_ncbs = self.make_user('drh-ncbs', 'DRH', schools=['NCBS'])
        self.client.force_login(drh_ncbs)
        self.assertEqual(self.client.get('/api/rh/reports/observations/?school=NCIL').status_code, 403)
        self.client.force_login(self.make_user('collab', 'Collaborateur'))
        self.assertEqual(self.client.get('/api/rh/reports/observations/?school=NCIL').status_code, 403)
        self.client.logout()
        self.assertEqual(self.client.get('/api/rh/reports/observations/?school=NCIL').status_code, 401)
