"""Modules RH : annuaire, departements, irregularites, ponctualite, primes."""
from datetime import date

from accounts.attendance_analysis import visible_report_rows
from accounts.models import AttendanceCorrection, StaffBonus, WeeklyImport
from accounts.views import _upsert_staff

from .helpers import MONDAY, TUESDAY, ApiTestCase, month_row


class DepartmentsApiTests(ApiTestCase):
    def test_lists_official_departments_with_active_staff_count(self):
        self.make_staff('A', 'Alpha')
        self.make_staff('B', 'Beta', is_active=False)
        self.login_as('Surveillant')
        departments = {d['code']: d for d in self.client.get('/api/rh/departments/').json()['departments']}
        self.assertEqual(set(departments), {'NCBS', 'NCIIBS', 'NCILII', 'NCIL'})
        self.assertEqual((departments['NCIL']['staffCount'], departments['NCILII']['staffCount']), (1, 0))


class StaffDirectoryTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.make_staff('MI-01', 'Alice Martin', class_name='1A', subject='Maths')
        self.make_staff('MI-02', 'Bruno Kamga', class_name='2B', subject='Physique')
        self.make_staff('MI-03', 'Chloe Ndiaye', 'NCILII', class_name='1A')
        self.make_staff('MI-04', 'Inactif', is_active=False)
        self.login_as('DRH')

    def codes(self, query=''):
        return [s['code'] for s in self.client.get(f'/api/rh/staff/{query}').json()['staff']]

    def test_lists_active_staff_sorted_by_name(self):
        data = self.client.get('/api/rh/staff/').json()
        self.assertEqual([s['code'] for s in data['staff']], ['MI-01', 'MI-02', 'MI-03'])
        self.assertEqual(data['classes'], ['1A', '2B'])
        self.assertEqual(data['staff'][0]['department'], 'NCIL')

    def test_hidden_staff_is_excluded_from_directory_and_historical_rows(self):
        hidden = self.make_staff('NC1-140', 'NGOEH MESAME DAMARISE')
        hidden.is_hidden = True
        hidden.save(update_fields=['is_hidden'])
        _upsert_staff([('NC1-140', 'NGOEH MESAME DAMARISE')], hidden.school)
        hidden.refresh_from_db()
        self.assertFalse(hidden.is_active)

        data = self.client.get('/api/rh/staff/').json()
        self.assertNotIn('NC1-140', {person['code'] for person in data['staff']})
        salaries = self.client.get('/api/rh/salary/?department=NCIL&month=2026-10').json()
        self.assertNotIn('NC1-140', {person['code'] for person in salaries['rows']})

        rows = [
            {'code': 'NC1-140', 'name': 'NGOEH MESAME DAMARISE'},
            {'code': 'MI-01', 'name': 'Alice Martin'},
        ]
        self.assertEqual(visible_report_rows(rows, self.school()), [rows[1]])
        self.assertEqual(len(rows), 2)

    def test_filters(self):
        self.assertEqual(self.codes('?department=NCILII'), ['MI-03'])
        self.assertEqual(self.codes('?class=1a'), ['MI-01', 'MI-03'])
        self.assertEqual(self.codes('?q=kamga'), ['MI-02'])
        self.assertEqual(self.codes('?q=mi-03'), ['MI-03'])
        self.assertEqual(self.codes('?q=physique'), ['MI-02'])

    def test_pagination(self):
        data = self.client.get('/api/rh/staff/?limit=2&offset=2').json()
        self.assertEqual((data['total'], data['count'], data['staff'][0]['code']), (3, 1, 'MI-03'))

    def test_patch_updates_class_subject_and_department(self):
        response = self.api('patch', '/api/rh/staff/?code=MI-01', {'className': ' 3A ', 'subject': 'SVT', 'department': 'NCILBS'})
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual((response.json()['className'], response.json()['department']), ('3A', 'NCBS'))

    def test_patch_validation(self):
        self.assertEqual(self.api('patch', '/api/rh/staff/?code=XX', {'subject': 'X'}).status_code, 404)
        self.assertEqual(self.api('patch', '/api/rh/staff/', {'subject': 'X'}).status_code, 400)
        self.assertEqual(self.api('patch', '/api/rh/staff/?code=MI-01', {'department': 'NOPE'}).status_code, 400)
        self.assertEqual(self.api('patch', '/api/rh/staff/?code=MI-01', {'subject': 12}).status_code, 400)

    def test_proviseur_reads_but_cannot_edit(self):
        self.login_as('Proviseur')
        self.assertEqual(self.client.get('/api/rh/staff/').status_code, 200)
        self.assertEqual(self.api('patch', '/api/rh/staff/?code=MI-01', {'subject': 'X'}).status_code, 403)


