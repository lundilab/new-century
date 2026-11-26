"""Tests unitaires du moteur de croisement pointages x emploi du temps."""
from unittest import mock

from django.test import SimpleTestCase

from accounts import attendance_analysis as aa

from .helpers import MONDAY, SUNDAY, TUESDAY, TimetableDirMixin, permanents_on_course_days


def day(date_value, *scans):
    return {'date': date_value, 'scans': list(scans), 'firstScan': scans[0] if scans else None}


def row(name, *days, code='MI-01'):
    return {'code': code, 'name': name, 'days': list(days)}


class NameMatchingTests(SimpleTestCase):
    def test_norm_name_strips_accents_case_and_punctuation(self):
        self.assertEqual(aa.norm_name('  Éloïse  N’GUESSAN-Kouamé '), 'eloise n guessan kouame')
        self.assertEqual(aa.norm_name(None), '')

    def test_typographic_and_straight_apostrophes_match_the_timetable(self):
        # Regression : « N’GUESSAN » (releve) doit matcher « (N'GUESSAN ...) » (EDT).
        self.assertEqual(aa.norm_name('N’GUESSAN Paul'), aa.norm_name("N'GUESSAN Paul"))
        self.assertIn(aa.norm_name('N’GUESSAN Paul'), aa.teacher_names("SVT (N'GUESSAN PAUL)"))

    def test_teacher_names_extracts_parenthesised_names(self):
        self.assertEqual(aa.teacher_names('MATHS (NGANTCHA ALAIN)'), {'ngantcha alain'})
        self.assertEqual(aa.teacher_names('MATHS\n(NGANTCHA ALAIN)\n(Marie Curie)'), {'ngantcha alain', 'marie curie'})

    def test_co_teaching_cells_give_one_name_per_teacher(self):
        self.assertEqual(aa.teacher_names('LAB (BAH AND TANYI)'), {'bah', 'tanyi'})
        self.assertEqual(aa.teacher_names('ICT (AZANG JONAS / HILARY MBUFUNG)'), {'azang jonas', 'hilary mbufung'})
        self.assertEqual(aa.teacher_names('SPORT (ZOGO & ANDELA)'), {'zogo', 'andela'})

    def test_teacher_names_ignores_short_or_numeric_content(self):
        self.assertEqual(aa.teacher_names('LAB (B2)'), set())
        self.assertEqual(aa.teacher_names('SHORT BREAK'), set())
        self.assertEqual(aa.teacher_names(None), set())


def lesson(time, cls='1A', subject='MATHS'):
    return {'time': time, 'class': cls, 'subject': subject}


