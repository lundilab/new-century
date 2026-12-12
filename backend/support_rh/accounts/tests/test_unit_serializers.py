"""Serialiseurs et validateurs ayant besoin d'instances de modele.

Chaque test appelle directement la fonction de serialisation sur un objet
reel (compte, collaborateur, departement, releve, correction, prime) et
verifie le contrat public exact : noms de cles camelCase, chaines deerreur,
drapeaux proteges/supprimable, valeurs par defaut. On ne passe pas par l'API
(les routes sont couvertes ailleurs) : ici c'est la fonction seule.
"""
from datetime import date
from decimal import Decimal

from accounts import views
from accounts.models import (
    AttendanceCorrection,
    RoleModuleAccess,
    Staff,
    StaffBonus,
    WeeklyImport,
)
from accounts.roles import ROLE_PERMISSIONS

from .helpers import ApiTestCase


class SerializeAccountTests(ApiTestCase):
    def test_superuser_is_protected_and_undeletable_for_everyone(self):
        root = self.make_user('root', 'Admin', superuser=True)
        requester = self.make_user('demander', 'DRH')
        data = views.serialize_account(root, 'Admin', requester)
        self.assertTrue(data['protected'])
        self.assertFalse(data['canDelete'])
        self.assertEqual(data['username'], 'root')

    def test_founder_is_protected_only_from_non_superuser(self):
        founder = self.make_user('fondateur', 'Fondateur')
        peer = self.make_user('pair', 'DRH')
        self.assertTrue(views.serialize_account(founder, 'Fondateur', peer)['protected'])
        root = self.make_user('root', 'Admin', superuser=True)
        # Le superadministrateur n'est pas bloque devant un Fondateur.
        self.assertFalse(views.serialize_account(founder, 'Fondateur', root)['protected'])

    def test_own_account_is_neither_protected_nor_deletable(self):
        me = self.make_user('moi', 'DRH')
        data = views.serialize_account(me, 'DRH', me)
        self.assertFalse(data['protected'])
        self.assertFalse(data['canDelete'])

    def test_plain_peers_are_deletable_and_name_falls_back_to_username(self):
        target = self.make_user('collega', 'Collaborateur')
        requester = self.make_user('demandeur', 'DRH')
        data = views.serialize_account(target, 'Collaborateur', requester)
        self.assertFalse(data['protected'])
        self.assertTrue(data['canDelete'])
        # Aucun prenom/nom saisi : name = username.
        self.assertEqual(data['name'], 'collega')
        target.first_name, target.last_name = 'Ada', 'Lovelace'
        self.assertEqual(views.serialize_account(target, 'Collaborateur', requester)['name'], 'Ada Lovelace')


class SerializeUserTests(ApiTestCase):
    def test_can_create_founder_mirrors_superuser_and_permissions_are_the_role(self):
        founder = self.make_user('fondateur', 'Fondateur')
        data = views.serialize_user(founder, 'Fondateur')
        self.assertFalse(data['canCreateFounder'])
        self.assertEqual(data['permissions'], views.permissions_for_role('Fondateur'))
        self.assertEqual(data['name'], 'fondateur')

    def test_superuser_may_create_founders(self):
        root = self.make_user('root', 'Admin', superuser=True)
        self.assertTrue(views.serialize_user(root, 'Admin')['canCreateFounder'])


class SerializeStaffTests(ApiTestCase):
    def test_exact_camel_case_contract(self):
        person = self.make_staff('MI-09', 'Alice Martin', class_name='1A', subject='Maths')
        data = views.serialize_staff(person)
        self.assertEqual(
            set(data),
            {'id', 'code', 'name', 'department', 'departmentName', 'className', 'subject', 'employment', 'personnelType'},
        )
        self.assertEqual(data['code'], 'MI-09')
        self.assertEqual((data['department'], data['departmentName']), ('NCIL', 'NCIL'))
        self.assertEqual((data['className'], data['subject']), ('1A', 'Maths'))


class SerializeDepartmentTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        from accounts.models import Department
        self.Department = Department
        self.make_staff('A', 'Alpha')
        self.make_staff('B', 'Beta')
        self.make_staff('C', 'Gamma', is_active=False)

    def test_annotated_value_wins_over_the_live_count(self):
        from django.db.models import Count, Q, Value
        department = self.Department.objects.annotate(active_staff=Count('staff', filter=Q(staff__is_active=True))).get(code='NCIL')
        self.assertEqual(views.serialize_department(department)['staffCount'], 2)
        # Un annotate() manuel (valeur differente du COUNT reel) doit l'emporter.
        forced = self.Department.objects.annotate(active_staff=Value(7)).get(code='NCIL')
        self.assertEqual(views.serialize_department(forced)['staffCount'], 7)

    def test_without_annotation_only_active_staff_are_counted(self):
        department = self.Department.objects.get(code='NCIL')
        self.assertFalse(hasattr(department, 'active_staff'))
        self.assertEqual(views.serialize_department(department)['staffCount'], 2)


class SerializeImportSummaryTests(ApiTestCase):
    def make_report(self, *, rows, summary, week_start=date(2026, 10, 1), version=None, status='replaced'):
        # Version auto-incrementee : la contrainte (school, month, version) est
        # unique, et chaque test cree souvent plusieurs releves du meme mois.
        if version is None:
            version = WeeklyImport.objects.filter(school=self.school('NCIL')).count() + 1
        user = self.make_user(f'importeur{version}', 'DRH')
        return WeeklyImport.objects.create(
            school=self.school('NCIL'),
            month='2026-10',
            week_start=week_start,
            original_filename='releve.xls',
            imported_by=user,
            rows=rows,
            summary=summary,
            version=version,
            status=status,
        )

    def test_summary_defaults_when_missing_or_not_a_dict(self):
        # summary est un JSONField NOT NULL en base : les valeurs invalides
        # (None, [], 'texte') ne peuvent etre persistees. On cree le releve
        # avec un summary valide puis on force l'attribut en memoire, ce qui
        # exercise exactement le contrat du serialiseur (isinstance dict).
        report = self.make_report(rows=[{'code': 'A', 'days': []}], summary={})
        for bad in (None, [], 'texte'):
            with self.subTest(summary=bad):
                report.summary = bad
                data = views.serialize_import_summary(report)
                self.assertEqual((data['present'], data['absent'], data['late'], data['irregular']), (0, 0, 0, 0))
                self.assertFalse(data['timetableMatched'])
                self.assertIsNone(data['evaluatedUntil'])
                self.assertEqual(data['upcomingDays'], 0)

    def test_month_falls_back_to_week_start_when_absent_from_summary(self):
        report = self.make_report(rows=[], summary={'present': 5}, week_start=date(2026, 10, 1))
        self.assertEqual(views.serialize_import_summary(report)['month'], '2026-10')
        report2 = self.make_report(rows=[], summary={'month': '2026-09'})
        self.assertEqual(views.serialize_import_summary(report2)['month'], '2026-09')

    def test_staff_count_is_row_count_readonly_always_true_version_status_passthrough(self):
        report = self.make_report(rows=[{'code': 'A'}, {'code': 'B'}, {'code': 'C'}], summary={}, version=7, status='active')
        data = views.serialize_import_summary(report)
        self.assertEqual(data['staffCount'], 3)
        self.assertTrue(data['readOnly'])
        self.assertEqual((data['version'], data['status']), (7, 'active'))

    def test_imported_by_falls_back_to_username(self):
        report = self.make_report(rows=[], summary={})
        report.imported_by.first_name = 'Marie'
        report.imported_by.last_name = 'Curie'
        report.imported_by.save()
        self.assertEqual(views.serialize_import_summary(report)['importedBy'], 'Marie Curie')
        other = self.make_report(rows=[], summary={})
        other.imported_by.username = 'solo'
        other.imported_by.save()
        self.assertEqual(views.serialize_import_summary(other)['importedBy'], 'solo')


