"""Tests unitaires des helpers purs : reponses JSON, rate-limit, validation,
pagination, decoupage par semaines et contrats des roles/departements.

Aucun acces a la base : uniquement des fonctions sans effet de bord (le
rate-limit est isole par un cache en memoire vide et une
horloge figee, pour tester l'expiration sans sommeil).
"""
import json
from datetime import date
from unittest import mock

from django.core.cache import cache
from django.test import RequestFactory, SimpleTestCase, override_settings

from accounts import views
from accounts.attendance_weeks import _clock, _mean, _minutes, last_working_day, week_ranges
from accounts.departments import DEPARTMENT_CODES, DEPARTMENTS
from accounts.roles import ROLE_PERMISSIONS
from accounts.views import (
    FOUNDER_REQUIRED_MODULES,
    VALID_MODULES,
    error_response,
    paginate_queryset,
    validate_account_email,
)
from accounts.weekly_reports import is_closed

# Roles attendus du produit : ajouter un role suppose roles.py ET les groupes
# Django, donc cette liste est une attente explicite et non un reflets.
EXPECTED_ROLES = ('Fondateur', 'DRH', 'Proviseur', 'Surveillant', 'Collaborateur', 'Admin')


class ErrorResponseTests(SimpleTestCase):
    def test_body_is_a_single_error_key_with_the_given_status(self):
        response = error_response('Requête invalide.', 400)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(json.loads(response.content), {'error': 'Requête invalide.'})
        self.assertEqual(response['Content-Type'], 'application/json')

    def test_every_status_used_by_the_api_is_supported(self):
        # Les vues renvoient ces codes ; JsonResponse ne doit pas en inventer un.
        for status in (400, 401, 403, 404, 405, 409, 429, 500):
            with self.subTest(status=status):
                response = error_response('Message', status)
                self.assertEqual(response.status_code, status)
                self.assertEqual(json.loads(response.content)['error'], 'Message')

    def test_accented_messages_survive_the_json_round_trip(self):
        message = 'Le Fondateur doit conserver les modules Vue d’ensemble, Accès & rôles et Comptes.'
        self.assertEqual(json.loads(error_response(message, 400).content)['error'], message)


class _FrozenClock:
    """Horloge monotone figee, advancement manuel par le test."""

    def __init__(self, start=1000.0):
        self.now = start

    def __call__(self):
        return self.now


# Cache en memoire : les compteurs du limiteur sont testes sans base de donnees.
@override_settings(CACHES={'default': {'BACKEND': 'django.core.cache.backends.locmem.LocMemCache'}})
class LoginRateLimitTests(SimpleTestCase):
    def setUp(self):
        super().setUp()
        self.clock = _FrozenClock()
        # views.time EST le module stdlib time : enterContext remonte le patch
        # en fin de test, et seule _login_rate_limited tourne sous horloge figee.
        self.enterContext(mock.patch.object(views.time, 'time', self.clock))
        cache.clear()

    def tearDown(self):
        cache.clear()
        super().tearDown()

    def attempt(self, username):
        """Tentative echouee : refusee si bloquee, sinon comptee comme echec."""
        if views._login_rate_limited(username):
            return True
        views._record_login_failure(username)
        return False

    def test_success_resets_the_username_counter(self):
        for _ in range(views.LOGIN_RATE_LIMIT):
            self.attempt('bob')
        self.assertTrue(views._login_rate_limited('bob'))
        views._reset_login_failures('bob')
        self.assertFalse(views._login_rate_limited('bob'))

    def test_failures_from_one_ip_are_capped_across_usernames(self):
        for index in range(views.LOGIN_IP_RATE_LIMIT):
            views._record_login_failure(f'user{index}', '10.0.0.9')
        self.assertTrue(views._login_rate_limited('nouveau', '10.0.0.9'))
        self.assertFalse(views._login_rate_limited('nouveau', '10.0.0.10'))

    def test_window_holds_exactly_five_attempts(self):
        self.assertEqual(views.LOGIN_RATE_LIMIT, 5)
        for _ in range(views.LOGIN_RATE_LIMIT):
            self.assertFalse(self.attempt('bob'))
        self.assertTrue(self.attempt('bob'))

    def test_blocked_attempt_does_not_push_the_window_back(self):
        for _ in range(views.LOGIN_RATE_LIMIT):
            self.attempt('bob')
        self.clock.now += views.LOGIN_RATE_WINDOW_SECONDS - 1
        self.assertTrue(self.attempt('bob'))
        # L'attempt refuse n'a pas ete enregistre : la fenetre est ecoulee.
        self.clock.now += 1
        self.assertFalse(self.attempt('bob'))

    def test_window_is_per_attempt_so_old_attempts_slide_out_one_by_one(self):
        # 5 tentatives espacees de 74 s : la 5e est encore a 296 s de la 1re.
        for index in range(5):
            self.clock.now = 1000.0 + index * 74
            with self.subTest(attempt=index):
                self.assertFalse(self.attempt('bob'))
        self.clock.now = 1297.0
        self.assertTrue(self.attempt('bob'))
        # La premiere tentative a plus de 300 s : de novo, 4 sont acceptees.
        self.clock.now = 1300.0
        self.assertFalse(self.attempt('bob'))

    def test_limit_is_scoped_to_one_username(self):
        for _ in range(views.LOGIN_RATE_LIMIT + 1):
            self.attempt('alice')
        self.assertTrue(self.attempt('alice'))
        self.assertFalse(self.attempt('bob'))
        self.assertFalse(self.attempt('carol'))
        self.assertTrue(self.attempt('alice'))