class EvaluateDayTests(SimpleTestCase):
    """Regle cours par cours : present a chaque cours, retard au-dela de 10 min."""

    # Vacataire : cours a 7h30 et a 14h00.
    VACATAIRE = [lesson('7:30 - 8:15'), lesson('14:00 - 14:45', '2A')]

    def evaluate(self, *scans, lessons=None, grace=10):
        return aa.evaluate_day(list(scans), self.VACATAIRE if lessons is None else lessons, grace)

    def results(self, evaluation):
        return [item['result'] for item in evaluation['lessons']]

    def test_on_time_for_both_lessons(self):
        evaluation = self.evaluate('07:25', '15:00')
        self.assertEqual((evaluation['status'], self.results(evaluation)), ('PRESENT', ['ok', 'ok']))
        self.assertEqual((evaluation['earlyLeaveMinutes'], evaluation['missingPunch']), (0, False))

    def test_up_to_ten_minutes_after_start_is_on_time(self):
        self.assertEqual(self.evaluate('07:40', '15:00')['status'], 'PRESENT')
        late = self.evaluate('07:41', '15:00')
        self.assertEqual((late['status'], late['lateMinutes'], self.results(late)), ('LATE', 11, ['late', 'ok']))

    def test_grace_comes_from_the_policy(self):
        self.assertEqual(self.evaluate('07:45', '15:00', grace=15)['status'], 'PRESENT')

    def test_arriving_after_the_first_lesson_missed_it(self):
        evaluation = self.evaluate('13:50', '15:00')
        self.assertEqual(self.results(evaluation), ['missed', 'ok'])
        self.assertEqual((evaluation['status'], evaluation['missedLessons'], evaluation['lateMinutes']), ('LATE', 1, 380))

    def test_present_outside_every_lesson_is_absent(self):
        evaluation = self.evaluate('09:00', '12:00')
        self.assertEqual((evaluation['status'], self.results(evaluation)), ('ABSENT', ['missed', 'missed']))

    def test_no_punch_on_a_course_day_is_absent(self):
        self.assertEqual(self.evaluate()['status'], 'ABSENT')

    def test_leaving_before_a_lesson_misses_it_and_is_an_early_leave(self):
        evaluation = self.evaluate('07:20', '12:00')
        self.assertEqual(self.results(evaluation), ['ok', 'missed'])
        self.assertEqual((evaluation['status'], evaluation['earlyLeaveMinutes']), ('PRESENT', 165))

    def test_leaving_during_the_last_lesson_is_an_early_leave(self):
        evaluation = self.evaluate('07:20', '14:30')
        self.assertEqual((self.results(evaluation), evaluation['earlyLeaveMinutes']), (['ok', 'ok'], 15))

    def test_single_punch_means_missing_departure(self):
        evaluation = self.evaluate('07:20')
        self.assertEqual((evaluation['status'], evaluation['missingPunch'], evaluation['earlyLeaveMinutes']), ('PRESENT', True, 0))
        self.assertEqual(evaluation['lastScan'], None)

    def test_days_without_lessons_are_never_late_or_absent(self):
        self.assertEqual(self.evaluate('13:00', lessons=[])['status'], 'EXTRA')
        self.assertEqual(self.evaluate(lessons=[])['status'], 'OFF')

    def test_lessons_are_evaluated_whatever_their_order_in_the_file(self):
        index = {'x': {'lundi': [lesson('14:00 - 14:45'), lesson('7:30 - 8:15')]}}
        ordered = aa.lessons_for_day(index, ['x'], 'lundi')
        self.assertEqual([item['time'] for item in ordered], ['7:30 - 8:15', '14:00 - 14:45'])


