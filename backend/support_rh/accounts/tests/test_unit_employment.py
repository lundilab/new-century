"""Tests modulaires du statut permanent / vacataire : moteur, historique, fichier des grades."""
from datetime import date

from django.test import SimpleTestCase

from accounts import employment as emp
from accounts.attendance_analysis import (
    employment_on,
    evaluate_day,
    evaluate_staff_day,
    irregularities_for_day,
    scan_intervals,
    work_days_on,
)

from .helpers import ApiTestCase

LESSONS = [
    {'time': '07:30-08:25', 'class': '1A', 'subject': 'MATHS'},
    {'time': '11:00-11:55', 'class': '2A', 'subject': 'MATHS'},
]


class ScanIntervalsTests(SimpleTestCase):
    def test_pairs_and_double_badge(self):
        self.assertEqual(scan_intervals(['11:21', '11:22', '15:15', '15:16']), [(681, 915)])

    def test_odd_number_leaves_exit_unknown(self):
        self.assertEqual(scan_intervals(['07:20', '09:00', '10:50']), [(440, 540), (650, None)])


class EvaluateVacataireTests(SimpleTestCase):
    """Vacataire : presence / absence et retard a l'echelle de la journee."""

    def test_presence_is_counted_for_the_day_even_if_a_later_lesson_is_missed(self):
        vac = evaluate_day(['07:20', '09:00'], LESSONS, 10, 'vacataire')
        self.assertEqual([lesson['result'] for lesson in vac['lessons']], ['ok', 'ok'])
        self.assertEqual((vac['status'], vac['missedLessons']), ('PRESENT', 0))

    def test_late_arrival_is_compared_to_the_first_lesson(self):
        vac = evaluate_day(['07:45', '08:30', '11:20', '12:00'], LESSONS, 10, 'vacataire')
        self.assertEqual((vac['status'], vac['lateMinutes'], vac['earlyLeaveMinutes']), ('LATE', 15, 0))
        self.assertFalse(vac['missingPunch'])
        self.assertEqual(vac['overtimeMinutes'], 0)

    def test_arrival_within_grace_is_present(self):
        vac = evaluate_day(['07:40'], LESSONS, 10, 'vacataire')
        self.assertEqual((vac['status'], vac['lateMinutes']), ('PRESENT', 0))

    def test_legacy_permanent_rule_unchanged(self):
        # Permanent sans jours saisis : pointages intermediaires ignores, seul le premier compte.
        self.assertEqual(evaluate_day(['07:25', '08:30', '11:20', '12:00'], LESSONS, 10, 'permanent')['status'], 'PRESENT')
        self.assertEqual(evaluate_day(['07:45', '12:00'], LESSONS, 10, 'permanent')['status'], 'LATE')
        self.assertEqual(evaluate_day(['07:25', '12:00'], LESSONS, 10, '')['status'], 'PRESENT')

    def test_late_arrival_after_all_courses_remains_a_late_arrival(self):
        late = evaluate_day(['13:00', '14:00'], LESSONS, 10, 'vacataire')
        self.assertEqual((late['status'], late['lateMinutes']), ('LATE', 330))
        self.assertEqual(evaluate_day([], LESSONS, 10, 'vacataire')['status'], 'ABSENT')


