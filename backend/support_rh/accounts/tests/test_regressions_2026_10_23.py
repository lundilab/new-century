"""Non-regression des corrections du 23/10/2026 (revue des bonnes pratiques).

EDT factice : NGANTCHA ALAIN a cours le lundi 07:30.
"""
from accounts.models import AttendanceCorrection, DecisionLog, PunctualityPolicy, StaffBonus

from .helpers import MONDAY, ApiTestCase, month_row


class PolicyDefaultsTests(ApiTestCase):
    permanent_teachers = True

    def test_import_without_policy_uses_the_default_grace(self):
        # Sans politique enregistree, l'import appliquait 0 min de grace alors
        # que les autres ecrans creaient la politique par defaut (10 min).
        PunctualityPolicy.objects.all().delete()
        self.login_as('DRH')
        rows = [month_row('T-01', 'Ngantcha Alain', {MONDAY: '07:35\n15:00'}, default='07:20\n15:00')]
        summary = self.import_month(rows).json()['summary']
        self.assertEqual(summary['late'], 0)
        self.assertEqual(PunctualityPolicy.objects.get().late_grace_minutes, 10)


class IrregularityValidationTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        rows = [month_row('T-01', 'Ngantcha Alain', {MONDAY: ''}, default='07:20\n15:00')]
        self.import_id = self.import_month(rows).json()['import']['id']

    def test_malformed_week_start_is_a_400_not_a_500(self):
        response = self.client.get('/api/rh/irregularities/?weekStart=octobre')
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.client.get('/api/rh/irregularities/?weekStart=2026-10-01').status_code, 200)

    def test_correction_and_its_log_entry_are_saved_together(self):
        body = {'importId': self.import_id, 'staffCode': 'T-01', 'date': MONDAY, 'status': 'JUSTIFIED', 'reason': 'Certificat'}
        self.assertEqual(self.api('post', '/api/rh/irregularities/', body).status_code, 200)
        self.assertEqual((AttendanceCorrection.objects.count(), DecisionLog.objects.count()), (1, 1))


class BonusBatchDuplicateTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.make_staff('A', 'Alpha')

    def item(self, **extra):
        return {'staffCode': 'A', 'bonusType': 'PUNCTUALITY', 'title': 'Ponctualité octobre', 'amount': '15000',
                'awardedOn': '2026-10-31', 'department': 'NCIL', **extra}

    def test_same_person_twice_in_one_batch_gets_a_single_punctuality_bonus(self):
        response = self.api('post', '/api/rh/bonuses/', {'items': [self.item(), self.item(awardedOn='2026-10-15')]})
        self.assertEqual(response.status_code, 201)
        self.assertEqual((len(response.json()['created']), len(response.json()['skipped'])), (1, 1))
        self.assertEqual(StaffBonus.objects.count(), 1)

    def test_other_bonus_types_may_repeat_in_one_batch(self):
        items = [self.item(bonusType='SPECIAL'), self.item(bonusType='SPECIAL')]
        self.assertEqual(len(self.api('post', '/api/rh/bonuses/', {'items': items}).json()['created']), 2)

    def test_amount_total_is_computed_to_the_cent(self):
        self.api('post', '/api/rh/bonuses/', self.item(amount='1500.5'))
        self.assertEqual(self.client.get('/api/rh/bonuses/').json()['amountTotal'], '1500.50')
        StaffBonus.objects.all().delete()
        self.assertEqual(self.client.get('/api/rh/bonuses/').json()['amountTotal'], '0')


# --- Seconde revue (27/10/2026) -------------------------------------------

class FieldLengthTests(ApiTestCase):
    """PostgreSQL refuse un texte plus long que sa colonne : 400 clair, jamais 500."""

    def test_account_names_and_email_are_bounded(self):
        self.login_as('Admin')
        base = {'username': 'long', 'password': 'Un-Mot-De-Passe-2026!', 'role': 'DRH', 'schools': ['NCIL']}
        self.assertEqual(self.api('post', '/api/auth/users/', {**base, 'firstName': 'A' * 151}).status_code, 400)
        self.assertEqual(self.api('post', '/api/auth/users/', {**base, 'email': f"{'a' * 250}@ncil.org"}).status_code, 400)
        self.assertEqual(self.api('post', '/api/auth/users/', {**base, 'firstName': 'A' * 150}).status_code, 201)

    def test_import_rejects_too_long_staff_code_or_name(self):
        self.login_as('DRH')
        response = self.import_month([month_row('X' * 81, 'Nom')])
        self.assertEqual(response.status_code, 400)
        self.assertIn('Ligne 2', response.json()['error'])
        self.assertEqual(self.import_month([month_row('T-01', 'N' * 181)]).status_code, 400)


class ImportStaffUpsertTests(ApiTestCase):
    def test_import_creates_new_staff_and_updates_existing_ones(self):
        from accounts.models import Staff

        self.make_staff('T-01', 'Ancien Nom', 'NCILII', is_active=False)
        self.login_as('DRH')
        rows = [month_row('T-01', 'Ngantcha Alain', default='07:20\n15:00'), month_row('T-02', 'John Doe', default='07:20\n15:00')]
        self.assertEqual(self.import_month(rows).status_code, 201)
        moved = Staff.objects.get(staff_code='T-01')
        self.assertEqual((moved.name, moved.school.code, moved.is_active), ('Ngantcha Alain', 'NCIL', True))
        self.assertEqual(Staff.objects.get(staff_code='T-02').employment_type, 'vacataire')


class GradeImportAtomicityTests(ApiTestCase):
    def test_failure_midway_applies_nothing(self):
        from unittest import mock

        from accounts import employment as emp
        from accounts.models import StaffEmploymentChange

        self.make_staff('NC3-000', 'NGANTCHA ALAIN')
        self.make_staff('NC3-001', 'JOHN DOE')
        real = emp.set_employment
        calls = []

        def flaky(*args, **kwargs):
            calls.append(1)
            if len(calls) == 2:
                raise RuntimeError('panne')
            return real(*args, **kwargs)

        rows = [['Ngantcha Chamba Alain', 'TEACHER', 'MATHS', 'Perm'], ['John Doe', 'TEACHER', 'PHYSICS', 'Perm']]
        with mock.patch.object(emp, 'set_employment', flaky), self.assertRaises(RuntimeError):
            emp.import_grades(self.school('NCIL'), rows)
        self.assertEqual(StaffEmploymentChange.objects.count(), 0)


class SchoolResolutionTests(ApiTestCase):
    def test_week_views_and_reports_check_school_access_themselves(self):
        from django.test import RequestFactory

        from accounts.models import UserSchool
        from accounts.schools import resolve_school
        from accounts.teacher_views import attendance_weeks

        user = self.login_as('DRH')
        UserSchool.objects.filter(user=user).delete()
        UserSchool.objects.create(user=user, school=self.school('NCILII'))
        _, error = resolve_school(user, 'NCIL')
        self.assertEqual(error.status_code, 403)
        _, error = resolve_school(user, 'XYZ')
        self.assertEqual(error.status_code, 400)
        # Appel direct de la vue (sans le middleware) : l'acces est quand meme controle.
        request = RequestFactory().get('/api/rh/attendance/weeks/?school=NCIL')
        request.user = user
        self.assertEqual(attendance_weeks(request).status_code, 403)

    def test_weekly_import_list_counts_staff_from_the_summary(self):
        self.login_as('DRH')
        self.import_month([month_row('T-01', 'Ngantcha Alain'), month_row('T-02', 'John Doe')])
        self.assertEqual(self.client.get('/api/rh/weekly-imports/').json()['imports'][0]['staffCount'], 2)
