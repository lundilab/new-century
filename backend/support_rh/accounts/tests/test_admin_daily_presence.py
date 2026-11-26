"""Personnel Administration : present chaque jour ouvre, sans emploi du temps.

Regle validee le 2026-11-02 : du lundi au vendredi, un pointage a l'arrivee
le matin et un au depart le soir. Aucun pointage = ABSENT ; arrivee apres
l'heure de la politique de ponctualite + delai de grace = LATE ; un seul
pointage = oubli. Samedi et dimanche ne sont jamais des absences. Pas de
statut permanent / vacataire.
"""
from datetime import time

from django.test import SimpleTestCase

from accounts import attendance_analysis as aa
from accounts.models import PunctualityPolicy

from .helpers import ApiTestCase, month_row

MONDAY, SATURDAY, SUNDAY = 0, 5, 6


class DailyPresenceUnitTests(SimpleTestCase):
    def evaluate(self, scans, weekday=MONDAY, start='08:00', grace=10):
        return aa.evaluate_daily_presence(scans, weekday, start, grace)

    def test_on_time_with_arrival_and_departure(self):
        result = self.evaluate(['07:45', '17:00'])
        self.assertEqual((result['status'], result['expected'], result['missingPunch']), ('PRESENT', True, False))
        self.assertEqual((result['firstScan'], result['lastScan']), ('07:45', '17:00'))

    def test_grace_is_inclusive_then_late_counts_from_start(self):
        self.assertEqual(self.evaluate(['08:10', '17:00'])['status'], 'PRESENT')
        late = self.evaluate(['08:25', '17:00'])
        self.assertEqual((late['status'], late['lateMinutes']), ('LATE', 25))

    def test_no_punch_on_a_weekday_is_absent(self):
        for weekday in range(5):
            with self.subTest(weekday=weekday):
                self.assertEqual(self.evaluate([], weekday)['status'], 'ABSENT')

    def test_weekend_is_never_expected(self):
        for weekday in (SATURDAY, SUNDAY):
            with self.subTest(weekday=weekday):
                self.assertEqual(self.evaluate([], weekday)['status'], 'OFF')
                came = self.evaluate(['09:30', '12:00'], weekday)
                self.assertEqual((came['status'], came['expected'], came['lateMinutes']), ('EXTRA', False, 0))

    def test_single_punch_or_double_badge_is_a_missing_departure(self):
        for scans in (['07:50'], ['07:55', '07:56']):
            with self.subTest(scans=scans):
                result = self.evaluate(scans)
                self.assertEqual((result['status'], result['missingPunch'], result['lastScan']), ('PRESENT', True, None))

    def test_irregularity_reasons(self):
        absent = aa.irregularities_for_day('A', 'Agent', '2026-10-05', MONDAY, 'lundi', self.evaluate([]))
        self.assertEqual([item['status'] for item in absent], ['ABSENT'])
        self.assertIn('chaque jour ouvré', absent[0]['reason'])
        late = aa.irregularities_for_day('A', 'Agent', '2026-10-05', MONDAY, 'lundi', self.evaluate(['08:25']))
        self.assertEqual([item['status'] for item in late], ['LATE', 'MISSING_PUNCH'])
        self.assertIn('début de journée 08:00', late[0]['reason'])

    def test_categories_and_schools_without_timetable(self):
        # Regle du 17/11/2026 : seuls les collaborateurs de NCIL / NCILII ont un EDT.
        policy = PunctualityPolicy(standard_start=time(7, 30))
        for personnel_type in ('administration', 'driver', 'cleaning'):
            for school in ('NCIL', 'NCILII', 'NCBS', 'NCIIBS'):
                self.assertEqual(aa.daily_start_for(personnel_type, policy, school), '07:30')
        for school in ('NCBS', 'NCIIBS', 'NC2BS'):
            self.assertEqual(aa.daily_start_for('collaborator', policy, school), '07:30')
        for school in ('NCIL', 'NCILII', 'NCIL2', None):
            self.assertIsNone(aa.daily_start_for('collaborator', policy, school))
        self.assertIsNone(aa.daily_start_for(None, policy))
        # Seul le service d'entretien a des « vacants » jamais absents.
        self.assertTrue(aa.daily_start_for('cleaning', policy).vacant_free)
        self.assertFalse(aa.daily_start_for('driver', policy).vacant_free)
        self.assertFalse(aa.daily_start_for('collaborator', policy, 'NCBS').vacant_free)

    def test_staff_day_ignores_lessons_and_status_in_daily_mode(self):
        lessons = [{'time': '07:30-08:25', 'class': '1A', 'subject': 'MATHS'}]
        result = aa.evaluate_staff_day([], lessons, 10, {}, 'A', '2026-10-05', 'lundi', daily_start='08:00')
        self.assertEqual((result['mode'], result['lessons'], result['employment']), ('daily', [], ''))