class AnalyzeRowsWithFakeIndexTests(SimpleTestCase):
    """Index EDT simule : seul le moteur de regles est teste ici."""

    INDEX = {'ngantcha alain': {'lundi': [lesson('07:30-08:25')]}}

    def analyze(self, rows, grace=10, vacataire=False):
        # Les permanents de test ont leurs jours contractuels sur les jours de cours.
        employment = None if vacataire else permanents_on_course_days(rows, self.INDEX)
        with mock.patch.object(aa, 'build_timetable_index', return_value=self.INDEX):
            return aa.analyze_rows(rows, grace_minutes=grace, school='NCIL', employment=employment)

    def test_no_scan_on_a_course_day_is_an_absence(self):
        result = self.analyze([row('Ngantcha Alain', day(MONDAY))])
        self.assertEqual([i['status'] for i in result['irregularities']], ['ABSENT'])
        self.assertEqual(result['irregularities'][0]['expected'], '07:30-08:25')
        self.assertTrue(result['timetableMatched'])

    def test_no_scan_without_course_is_never_an_absence(self):
        result = self.analyze([row('Ngantcha Alain', day(TUESDAY), day(SUNDAY))])
        self.assertEqual(result['irregularities'], [])

    def test_unknown_teacher_is_never_absent_nor_late(self):
        result = self.analyze([row('Inconnu Total', day(MONDAY)), row('Autre', day(MONDAY, '11:00'), code='X')])
        self.assertEqual(result['irregularities'], [])

    def test_by_default_everyone_is_vacataire(self):
        # Sans statut saisi : vacataire, present / absent par jour et retard depuis le premier cours.
        late = self.analyze([row('Ngantcha Alain', day(MONDAY, '07:45', '12:00'))], vacataire=True)
        self.assertEqual([(item['status'], item['minutes']) for item in late['irregularities']], [('LATE', 15)])
        absent = self.analyze([row('Ngantcha Alain', day(MONDAY))], vacataire=True)['irregularities']
        self.assertEqual([(i['status'], i['employment']) for i in absent], [('ABSENT', 'vacataire')])

    def test_late_is_measured_from_the_lesson_start(self):
        late = self.analyze([row('Ngantcha Alain', day(MONDAY, '07:45', '12:00'))])['irregularities']
        self.assertEqual([(i['status'], i['minutes']) for i in late], [('LATE', 15)])
        self.assertIn('1er cours 07:30-08:25', late[0]['reason'])
        self.assertEqual(self.analyze([row('Ngantcha Alain', day(MONDAY, '07:40', '12:00'))])['irregularities'], [])

    def test_delay_over_an_hour_is_formatted_in_hours(self):
        result = self.analyze([row('Ngantcha Alain', day(MONDAY, '08:00', '12:00'))], grace=0)
        self.assertIn('30 min', result['irregularities'][0]['reason'])

    def test_early_leave_and_missing_punch_are_reported(self):
        early = self.analyze([row('Ngantcha Alain', day(MONDAY, '07:20', '08:00'))])['irregularities']
        self.assertEqual([(i['status'], i['minutes']) for i in early], [('EARLY_LEAVE', 25)])
        single = self.analyze([row('Ngantcha Alain', day(MONDAY, '07:20'))])['irregularities']
        self.assertEqual([i['status'] for i in single], ['MISSING_PUNCH'])

    def test_daily_summary_counts_and_rate(self):
        rows = [
            row('Ngantcha Alain', day(MONDAY, '07:50', '12:00'), code='A'),
            row('Ngantcha Alain', day(MONDAY), code='B'),
        ]
        summary = self.analyze(rows)['dailySummary']
        self.assertEqual(summary, [{'date': MONDAY, 'expected': 2, 'present': 1, 'absent': 1, 'late': 1, 'rate': 50.0}])

    def test_day_without_expected_staff_has_full_rate(self):
        summary = self.analyze([row('Ngantcha Alain', day(SUNDAY))])['dailySummary']
        self.assertEqual(summary[0]['rate'], 100.0)

    def test_invalid_dates_are_skipped(self):
        result = self.analyze([row('Ngantcha Alain', {'date': 'n/a', 'scans': []})])
        self.assertEqual((result['irregularities'], result['dailySummary']), ([], []))

    def test_irregularities_sorted_by_date_then_name(self):
        index = {'zoe': {'lundi': [lesson('07:30-08:25')]}, 'adam': {'lundi': [lesson('07:30-08:25')]}}
        rows = [row('Zoe', day(MONDAY, '09:00'), code='Z'), row('Adam', day(MONDAY), code='A')]
        with mock.patch.object(aa, 'build_timetable_index', return_value=index):
            ordered = [(i['date'], i['staffName']) for i in aa.analyze_rows(rows)['irregularities']]
        self.assertEqual(ordered, [(MONDAY, 'Adam'), (MONDAY, 'Zoe')])

    def test_timetable_failure_degrades_gracefully(self):
        with mock.patch.object(aa, 'build_timetable_index', side_effect=RuntimeError('xlsx corrompu')):
            result = aa.analyze_rows([row('Ngantcha Alain', day(MONDAY))])
        self.assertFalse(result['timetableMatched'])
        self.assertEqual(result['irregularities'], [])


class TimetableIndexTests(TimetableDirMixin, SimpleTestCase):
    """Index construit depuis les fichiers XLSX factices de helpers.py."""

    def test_index_is_reloaded_for_each_analysis(self):
        with mock.patch.object(
            aa,
            '_read_timetable_index',
            side_effect=[{'old teacher': {}}, {'new teacher': {}}],
        ) as read_index:
            self.assertEqual(aa.build_timetable_index('NCIL'), {'old teacher': {}})
            self.assertEqual(aa.build_timetable_index('NCIL'), {'new teacher': {}})
        self.assertEqual(read_index.call_count, 2)

    def test_index_maps_teachers_to_days_and_subjects(self):
        index = aa.build_timetable_index()
        self.assertEqual(index['ngantcha alain'], {'lundi': [{'time': '07:30-08:25', 'subject': 'MATHS', 'class': '1A'}]})
        # Matiere sans le nom de l'enseignant quand tout est sur une ligne.
        self.assertEqual(index['john doe']['lundi'][0]['subject'], 'PHYSICS')
        self.assertEqual(set(index['john doe']), {'lundi', 'mardi'})
        self.assertNotIn('short break', index)

    def test_missing_day_files_are_ignored(self):
        (self.timetable_dir / 'mardi.xlsx').unlink()
        index = aa.build_timetable_index()
        self.assertEqual(set(index['john doe']), {'lundi'})

    def test_end_to_end_absence_from_real_xlsx(self):
        result = aa.analyze_rows([row('JOHN DOE', day(MONDAY), day(TUESDAY), day(SUNDAY))])
        absences = [i['date'] for i in result['irregularities'] if i['status'] == 'ABSENT']
        self.assertEqual(absences, [MONDAY, TUESDAY])


