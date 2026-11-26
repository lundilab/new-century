"""Evolution journaliere : date limite d'evaluation, reimport versionne,
irregularites recalculees a la consultation.

Rappel EDT factice : NGANTCHA ALAIN a cours le lundi, JOHN DOE lundi et mardi.
"""
from datetime import date
from unittest import mock

from django.test import SimpleTestCase

from accounts.attendance_analysis import analyze_rows, evaluation_cutoff
from accounts.models import AttendanceCorrection, School, WeeklyImport

from .helpers import MONDAY, SUNDAY, TUESDAY, ApiTestCase, month_row, permanents_on_course_days


def rows_with_scans(*dates):
    return [{'code': 'A', 'name': 'Alpha', 'days': [
        {'date': f'2026-10-{d:02d}', 'scans': ['07:30'] if f'2026-10-{d:02d}' in dates else [], 'firstScan': None}
        for d in range(1, 32)
    ]}]


class EvaluationCutoffTests(SimpleTestCase):
    def test_last_day_with_a_punch_in_the_file(self):
        # Fichier exporte le 11 : derniers pointages le 10.
        self.assertEqual(evaluation_cutoff(rows_with_scans('2026-10-02', '2026-10-10'), today=date(2026, 10, 17)), '2026-10-10')

    def test_includes_today_but_never_future_dates(self):
        rows = rows_with_scans('2026-10-16', '2026-10-17')
        self.assertEqual(evaluation_cutoff(rows, today=date(2026, 10, 17)), '2026-10-17')
        self.assertEqual(evaluation_cutoff(rows, today=date(2026, 10, 16)), '2026-10-16')

    def test_file_without_any_punch_has_no_cutoff(self):
        self.assertIsNone(evaluation_cutoff(rows_with_scans(), today=date(2026, 10, 17)))

    def test_analysis_skips_days_after_cutoff(self):
        rows = [{'code': 'T', 'name': 'Enseignant Test', 'days': [
            {'date': '2026-10-05', 'scans': ['07:50', '15:00']},
            {'date': '2026-10-06', 'scans': ['07:50', '15:00']},
        ]}]
        index = {'enseignant test': {day: [{'time': '07:30 - 8:15', 'class': '1A', 'subject': 'X'}] for day in ('lundi', 'mardi')}}
        with mock.patch('accounts.attendance_analysis.build_timetable_index', return_value=index):
            result = analyze_rows(rows, grace_minutes=10, cutoff='2026-10-05', employment=permanents_on_course_days(rows, index))
        self.assertEqual([(i['date'], i['status']) for i in result['irregularities']], [('2026-10-05', 'LATE')])
        self.assertEqual((result['evaluatedUntil'], result['upcomingDays']), ('2026-10-05', ['2026-10-06']))
        self.assertEqual([d['date'] for d in result['dailySummary']], ['2026-10-05'])

    def test_empty_cutoff_means_nothing_is_evaluable(self):
        result = analyze_rows(rows_with_scans(), cutoff='')
        self.assertEqual((result['irregularities'], len(result['upcomingDays'])), ([], 31))