class ContractDayTests(SimpleTestCase):
    """Permanent avec jours contractuels (ex. lundi, mercredi, jeudi)."""

    def test_contract_day_uses_the_first_lesson_for_lateness(self):
        day = evaluate_day(['07:45', '15:00'], LESSONS, 10, 'permanent', contract_day=True)
        self.assertEqual((day['status'], day['lateMinutes'], day['mode']), ('LATE', 15, 'day'))
        self.assertTrue(day['expected'])

    def test_contract_day_without_lesson_is_due(self):
        absent = evaluate_day([], [], 10, 'permanent', contract_day=True)
        self.assertEqual((absent['status'], absent['expected']), ('ABSENT', True))
        present = evaluate_day(['07:10', '15:00'], [], 10, 'permanent', contract_day=True)
        self.assertEqual((present['status'], present['lateMinutes']), ('PRESENT', 0))
        self.assertTrue(evaluate_day(['07:10'], [], 10, 'permanent', contract_day=True)['missingPunch'])

    def test_off_contract_day_without_punch_or_lesson_is_off(self):
        day = evaluate_day([], [], 10, 'permanent', contract_day=False)
        self.assertEqual((day['status'], day['expected'], day['overtimeMinutes']), ('OFF', False, 0))

    def test_off_contract_lessons_do_not_require_presence(self):
        day = evaluate_day(['07:45', '12:00'], LESSONS, 10, 'permanent', contract_day=False)
        self.assertEqual((day['status'], day['expected'], day['lessons'], day['missedLessons']), ('EXTRA', False, [], 0))
        # Les cours ne sont pas exigés ; seul le temps hors cours compte en heures sup.
        self.assertEqual(day['overtimeMinutes'], 255 - 40 - 55)
        self.assertFalse(day['missingPunch'])

    def test_off_contract_presence_without_lesson_is_all_overtime(self):
        day = evaluate_day(['08:00', '12:30'], [], 10, 'permanent', contract_day=False)
        self.assertEqual((day['status'], day['overtimeMinutes']), ('EXTRA', 270))

    def test_off_contract_single_scan_does_not_create_irregularity(self):
        day = evaluate_day(['10:50'], LESSONS, 10, 'permanent', contract_day=False)
        self.assertEqual((day['status'], day['expected'], day['lessons']), ('EXTRA', False, []))
        self.assertEqual((day['overtimeMinutes'], day['missingPunch']), (0, False))
        self.assertEqual(irregularities_for_day('P', 'Permanent', '2026-10-06', 1, 'mardi', day), [])

    def test_overlapping_lessons_are_not_counted_twice(self):
        lessons = [{'time': '08:00-09:00'}, {'time': '08:30-09:30'}]
        day = evaluate_day(['08:00', '10:00'], lessons, 10, 'permanent', contract_day=False)
        self.assertEqual(day['overtimeMinutes'], 120 - 90)


class EvaluateStaffDayTests(SimpleTestCase):
    HISTORY = {
        'P': [('2026-10-01', 'permanent', ('lundi', 'mercredi', 'jeudi'))],
        'L': [('2026-10-01', 'permanent', ())],
        'V': [('2026-10-01', 'vacataire', ())],
    }

    def test_contract_resolved_from_the_day(self):
        self.assertTrue(evaluate_staff_day([], [], 10, self.HISTORY, 'P', '2026-10-05', 'lundi')['contractDay'])
        self.assertIs(evaluate_staff_day([], [], 10, self.HISTORY, 'P', '2026-10-06', 'mardi')['contractDay'], False)
        self.assertEqual(evaluate_staff_day([], [], 10, self.HISTORY, 'P', '2026-10-05', 'lundi')['status'], 'ABSENT')

    def test_permanent_is_only_required_on_selected_contract_days_after_status_change(self):
        history = {
            'BESONG': [
                ('2026-10-01', 'vacataire', ()),
                ('2026-10-06', 'permanent', ('mardi',)),
            ],
        }
        monday = evaluate_staff_day([], LESSONS, 10, history, 'BESONG', '2026-10-12', 'lundi')
        tuesday = evaluate_staff_day([], LESSONS, 10, history, 'BESONG', '2026-10-13', 'mardi')
        previous_monday = evaluate_staff_day([], LESSONS, 10, history, 'BESONG', '2026-10-05', 'lundi')

        self.assertEqual((monday['status'], monday['expected'], monday['missedLessons']), ('OFF', False, 0))
        self.assertEqual(irregularities_for_day('BESONG', 'BESONG AYUK MONIC', '2026-10-12', 0, 'lundi', monday), [])
        self.assertEqual((tuesday['status'], tuesday['expected']), ('ABSENT', True))
        self.assertEqual((previous_monday['status'], previous_monday['employment']), ('ABSENT', 'vacataire'))

    def test_permanent_without_days_and_vacataire_have_no_contract(self):
        self.assertIsNone(evaluate_staff_day([], [], 10, self.HISTORY, 'L', '2026-10-05', 'lundi')['contractDay'])
        self.assertIsNone(evaluate_staff_day([], [], 10, self.HISTORY, 'V', '2026-10-05', 'lundi')['contractDay'])
        self.assertEqual(evaluate_staff_day([], [], 10, self.HISTORY, 'L', '2026-10-05', 'lundi')['status'], 'OFF')

    def test_work_days_follow_the_history(self):
        history = {'P': [('2026-10-01', 'permanent', ('lundi',)), ('2026-10-15', 'permanent', ('mardi', 'jeudi')),
                         ('2026-10-20', 'vacataire', ())]}
        self.assertEqual(work_days_on(history, 'P', '2026-10-10'), ('lundi',))
        self.assertEqual(work_days_on(history, 'P', '2026-10-16'), ('mardi', 'jeudi'))
        self.assertEqual(work_days_on(history, 'P', '2026-10-21'), ())
        # Ancien format (date, statut) : pas de jours.
        self.assertEqual(work_days_on({'P': [('2026-10-01', 'permanent')]}, 'P', '2026-10-10'), ())


