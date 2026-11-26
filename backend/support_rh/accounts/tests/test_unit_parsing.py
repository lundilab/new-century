"""Tests unitaires des fonctions pures de views.py (parsing, calculs, pagination)."""
import json
from datetime import date, datetime

from django.test import RequestFactory, SimpleTestCase

from accounts.views import (
    is_punch_header,
    paginate_queryset_list,
    parse_date_header,
    read_json,
    scan_values,
)

OCTOBER = date(2026, 10, 1)


class ParseDateHeaderTests(SimpleTestCase):
    def test_month_day_header_uses_month_of_the_report(self):
        self.assertEqual(parse_date_header('10-05', OCTOBER), date(2026, 10, 5))
        self.assertEqual(parse_date_header('10/31', OCTOBER), date(2026, 10, 31))
        self.assertEqual(parse_date_header(' 10-01 ', OCTOBER), date(2026, 10, 1))

    def test_header_outside_the_report_month_is_rejected(self):
        self.assertIsNone(parse_date_header('11-01', OCTOBER))
        self.assertIsNone(parse_date_header('09-30', OCTOBER))

    def test_impossible_dates_are_rejected(self):
        self.assertIsNone(parse_date_header('02-30', date(2026, 2, 1)))
        self.assertIsNone(parse_date_header('13-01', OCTOBER))

    def test_february_29_only_on_leap_years(self):
        self.assertEqual(parse_date_header('02-29', date(2028, 2, 1)), date(2028, 2, 29))
        self.assertIsNone(parse_date_header('02-29', date(2027, 2, 1)))

    def test_explicit_year_is_honoured_and_two_digit_years_expanded(self):
        self.assertEqual(parse_date_header('10-05-2026', OCTOBER), date(2026, 10, 5))
        self.assertEqual(parse_date_header('10-05-26', OCTOBER), date(2026, 10, 5))
        self.assertIsNone(parse_date_header('02-31-2026', OCTOBER))

    def test_date_objects_pass_through(self):
        self.assertEqual(parse_date_header(datetime(2026, 10, 5, 8, 0), OCTOBER), date(2026, 10, 5))
        self.assertEqual(parse_date_header(date(2026, 10, 6), OCTOBER), date(2026, 10, 6))

    def test_garbage_returns_none(self):
        for value in (None, '', 'Lundi', '10-5-x', '2026-10-05', 42):
            with self.subTest(value=value):
                self.assertIsNone(parse_date_header(value, OCTOBER))


class ScanValuesTests(SimpleTestCase):
    def test_multiline_cell_is_split_and_zero_padded(self):
        self.assertEqual(scan_values('7:45\n12:30\n16:05'), ['07:45', '12:30', '16:05'])

    def test_commas_and_semicolons_are_separators(self):
        self.assertEqual(scan_values('07:45, 12:30;16:05'), ['07:45', '12:30', '16:05'])

    def test_invalid_times_are_dropped(self):
        self.assertEqual(scan_values('25:00\n07:61\nabc\n08:00'), ['08:00'])

    def test_empty_and_non_text_values(self):
        self.assertEqual(scan_values(None), [])
        self.assertEqual(scan_values(''), [])
        self.assertEqual(scan_values(['07:45']), [])
        # Un nombre Excel (fraction de jour) n'est pas une heure HH:MM.
        self.assertEqual(scan_values(0.3229), [])


class RequestHelpersTests(SimpleTestCase):
    def setUp(self):
        self.factory = RequestFactory()

    def test_read_json_valid_empty_and_invalid(self):
        self.assertEqual(read_json(self.factory.post('/', data=json.dumps({'a': 1}), content_type='application/json')), {'a': 1})
        self.assertEqual(read_json(self.factory.post('/', data='', content_type='application/json')), {})
        self.assertIsNone(read_json(self.factory.post('/', data='{bad', content_type='application/json')))
        self.assertIsNone(read_json(self.factory.post('/', data=b'\xff\xfe', content_type='application/json')))

    def test_pagination_defaults_and_bounds(self):
        items = list(range(1000))
        page, error = paginate_queryset_list(items, self.factory.get('/'))
        self.assertIsNone(error)
        self.assertEqual((page['limit'], page['offset'], page['total'], len(page['items'])), (200, 0, 1000, 200))

        page, _ = paginate_queryset_list(items, self.factory.get('/', {'limit': 10000, 'offset': -5}))
        self.assertEqual((page['limit'], page['offset']), (500, 0))

        page, _ = paginate_queryset_list(items, self.factory.get('/', {'limit': 0, 'offset': 998}))
        self.assertEqual((page['limit'], page['items']), (1, [998]))

    def test_pagination_rejects_non_numeric_params(self):
        page, error = paginate_queryset_list([], self.factory.get('/', {'limit': 'abc'}))
        self.assertIsNone(page)
        self.assertEqual(error.status_code, 400)


class PunchHeaderTests(SimpleTestCase):
    def test_english_and_french_exports_are_accepted(self):
        for header in (['Staff Code', 'Name', '10-01'], ['Code du personnel', 'Nom', '10-01'],
                       ['  CODE DU PERSONNEL ', 'nom', '10-01'], ['Matricule', 'Nom et prénom', '10-01']):
            with self.subTest(header=header):
                self.assertTrue(is_punch_header(header))

    def test_other_headers_are_rejected(self):
        for header in (['Personne', 'Nom', '10-01'], ['Staff Code', 'Classe', '10-01'], ['Staff Code', 'Name'], 'Staff Code,Name', None):
            with self.subTest(header=header):
                self.assertFalse(is_punch_header(header))
