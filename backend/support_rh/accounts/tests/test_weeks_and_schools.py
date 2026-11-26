"""Emploi du temps par ecole (isolation) et releve decoupe par semaine.

EDT factice (helpers) a la racine du dossier = fichiers historiques de NCIL.
Octobre 2026 : semaine 1 = jeu 1 -> dim 4, semaine 2 = lun 5 -> dim 11...
"""
from django.test import SimpleTestCase

from accounts import timetable
from accounts.attendance_weeks import week_ranges

from .helpers import MONDAY, TUESDAY, ApiTestCase, TimetableDirMixin, month_row, write_timetable


class SchoolTimetableDirTests(TimetableDirMixin, SimpleTestCase):
    def test_root_files_belong_to_ncil_only(self):
        self.assertEqual(timetable.timetable_dir('NCIL'), self.timetable_dir)
        self.assertEqual(timetable.timetable_dir('NCILII'), self.timetable_dir / 'NCILII')
        self.assertFalse(timetable.timetable_path('lundi', 'NCILII').exists())

    def test_dedicated_ncil_folder_takes_over_the_legacy_root(self):
        (self.timetable_dir / 'NCIL').mkdir()
        write_timetable(self.timetable_dir / 'NCIL')
        self.assertEqual(timetable.timetable_dir('NCIL'), self.timetable_dir / 'NCIL')

    def test_invalid_school_code_is_rejected(self):
        with self.assertRaises(ValueError):
            timetable.timetable_dir('../etc')


class SchoolIsolationApiTests(ApiTestCase):
    """Une ecole sans EDT ni releve n'affiche aucune donnee d'une autre ecole."""

    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')

    def test_timetable_api_is_per_school(self):
        self.assertEqual(self.client.get('/api/rh/timetable/lundi/?school=NCIL').status_code, 200)
        self.assertEqual(self.client.get('/api/rh/timetable/lundi/?school=NCILII').status_code, 404)
        days = self.client.get('/api/rh/timetable/?school=NCILII').json()['days']
        self.assertFalse(any(day['exists'] for day in days))
        self.assertEqual(self.client.get('/api/rh/timetable/?school=XYZ').status_code, 400)

    def test_upload_creates_the_school_folder_without_touching_ncil(self):
        grid = {'columns': ['CM1'], 'slots': [{'time': '08:00 - 09:00', 'cells': {'CM1': 'MATHS (PROF NCILII)'}}]}
        self.assertEqual(self.api('post', '/api/rh/timetable/lundi/upload/?school=NCILII', grid).status_code, 200)
        self.assertTrue((self.timetable_dir / 'NCILII' / 'lundi.xlsx').exists())
        self.assertEqual(self.client.get('/api/rh/timetable/lundi/?school=NCIL').json()['columns'][0], '1A')

    def test_ncil_timetable_never_flags_staff_of_another_school(self):
        # Meme nom qu'un enseignant de l'EDT NCIL, mais importe pour NCILII (sans EDT).
        response = self.import_month([month_row('X-01', 'Ngantcha Alain')], department='NCILII')
        self.assertEqual(response.json()['summary']['irregularities'], [])
        teachers = self.client.get('/api/rh/teachers/?school=NCILII').json()['teachers']
        # Il a sa fiche NCILII, mais n'est jamais rattache aux cours de l'EDT NCIL.
        self.assertEqual([(t['staffCode'], t['inTimetable'], t['weeklyLessons']) for t in teachers], [('X-01', False, 0)])
        self.assertEqual(teachers[0]['stats']['absences'], 0)

    def test_collaborators_use_only_the_selected_school_timetable(self):
        # TEM ALBERT existe uniquement dans l'EDT NCILII, jamais dans l'EDT NCIL.
        ncil2_dir = self.timetable_dir / 'NCILII'
        ncil2_dir.mkdir()
        write_timetable(ncil2_dir, days={
            'lundi': [('08:00-09:00', {'1A': 'MATHS (TEM ALBERT)'})],
        })

        ncil_teachers = self.client.get('/api/rh/teachers/?school=NCIL').json()['teachers']
        ncil2_teachers = self.client.get('/api/rh/teachers/?school=NCILII').json()['teachers']

        self.assertNotIn('TEM ALBERT', [teacher['name'] for teacher in ncil_teachers])
        self.assertEqual([teacher['name'] for teacher in ncil2_teachers], ['TEM ALBERT'])
        self.assertEqual(
            self.client.get('/api/rh/teachers/detail/?school=NCIL&teacher=tem%20albert').status_code,
            404,
        )

    def test_school_without_import_has_no_weekly_data(self):
        self.import_month([month_row('T-01', 'Ngantcha Alain', {MONDAY: '07:20\n15:00'})])
        data = self.client.get('/api/rh/attendance/weeks/?school=NCILII').json()
        self.assertEqual((data['import'], data['weeks']), (None, []))


class WeekRangesTests(SimpleTestCase):
    def test_monday_based_weeks_bounded_to_the_month(self):
        dates = [f'2026-10-{day:02d}' for day in range(1, 32)]
        weeks = week_ranges(dates)
        self.assertEqual([(w['start'], w['end']) for w in weeks], [
            ('2026-10-01', '2026-10-04'), ('2026-10-05', '2026-10-11'), ('2026-10-12', '2026-10-18'),
            ('2026-10-19', '2026-10-25'), ('2026-10-26', '2026-10-31'),
        ])
        self.assertEqual(weeks[1]['index'], 2)