class EmploymentOnTests(SimpleTestCase):
    HISTORY = {'A': [('2026-10-01', 'vacataire'), ('2026-10-15', 'permanent')]}

    def test_status_follows_effective_dates(self):
        self.assertEqual(employment_on(self.HISTORY, 'A', '2026-10-14'), 'vacataire')
        self.assertEqual(employment_on(self.HISTORY, 'A', '2026-10-15'), 'permanent')

    def test_first_status_applies_before_first_change(self):
        self.assertEqual(employment_on(self.HISTORY, 'A', '2026-09-01'), 'vacataire')

    def test_unknown_staff(self):
        # Sans historique : vacataire (defaut depuis le 23/10/2026).
        self.assertEqual(employment_on(self.HISTORY, 'B', '2026-10-10'), 'vacataire')
        self.assertEqual(employment_on(None, 'A', '2026-10-10'), 'vacataire')


class GradeFileParsingTests(SimpleTestCase):
    def test_parse_employment_variants(self):
        for value in ('Perm', 'PERMANENT', 'permanente'):
            self.assertEqual(emp.parse_employment(value), 'permanent', value)
        for value in ('Vac', 'Vacc', 'vacataire', 'Vaccataire', 'VAC.'):
            self.assertEqual(emp.parse_employment(value), 'vacataire', value)
        self.assertEqual(emp.parse_employment('TEACHER'), '')

    def test_rows_with_or_without_header(self):
        rows = [
            ['Nom', 'Fonction', 'Matière', 'Statut'],
            ['Tabi Collins Ashu', 'TEACHER', 'REL.S/ME', 'Perm'],
            ['Ajang Ngide Michael', 'TEACHER', 'ECONOMICS', 'Vac'],
            ['', '', '', ''],
        ]
        entries = emp.parse_grade_rows(rows)
        self.assertEqual([(item['name'], item['subject'], item['employment']) for item in entries], [
            ('Tabi Collins Ashu', 'REL.S/ME', 'permanent'),
            ('Ajang Ngide Michael', 'ECONOMICS', 'vacataire'),
        ])


class VacataireEdgeCaseTests(SimpleTestCase):
    def test_odd_scans_still_cover_the_lessons(self):
        vac = evaluate_day(['07:25', '08:30', '10:55'], LESSONS, 10, 'vacataire')
        self.assertEqual((vac['status'], vac['missedLessons'], vac['missingPunch']), ('PRESENT', 0, False))

    def test_lesson_without_end_lasts_45_minutes(self):
        vac = evaluate_day(['07:25', '08:00'], [{'time': '07:30'}], 10, 'vacataire')
        self.assertEqual(vac['lessons'][0]['minutes'], 45)

    def test_unreadable_lesson_time_is_ignored(self):
        vac = evaluate_day(['07:25', '08:30'], [{'time': '??'}, LESSONS[0]], 10, 'vacataire')
        self.assertEqual(len(vac['lessons']), 1)

    def test_day_without_lesson_is_never_absent(self):
        self.assertEqual(evaluate_day(['09:00', '10:00'], [], 10, 'vacataire')['status'], 'EXTRA')
        self.assertEqual(evaluate_day([], [], 10, 'vacataire')['status'], 'OFF')

    def test_garbage_scans_are_skipped(self):
        self.assertEqual(scan_intervals(['xx', '07:20', None, '09:00']), [(440, 540)])