class ValidateAccountEmailTests(SimpleTestCase):
    def test_email_is_optional(self):
        self.assertIsNone(validate_account_email(''))
        self.assertIsNone(validate_account_email(None))

    def test_valid_addresses_are_accepted(self):
        for email in ('ada@example.com', 'ada+rh@sub.example.co', 'B.NGUEMA@ncil.cm'):
            with self.subTest(email=email):
                self.assertIsNone(validate_account_email(email))

    def test_invalid_address_returns_a_400_json_response(self):
        for email in ('ada@example', '@example.com', 'ada.example.com', 'a b@example.com', '   '):
            with self.subTest(email=email):
                response = validate_account_email(email)
                self.assertEqual(response.status_code, 400)
                self.assertEqual(json.loads(response.content), {'error': 'Adresse e-mail invalide.'})


class FakeQueryset:
    """Interface QuerySet utilisee par paginate_queryset : count() + slicing."""

    def __init__(self, total):
        self.total = total
        self.slices = []

    def count(self):
        return self.total

    def __getitem__(self, key):
        self.slices.append(key)
        return list(range(self.total))[key]


class PaginateQuerysetTests(SimpleTestCase):
    def setUp(self):
        super().setUp()
        self.factory = RequestFactory()
        self.queryset = FakeQueryset(1000)

    def paginate(self, query=None, **kwargs):
        return paginate_queryset(self.queryset, self.factory.get('/' + ('' if query is None else f'?{query}')), **kwargs)

    def test_default_page_is_the_first_two_hundred_rows(self):
        page, error = self.paginate()
        self.assertIsNone(error)
        self.assertEqual((page['limit'], page['offset'], page['total']), (200, 0, 1000))
        self.assertEqual(page['items'][:2], [0, 1])
        # La fenetre seule est recoltee (LIMIT/OFFSET pousse dans la requete).
        self.assertEqual(self.queryset.slices, [slice(0, 200)])

    def test_limit_is_bounded_by_one_and_the_maximum(self):
        for query, expected in (('limit=10000', 500), ('limit=500', 500), ('limit=0', 1),
                                ('limit=-3', 1), ('limit=1', 1), ('limit=250', 250)):
            with self.subTest(query=query):
                page, error = self.paginate(query)
                self.assertIsNone(error)
                self.assertEqual(page['limit'], expected)

    def test_offset_window_is_passed_to_the_queryset(self):
        page, error = self.paginate('offset=200&limit=10')
        self.assertIsNone(error)
        self.assertEqual(page['items'], list(range(200, 210)))
        self.assertEqual(self.queryset.slices, [slice(200, 210)])

    def test_negative_offset_is_clamped_to_zero(self):
        page, error = self.paginate('offset=-5')
        self.assertIsNone(error)
        self.assertEqual((page['offset'], page['items'][0]), (0, 0))

    def test_offset_past_the_end_returns_an_empty_page_but_the_real_total(self):
        page, error = self.paginate('offset=999')
        self.assertIsNone(error)
        self.assertEqual((page['total'], page['items']), (1000, [999]))
        page, error = self.paginate('offset=2000')
        self.assertIsNone(error)
        self.assertEqual((page['total'], page['items']), (1000, []))

    def test_caller_can_narrow_the_bounds(self):
        # C'est ce que fait la liste des rapports (default 100, max 200).
        page, _ = self.paginate(None, default_limit=100, max_limit=200)
        self.assertEqual(page['limit'], 100)
        page, _ = self.paginate('limit=500', default_limit=100, max_limit=200)
        self.assertEqual(page['limit'], 200)

    def test_non_numeric_pagination_parameters_are_rejected(self):
        for query in ('limit=abc', 'limit=', 'limit=1.5', 'offset=abc', 'offset=1e3x'):
            with self.subTest(query=query):
                page, error = self.paginate(query)
                self.assertIsNone(page)
                self.assertEqual(error.status_code, 400)
                self.assertEqual(json.loads(error.content), {'error': 'Paramètres de pagination invalides.'})

    def test_total_comes_from_count_not_from_the_fetched_rows(self):
        page, _ = self.paginate('offset=990&limit=200')
        self.assertEqual((page['total'], len(page['items'])), (1000, 10))