class AttendanceWeeksApiTests(ApiTestCase):
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True

    def setUp(self):
        super().setUp()
        self.drh = self.login_as('DRH')
        self.import_month([
            # Semaine 2 : lundi absent ; semaine 3 : lundi en retard de 20 min, parti tot le mardi (pas de cours mardi).
            month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-12': '07:50\n15:00', '2026-10-13': '09:00\n12:00'}, default='07:25\n15:30'),
            # JOHN DOE (lundi + mardi 07:30) : oubli de pointage le mardi 6, depart anticipe le lundi 12.
            month_row('T-02', 'John Doe', {TUESDAY: '07:20', '2026-10-12': '07:20\n08:00'}, default='07:10\n16:00'),
            # Personnel sans cours : pointages mais aucune irregularite.
            month_row('T-03', 'Agent Administratif', default='06:55\n17:05'),
        ])

    def weeks(self, url='/api/rh/attendance/weeks/?school=NCIL'):
        return self.client.get(url).json()

    def test_weeks_cover_the_month_with_states(self):
        data = self.weeks()
        self.assertEqual(len(data['weeks']), 5)
        self.assertEqual(data['import']['evaluatedUntil'], '2026-10-31')
        self.assertEqual({w['state'] for w in data['weeks']}, {'complete'})

    def test_attendance_weeks_selects_the_requested_import_category(self):
        for personnel_type, code in (
            ('administration', 'A-01'),
            ('driver', 'D-01'),
            ('cleaning', 'C-01'),
        ):
            with self.subTest(personnel_type=personnel_type):
                created = self.import_month(
                    [month_row(code, f'Personnel {personnel_type}', default='06:55\n17:05')],
                    personnel_type=personnel_type,
                )
                self.assertEqual(created.status_code, 201)
                data = self.weeks(f'/api/rh/attendance/weeks/?school=NCIL&personnelType={personnel_type}')
                self.assertEqual(data['import']['personnelType'], personnel_type)
                self.assertEqual(data['months'], ['2026-10'])
                self.assertEqual({person['code'] for person in data['weeks'][1]['staff']}, {code})

    def test_invalid_attendance_personnel_type_is_rejected(self):
        response = self.client.get('/api/rh/attendance/weeks/?school=NCIL&personnelType=other')
        self.assertEqual(response.status_code, 400)
        self.assertIn('Catégorie invalide', response.json()['error'])

    def test_week_staff_stats_arrivals_departures_and_hours(self):
        week2 = self.weeks()['weeks'][1]
        staff = {person['code']: person for person in week2['staff']}
        self.assertEqual(set(staff), {'T-01', 'T-02', 'T-03'})
        agent = staff['T-03']['stats']
        self.assertFalse(staff['T-03']['isTeacher'])
        self.assertEqual((agent['punchedDays'], agent['averageArrival'], agent['averageDeparture']), (7, '06:55', '17:05'))
        self.assertEqual(agent['hoursOnSite'], round(7 * 610 / 60, 1))
        alain = staff['T-01']['stats']
        self.assertEqual((alain['courseDays'], alain['absentDays'], alain['attendanceRate']), (1, 1, 0.0))

    def test_week_irregularities_by_type(self):
        week2, week3 = self.weeks()['weeks'][1:3]
        types2 = sorted((item['staffCode'], item['type']) for item in week2['irregularities'])
        self.assertEqual(types2, [('T-01', 'ABSENT'), ('T-02', 'MISSING_PUNCH')])
        types3 = sorted((item['staffCode'], item['date'], item['type'], item['minutes']) for item in week3['irregularities'])
        self.assertEqual(types3, [('T-01', '2026-10-12', 'LATE', 20), ('T-02', '2026-10-12', 'EARLY_LEAVE', 25)])
        self.assertEqual(week3['kpis']['irregularities'], {'LATE': 1, 'EARLY_LEAVE': 1})

    def test_justification_is_applied_to_the_week(self):
        import_id = self.weeks()['import']['id']
        self.api('post', '/api/rh/irregularities/', {'importId': import_id, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'Certificat'})
        week2 = self.weeks()['weeks'][1]
        absence = next(item for item in week2['irregularities'] if item['type'] == 'ABSENT')
        self.assertEqual((absence['status'], absence['reason']), ('JUSTIFIED', 'Certificat'))
        self.assertEqual(week2['kpis']['irregularities'], {'JUSTIFIED': 1, 'MISSING_PUNCH': 1})

    def test_upcoming_weeks_after_the_last_punch(self):
        self.import_month([month_row('T-01', 'Ngantcha Alain', {'2026-10-06': '07:20\n15:00'})], department='NCILII')
        weeks = self.weeks('/api/rh/attendance/weeks/?school=NCILII')['weeks']
        self.assertEqual([w['state'] for w in weeks], ['complete', 'partial', 'upcoming', 'upcoming', 'upcoming'])

    def test_both_modules_and_permissions(self):
        self.assertEqual(self.client.get('/api/rh/irregularities/weeks/?school=NCIL').status_code, 200)
        self.login_as('Collaborateur')
        self.assertEqual(self.client.get('/api/rh/attendance/weeks/?school=NCIL').status_code, 403)
        self.client.logout()
        self.assertEqual(self.client.get('/api/rh/irregularities/weeks/?school=NCIL').status_code, 401)
        self.client.force_login(self.drh)
        self.assertEqual(self.client.get('/api/rh/attendance/weeks/?school=NOPE').status_code, 400)
