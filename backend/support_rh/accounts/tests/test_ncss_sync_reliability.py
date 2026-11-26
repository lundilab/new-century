"""Synchronisation NCSS fiable (2026-11-02).

- tous les pointages du jour (arrivee ET depart), jamais le seul premier ;
- aucune session NCSS conservee entre deux synchronisations ;
- mois en cours par defaut, jamais le mois « selectionne » dans la session NCSS ;
- la pointeuse fait foi sur tout le mois (pas de fusion « semaine en cours »),
  justifications reportees ;
- perimetre : general, une ecole, une categorie, ou les deux ;
- reponses de l'API jamais mises en cache.
"""
import json
from datetime import date
from pathlib import Path
from unittest import mock

from django.conf import settings
from django.test import SimpleTestCase, override_settings

from accounts.models import AttendanceCorrection, NcssPunch, WeeklyImport
from accounts.ncss_import import NcssClient

from .helpers import ApiTestCase

DEPARTMENTS = {'data': [
    {'name': 'NCIL', 'children': [{'id': 1, 'name': 'Teachers'}, {'id': 2, 'name': 'Administration'}]},
    {'name': 'NCBS', 'children': [{'id': 3, 'name': 'Teachers'}, {'id': 4, 'name': 'Administration'}]},
]}
PEOPLE = {
    '1': [{'staffNumber': 'T-01', 'staffName': 'Teacher One'}],
    '2': [{'staffNumber': 'A-01', 'staffName': 'Admin One'}],
    '3': [{'staffNumber': 'T-02', 'staffName': 'Teacher Two'}],
    '4': [{'staffNumber': 'A-02', 'staffName': 'Admin Two'}],
}
# Le site NCSS a « octobre » selectionne (dernier mois consulte) : il ne doit pas compter.
MONTH_PAGE = (b'<select id="fq-monthDataId"><option value="111" selected>2026-10</option>'
              b'<option value="222">2026-11</option></select>')


class FakeNcss:
    """Faux site NCSS : pointages du jour fournis par self.scans."""

    def __init__(self, scans=None):
        # Format reel de NCSS : arrivee et depart separes par <br>.
        self.scans = scans or {'day-2026-11-02': '07:45<br>17:05'}
        self.calls = []

    def __call__(self, client, path, data=None, *, content_type='application/json'):
        self.calls.append((path, dict(data or {})))
        if path == 'cardRecord/monthIndex':
            return MONTH_PAGE
        if path == 'department/list':
            return json.dumps(DEPARTMENTS).encode()
        form = dict(data)
        rows = [{**person, **self.scans} for person in PEOPLE[form['departmentIds']]] if form['offset'] == '0' else []
        return json.dumps({'total': len(PEOPLE[form['departmentIds']]), 'rows': rows}).encode()

    def queried(self):
        return sorted(form['departmentIds'] for path, form in self.calls if path == 'cardRecord/queryForMonth')

    def months(self):
        return {form['monthDataId'] for path, form in self.calls if path == 'cardRecord/queryForMonth'}


class ScanValuesTests(SimpleTestCase):
    def test_ncss_html_separator_and_other_separators(self):
        from accounts.views import scan_values

        cases = {
            '07:13<br>15:57': ['07:13', '15:57'],      # cellule NCSS reelle
            '07:13<BR/>15:57': ['07:13', '15:57'],
            '07:13<br />12:00<br>15:57': ['07:13', '12:00', '15:57'],
            '07:13\n15:57': ['07:13', '15:57'],
            '7:05 16:00': ['07:05', '16:00'],
            '07:54': ['07:54'],
            '': [], '-': [], None: [],
        }
        for raw, expected in cases.items():
            with self.subTest(raw=raw):
                self.assertEqual(scan_values(raw), expected)