class IrregularitiesApiTests(ApiTestCase):
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True

    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        rows = [
            # NGANTCHA (cours le lundi 07:30) : absent le 5, en retard le 12, a l'heure sinon.
            month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-12': '07:50\n15:00'}, default='07:25\n15:00'),
        ]
        self.report_id = self.import_month(rows).json()['import']['id']
        self.make_staff('OTHER', 'Autre ecole', 'NCILII')

    def irregular(self, query=''):
        return self.client.get(f'/api/rh/irregularities/{query}').json()['irregularities']

    def correct(self, **payload):
        body = {'importId': self.report_id, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'Certificat'}
        body.update(payload)
        return self.api('post', '/api/rh/irregularities/', body)

    def test_absence_and_lateness_are_listed(self):
        found = {(i['date'], i['status']) for i in self.irregular()}
        self.assertEqual(found, {(MONDAY, 'ABSENT'), ('2026-10-12', 'LATE')})
        late = next(i for i in self.irregular() if i['type'] == 'LATE')
        self.assertEqual((late['minutes'], late['expected']), (20, '07:30-08:25'))

    def test_filters_by_department(self):
        self.assertEqual(self.irregular('?department=NCILII'), [])
        self.assertEqual(len(self.irregular('?department=NCIL')), 2)

    def test_correction_overrides_status_and_is_upserted(self):
        self.assertEqual(self.correct().status_code, 200)
        self.assertEqual(self.correct(status='EXCUSED', reason='Revu').status_code, 200)
        self.assertEqual(AttendanceCorrection.objects.count(), 1)
        monday = next(i for i in self.irregular() if i['date'] == MONDAY)
        self.assertEqual((monday['status'], monday['reason']), ('EXCUSED', 'Revu'))

    def test_pending_category_counts_are_unique_teachers_and_decrease_when_treated(self):
        counts_url = '/api/rh/irregularities/?department=NCIL&pendingCounts=1'
        # T-01 has both an absence and a late case, but counts once as a person.
        self.assertEqual(self.client.get(counts_url).json()['pendingCounts']['collaborator'], 1)
        imports_url = '/api/rh/weekly-imports/?includePending=1&department=NCIL'
        pending = self.client.get(imports_url).json()['imports'][0]
        self.assertEqual(pending['pendingIrregularStaff'], ['T-01'])
        self.assertEqual(pending['pendingIrregularCounts'], {'absent': 1, 'late': 1})

        self.assertEqual(self.correct().status_code, 200)
        self.assertEqual(self.client.get(counts_url).json()['pendingCounts']['collaborator'], 1)
        pending = self.client.get(imports_url).json()['imports'][0]
        self.assertEqual(pending['pendingIrregularStaff'], ['T-01'])
        self.assertEqual(pending['pendingIrregularCounts'], {'absent': 0, 'late': 1})

        self.assertEqual(self.correct(date='2026-10-12').status_code, 200)
        self.assertEqual(self.client.get(counts_url).json()['pendingCounts']['collaborator'], 0)
        pending = self.client.get(imports_url).json()['imports'][0]
        self.assertEqual(pending['pendingIrregularStaff'], [])
        self.assertEqual(pending['pendingIrregularCounts'], {'absent': 0, 'late': 0})

    def test_pending_category_counts_are_isolated_to_selected_month(self):
        scans = ['08:00\n17:00'] * 28
        scans[0] = ''
        response = self.import_month(
            [['AD-02', 'Agent administratif', *scans]],
            month_start='2026-09-01',
            personnel_type='administration',
        )
        self.assertEqual(response.status_code, 201, response.content)

        base_url = '/api/rh/irregularities/?department=NCIL&pendingCounts=1'
        october = self.client.get(f'{base_url}&month=2026-10')
        september = self.client.get(f'{base_url}&month=2026-09')
        latest = self.client.get(base_url)

        self.assertEqual(october.json()['month'], '2026-10')
        self.assertEqual(october.json()['pendingCounts']['collaborator'], 1)
        self.assertEqual(october.json()['pendingCounts']['administration'], 0)
        self.assertEqual(september.json()['month'], '2026-09')
        self.assertEqual(september.json()['pendingCounts']['collaborator'], 0)
        self.assertEqual(september.json()['pendingCounts']['administration'], 1)
        self.assertEqual(latest.json()['month'], '2026-10')
        self.assertEqual(latest.json()['pendingCounts']['collaborator'], 1)

    def test_pending_category_counts_reject_invalid_month(self):
        response = self.client.get('/api/rh/irregularities/?department=NCIL&pendingCounts=1&month=2026-13')
        self.assertEqual(response.status_code, 400)

    def test_correction_can_mark_a_present_day(self):
        self.assertEqual(self.correct(date='2026-10-07', status='ABSENT').status_code, 200)
        self.assertIn(('2026-10-07', 'ABSENT'), {(i['date'], i['status']) for i in self.irregular()})

    def test_patch_existing_correction(self):
        correction_id = self.correct().json()['id']
        response = self.api('patch', '/api/rh/irregularities/', {'id': correction_id, 'status': 'PRESENT', 'reason': 'Erreur badge'})
        self.assertEqual(response.json()['status'], 'PRESENT')
        self.assertEqual(self.api('patch', '/api/rh/irregularities/', {'id': 999, 'status': 'PRESENT'}).status_code, 404)

    def test_correction_validation(self):
        self.assertEqual(self.correct(status='PARTI').status_code, 400)
        self.assertEqual(self.correct(reason=42).status_code, 400)
        self.assertEqual(self.correct(date='2026-11-01').status_code, 400)
        self.assertEqual(self.correct(date='2026-09-30').status_code, 400)
        self.assertEqual(self.correct(date='hier').status_code, 404)
        self.assertEqual(self.correct(importId=999).status_code, 404)
        self.assertEqual(self.correct(importId='abc').status_code, 404)
        # Un collaborateur d'une autre ecole ne peut pas etre rattache a ce releve.
        self.assertEqual(self.correct(staffCode='OTHER').status_code, 404)
        self.assertEqual(AttendanceCorrection.objects.count(), 0)

    def test_long_reason_is_truncated(self):
        self.assertEqual(len(self.correct(reason='x' * 900).json()['reason']), 500)

    def test_correction_never_alters_the_frozen_import(self):
        before = WeeklyImport.objects.get().rows
        self.correct()
        self.assertEqual(WeeklyImport.objects.get().rows, before)

    def test_surveillant_reads_but_cannot_correct(self):
        self.login_as('Surveillant')
        self.assertEqual(self.client.get('/api/rh/irregularities/').status_code, 200)
        self.assertEqual(self.correct().status_code, 403)


