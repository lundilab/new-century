"""Tests unitaires : roles, departements, isolation multi-ecoles, modeles."""
from datetime import date

from django.contrib.auth.models import Group, User
from django.db import IntegrityError, transaction
from django.db.models import ProtectedError

from accounts import departments, schools, views
from accounts.models import (
    AttendanceCorrection,
    Department,
    RoleModuleAccess,
    School,
    Staff,
    StaffBonus,
    StaffMember,
    WeeklyImport,
)
from accounts.roles import ROLE_PERMISSIONS, role_for_user

from .helpers import ApiTestCase


class RoleForUserTests(ApiTestCase):
    def test_superuser_is_always_founder(self):
        self.assertEqual(role_for_user(self.make_user('root', superuser=True)), 'Fondateur')

    def test_exactly_one_role_group_is_required(self):
        self.assertEqual(role_for_user(self.make_user('a', 'DRH')), 'DRH')
        self.assertIsNone(role_for_user(self.make_user('b')))
        both = self.make_user('c', 'DRH')
        both.groups.add(Group.objects.get(name='Proviseur'))
        self.assertIsNone(role_for_user(both))

    def test_non_role_groups_are_ignored(self):
        user = self.make_user('d', 'Surveillant')
        user.groups.add(Group.objects.create(name='Club photo'))
        self.assertEqual(role_for_user(user), 'Surveillant')

    def test_migrations_create_one_group_per_role(self):
        self.assertTrue(set(ROLE_PERMISSIONS).issubset(Group.objects.values_list('name', flat=True)))


class PermissionsForRoleTests(ApiTestCase):
    def test_unknown_role_raises(self):
        with self.assertRaises(KeyError):
            views.permissions_for_role('Stagiaire')

    def test_db_override_replaces_views_and_cache_is_invalidated(self):
        RoleModuleAccess.objects.update_or_create(role_name='Surveillant', defaults={'modules': ['overview']})
        views.invalidate_role_cache('Surveillant')
        self.assertEqual(views.permissions_for_role('Surveillant')['views'], ['overview'])

        RoleModuleAccess.objects.filter(role_name='Surveillant').update(modules=['overview', 'timetable'])
        # Sans invalidation, la valeur en cache (60 s) est conservee...
        self.assertEqual(views.permissions_for_role('Surveillant')['views'], ['overview'])
        views.invalidate_role_cache('Surveillant')
        self.assertEqual(views.permissions_for_role('Surveillant')['views'], ['overview', 'timetable'])

    def test_returned_lists_are_copies(self):
        RoleModuleAccess.objects.filter(role_name='DRH').delete()
        views.invalidate_role_cache('DRH')
        views.permissions_for_role('DRH')['actions'].append('hack')
        self.assertNotIn('hack', ROLE_PERMISSIONS['DRH']['actions'])


class DepartmentsTests(ApiTestCase):
    def test_canonical_departments_are_seeded(self):
        self.assertEqual(set(School.objects.values_list('code', flat=True)), set(departments.DEPARTMENT_CODES))

    def test_ensure_departments_is_idempotent_and_recreates_missing(self):
        self.assertEqual(departments.ensure_departments(Department), 0)
        School.objects.filter(code='NCIIBS').delete()
        self.assertEqual(departments.ensure_departments(Department), 1)
        self.assertEqual(School.objects.count(), 4)


class SchoolIsolationTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.founder = self.make_user('founder', 'Fondateur')
        self.hr = self.make_user('hr', 'DRH', schools=['NCILII'])

    def test_founder_sees_every_school_others_only_theirs(self):
        self.assertIsNone(schools.allowed_school_codes(self.founder))
        self.assertEqual(schools.allowed_school_codes(self.hr), {'NCILII'})

    def test_principal_without_assignment_has_no_access(self):
        self.assertEqual(schools.allowed_school_codes(self.make_user('prov', 'Proviseur', schools=[])), set())

    def test_anonymous_sees_nothing(self):
        from django.contrib.auth.models import AnonymousUser

        self.assertEqual(schools.allowed_school_codes(AnonymousUser()), set())
        self.assertFalse(schools.can_access_school(AnonymousUser(), 'NCIL'))

    def test_can_access_school_normalises_the_code(self):
        self.assertTrue(schools.can_access_school(self.hr, ' ncilII '))
        self.assertTrue(schools.can_access_school(self.hr, 'NCIL2'))
        self.assertFalse(schools.can_access_school(self.hr, 'NCIL'))
        self.assertFalse(schools.can_access_school(self.hr, None))
        self.assertTrue(schools.can_access_school(self.founder, 'NCIL'))

    def test_school_code_aliases_resolve_only_to_the_four_canonical_schools(self):
        self.assertEqual(
            {
                alias: schools.canonical_school_code(alias)
                for alias in ('NCIL2', 'NCBS', 'NC2BS', 'NCIIBS', 'NCILBS', 'NCILBSII')
            },
            {
                'NCIL2': 'NCILII',
                'NCBS': 'NCBS',
                'NC2BS': 'NCIIBS',
                'NCIIBS': 'NCIIBS',
                'NCILBS': 'NCBS',
                'NCILBSII': 'NCIIBS',
            },
        )

    def test_scope_by_school(self):
        self.make_staff('A', 'Alpha', 'NCIL')
        self.make_staff('B', 'Beta', 'NCILII')
        visible = schools.scope_by_school(Staff.objects.all(), self.hr)
        self.assertEqual(list(visible.values_list('staff_code', flat=True)), ['B'])
        self.assertEqual(schools.scope_by_school(Staff.objects.all(), self.founder).count(), 2)
        codes = schools.scope_by_school(School.objects.all(), self.hr, 'code')
        self.assertEqual(list(codes.values_list('code', flat=True)), ['NCILII'])


class ModelConstraintTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.user = self.make_user('founder', 'Fondateur')
        self.staff = self.make_staff('MI-01', 'Staff One')

    def make_import(self, school='NCIL', week_start=date(2026, 10, 1), **extra):
        return WeeklyImport.objects.create(
            school=self.school(school), week_start=week_start, month=week_start.strftime('%Y-%m'),
            original_filename='f.xls', imported_by=self.user, rows=[], **extra)

    def test_compatibility_aliases(self):
        self.assertIs(Department, School)
        self.assertIs(StaffMember, Staff)
        report = self.make_import()
        self.assertEqual(report.department, report.school)
        self.assertEqual(str(report), 'NCIL · 2026-10')
        self.assertEqual(str(self.staff), 'MI-01 - Staff One')

    def test_staff_code_is_unique(self):
        with self.assertRaises(IntegrityError), transaction.atomic():
            self.make_staff('MI-01', 'Doublon', 'NCILII')

    def test_one_import_per_school_and_month(self):
        self.make_import()
        with self.assertRaises(IntegrityError), transaction.atomic():
            self.make_import()
        # Meme mois, autre ecole : autorise.
        self.make_import(school='NCILII')

    def test_one_correction_per_import_staff_and_day(self):
        report = self.make_import()
        AttendanceCorrection.objects.create(weekly_import=report, staff_member=self.staff, date=date(2026, 10, 5), status='JUSTIFIED', updated_by=self.user)
        with self.assertRaises(IntegrityError), transaction.atomic():
            AttendanceCorrection.objects.create(weekly_import=report, staff_member=self.staff, date=date(2026, 10, 5), status='ABSENT', updated_by=self.user)

    def test_staff_with_bonus_cannot_be_deleted(self):
        StaffBonus.objects.create(staff_member=self.staff, bonus_type='SPECIAL', title='T', amount=1, awarded_on=date(2026, 10, 1), awarded_by=self.user)
        with self.assertRaises(ProtectedError):
            self.staff.delete()

    def test_school_with_staff_cannot_be_deleted(self):
        with self.assertRaises(ProtectedError):
            self.school('NCIL').delete()

    def test_deleting_an_import_cascades_to_its_corrections(self):
        report = self.make_import()
        AttendanceCorrection.objects.create(weekly_import=report, staff_member=self.staff, date=date(2026, 10, 5), status='JUSTIFIED', updated_by=self.user)
        report.delete()
        self.assertEqual(AttendanceCorrection.objects.count(), 0)

    def test_deleting_a_user_unlinks_staff_profile(self):
        account = User.objects.create_user('teacher')
        self.staff.user = account
        self.staff.save()
        account.delete()
        self.staff.refresh_from_db()
        self.assertIsNone(self.staff.user)