class SerializeCorrectionTests(ApiTestCase):
    def _correction(self):
        staff = self.make_staff('T-01', 'Ngantcha Alain')
        report = WeeklyImport.objects.create(
            school=self.school('NCIL'), month='2026-10', week_start=date(2026, 10, 1),
            original_filename='r.xls', imported_by=self.make_user('imp', 'DRH'), rows=[], summary={},
        )
        return AttendanceCorrection.objects.create(
            weekly_import=report, staff_member=staff, date=date(2026, 10, 5),
            status='JUSTIFIED', reason='Certificat', updated_by=self.make_user('drh', 'DRH'),
        )

    def test_keys_and_values(self):
        correction = self._correction()
        data = views.serialize_correction(correction)
        self.assertEqual(set(data), {'id', 'importId', 'staffCode', 'staffName', 'date', 'status', 'reason', 'updatedAt', 'decidedBy'})
        # Ancienne décision sans rôle enregistré : rôle actuel du compte.
        self.assertEqual((data['decidedBy']['name'], data['decidedBy']['role']), ('drh', 'DRH'))
        self.assertEqual((data['staffCode'], data['staffName'], data['status'], data['reason']), ('T-01', 'Ngantcha Alain', 'JUSTIFIED', 'Certificat'))
        self.assertEqual(data['date'], '2026-10-05')
        self.assertEqual(data['importId'], correction.weekly_import_id)
        self.assertIn('T', data['updatedAt'])


class SerializeBonusTests(ApiTestCase):
    def _bonus(self, amount=Decimal('25000.50'), staff_code='MI-01', **user_kwargs):
        # Code collaborateur et username varies a chaque appel : les tests
        # appellent _bonus() plusieurs fois dans la meme transaction.
        user = self.make_user(f'awarder-{staff_code}', 'DRH', **user_kwargs)
        staff = self.make_staff(staff_code, 'Alice')
        return StaffBonus.objects.create(
            staff_member=staff, bonus_type='PERFORMANCE', title='Prime', amount=amount,
            awarded_on=date(2026, 10, 8), note='Bravo', awarded_by=user,
        )

    def test_amount_is_a_string_and_fields_are_camel_case(self):
        data = views.serialize_bonus(self._bonus())
        self.assertEqual(set(data), {'id', 'staffCode', 'staffName', 'department', 'bonusType', 'title', 'amount', 'awardedOn', 'note', 'awardedBy',
                                     'category', 'employment', 'className', 'subject'})
        self.assertEqual(data['amount'], '25000.50')
        self.assertIsInstance(data['amount'], str)
        self.assertEqual(data['awardedOn'], '2026-10-08')
        self.assertEqual(data['department'], 'NCIL')

    def test_awarded_by_falls_back_to_username(self):
        self.assertEqual(views.serialize_bonus(self._bonus())['awardedBy'], 'awarder-MI-01')
        named = self._bonus(staff_code='MI-02', first_name='Ada', last_name='Lovelace')
        self.assertEqual(views.serialize_bonus(named)['awardedBy'], 'Ada Lovelace')


class PrepareBonusTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.user = self.make_user('drh', 'DRH')
        self.make_staff('MI-01', 'Alice', 'NCIL')
        self.make_staff('MI-02', 'Bruno', 'NCILII')

    def valid(self, **extra):
        payload = {'staffCode': 'MI-01', 'bonusType': 'PERFORMANCE', 'title': 'Prime', 'amount': '15000', 'awardedOn': '2026-10-08'}
        payload.update(extra)
        return views._prepare_bonus(payload, self.user)

    def test_valid_payload_builds_an_unsaved_bonus_and_truncates(self):
        bonus, problem = self.valid(
            title='X' * 300,
            note='N' * 900,
            amount='25000.50',
        )
        self.assertIsNone(problem)
        self.assertIsNone(bonus.pk)  # non enregistre
        self.assertEqual(len(bonus.title), 160)
        self.assertEqual(len(bonus.note), 500)
        self.assertEqual(bonus.awarded_by, self.user)
        self.assertEqual(bonus.amount, Decimal('25000.50'))

    def test_title_is_stripped(self):
        bonus, _ = self.valid(title='  Bravo  ')
        self.assertEqual(bonus.title, 'Bravo')

    def test_invalid_staff_date_or_amount(self):
        for payload in (
            {'staffCode': 'INCONNU'},
            {'awardedOn': '08/10/2026'},
            {'awardedOn': ''},
            {'amount': 'beaucoup'},
        ):
            with self.subTest(payload=payload):
                bonus, problem = self.valid(**payload)
                self.assertIsNone(bonus)
                self.assertEqual(problem, 'Collaborateur, date ou montant invalide.')

    def test_invalid_type_title_amount_or_note(self):
        for payload in (
            {'bonusType': 'INCONNU'},
            {'title': '   '},
            {'title': None},
            {'amount': '-5'},
            {'amount': 'NaN'},
            {'note': 5},
        ):
            with self.subTest(payload=payload):
                bonus, problem = self.valid(**payload)
                self.assertIsNone(bonus)
                self.assertEqual(problem, 'Type, intitulé, montant ou note invalide.')

    def test_non_dict_payload(self):
        bonus, problem = views._prepare_bonus('liste', self.user)
        self.assertIsNone(bonus)
        self.assertEqual(problem, 'Requête invalide.')

    def test_department_mismatch_message(self):
        bonus, problem = self.valid(department='NCILII')
        self.assertIsNone(bonus)
        self.assertEqual(problem, 'Alice n’appartient pas à l’école NCILII.')

    def test_matching_department_is_accepted(self):
        bonus, problem = self.valid(department='NCIL')
        self.assertIsNone(problem)
        self.assertIsNotNone(bonus)

    def _award_punctuality(self, awarded_on='2026-10-31'):
        StaffBonus.objects.create(
            staff_member=Staff.objects.get(staff_code='MI-01'),
            bonus_type='PUNCTUALITY', title='Ponctualité', amount=Decimal('1'),
            awarded_on=date.fromisoformat(awarded_on), awarded_by=self.user,
        )

    def test_duplicate_punctuality_same_month(self):
        self._award_punctuality('2026-10-31')
        bonus, problem = self.valid(bonusType='PUNCTUALITY', awardedOn='2026-10-05')
        self.assertIsNone(bonus)
        self.assertEqual(problem, 'duplicate')

    def test_other_month_or_type_is_accepted(self):
        self._award_punctuality('2026-10-31')
        # Mois different : autorise.
        bonus, problem = self.valid(bonusType='PUNCTUALITY', awardedOn='2026-11-05')
        self.assertIsNone(problem)
        self.assertIsNotNone(bonus)
        # Autre type, meme mois : autorise.
        bonus, problem = self.valid(bonusType='SPECIAL', awardedOn='2026-10-20')
        self.assertIsNone(problem)
        self.assertIsNotNone(bonus)


class PermissionsForRoleCacheTests(ApiTestCase):
    def set_modules(self, role, modules):
        # Les migrations 0003+ pre-creent une ligne RoleModuleAccess par role :
        # create() echouerait sur role_name unique ; on ecrit la valeur voulue.
        access, _ = RoleModuleAccess.objects.get_or_create(role_name=role)
        access.modules = modules
        access.save()
        views.invalidate_role_cache(role)

    def test_db_row_overrides_views_but_not_actions(self):
        self.set_modules('DRH', ['overview'])
        permissions = views.permissions_for_role('DRH')
        self.assertEqual(permissions['views'], ['overview'])
        self.assertEqual(permissions['actions'], list(ROLE_PERMISSIONS['DRH']['actions']))

    def test_cache_is_served_then_invalidate_picks_up_the_change(self):
        self.set_modules('Proviseur', ['overview'])
        self.assertEqual(views.permissions_for_role('Proviseur')['views'], ['overview'])
        # Modification en base sans invalidation : le cache (60 s) renvoie l'ancien.
        access = RoleModuleAccess.objects.get(role_name='Proviseur')
        access.modules = ['attendance']
        access.save()
        self.assertEqual(views.permissions_for_role('Proviseur')['views'], ['overview'])
        views.invalidate_role_cache('Proviseur')
        self.assertEqual(views.permissions_for_role('Proviseur')['views'], ['attendance'])

    def test_unknown_role_raises_key_error(self):
        with self.assertRaises(KeyError):
            views.permissions_for_role('Role imaginaire')


class IrregularStaffCodesTests(ApiTestCase):
    def test_counts_each_absent_or_late_person_once(self):
        summary = {'irregularities': [
            {'staffCode': 'A', 'status': 'MISSED_LESSON'},
            {'staffCode': 'A', 'status': 'MISSED_LESSON'},
            {'staffCode': 'A', 'status': 'LATE'},
            {'staffCode': 'B', 'status': 'ABSENT'},
            {'staffCode': 'C', 'status': 'EARLY_LEAVE'},
            {'staffCode': 'D', 'status': 'MISSING_PUNCH'},
        ]}
        self.assertEqual(views.irregular_staff_codes(summary), ['A', 'B'])

    def test_old_summary_without_irregularities(self):
        self.assertEqual(views.irregular_staff_codes({}), [])