class MinutesHelperTests(SimpleTestCase):
    def test_clock_times_are_converted_to_minutes(self):
        self.assertEqual(_minutes('07:45'), 465)
        self.assertEqual(_minutes('23:59'), 1439)

    def test_midnight_is_zero_not_none(self):
        # 0 est falsy : les appelants testent « is not None », pas la valeur.
        self.assertEqual(_minutes('00:00'), 0)

    def test_empty_or_missing_time_is_none(self):
        for value in (None, ''):
            with self.subTest(value=value):
                self.assertIsNone(_minutes(value))

    def test_unpadded_hour_is_accepted(self):
        self.assertEqual(_minutes('7:45'), 465)

    def test_more_than_two_parts_is_not_a_time(self):
        # scan_values produit toujours HH:MM ; une valeur manuelle peut casser.
        with self.assertRaises(ValueError):
            _minutes('07:45:30')


class ClockHelperTests(SimpleTestCase):
    def test_minutes_are_rendered_zero_padded(self):
        self.assertEqual(_clock(0), '00:00')
        self.assertEqual(_clock(465), '07:45')
        self.assertEqual(_clock(1439), '23:59')

    def test_fractional_minutes_are_rounded(self):
        self.assertEqual(_clock(465.4), '07:45')
        self.assertEqual(_clock(464.6), '07:45')

    def test_half_minutes_round_to_the_nearest_even_minute(self):
        # round() bancaire (.5 -> minute paire) : la moyenne affichee d'une
        # journee ne doit pas varier d'un pointage a l'autre sans raison.
        self.assertEqual(_clock(90.5), '01:30')
        self.assertEqual(_clock(91.5), '01:32')

    def test_none_stays_none(self):
        self.assertIsNone(_clock(None))


class MeanHelperTests(SimpleTestCase):
    def test_none_values_are_ignored(self):
        self.assertEqual(_mean([None, 2, 4, None]), 3.0)

    def test_all_none_or_empty_gives_none(self):
        self.assertIsNone(_mean([]))
        self.assertIsNone(_mean([None, None]))

    def test_mean_of_a_single_value(self):
        self.assertEqual(_mean([465]), 465.0)