class TimetableNameMatchingTests(SimpleTestCase):
    """Cas reels : nom complet a la pointeuse, nom court (parfois fautif) dans l'EDT."""

    INDEX = {name: {'lundi': [{'time': '07:30 - 8:15', 'subject': 'X'}]} for name in (
        'ngum godlove', 'manka synthia', 'akongnwi marcelline', 'lukong steph', 'forbi linda',
        'bisong eugine', 'besong eugine', 'bah rene', 'bah ebolo', 'masango', 'ngu', 'ngantcha alain',
    )}

    def match(self, *names):
        return aa.match_timetable_names(names, self.INDEX)

    def test_name_matches_are_recomputed_for_each_analysis(self):
        with mock.patch.object(
            aa,
            '_match_timetable_names',
            side_effect=[{'person': ['old teacher']}, {'person': ['new teacher']}],
        ) as match_names:
            self.assertEqual(aa.match_timetable_names(['person'], self.INDEX), {'person': ['old teacher']})
            self.assertEqual(aa.match_timetable_names(['person'], self.INDEX), {'person': ['new teacher']})
        self.assertEqual(match_names.call_count, 2)

    def test_short_timetable_name_matches_full_punch_name(self):
        self.assertEqual(self.match('NGUM GODLOVE MKONG'), {'ngum godlove mkong': ['ngum godlove']})
        self.assertEqual(self.match('MANKA NCHU SYNTHIA')['manka nchu synthia'], ['manka synthia'])
        self.assertEqual(self.match('MALLA LINDA EPSE FORBI')['malla linda epse forbi'], ['forbi linda'])

    def test_spelling_mistakes_and_abbreviations_are_tolerated(self):
        self.assertEqual(self.match('AKONGNWI CHWEFUNG MACCELINE')['akongnwi chwefung macceline'], ['akongnwi marcelline'])
        self.assertEqual(self.match('LUKONG STEPHEN LOWEH')['lukong stephen loweh'], ['lukong steph'])

    def test_several_timetable_spellings_of_one_person_are_merged(self):
        self.assertEqual(self.match('BISONG EBOT EUGENE')['bisong ebot eugene'], ['besong eugine', 'bisong eugine'])

    def test_name_claimed_by_two_people_is_given_to_nobody(self):
        result = self.match('BAH BONG RÉNE', 'BAH RENE PAUL')
        self.assertEqual(result, {'bah bong rene': [], 'bah rene paul': []})

    def test_exact_name_keeps_priority_over_fuzzy_claims(self):
        result = self.match('NGANTCHA ALAIN', 'NGANTCHA ALAIN BERTRAND')
        self.assertEqual(result['ngantcha alain'], ['ngantcha alain'])
        self.assertEqual(result['ngantcha alain bertrand'], [])

    def test_single_word_names_are_searched_in_the_full_punch_name(self):
        # Demande du 23/10/2026 : un nom EDT d'un seul mot (BAH, KUM, NGU, TANG)
        # est cherche parmi tous les mots du nom de la pointeuse.
        self.assertEqual(self.match('MASANGO YANKEE')['masango yankee'], ['masango'])
        self.assertEqual(self.match('NGU JUSTIN BLAISE')['ngu justin blaise'], ['ngu'])
        index = {name: {'lundi': []} for name in ('bah', 'kum', 'tang', 'gui', 'tame', 'ebolo')}
        result = aa.match_timetable_names(['BAH BONG RENE', 'KUM Elijah Bache', 'TANG TANG Elie Rodrigue', 'GUIBOCK Henriette',
                                           'TAMEH FRANCIS BOYEN', 'EBOLO ALEME Jean Dore', 'EMBOLO ELVINA Jean Christian', 'SENKUM ERIC'], index)
        self.assertEqual({key: found for key, found in result.items() if found}, {
            'bah bong rene': ['bah'], 'kum elijah bache': ['kum'], 'tang tang elie rodrigue': ['tang'],
            'guibock henriette': ['gui'], 'tameh francis boyen': ['tame'], 'ebolo aleme jean dore': ['ebolo'],
        })

    def test_exact_word_beats_prefix_and_spelling_mistake(self):
        # « NGU » : NGU JUSTIN (exact) plutot que NGUM ; « EBOLO » : EBOLO plutot que EMBOLO.
        result = self.match('NGU JUSTIN BLAISE', 'NGUM GODLOVE MKONG')
        self.assertEqual((result['ngu justin blaise'], result['ngum godlove mkong']), (['ngu'], ['ngum godlove']))

    def test_prefix_is_refused_when_the_full_word_is_written_elsewhere_in_the_timetable(self):
        # L'EDT ecrit « NGUM GODLOVE » : « NGU » n'est pas NGUM (autre enseignant, absent du fichier).
        self.assertEqual(self.match('NGUM GODLOVE MKONG')['ngum godlove mkong'], ['ngum godlove'])

    def test_two_word_names_with_shortened_words(self):
        index = {'elobo ngah': {}, 'zogo andela': {}}
        result = aa.match_timetable_names(['ELOBO NGA Christine Rosine', 'ZOG ANDELA Clememt'], index)
        self.assertEqual(result, {'elobo nga christine rosine': ['elobo ngah'], 'zog andela clememt': ['zogo andela']})

    def test_too_short_or_tied_names_are_not_attributed(self):
        index = {'ab': {}, 'tam': {}}
        result = aa.match_timetable_names(['AB CDEF', 'TAMA DAVID', 'TAMEH FRANCIS'], index)
        self.assertEqual({key: found for key, found in result.items() if found}, {})

    def test_suggestions_for_names_left_unattributed(self):
        index = {'tabe colins': {}, 'klara pepa': {}, 'lontsi': {}}
        names = ['TABE OTTO Akem', 'TABI COLLINS ASHU', 'PEPA FOMEKONG Jusmick', 'LONJI DENIS']
        matches = aa.match_timetable_names(names, index)
        self.assertEqual(aa.timetable_suggestions(names, index, matches), {
            'tabe colins': ['TABE OTTO Akem', 'TABI COLLINS ASHU'], 'klara pepa': ['PEPA FOMEKONG Jusmick'],
        })

    def test_unrelated_names_do_not_match(self):
        self.assertEqual(self.match('BIYAGA BABOULE ALAIN MICHEL')['biyaga baboule alain michel'], [])

    def test_analysis_uses_fuzzy_match_and_reports_unmatched_staff(self):
        rows = [row('MANKA NCHU SYNTHIA', day(MONDAY), code='A'), row('Agent Administratif', day(MONDAY), code='B')]
        with mock.patch.object(aa, 'build_timetable_index', return_value=self.INDEX):
            result = aa.analyze_rows(rows)
        self.assertEqual([(i['staffCode'], i['status']) for i in result['irregularities']], [('A', 'ABSENT')])
        self.assertEqual(result['timetableUnmatched'], ['Agent Administratif'])


class SessionCountTests(SimpleTestCase):
    LESSONS = [{'result': 'ok'}, {'result': 'late'}, {'result': 'missed'}, {'result': 'ok'}]

    def test_counts_each_lesson_of_the_day(self):
        counts = aa.session_counts({'lessons': self.LESSONS})
        self.assertEqual(counts, {'sessions': 4, 'onTimeSessions': 2, 'lateSessions': 1, 'missedSessions': 1})
        self.assertEqual(aa.session_punctuality_rate(counts), 66.7)

    def test_hr_corrections(self):
        evaluation = {'lessons': self.LESSONS}
        self.assertEqual(aa.session_counts(evaluation, 'JUSTIFIED')['sessions'], 0)
        self.assertEqual(aa.session_counts(evaluation, 'ABSENT')['missedSessions'], 4)
        self.assertEqual(aa.session_counts(evaluation, 'PRESENT')['onTimeSessions'], 4)

    def test_no_lesson_held(self):
        self.assertIsNone(aa.session_punctuality_rate(aa.session_counts({'lessons': [{'result': 'missed'}]})))
        self.assertEqual(aa.session_counts({})['sessions'], 0)
