"""Personnel sans emploi du temps : la pointeuse fait foi (regle du 2026-11-17).

Seuls les collaborateurs de NCIL et NCILII ont un emploi du temps. Ailleurs
(collaborateurs de NCBS / NCIIBS, Administration, chauffeurs, entretien) :
- permanent : attendu ses jours coches ;
- vacataire (collaborateurs), Administration, chauffeurs : lundi -> vendredi ;
- vacant du service d'entretien : jamais absent hors NCBS / NCIIBS ;
- NCBS / NCIIBS : tout le personnel est attendu en semaine pour la paie fixe ;
- retard : arrivee apres l'heure de la politique + delai de grace.
"""
from datetime import time

from django.test import SimpleTestCase

from accounts import attendance_analysis as aa
from accounts.models import PunctualityPolicy

POLICY = PunctualityPolicy(standard_start=time(8, 0))
MONDAY, TUESDAY, SATURDAY = '2026-10-05', '2026-10-06', '2026-10-10'
PERMANENT_MONDAY = {'P': [('2000-01-01', 'permanent', ('lundi',))]}
VACATAIRE = {'V': [('2000-01-01', 'vacataire', ())]}


def day(rule, scans, employment, code, date_value, day_key):
    return aa.evaluate_staff_day(scans, [], 10, employment, code, date_value, day_key, rule)


class CollaboratorsWithoutTimetableTests(SimpleTestCase):
    rule = aa.daily_start_for('collaborator', POLICY, 'NCBS')

    def test_permanent_expected_on_checked_days_only(self):
        self.assertEqual(day(self.rule, [], PERMANENT_MONDAY, 'P', MONDAY, 'lundi')['status'], 'ABSENT')
        # Mardi n'est pas coché : pas attendu, aucune absence.
        tuesday = day(self.rule, [], PERMANENT_MONDAY, 'P', TUESDAY, 'mardi')
        self.assertEqual((tuesday['status'], tuesday['expected']), ('OFF', False))
        late = day(self.rule, ['08:25', '16:00'], PERMANENT_MONDAY, 'P', MONDAY, 'lundi')
        self.assertEqual((late['status'], late['lateMinutes'], late['employment']), ('LATE', 25, 'permanent'))
        reason = aa.irregularities_for_day('P', 'Perm', MONDAY, 0, 'lundi', day(self.rule, [], PERMANENT_MONDAY, 'P', MONDAY, 'lundi'))
        self.assertIn('jour de présence du permanent', reason[0]['reason'])

    def test_vacataire_expected_monday_to_friday(self):
        for date_value, key in ((MONDAY, 'lundi'), (TUESDAY, 'mardi')):
            self.assertEqual(day(self.rule, [], VACATAIRE, 'V', date_value, key)['status'], 'ABSENT')
        self.assertEqual(day(self.rule, [], VACATAIRE, 'V', SATURDAY, 'samedi')['status'], 'OFF')
        self.assertEqual(day(self.rule, ['07:55', '15:30'], VACATAIRE, 'V', MONDAY, 'lundi')['status'], 'PRESENT')
        self.assertEqual(day(self.rule, ['08:11', '15:30'], VACATAIRE, 'V', MONDAY, 'lundi')['status'], 'LATE')

    def test_ncil_keeps_its_timetable(self):
        self.assertIsNone(aa.daily_start_for('collaborator', POLICY, 'NCIL'))
        self.assertIsNone(aa.daily_start_for('collaborator', POLICY, 'NCILII'))


class CleaningPermanentAndVacantTests(SimpleTestCase):
    rule = aa.daily_start_for('cleaning', POLICY, 'NCIL')

    def test_noclock_cleaning_staff_are_expected_weekdays(self):
        for school in ('NCBS', 'NC2BS'):
            rule = aa.daily_start_for('cleaning', POLICY, school)
            self.assertEqual(day(rule, [], {}, 'C', MONDAY, 'lundi')['status'], 'ABSENT')
            self.assertEqual(day(rule, [], {}, 'C', SATURDAY, 'samedi')['status'], 'OFF')

    def test_permanent_expected_on_checked_days(self):
        self.assertEqual(day(self.rule, [], PERMANENT_MONDAY, 'P', MONDAY, 'lundi')['status'], 'ABSENT')
        self.assertEqual(day(self.rule, [], PERMANENT_MONDAY, 'P', TUESDAY, 'mardi')['status'], 'OFF')

    def test_vacant_never_absent_but_single_punch_is_reported(self):
        self.assertEqual(day(self.rule, [], VACATAIRE, 'V', MONDAY, 'lundi')['status'], 'OFF')
        full = day(self.rule, ['06:00', '14:00'], VACATAIRE, 'V', MONDAY, 'lundi')
        self.assertEqual((full['status'], full['missingPunch']), ('EXTRA', False))
        single = day(self.rule, ['06:00'], VACATAIRE, 'V', MONDAY, 'lundi')
        items = aa.irregularities_for_day('V', 'Vacant', MONDAY, 0, 'lundi', single)
        self.assertEqual([item['status'] for item in items], ['MISSING_PUNCH'])
        # Sans statut enregistré, un agent d'entretien est vacant.
        self.assertEqual(day(self.rule, [], {}, 'X', MONDAY, 'lundi')['status'], 'OFF')


class DriversTests(SimpleTestCase):
    def test_drivers_expected_monday_to_friday(self):
        rule = aa.daily_start_for('driver', POLICY, 'NCBS')
        self.assertEqual(day(rule, [], {}, 'C', MONDAY, 'lundi')['status'], 'ABSENT')
        self.assertEqual(day(rule, [], {}, 'C', SATURDAY, 'samedi')['status'], 'OFF')


class InProgressDayTests(SimpleTestCase):
    """Journee en cours (17/11/2026) : meme regle pour tous les modules.

    Avant le correctif, les listes par semaine (Irregularites, mobile)
    declaraient absents ceux qui n'avaient pas encore pointe et en oubli de
    pointage ceux arrives le matin : cartes et listes ne concordaient pas.
    """

    def setUp(self):
        from datetime import date
        from unittest import mock
        patcher = mock.patch('accounts.attendance_analysis.today_local', return_value=date(2026, 10, 5))
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_not_yet_punched_is_upcoming_not_absent(self):
        rule = aa.daily_start_for('administration', POLICY)
        result = day(rule, [], {}, 'A', MONDAY, 'lundi')
        self.assertEqual((result['status'], result['expected']), ('UPCOMING', False))
        self.assertEqual(aa.irregularities_for_day('A', 'Agent', MONDAY, 0, 'lundi', result), [])

    def test_arrived_this_morning_has_no_missing_punch_but_late_counts(self):
        rule = aa.daily_start_for('administration', POLICY)
        morning = day(rule, ['07:50'], {}, 'A', MONDAY, 'lundi')
        self.assertEqual((morning['status'], morning['missingPunch']), ('PRESENT', False))
        late = day(rule, ['08:40'], {}, 'A', MONDAY, 'lundi')
        items = aa.irregularities_for_day('A', 'Agent', MONDAY, 0, 'lundi', late)
        self.assertEqual([item['status'] for item in items], ['LATE'])
        # Seul aujourd'hui est provisoire : les autres jours sont juges normalement.
        self.assertEqual(day(rule, [], {}, 'A', TUESDAY, 'mardi')['status'], 'ABSENT')