class PunctualityApiTests(ApiTestCase):
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True

    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')

    def test_policy_defaults_and_update(self):
        data = self.client.get('/api/rh/punctuality-policy/').json()
        self.assertEqual({key: data[key] for key in ('standardStart', 'graceMinutes')}, {'standardStart': '08:00', 'graceMinutes': 10})
        self.assertEqual(data['source'], 'general')
        data = self.api('patch', '/api/rh/punctuality-policy/', {'standardStart': '07:30', 'graceMinutes': 10}).json()
        self.assertEqual({key: data[key] for key in ('standardStart', 'graceMinutes')}, {'standardStart': '07:30', 'graceMinutes': 10})

    def test_policy_validation(self):
        for payload in (
            {'standardStart': '25:00'},
            {'standardStart': 'matin'},
            {'standardStart': '08:00', 'graceMinutes': 121},
            {'standardStart': '08:00', 'graceMinutes': -1},
            {'standardStart': '08:00', 'graceMinutes': 'dix'},
        ):
            with self.subTest(payload=payload):
                self.assertEqual(self.api('patch', '/api/rh/punctuality-policy/', payload).status_code, 400)
        self.assertEqual(self.client.get('/api/rh/punctuality-policy/').json()['standardStart'], '08:00')

    def test_proviseur_cannot_change_policy(self):
        self.login_as('Proviseur')
        self.assertEqual(self.api('patch', '/api/rh/punctuality-policy/', {'standardStart': '09:00'}).status_code, 403)

    def test_ranking_rate_average_delay_and_order(self):
        # Retard mesure par rapport au debut du cours (+10 min) ; seuls les
        # enseignants de l'EDT sont classes (le personnel sans cours n'a pas de ponctualite).
        self.import_month([
            month_row('A', 'John Doe', {MONDAY: '07:25\n15:00', TUESDAY: '07:38\n15:00'}),
            month_row('B', 'Ngantcha Alain', {MONDAY: '07:55\n15:00', '2026-10-12': '07:30\n15:00'}),
            month_row('C', 'Marie Curie'),
            month_row('D', 'Agent Administratif', {MONDAY: '10:00\n15:00'}),
        ])
        ranking = self.client.get('/api/rh/punctuality/?year=2026').json()['ranking']
        self.assertEqual([r['code'] for r in ranking], ['A', 'B', 'C'])
        self.assertEqual((ranking[0]['punctualityRate'], ranking[0]['averageLateMinutes']), (100.0, 0))
        self.assertEqual((ranking[1]['punctualityRate'], ranking[1]['averageLateMinutes']), (50.0, 12.5))
        self.assertEqual((ranking[2]['eligibleDays'], ranking[2]['punctualityRate']), (0, 0))

    def test_excused_lateness_is_excluded_and_present_correction_counts_as_punctual(self):
        report_id = self.import_month([month_row('B', 'Ngantcha Alain', {MONDAY: '08:20\n15:00', '2026-10-12': '08:30\n15:00'})]).json()['import']['id']
        for day, status in ((MONDAY, 'EXCUSED'), ('2026-10-12', 'PRESENT')):
            self.api('post', '/api/rh/irregularities/', {'importId': report_id, 'staffCode': 'B', 'date': day, 'status': status})
        row = self.client.get('/api/rh/punctuality/').json()['ranking'][0]
        self.assertEqual((row['eligibleDays'], row['punctualDays'], row['punctualityRate']), (1, 1, 100.0))

    def test_ranking_filters(self):
        self.import_month([month_row('A', 'Ngantcha Alain', {MONDAY: '07:00\n15:00'})])
        self.assertEqual(len(self.client.get('/api/rh/punctuality/?year=2026').json()['ranking']), 1)
        self.assertEqual(self.client.get('/api/rh/punctuality/?year=2025').json()['ranking'], [])
        self.assertEqual(self.client.get('/api/rh/punctuality/?department=NCILII').json()['ranking'], [])
        self.assertEqual(self.client.get('/api/rh/punctuality/?year=deux-mille').status_code, 400)


class BonusApiTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.staff = self.make_staff('MI-01', 'Alice')
        self.make_staff('MI-02', 'Bob', 'NCILII')
        self.login_as('DRH')

    def award(self, **payload):
        body = {'staffCode': 'MI-01', 'bonusType': 'PERFORMANCE', 'title': 'Prime', 'amount': '25000.50', 'awardedOn': '2026-10-08'}
        body.update(payload)
        return self.api('post', '/api/rh/bonuses/', body)

    def test_award_serialisation(self):
        data = self.award(note='Bravo').json()
        self.assertEqual((data['amount'], data['department'], data['note']), ('25000.50', 'NCIL', 'Bravo'))

    def test_numeric_amount_and_zero_are_accepted(self):
        self.assertEqual(self.award(amount=1000).status_code, 201)
        self.assertEqual(self.award(amount='0').status_code, 201)

    def test_invalid_payloads(self):
        for payload in ({'amount': 'beaucoup'}, {'amount': 'NaN'}, {'awardedOn': '08/10/2026'}, {'title': None}, {'note': 5}):
            with self.subTest(payload=payload):
                self.assertEqual(self.award(**payload).status_code, 400)
        self.assertEqual(StaffBonus.objects.count(), 0)

    def test_list_filters(self):
        self.award()
        self.award(staffCode='MI-02', awardedOn='2025-06-01')
        self.assertEqual(self.client.get('/api/rh/bonuses/').json()['total'], 2)
        self.assertEqual([b['staffCode'] for b in self.client.get('/api/rh/bonuses/?department=NCILII').json()['bonuses']], ['MI-02'])
        self.assertEqual([b['awardedOn'] for b in self.client.get('/api/rh/bonuses/?year=2026').json()['bonuses']], ['2026-10-08'])
        self.assertEqual(self.client.get('/api/rh/bonuses/?year=abc').status_code, 400)

    def test_list_is_newest_first(self):
        self.award(awardedOn='2026-01-01')
        self.award(awardedOn='2026-12-01')
        dates = [b['awardedOn'] for b in self.client.get('/api/rh/bonuses/').json()['bonuses']]
        self.assertEqual(dates, ['2026-12-01', '2026-01-01'])

    def test_awarded_on_is_stored_as_date(self):
        self.award()
        self.assertEqual(StaffBonus.objects.get().awarded_on, date(2026, 10, 8))