class LastWorkingDayTests(SimpleTestCase):
    def test_trailing_sunday_is_skipped(self):
        # Une semaine complete lundi->dimanche se termine au samedi : sinon
        # aucune semaine ne serait jamais marquee « complete ».
        dates = ['2026-10-05', '2026-10-10', '2026-10-11']
        self.assertEqual(last_working_day(dates), '2026-10-10')

    def test_last_day_of_the_list_is_used_not_the_chronological_maximum(self):
        # Contrat appelant : week_ranges() fournit des dates triees.
        self.assertEqual(last_working_day(['2026-10-06', '2026-10-05']), '2026-10-05')

    def test_sunday_only_week_falls_back_to_the_sunday(self):
        self.assertEqual(last_working_day(['2026-10-04']), '2026-10-04')
        self.assertEqual(last_working_day(['2026-10-04', '2026-10-11']), '2026-10-11')

    def test_saturday_without_sunday_is_the_last_day(self):
        self.assertEqual(last_working_day(['2026-10-08', '2026-10-09', '2026-10-10']), '2026-10-10')


class WeekRangesTests(SimpleTestCase):
    def test_start_and_end_are_the_first_and_last_dates_present(self):
        # Le releve commence jeudi 1er octobre : la semaine 1 n'est pas bornee
        # au lundi 28 septembre.
        weeks = week_ranges(['2026-10-01', '2026-10-02', '2026-10-04'])
        self.assertEqual(len(weeks), 1)
        week = weeks[0]
        self.assertEqual((week['index'], week['start'], week['end']), (1, '2026-10-01', '2026-10-04'))
        self.assertEqual(week['monday'], '2026-09-28')
        self.assertEqual(week['dates'], ['2026-10-01', '2026-10-02', '2026-10-04'])

    def test_shuffled_input_is_grouped_in_chronological_order(self):
        dates = [f'2026-10-{day:02d}' for day in (12, 5, 26, 1, 19, 4)]
        weeks = week_ranges(dates)
        self.assertEqual([(w['start'], w['end']) for w in weeks], [
            ('2026-10-01', '2026-10-04'), ('2026-10-05', '2026-10-05'),
            ('2026-10-12', '2026-10-12'), ('2026-10-19', '2026-10-19'), ('2026-10-26', '2026-10-26'),
        ])
        self.assertEqual([w['index'] for w in weeks], [1, 2, 3, 4, 5])
        self.assertEqual([w['monday'] for w in weeks], [
            '2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26',
        ])

    def test_index_counts_the_weeks_present_not_the_calendar_week(self):
        # Releves d'un mois sans semaine 1 ni 2 : la 3e semaine porte index 1.
        weeks = week_ranges(['2026-10-19', '2026-10-20'])
        self.assertEqual([(w['index'], w['monday']) for w in weeks], [(1, '2026-10-19')])

    def test_a_week_is_a_contiguous_monday_to_sunday_block(self):
        dates = ['2026-10-05', '2026-10-07', '2026-10-11', '2026-10-12']
        weeks = week_ranges(dates)
        self.assertEqual(len(weeks), 2)
        self.assertEqual(weeks[0]['dates'], ['2026-10-05', '2026-10-07', '2026-10-11'])
        self.assertEqual(weeks[1]['dates'], ['2026-10-12'])

    def test_no_dates_gives_no_weeks(self):
        self.assertEqual(week_ranges([]), [])

    def test_last_working_day_and_week_end_agree_on_the_sunday_case(self):
        # build_weeks compare cutoff >= last_working_day() : la semaine du
        # 4 octobre (dimanche seul) reste evaluable jusqu'au dimanche.
        week = week_ranges(['2026-10-04'])[0]
        self.assertEqual(last_working_day(week['dates']), week['end'])