class MidMonthImportTests(ApiTestCase):
    """Un releve exporte en cours de mois ne declare personne absent au-dela."""

    def setUp(self):
        super().setUp()
        self.login_as('DRH')

    def test_days_after_the_last_punch_are_upcoming_not_absent(self):
        # Pointages jusqu'au mardi 6 ; NGANTCHA (cours le lundi) n'a rien pointe.
        response = self.import_month([
            month_row('T-01', 'Ngantcha Alain'),
            month_row('T-02', 'John Doe', {'2026-10-01': '07:20', TUESDAY: '07:20'}),
        ])
        summary = response.json()['summary']
        absences = sorted(i['date'] for i in summary['irregularities'] if i['staffCode'] == 'T-01')
        self.assertEqual(absences, [MONDAY])  # pas les lundis 12, 19, 26
        self.assertEqual((summary['evaluatedUntil'], summary['upcomingDays']), (TUESDAY, 25))

    def test_detail_marks_upcoming_days(self):
        import_id = self.import_month([month_row('T-02', 'John Doe', {TUESDAY: '07:20'})]).json()['import']['id']
        detail = self.client.get(f'/api/rh/weekly-imports/{import_id}/').json()
        days = {d['date']: d for d in detail['rows'][0]['days']}
        self.assertEqual(detail['evaluatedUntil'], TUESDAY)
        self.assertEqual(days[MONDAY]['effectiveStatus'], 'ABSENT')
        self.assertEqual(days['2026-10-07']['effectiveStatus'], 'UPCOMING')
        # La valeur figee du fichier n'est pas modifiee.
        self.assertEqual(days['2026-10-07']['status'], 'ABSENT')

    def test_today_scans_are_evaluated_without_declaring_unpunched_staff_absent(self):
        # Le mardi 6, le relevé inclut déjà les pointages reçus aujourd'hui.
        self.today.return_value = date(2026, 10, 6)
        response = self.import_month([
            month_row('T-01', 'Ngantcha Alain', {'2026-10-02': '07:30'}),
            month_row('T-02', 'John Doe', {'2026-10-02': '07:30', TUESDAY: '07:25'}),
        ])
        summary = response.json()['summary']
        self.assertEqual(summary['evaluatedUntil'], TUESDAY)
        self.assertNotIn(
            (TUESDAY, 'ABSENT'),
            {(item['date'], item['status']) for item in summary['irregularities'] if item['staffCode'] == 'T-01'},
        )
        current_day = next(item for item in summary['dailySummary'] if item['date'] == TUESDAY)
        self.assertEqual((current_day['expected'], current_day['present']), (1, 1))


class VersionedReimportTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.user = self.login_as('DRH')
        self.first = self.import_month([month_row('T-01', 'Ngantcha Alain', {TUESDAY: '07:30'})], filename='export-0710.xls').json()

    def reimport(self):
        return self.import_month([
            month_row('T-01', 'Ngantcha Alain', {TUESDAY: '07:30', '2026-10-13': '07:30'}),
            month_row('T-02', 'Nouveau Venu', {'2026-10-13': '07:30'}),
        ], filename='export-1410.xls')

    def test_reimport_creates_next_version_and_archives_previous(self):
        response = self.reimport()
        self.assertEqual(response.status_code, 201, response.content)
        data = response.json()
        self.assertEqual((data['import']['version'], data['summary']['replacedImportId']), (2, self.first['import']['id']))
        old = WeeklyImport.objects.get(pk=self.first['import']['id'])
        self.assertEqual(old.status, 'replaced')
        self.assertEqual(WeeklyImport.objects.filter(status='active').count(), 1)

    def test_newer_file_extends_the_evaluated_period(self):
        self.assertEqual(self.first['summary']['evaluatedUntil'], TUESDAY)
        summary = self.reimport().json()['summary']
        self.assertEqual(summary['evaluatedUntil'], '2026-10-13')
        absences = sorted(i['date'] for i in summary['irregularities'] if i['status'] == 'ABSENT')
        self.assertEqual(absences, [MONDAY, '2026-10-12'])

    def test_justifications_follow_the_new_version(self):
        self.api('post', '/api/rh/irregularities/', {'importId': self.first['import']['id'], 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'Certificat'})
        new_id = self.reimport().json()['import']['id']
        correction = AttendanceCorrection.objects.get()
        self.assertEqual(correction.weekly_import_id, new_id)
        listed = {(i['date'], i['status']) for i in self.client.get('/api/rh/irregularities/').json()['irregularities']}
        self.assertIn((MONDAY, 'JUSTIFIED'), listed)

    def test_lists_show_active_version_only_unless_asked(self):
        self.reimport()
        self.assertEqual([i['version'] for i in self.client.get('/api/rh/weekly-imports/').json()['imports']], [2])
        everything = self.client.get('/api/rh/weekly-imports/?status=all').json()['imports']
        self.assertEqual([(i['version'], i['status']) for i in everything], [(2, 'active'), (1, 'replaced')])

    def test_replaced_versions_are_not_counted_twice(self):
        self.reimport()
        irregular = self.client.get('/api/rh/irregularities/').json()['irregularities']
        self.assertEqual(len({i['importId'] for i in irregular}), 1)
        ranking = self.client.get('/api/rh/punctuality/').json()['ranking']
        self.assertEqual([r['code'] for r in ranking].count('T-01'), 1)

    def test_founder_and_drh_can_update_surveillant_cannot(self):
        self.login_as('Surveillant')
        self.assertEqual(self.reimport().status_code, 403)
        self.login_as('Fondateur')
        self.assertEqual(self.reimport().status_code, 201)