class LessonIrregularityTests(SimpleTestCase):
    def items(self, scans, employment='vacataire', contract_day=None, lessons=LESSONS, day_key='lundi'):
        evaluation = evaluate_day(scans, lessons, 10, employment, contract_day)
        return irregularities_for_day('A', 'Alpha', '2026-10-05', 0, day_key, evaluation)

    def test_vacataire_has_no_separate_missed_lesson_irregularity(self):
        items = self.items(['07:20', '09:00'])
        self.assertEqual(items, [])

    def test_all_missed_is_one_absence(self):
        items = self.items([])
        self.assertEqual([(item['status'], item['employment']) for item in items], [('ABSENT', 'vacataire')])
        self.assertIn('Absent — cours attendu', items[0]['reason'])

    def test_late_vacataire_has_one_daily_irregularity(self):
        items = self.items(['07:45', '08:30', '11:20', '12:00'])
        self.assertEqual([(item['status'], item['minutes']) for item in items], [('LATE', 15)])

    def test_off_contract_permanent(self):
        items = self.items(['10:50', '12:00'], 'permanent', False)
        self.assertEqual(items, [])
        self.assertEqual(self.items(['10:50'], 'permanent', False, lessons=[]), [])

    def test_contract_day_absence_without_lesson(self):
        items = self.items([], 'permanent', True, lessons=[], day_key='mercredi')
        self.assertEqual([item['status'] for item in items], ['ABSENT'])
        self.assertIn('jour contractuel (mercredi)', items[0]['reason'])


class MatchStaffTests(ApiTestCase):
    def test_title_and_word_order_are_ignored(self):
        oneke = self.make_staff('NC3-91', 'ONEKE YVONNE EPS TABE')
        person, _ = emp.match_staff('Mrs. Tabe Yvonne Oneke', [oneke])
        self.assertEqual(person, oneke)

    def test_close_spellings_match(self):
        manka = self.make_staff('NC3-013', 'MANKA NCHU SYNTHIA')
        self.assertEqual(emp.match_staff('Manka Synthia Nchung', [manka])[0], manka)

    def test_one_shared_word_is_not_enough(self):
        verlin = self.make_staff('NC3-209', 'KENFACK VERLIN')
        self.assertEqual(emp.match_staff('Kenfack Tamegue Sandio', [verlin]), (None, []))

    def test_tie_is_ambiguous_but_best_score_wins(self):
        a = self.make_staff('A', 'JOHN PAUL DOE')
        b = self.make_staff('B', 'JOHN PAUL SMITH')
        person, candidates = emp.match_staff('John Paul', [a, b])
        self.assertIsNone(person)
        self.assertEqual(len(candidates), 2)
        self.assertEqual(emp.match_staff('John Paul Smith', [a, b])[0], b)

    def test_empty_name(self):
        self.assertEqual(emp.match_staff('  ', [self.make_staff('A', 'X Y')]), (None, []))


class SetEmploymentTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.person = self.make_staff('A', 'Alpha Beta')

    def test_current_status_is_the_latest_effective_date(self):
        emp.set_employment(self.person, 'permanent', date(2026, 10, 15), work_days=['lundi'])
        # Saisie retroactive : ne change pas le statut actuel.
        emp.set_employment(self.person, 'vacataire', date(2026, 9, 1))
        self.person.refresh_from_db()
        self.assertEqual(self.person.employment_type, 'permanent')
        self.assertEqual(emp.load_employment([self.person])['A'], [('2026-09-01', 'vacataire', ()), ('2026-10-15', 'permanent', ('lundi',))])

    def test_same_day_change_replaces_the_previous_one(self):
        emp.set_employment(self.person, 'permanent', date(2026, 10, 1), work_days=['lundi'])
        emp.set_employment(self.person, 'vacataire', date(2026, 10, 1), comment='erreur corrigée')
        self.assertEqual(self.person.employment_changes.count(), 1)
        self.assertEqual(self.person.employment_changes.get().comment, 'erreur corrigée')

    def test_work_days_are_cleaned_and_kept_for_permanents_only(self):
        emp.set_employment(self.person, 'permanent', date(2026, 10, 1), work_days=['Jeudi', 'lundi', 'mercredi', 'lundi'])
        self.person.refresh_from_db()
        self.assertEqual(self.person.work_days, ['lundi', 'mercredi', 'jeudi'])
        emp.set_employment(self.person, 'vacataire', date(2026, 10, 20), work_days=['lundi'])
        self.person.refresh_from_db()
        self.assertEqual((self.person.employment_type, self.person.work_days), ('vacataire', []))
        self.assertEqual(emp.load_employment([self.person])['A'][0], ('2026-10-01', 'permanent', ('lundi', 'mercredi', 'jeudi')))

    def test_manual_permanent_needs_days_but_grade_file_may_omit_them(self):
        with self.assertRaisesMessage(ValueError, 'Cochez au moins un jour'):
            emp.set_employment(self.person, 'permanent', date(2026, 10, 1))
        emp.set_employment(self.person, 'permanent', date(2026, 10, 1), source='import')
        self.person.refresh_from_db()
        self.assertEqual((self.person.employment_type, self.person.work_days), ('permanent', []))

    def test_new_staff_is_vacataire(self):
        self.assertEqual(self.make_staff('N', 'Nouveau Venu').employment_type, 'vacataire')

    def test_invalid_work_days(self):
        for value in (['dimanche'], 'lundi', [1, 2]):
            with self.subTest(value=value), self.assertRaises(ValueError):
                emp.set_employment(self.person, 'permanent', date(2026, 10, 1), work_days=value)
        self.assertEqual(emp.clean_work_days(None), ())

    def test_invalid_status_is_rejected(self):
        with self.assertRaises(ValueError):
            emp.set_employment(self.person, 'cdd', date(2026, 10, 1))

    def test_school_loader_only_returns_that_school(self):
        other = self.make_staff('B', 'Gamma Delta', 'NCILII')
        emp.set_employment(self.person, 'permanent', date(2026, 10, 1), work_days=['lundi'])
        emp.set_employment(other, 'vacataire', date(2026, 10, 1))
        self.assertEqual(set(emp.load_school_employment(self.school('NCIL'))), {'A'})


class ImportGradesTests(ApiTestCase):
    def test_duplicate_lines_for_one_person_are_reported(self):
        self.make_staff('A', 'TABI COLLINS ASHU')
        result = emp.import_grades(self.school('NCIL'), [['Tabi Collins Ashu', 'TEACHER', 'X', 'Perm'], ['Collins Tabi', 'TEACHER', 'X', 'Vac']])
        self.assertEqual(len(result['applied']), 1)
        self.assertEqual([item['name'] for item in result['ambiguous']], ['Collins Tabi'])

    def test_existing_subject_and_inactive_staff_are_left_alone(self):
        kept = self.make_staff('A', 'TABI COLLINS ASHU', subject='RELIGION')
        self.make_staff('B', 'AJANG NGIDE MICHAEL', is_active=False)
        result = emp.import_grades(self.school('NCIL'), [['Tabi Collins Ashu', 'TEACHER', 'REL.S/ME', 'Perm'], ['Ajang Ngide Michael', 'TEACHER', 'ECO', 'Vac']])
        kept.refresh_from_db()
        self.assertEqual(kept.subject, 'RELIGION')
        self.assertEqual([item['name'] for item in result['unmatched']], ['Ajang Ngide Michael'])

    def test_status_column_may_be_anywhere_after_the_name(self):
        entries = emp.parse_grade_rows([['Tabi Collins Ashu', 'Vac'], ['Ajang', 'TEACHER', 'ECO', 'ROLE', 'Perm']])
        self.assertEqual([(item['role'], item['subject'], item['employment']) for item in entries],
                         [('', '', 'vacataire'), ('TEACHER', 'ECO', 'permanent')])

    def test_non_list_rows_are_ignored(self):
        self.assertEqual(emp.parse_grade_rows(['texte', None, {'a': 1}]), [])