@override_settings(NCSS_USERNAME='', NCSS_PASSWORD='', NCSS_SESSION_COOKIE='')
class NcssSyncReliabilityTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')
        self.ncss = FakeNcss()
        ncss = self.ncss

        def fake_request(client, path, data=None, **options):
            return ncss(client, path, data, **options)

        self.enterContext(mock.patch.object(NcssClient, '_request', fake_request))

    def sync(self, **payload):
        response = self.api('post', '/api/rh/pointages/synchroniser/', payload)
        self.assertEqual(response.status_code, 201, response.content)
        return response.json()

    def rows(self, school, personnel_type):
        report = WeeklyImport.objects.get(school__code=school, personnel_type=personnel_type, status='active')
        return {row['code']: row for row in report.rows}

    def test_every_punch_of_the_day_is_kept(self):
        self.sync()
        day = next(d for d in self.rows('NCIL', 'administration')['A-01']['days'] if d['date'] == '2026-11-02')
        self.assertEqual(day['scans'], ['07:45', '17:05'])
        # Le tableau mensuel garde l'heure d'arrivee.
        self.assertEqual(str(NcssPunch.objects.get(staff__staff_code='A-01', date='2026-11-02').heure_arrivee), '07:45:00')

    def test_sync_includes_today_scans_in_the_overview(self):
        self.today.return_value = date(2026, 11, 5)
        self.ncss.scans = {'day-2026-11-05': '07:45<br>12:10'}

        self.sync(personnelType='administration')

        report = WeeklyImport.objects.get(school__code='NCIL', personnel_type='administration', status='active')
        day = next(d for d in report.rows[0]['days'] if d['date'] == '2026-11-05')
        self.assertEqual(day['scans'], ['07:45', '12:10'])
        self.assertEqual(report.summary['evaluatedUntil'], '2026-11-05')
        self.assertFalse(any(
            item['date'] == '2026-11-05' and item['status'] == 'ABSENT'
            for item in report.summary['irregularities']
        ))

    def test_current_month_by_default_never_the_month_selected_on_ncss(self):
        data = self.sync()
        self.assertEqual(data['month'], '2026-11')   # aujourd'hui (fige) : 1er novembre 2026
        self.assertEqual(self.ncss.months(), {'222'})

    def test_no_session_is_written_to_disk(self):
        before = set(Path(settings.BASE_DIR).iterdir())
        self.sync()
        self.assertEqual(set(Path(settings.BASE_DIR).iterdir()), before)
        self.assertFalse((Path(settings.BASE_DIR) / '.ncss-cookies.txt').exists())
        self.assertFalse(hasattr(NcssClient(), 'cookie_path'))

    def test_general_sync_covers_every_school_and_category(self):
        data = self.sync()
        self.assertEqual(self.ncss.queried(), ['1', '2', '3', '4'])
        self.assertEqual(data['scope'], {'ecole': None, 'personnelType': None})
        self.assertEqual(WeeklyImport.objects.filter(status='active').count(), 4)

    def test_sync_one_category_everywhere(self):
        data = self.sync(personnelType='administration')
        self.assertEqual(self.ncss.queried(), ['2', '4'])
        self.assertEqual(data['scope'], {'ecole': None, 'personnelType': 'administration'})
        self.assertEqual(set(WeeklyImport.objects.values_list('personnel_type', flat=True)), {'administration'})

    def test_sync_one_school_and_category(self):
        self.sync(ecole='ncil', personnelType='collaborator')
        self.assertEqual(self.ncss.queried(), ['1'])
        self.assertEqual(list(WeeklyImport.objects.values_list('school__code', 'personnel_type')), [('NCIL', 'collaborator')])

    def test_invalid_scope_is_rejected(self):
        self.assertEqual(self.api('post', '/api/rh/pointages/synchroniser/', {'ecole': 'XYZ'}).status_code, 400)
        self.assertEqual(self.api('post', '/api/rh/pointages/synchroniser/', {'personnelType': 'autre'}).status_code, 400)
        self.assertEqual(self.ncss.calls, [])

    def test_school_not_assigned_is_forbidden(self):
        drh = self.make_user('drh-ncbs', 'DRH', schools=['NCBS'])
        self.client.force_login(drh)
        self.assertEqual(self.api('post', '/api/rh/pointages/synchroniser/', {'ecole': 'NCIL'}).status_code, 403)
        # Synchronisation generale d'un DRH : seulement ses ecoles.
        self.sync()
        self.assertEqual(self.ncss.queried(), ['3', '4'])

    def test_ncss_is_the_source_of_truth_for_the_whole_month(self):
        # 1re synchro : le 2 novembre sans depart.
        self.ncss.scans = {'day-2026-11-02': '07:45', 'day-2026-11-09': '07:50<br>17:00'}
        drh = self.make_user('drh', 'DRH')
        self.client.force_login(drh)
        self.sync(personnelType='administration')
        first = WeeklyImport.objects.get(school__code='NCIL', personnel_type='administration', status='active')
        AttendanceCorrection.objects.create(weekly_import=first, staff_member=first.school.staff.get(staff_code='A-01'),
                                            date='2026-11-02', status='JUSTIFIED', reason='Mission', updated_by=drh)
        # NCSS complete ensuite une semaine PASSEE (le depart du 2) : la synchro la reprend.
        self.ncss.scans = {'day-2026-11-02': '07:45<br>17:10', 'day-2026-11-09': '07:50<br>17:00'}
        self.sync(personnelType='administration')
        day = next(d for d in self.rows('NCIL', 'administration')['A-01']['days'] if d['date'] == '2026-11-02')
        self.assertEqual(day['scans'], ['07:45', '17:10'])
        active = WeeklyImport.objects.get(school__code='NCIL', personnel_type='administration', status='active')
        self.assertEqual(active.version, 2)
        # Justification reportee sur la nouvelle version.
        self.assertEqual(list(active.corrections.values_list('reason', flat=True)), ['Mission'])

    def test_identical_sync_creates_no_new_version(self):
        self.sync()
        data = self.sync()
        self.assertTrue(all(item['unchanged'] for item in data['imports']))
        self.assertEqual(WeeklyImport.objects.count(), 4)

    def test_api_responses_are_never_cached(self):
        self.assertEqual(self.client.get('/api/rh/departments/')['Cache-Control'], 'no-store')
        self.assertEqual(self.client.get('/api/health/')['Cache-Control'], 'no-store')