class IsClosedTests(SimpleTestCase):
    TODAY = date(2026, 11, 1)

    def week(self, state='complete', end='2026-10-11'):
        return {'state': state, 'end': end}

    def test_complete_week_of_the_past_is_closed(self):
        self.assertTrue(is_closed(self.week(), self.TODAY))

    def test_yesterday_is_closed_today_is_not(self):
        self.assertTrue(is_closed(self.week(end='2026-10-31'), self.TODAY))
        self.assertFalse(is_closed(self.week(end='2026-11-01'), self.TODAY))
        self.assertFalse(is_closed(self.week(end='2026-11-02'), self.TODAY))

    def test_partial_week_is_never_closed_even_in_the_past(self):
        for state in ('partial', 'upcoming', 'COMPLETE'):
            with self.subTest(state=state):
                self.assertFalse(is_closed(self.week(state=state), self.TODAY))

    def test_both_conditions_are_required(self):
        # Chacune des deux moities de la conjunction, prise seule, ne suffit.
        self.assertFalse(is_closed(self.week(state='partial', end='2026-10-11'), self.TODAY))
        self.assertFalse(is_closed(self.week(state='complete', end='2026-11-08'), self.TODAY))


class RolePermissionsContractTests(SimpleTestCase):
    def test_the_six_product_roles_are_declared(self):
        self.assertEqual(set(ROLE_PERMISSIONS), set(EXPECTED_ROLES))

    def test_every_role_exposes_text_views_and_actions(self):
        for role, permissions in ROLE_PERMISSIONS.items():
            with self.subTest(role=role):
                for key in ('label', 'level', 'theme'):
                    self.assertIsInstance(permissions[key], str)
                    self.assertTrue(permissions[key])
                for key in ('views', 'actions'):
                    modules = permissions[key]
                    self.assertIsInstance(modules, list)
                    self.assertTrue(all(isinstance(item, str) and item for item in modules))
                    # role_access() refuse les doublons en base : un doublon
                    # ici casserait l'enregistrement des modules.
                    self.assertEqual(len(set(modules)), len(modules))
                self.assertTrue(permissions['views'])

    def test_every_role_view_is_a_known_module(self):
        for role, permissions in ROLE_PERMISSIONS.items():
            with self.subTest(role=role):
                self.assertTrue(set(permissions['views']).issubset(VALID_MODULES))

    def test_founder_keeps_the_modules_the_api_forces(self):
        founder = ROLE_PERMISSIONS['Fondateur']['views']
        self.assertTrue(FOUNDER_REQUIRED_MODULES.issubset(set(founder)))
        # Un module exigee mais inconnue rendreait toute sauvegarde impossible.
        self.assertTrue(FOUNDER_REQUIRED_MODULES.issubset(VALID_MODULES))

    def test_salary_module_is_between_punctuality_and_bonuses_for_hr_roles_only(self):
        for role in ('Fondateur', 'DRH'):
            views = ROLE_PERMISSIONS[role]['views']
            self.assertLess(views.index('punctuality'), views.index('salary'))
            self.assertLess(views.index('salary'), views.index('bonuses'))
        for role in ('Proviseur', 'Surveillant', 'Collaborateur', 'Admin'):
            self.assertNotIn('salary', ROLE_PERMISSIONS[role]['views'])

    def test_unknown_role_is_rejected_before_any_database_access(self):
        with self.assertRaises(KeyError):
            views.permissions_for_role('Role imaginaire')


class DepartmentsContractTests(SimpleTestCase):
    def test_canonical_departments_with_unique_codes(self):
        self.assertEqual(len(DEPARTMENTS), 4)
        codes = [item['code'] for item in DEPARTMENTS]
        self.assertEqual(len(set(codes)), len(codes))
        for item in DEPARTMENTS:
            with self.subTest(code=item['code']):
                # ensure_departments() copie ces quatre cles en base.
                self.assertEqual(set(item), {'code', 'name', 'language', 'level'})
                self.assertTrue(all(isinstance(value, str) for value in item.values()))

    def test_lookup_set_matches_the_declared_departments(self):
        # Les vues d'import valident le department contre DEPARTMENT_CODES.
        self.assertIsInstance(DEPARTMENT_CODES, frozenset)
        self.assertEqual(set(DEPARTMENT_CODES), {item['code'] for item in DEPARTMENTS})
