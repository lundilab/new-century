"""Module Collaborateurs : vue 360° des enseignants (calcul + API).

EDT factice (helpers) : NGANTCHA ALAIN a cours le lundi (07:30-08:25, 1A),
JOHN DOE lundi (1B) et mardi (2A), MARIE CURIE lundi (2A, 08:25-09:20).
"""
from django.test import SimpleTestCase

from accounts import teacher_stats as ts

from .helpers import MONDAY, SUNDAY, TUESDAY, ApiTestCase, month_row

# NGANTCHA, permanent le lundi (son jour de cours) : regles de retard et de depart.
PERMANENT_MONDAY = {'': [('2000-01-01', 'permanent', ('lundi',))]}

INDEX = {
    'ngantcha alain': {'lundi': [{'time': '07:30 - 8:15', 'subject': 'MATHS', 'class': '1A'}, {'time': '10:45 - 11:30', 'subject': 'MATHS', 'class': '2A'}]},
    'besong eugine': {'mardi': [{'time': '8:15 - 9:00', 'subject': 'ENG', 'class': '3B'}]},
    'bisong eugine': {'mercredi': [{'time': '9:00 - 9:45', 'subject': 'LIT', 'class': '4A'}]},
    'masango': {'jeudi': [{'time': '7:30 - 8:15', 'subject': 'SPORT', 'class': '1A'}]},
}


def raw_day(date, *scans):
    return {'date': date, 'scans': list(scans)}


class TimeHelpersTests(SimpleTestCase):
    def test_minutes_and_clock(self):
        self.assertEqual(ts.to_minutes('7:30'), 450)
        self.assertEqual(ts.to_minutes('07h05'), 425)
        self.assertIsNone(ts.to_minutes('25:00'))
        self.assertEqual(ts.to_clock(450.4), '07:30')
        self.assertIsNone(ts.to_clock(None))

    def test_slot_bounds(self):
        self.assertEqual(ts.slot_bounds('7:30 - 8:15'), (450, 495))
        self.assertEqual(ts.slot_bounds('13:45–14:30'), (825, 870))
        self.assertEqual(ts.slot_bounds('SHORT BREAK'), (None, None))


class BuildTeachersTests(SimpleTestCase):
    def test_merges_timetable_spellings_and_keeps_unmatched(self):
        rows = [{'code': 'B1', 'name': 'BISONG EBOT EUGENE', 'days': []}, {'code': 'N1', 'name': 'NGANTCHA ALAIN', 'days': []}]
        teachers = {t['id']: t for t in ts.build_teachers(INDEX, rows)}
        self.assertEqual(teachers['besong eugine']['keys'], ['besong eugine', 'bisong eugine'])
        self.assertEqual(teachers['besong eugine']['row']['code'], 'B1')
        # Present dans l'EDT mais absent du releve : liste sans pointage.
        self.assertIsNone(teachers['masango']['row'])
        self.assertEqual(len(teachers), 3)


class TimetableProfileTests(SimpleTestCase):
    def test_profile_aggregates_both_spellings(self):
        profile = ts.timetable_profile(INDEX, ['besong eugine', 'bisong eugine'])
        self.assertEqual(profile['teachingDays'], ['mardi', 'mercredi'])
        self.assertEqual((profile['weeklyLessons'], profile['weeklyHours']), (2, 1.5))
        self.assertEqual(profile['classes'], ['3B', '4A'])

    def test_lessons_sorted_by_start_time_and_subjects_by_frequency(self):
        index = {'x': {'lundi': [
            {'time': '13:45 - 14:30', 'subject': 'PHY', 'class': '2A'},
            {'time': '7:30 - 8:15', 'subject': 'MATHS', 'class': '1A'},
            {'time': '9:00 - 9:45', 'subject': 'MATHS', 'class': '1B'},
        ]}}
        profile = ts.timetable_profile(index, ['x'])
        self.assertEqual([lesson['time'] for lesson in profile['byDay']['lundi']], ['7:30 - 8:15', '9:00 - 9:45', '13:45 - 14:30'])
        self.assertEqual(profile['subjects'], ['MATHS', 'PHY'])