class AdministrationImportTests(ApiTestCase):
    # Octobre 2026 : 3-4 = week-end, 5 = lundi … 9 = vendredi, 10 = samedi.
    SCANS = {
        '2026-10-03': '', '2026-10-04': '',          # week-end sans pointage
        '2026-10-05': '',                            # lundi : absent
        '2026-10-06': '08:25\n17:00',                # mardi : retard 25 min
        '2026-10-07': '08:09\n17:00',                # mercredi : dans le délai de grâce
        '2026-10-08': '07:50',                       # jeudi : départ non pointé
        '2026-10-09': '07:55\n07:56',                # vendredi : double badge = un seul passage
        '2026-10-10': '08:30\n12:00',                # samedi : venu, jamais en retard
    }

    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        # Même nom qu'un enseignant de l'EDT de test : l'EDT ne doit pas être utilisé.
        response = self.import_month(
            [month_row('AD-01', 'NGANTCHA ALAIN', self.SCANS, default='07:45\n17:00')],
            personnel_type='administration',
        )
        self.assertEqual(response.status_code, 201, response.content)

    def irregularities(self):
        items = self.api('get', '/api/rh/irregularities/?department=NCIL&personnelType=administration').json()['irregularities']
        return sorted((item['date'], item['type']) for item in items)

    def test_absence_lateness_and_missing_departures_are_detected(self):
        self.assertEqual(self.irregularities(), [
            ('2026-10-05', 'ABSENT'),
            ('2026-10-06', 'LATE'),
            ('2026-10-08', 'MISSING_PUNCH'),
            ('2026-10-09', 'MISSING_PUNCH'),
        ])
        items = self.api('get', '/api/rh/irregularities/?department=NCIL&personnelType=administration').json()['irregularities']
        self.assertTrue(all(item['employment'] == '' for item in items))

    def test_weeks_view_counts_every_weekday_as_expected(self):
        data = self.api('get', '/api/rh/attendance/weeks/?school=NCIL&personnelType=administration').json()
        week = next(item for item in data['weeks'] if item['start'] <= '2026-10-05' <= item['end'])
        person = week['staff'][0]
        self.assertEqual((person['code'], person['employment'], person['workDays']), ('AD-01', '', []))
        by_date = {day['date']: day for day in person['days']}
        self.assertEqual([by_date[f'2026-10-{day:02d}']['expected'] for day in range(5, 12)],
                         [True, True, True, True, True, False, False])
        self.assertEqual(by_date['2026-10-05']['status'], 'ABSENT')
        self.assertEqual(by_date['2026-10-10']['status'], 'EXTRA')
        self.assertEqual(person['stats']['courseDays'], 5)
        self.assertEqual(person['stats']['absentDays'], 1)
        self.assertEqual(person['stats']['lateDays'], 1)

    def test_policy_start_time_drives_lateness(self):
        founder = self.make_user('fondateur', 'Fondateur')
        self.client.force_login(founder)
        response = self.api('patch', '/api/rh/punctuality-policy/', {'standardStart': '07:30', 'graceMinutes': 10})
        self.assertEqual(response.status_code, 200, response.content)
        late_days = {date for date, kind in self.irregularities() if kind == 'LATE'}
        # 07:45 dépasse désormais 07:30 + 10 min : tous les jours ouvrés « normaux » sont en retard.
        self.assertIn('2026-10-12', late_days)
        self.assertNotIn('2026-10-10', late_days)  # samedi

    def test_punctuality_ranking_includes_administration(self):
        ranking = self.api('get', '/api/rh/punctuality/?department=NCIL&month=2026-10').json()['ranking']
        entry = next(item for item in ranking if item['code'] == 'AD-01')
        self.assertEqual(entry['employment'], '')
        self.assertEqual((entry['teacherId'], entry['personnelType']), ('AD-01', 'administration'))
        self.assertEqual(entry['lateDays'], 1)
        self.assertEqual(entry['absentDays'], 1)

    def test_no_employment_status_for_administration(self):
        listing = self.api('get', '/api/rh/staff/employment/?school=NCIL&personnelType=administration').json()
        self.assertEqual(listing['counts'], {})
        self.assertNotIn('employment', listing['staff'][0])
        response = self.api('post', '/api/rh/staff/employment/import/', {
            'school': 'NCIL', 'personnelType': 'administration', 'filename': 'grades.xlsx', 'rows': [['A', 'B', 'C', 'Perm']],
        })
        self.assertEqual(response.status_code, 400)