class IrregularitiesFeedTests(ApiTestCase):
    """Le module Irregularites recoit absences et retards de l'analyse EDT."""
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True


    def setUp(self):
        super().setUp()
        self.login_as('DRH')

    def test_only_course_days_are_absences_and_details_come_from_timetable(self):
        self.import_month([
            # Cours le lundi 07:30 : absent le 5, en retard le 12 ; le mardi (sans cours)
            # une arrivee a 10:00 n'est pas un retard.
            month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-12': '07:50\n15:00', TUESDAY: '10:00\n15:00'}, default='07:30\n15:00'),
            month_row('T-09', 'Agent Sans Cours', {TUESDAY: '07:30'}),
        ])
        items = self.client.get('/api/rh/irregularities/?limit=500').json()
        found = {(i['staffCode'], i['date'], i['status']) for i in items['irregularities']}
        self.assertEqual(found, {('T-01', MONDAY, 'ABSENT'), ('T-01', '2026-10-12', 'LATE')})
        absence = next(i for i in items['irregularities'] if i['status'] == 'ABSENT')
        self.assertIn('cours attendu', absence['detail'])
        self.assertEqual(absence['expected'], '07:30-08:25')
        self.assertNotIn(SUNDAY, {i['date'] for i in items['irregularities']})

    def test_period_advances_with_time_without_reimport(self):
        # Le pointage reçu le 6 est visible immédiatement ; les absences du 6
        # restent provisoires jusqu'à la fin de la journée.
        self.today.return_value = date(2026, 10, 6)
        # JOHN DOE a cours lundi et mardi a 07:30.
        self.import_month([month_row('T-01', 'John Doe', {'2026-10-02': '07:30\n15:00', TUESDAY: '07:50\n15:00'})])
        dates = lambda: {i['date'] for i in self.client.get('/api/rh/irregularities/').json()['irregularities']}
        self.assertEqual(dates(), {MONDAY, TUESDAY})
        self.today.return_value = date(2026, 10, 7)
        self.assertEqual(dates(), {MONDAY, TUESDAY})

    def test_evaluated_until_is_exposed_per_import(self):
        import_id = self.import_month([month_row('T-01', 'Ngantcha Alain', {TUESDAY: '07:30'})]).json()['import']['id']
        self.assertEqual(self.client.get('/api/rh/irregularities/').json()['evaluatedUntil'], {str(import_id): TUESDAY})


class FixedBugRegressionTests(ApiTestCase):
    def test_anonymous_request_does_not_write_to_the_database(self):
        School.objects.filter(code='NCIIBS').delete()
        self.assertEqual(self.client.get('/api/rh/weekly-imports/').status_code, 401)
        self.assertFalse(School.objects.filter(code='NCIIBS').exists())

    def test_staff_without_courses_never_accumulates_absences(self):
        self.login_as('DRH')
        self.import_month([month_row('T-09', 'Agent Sans Cours', {TUESDAY: '07:30', '2026-10-20': '07:30'})])
        self.assertEqual(self.client.get('/api/rh/irregularities/').json()['irregularities'], [])