class TeacherDaysTests(SimpleTestCase):
    LESSONS = INDEX['ngantcha alain']

    def days(self, *entries, cutoff='2026-10-31', grace=10, corrections=None):
        return ts.teacher_days({'days': list(entries)}, self.LESSONS, cutoff, grace, corrections, PERMANENT_MONDAY)

    def test_statuses(self):
        days = self.days(
            raw_day(MONDAY),                       # cours, rien  -> ABSENT
            raw_day('2026-10-12', '07:20', '15:30'),  # cours, a l'heure
            raw_day('2026-10-19', '08:25'),        # arrive apres le 1er cours (manque), a l'heure au 2e
            raw_day(TUESDAY),                      # sans cours, rien
            raw_day('2026-10-07', '07:40'),        # sans cours, pointage
        )
        self.assertEqual([d['status'] for d in days], ['ABSENT', 'PRESENT', 'LATE', 'OFF', 'EXTRA'])
        # Retard mesure depuis le debut du 1er cours (07:30) ; un seul pointage = oubli.
        self.assertEqual((days[2]['lateMinutes'], days[2]['missedLessons'], days[2]['missingPunch']), (55, 1, True))
        self.assertEqual([lesson['result'] for lesson in days[2]['lessons']], ['missed', 'ok'])
        self.assertEqual(days[1]['marginMinutes'], 10)       # arrive 10 min avant 7:30
        self.assertEqual(days[1]['workedMinutes'], 490)
        self.assertEqual(days[0]['lessons'][0], {'time': '07:30 - 8:15', 'class': '1A', 'subject': 'MATHS', 'result': 'missed', 'lateMinutes': 0})

    def test_ten_minute_grace_after_lesson_start(self):
        days = self.days(raw_day(MONDAY, '07:40', '12:00'), raw_day('2026-10-12', '07:41', '12:00'))
        self.assertEqual([d['status'] for d in days], ['PRESENT', 'LATE'])
        self.assertEqual(days[1]['lateMinutes'], 11)

    def test_early_leave_before_end_of_last_lesson(self):
        day = self.days(raw_day(MONDAY, '07:20', '11:00'))[0]
        self.assertEqual((day['status'], day['earlyLeaveMinutes']), ('PRESENT', 30))

    def test_timetable_lessons_do_not_make_other_weekdays_required_for_permanent(self):
        employment = {'T': [('2026-10-01', 'permanent', ('lundi',))]}
        lessons = {'mardi': [{'time': '07:30 - 08:15', 'class': '1A', 'subject': 'MATHS'}]}
        day = ts.teacher_days(
            {'code': 'T', 'days': [raw_day('2026-10-06')]},
            lessons,
            '2026-10-31',
            10,
            employment=employment,
        )[0]
        self.assertEqual((day['status'], day['expected'], day['lessons'], day['firstLessonStart']),
                         ('OFF', False, [], None))
        stats = ts.aggregate([day])
        self.assertEqual((stats['courseDays'], stats['absences'], stats['missedLessons']), (0, 0, 0))

    def test_days_after_cutoff_are_upcoming(self):
        days = self.days(raw_day(MONDAY), raw_day('2026-10-12'), cutoff=MONDAY)
        self.assertEqual([d['status'] for d in days], ['ABSENT', 'UPCOMING'])
        self.assertEqual(self.days(raw_day(MONDAY), cutoff=None)[0]['status'], 'UPCOMING')

    def test_justification_overrides_detected_status(self):
        days = self.days(raw_day(MONDAY), corrections={MONDAY: ('JUSTIFIED', 'Certificat médical')})
        self.assertEqual((days[0]['status'], days[0]['reason']), ('JUSTIFIED', 'Certificat médical'))


