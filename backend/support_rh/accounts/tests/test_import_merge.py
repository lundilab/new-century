"""Reimport du meme mois : seule la semaine en cours est mise a jour.

Octobre 2026 : semaine 2 = lun 5 -> dim 11, semaine 3 = lun 12 -> dim 18.
EDT factice : NGANTCHA ALAIN a cours le lundi 07:30.
"""
from django.test import SimpleTestCase

from accounts.import_merge import last_punch_date, merge_monthly_rows
from accounts.models import WeeklyImport

from .helpers import MONDAY, ApiTestCase, month_row


def row(code, name, scans_by_date, until=31):
    return {'code': code, 'name': name, 'days': [
        {'date': f'2026-10-{d:02d}', 'scans': list(scans_by_date.get(f'2026-10-{d:02d}', [])),
         'firstScan': (scans_by_date.get(f'2026-10-{d:02d}') or [None])[0], 'status': 'PRESENT' if scans_by_date.get(f'2026-10-{d:02d}') else 'ABSENT'}
        for d in range(1, until + 1)
    ]}


def scans(rows, code, value):
    return next(day['scans'] for r in rows if r['code'] == code for day in r['days'] if day['date'] == value)


class MergeMonthlyRowsTests(SimpleTestCase):
    def test_previous_weeks_are_kept_current_week_is_updated(self):
        old = [row('A', 'Alpha', {'2026-10-05': ['07:20'], '2026-10-12': ['07:30']})]
        new = [row('A', 'Alpha', {'2026-10-05': ['09:00'], '2026-10-12': ['07:25', '15:00'], '2026-10-13': ['07:10']})]
        merged, info = merge_monthly_rows(old, new)
        self.assertEqual(scans(merged, 'A', '2026-10-05'), ['07:20'])  # semaine 2 conservee
        self.assertEqual(scans(merged, 'A', '2026-10-12'), ['07:25', '15:00'])  # semaine 3 mise a jour
        self.assertEqual(scans(merged, 'A', '2026-10-13'), ['07:10'])
        self.assertEqual((info['updatedFrom'], info['keptUntil'], info['mode']), ('2026-10-12', '2026-10-11', 'week'))

    def test_days_not_covered_by_the_old_file_are_taken_from_the_new_one(self):
        # Ancien export arrete le mercredi 7 : jeudi 8 et vendredi 9 ne sont pas perdus.
        old = [row('A', 'Alpha', {'2026-10-07': ['07:20']})]
        new = [row('A', 'Alpha', {'2026-10-07': ['11:00'], '2026-10-08': ['07:15'], '2026-10-09': ['07:16'], '2026-10-14': ['07:00']})]
        merged, info = merge_monthly_rows(old, new)
        self.assertEqual(scans(merged, 'A', '2026-10-07'), ['07:20'])
        self.assertEqual((scans(merged, 'A', '2026-10-08'), scans(merged, 'A', '2026-10-09')), (['07:15'], ['07:16']))
        self.assertEqual(info['keptUntil'], '2026-10-07')

    def test_new_staff_added_and_missing_staff_kept(self):
        old = [row('A', 'Alpha', {'2026-10-05': ['07:20']}), row('B', 'Beta', {'2026-10-06': ['07:00']})]
        new = [row('A', 'Alpha', {'2026-10-13': ['07:20']}), row('C', 'Gamma', {'2026-10-12': ['07:05']})]
        merged, info = merge_monthly_rows(old, new)
        self.assertEqual([r['code'] for r in merged], ['A', 'B', 'C'])
        self.assertEqual(scans(merged, 'B', '2026-10-06'), ['07:00'])
        self.assertEqual(scans(merged, 'C', '2026-10-12'), ['07:05'])
        self.assertEqual(info['addedStaff'], ['C'])

    def test_new_file_without_any_punch_changes_nothing(self):
        old = [row('A', 'Alpha', {'2026-10-05': ['07:20']})]
        merged, info = merge_monthly_rows(old, [row('A', 'Alpha', {})])
        self.assertEqual(merged, old)
        self.assertIsNone(info['updatedFrom'])

    def test_names_are_refreshed_and_last_punch_date(self):
        merged, _ = merge_monthly_rows([row('A', 'ALPHA ONE', {'2026-10-05': ['07:20']})], [row('A', 'Alpha One', {'2026-10-12': ['07:20']})])
        self.assertEqual(merged[0]['name'], 'Alpha One')
        self.assertEqual(last_punch_date([row('A', 'x', {'2026-10-03': ['07:00'], '2026-10-09': ['08:00']})]), '2026-10-09')
        self.assertIsNone(last_punch_date([]))


class WeeklyReimportApiTests(ApiTestCase):
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True

    def setUp(self):
        super().setUp()
        self.drh = self.login_as('DRH')
        # Premier export arrete au samedi 10 : NGANTCHA absent le lundi 5.
        self.first = self.import_month([month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-10': '07:20\n12:00'})]).json()

    def reimport(self, scans, **extra):
        return self.import_month([month_row('T-01', 'Ngantcha Alain', scans)], **extra)

    def test_reimport_updates_only_the_current_week(self):
        # Fichier mis a jour jusqu'au mardi 13 : il « corrige » aussi le lundi 5.
        response = self.reimport({MONDAY: '07:25\n15:00', '2026-10-12': '07:50\n15:00', '2026-10-13': '07:20\n15:00'})
        self.assertEqual(response.status_code, 201, response.content)
        summary = response.json()['summary']
        self.assertEqual((summary['version'], summary['merge']['updatedFrom'], summary['merge']['keptUntil']), (2, '2026-10-12', '2026-10-10'))
        rows = WeeklyImport.objects.get(status='active').rows
        days = {day['date']: day['scans'] for day in rows[0]['days']}
        self.assertEqual(days[MONDAY], [])  # semaine passee : non ecrasee
        self.assertEqual(days['2026-10-12'], ['07:50', '15:00'])
        found = {(i['date'], i['status']) for i in summary['irregularities']}
        self.assertEqual(found, {(MONDAY, 'ABSENT'), ('2026-10-12', 'LATE')})

    def test_justifications_of_past_weeks_survive_the_reimport(self):
        self.api('post', '/api/rh/irregularities/', {'importId': self.first['import']['id'], 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'Certificat'})
        self.reimport({'2026-10-12': '07:20\n15:00'})
        listed = {(i['date'], i['status']) for i in self.client.get('/api/rh/irregularities/').json()['irregularities']}
        self.assertIn((MONDAY, 'JUSTIFIED'), listed)

    def test_replace_mode_allowed_to_founder_and_hr(self):
        # Décision du 2026-12-01 : la DRH remplace un relevé entier comme le Fondateur.
        self.client.force_login(self.make_user('drh-remplace', 'DRH'))
        response = self.reimport({MONDAY: '07:25\n15:00'}, mode='replace')
        self.assertEqual((response.status_code, response.json()['summary']['merge']['mode']), (201, 'replace'))
        days = {day['date']: day['scans'] for day in WeeklyImport.objects.get(status='active').rows[0]['days']}
        self.assertEqual(days[MONDAY], ['07:25', '15:00'])
        self.client.force_login(self.make_user('fondateur', 'Fondateur'))
        response = self.reimport({MONDAY: '07:30\n15:00'}, mode='replace')
        self.assertEqual(response.status_code, 201)

    def test_invalid_mode_and_first_import_has_no_merge(self):
        self.assertIsNone(self.first['summary']['merge'])
        self.assertEqual(self.reimport({}, mode='tout').status_code, 400)