class CollaboratorsModuleByCategoryTests(ApiTestCase):
    """Module Collaborateurs : une catégorie à la fois, fiche 360° pour tous."""

    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.import_month([month_row('T-01', 'Ngantcha Alain', default='07:20\n15:00'),
                           month_row('T-02', 'Klara Inconnue', default='07:20\n15:00')])
        self.import_month([month_row('AD-01', 'Agent Administratif', AdministrationImportTests.SCANS, default='07:45\n17:00')],
                          personnel_type='administration')

    def listing(self, personnel_type):
        response = self.client.get(f'/api/rh/teachers/?school=NCIL&personnelType={personnel_type}')
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def test_each_category_lists_only_its_own_people(self):
        collaborators = self.listing('collaborator')
        administration = self.listing('administration')
        self.assertNotIn('AD-01', {t['staffCode'] for t in collaborators['teachers']})
        self.assertEqual([t['staffCode'] for t in administration['teachers']], ['AD-01'])
        self.assertEqual((administration['mode'], administration['dailyStart']), ('daily', '08:00'))
        self.assertEqual(collaborators['mode'], 'timetable')
        self.assertEqual(administration['categoryCounts']['administration'], 1)
        self.assertEqual(self.listing('driver')['teachers'], [])
        self.assertEqual(self.client.get('/api/rh/teachers/?school=NCIL&personnelType=autre').status_code, 400)

    def test_punched_collaborator_outside_timetable_has_a_card(self):
        cards = {t['staffCode']: t for t in self.listing('collaborator')['teachers'] if t['staffCode']}
        self.assertTrue(cards['T-01']['inTimetable'])
        outside = cards['T-02']
        self.assertEqual((outside['id'], outside['matched'], outside['inTimetable']), ('T-02', True, False))
        self.assertIsNone(outside['rank'])

    def test_administration_360_uses_the_daily_rule(self):
        data = self.client.get('/api/rh/teachers/detail/?school=NCIL&personnelType=administration&teacher=AD-01').json()
        self.assertEqual((data['teacher']['staffCode'], data['mode'], data['teacher']['employment']), ('AD-01', 'daily', ''))
        by_date = {day['date']: day for day in data['days']}
        self.assertEqual(by_date['2026-10-05']['status'], 'ABSENT')
        self.assertEqual((by_date['2026-10-06']['status'], by_date['2026-10-06']['lateMinutes']), ('LATE', 25))
        self.assertEqual(by_date['2026-10-12']['marginMinutes'], 15)  # 07:45, 15 min avant 08:00
        self.assertEqual(data['teacher']['stats']['courseDays'], 22)  # jours ouvrés d'octobre 2026
        # Une personne d'une autre catégorie n'est pas trouvée ici.
        self.assertEqual(self.client.get('/api/rh/teachers/detail/?school=NCIL&personnelType=administration&teacher=T-01').status_code, 404)