class AggregateTests(SimpleTestCase):
    def test_indicators(self):
        lessons = INDEX['ngantcha alain']
        days = ts.teacher_days({'days': [
            raw_day(MONDAY),
            raw_day('2026-10-12', '07:20', '15:20'),
            raw_day('2026-10-19', '08:30', '15:30'),
            raw_day('2026-10-26', '07:40'),
            raw_day(SUNDAY),
            raw_day('2026-10-07', '07:50'),
        ]}, lessons, '2026-10-26', 10, None, PERMANENT_MONDAY)
        stats = ts.aggregate(days)
        self.assertEqual((stats['courseDays'], stats['attendedDays'], stats['attendanceRate']), (4, 3, 75.0))
        # Le 19 : arrive a 08:30, apres la fin du cours de 07:30 (manque) => retard de 60 min.
        self.assertEqual((stats['absences'], stats['lateDays'], stats['lateMinutesTotal']), (1, 1, 60))
        # L'oubli du 26 est un jour contractuel ; le pointage du mercredi 7
        # (hors contrat) ne génère pas d'irrégularité.
        self.assertEqual((stats['missingPunchDays'], stats['missedLessons']), (1, 3))
        # 3 jours de cours pointes (12, 19, 26) dont 1 en retard ; le mercredi 7
        # (sans cours) ne compte pas, comme dans le classement Ponctualite.
        self.assertEqual(stats['punctualityRate'], 66.7)
        self.assertEqual(stats['averageArrival'], '07:50')   # (440+510+460+470)/4
        self.assertEqual(stats['extraDays'], 1)
        self.assertEqual(stats['byWeekday']['lundi'], {'courseDays': 4, 'attended': 3, 'rate': 75.0, 'averageArrival': '07:50'})
        self.assertEqual(stats['statusCounts']['OFF'], 1)

    def test_excused_lateness_is_not_counted_against_punctuality(self):
        days = ts.teacher_days({'days': [raw_day(MONDAY, '08:30'), raw_day('2026-10-12', '07:30')]},
                               INDEX['ngantcha alain'], '2026-10-31', 10, {MONDAY: ('EXCUSED', 'Embouteillage')}, PERMANENT_MONDAY)
        stats = ts.aggregate(days)
        self.assertEqual((stats['punctualityRate'], stats['justified']), (100.0, 1))

    def test_permanent_present_on_contract_day_without_lessons(self):
        # Regression (NCILII, 2026-11-04) : jour contractuel sans cours a l'EDT,
        # aucune marge mesurable -> plus d'« Erreur interne du serveur ».
        employment = {'T': [('2026-10-01', 'permanent', ('mardi',))]}
        days = ts.teacher_days({'code': 'T', 'days': [raw_day(TUESDAY, '07:20', '15:30')]},
                               {}, '2026-10-31', 10, employment=employment)
        self.assertEqual((days[0]['status'], days[0]['marginMinutes']), ('PRESENT', None))
        stats = ts.aggregate(days)
        self.assertEqual((stats['attendedDays'], stats['averageMarginMinutes']), (1, None))

    def test_empty_month(self):
        stats = ts.aggregate([])
        self.assertEqual((stats['attendanceRate'], stats['punctualityRate'], stats['averageArrival']), (None, None, None))


class TeachersApiTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.import_month([
            month_row('T-01', 'Ngantcha Alain', {MONDAY: '', TUESDAY: '08:30'}, default='07:30'),
            month_row('T-02', 'JOHN DOE BIG', {MONDAY: '07:10\n15:00'}),
            month_row('T-03', 'Agent Administratif', default='07:00'),
        ])

    def test_list_contains_timetable_teachers_with_stats(self):
        data = self.client.get('/api/rh/teachers/?school=NCIL').json()
        self.assertEqual((data['import']['month'], data['graceMinutes'], data['months']), ('2026-10', 10, ['2026-10']))
        teachers = {t['id']: t for t in data['teachers']}
        # Toute personne pointee a sa fiche ; hors EDT, son identifiant est son code.
        self.assertEqual(set(teachers), {'ngantcha alain', 'john doe', 'marie curie', 'T-03'})
        outside = teachers['T-03']
        self.assertEqual((outside['matched'], outside['inTimetable'], outside['weeklyLessons']), (True, False, 0))
        # Jamais de cours attendu : ni absence, ni ponctualite, ni rang.
        self.assertEqual((outside['stats']['absences'], outside['stats']['punctualityRate'], outside['rank']), (0, None, None))
        self.assertTrue(teachers['ngantcha alain']['inTimetable'])
        alain = teachers['ngantcha alain']
        self.assertEqual((alain['name'], alain['staffCode'], alain['matched']), ('Ngantcha Alain', 'T-01', True))
        self.assertEqual((alain['subjects'], alain['classes']), (['MATHS'], ['1A']))
        self.assertEqual(alain['stats']['absences'], 1)
        self.assertFalse(teachers['marie curie']['matched'])
        self.assertIsNone(teachers['marie curie']['stats'])
        # Rapproches d'abord.
        self.assertEqual(data['teachers'][-1]['id'], 'marie curie')

    def test_detail_returns_days_timetable_and_rank(self):
        data = self.client.get('/api/rh/teachers/detail/?school=NCIL&teacher=john doe').json()
        self.assertEqual(data['teacher']['name'], 'JOHN DOE BIG')
        self.assertEqual(set(data['timetable']), {'lundi', 'mardi'})
        monday = next(d for d in data['days'] if d['date'] == MONDAY)
        self.assertEqual((monday['status'], monday['firstScan'], monday['lastScan']), ('PRESENT', '07:10', '15:00'))
        # Fichier : derniers pointages le 31 => tout le mois est evalue.
        self.assertEqual(data['import']['evaluatedUntil'], '2026-10-31')
        self.assertEqual(data['rankedTotal'], 2)  # T-03 (hors EDT) n'est pas classe
        self.assertIn(data['teacher']['rank'], (1, 2))

    def test_justification_is_reflected(self):
        import_id = self.client.get('/api/rh/teachers/?school=NCIL').json()['import']['id']
        self.api('post', '/api/rh/irregularities/', {'importId': import_id, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'Formation'})
        data = self.client.get('/api/rh/teachers/detail/?school=NCIL&teacher=ngantcha alain').json()
        monday = next(d for d in data['days'] if d['date'] == MONDAY)
        self.assertEqual((monday['status'], monday['reason']), ('JUSTIFIED', 'Formation'))
        self.assertEqual(data['teacher']['stats']['justified'], 1)

    def test_school_without_import_lists_timetable_only(self):
        data = self.client.get('/api/rh/teachers/?school=NCILII').json()
        self.assertIsNone(data['import'])
        self.assertTrue(all(not t['matched'] for t in data['teachers']))

    def test_errors(self):
        self.assertEqual(self.client.get('/api/rh/teachers/?school=XYZ').status_code, 400)
        # Mois sans relevé : mois vide (pas une erreur) ; format invalide : 400.
        empty = self.client.get('/api/rh/teachers/?school=NCIL&month=2025-01')
        self.assertEqual(empty.status_code, 200)
        self.assertEqual((empty.json()['import'], empty.json()['month'], empty.json()['months']), (None, '2025-01', ['2026-10']))
        self.assertEqual(self.client.get('/api/rh/teachers/?school=NCIL&month=2025-13').status_code, 400)
        weeks = self.client.get('/api/rh/attendance/weeks/?school=NCIL&month=2026-11').json()
        self.assertEqual((weeks['import'], weeks['weeks'], weeks['month'], weeks['months']), (None, [], '2026-11', ['2026-10']))
        self.assertEqual(self.client.get('/api/rh/irregularities/weeks/?school=NCIL&month=nov').status_code, 400)
        self.assertEqual(self.client.get('/api/rh/teachers/detail/?school=NCIL&teacher=inconnu').status_code, 404)

    def test_permissions(self):
        for role, expected in (('Proviseur', 200), ('Surveillant', 403), ('Collaborateur', 403)):
            with self.subTest(role=role):
                self.login_as(role) if role != 'Proviseur' else self.client.force_login(self.make_user('prov', 'Proviseur'))
                self.assertEqual(self.client.get('/api/rh/teachers/?school=NCIL').status_code, expected)
        self.client.logout()
        self.assertEqual(self.client.get('/api/rh/teachers/?school=NCIL').status_code, 401)
