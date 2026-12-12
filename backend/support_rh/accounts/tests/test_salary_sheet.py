"""Fiche de paie individuelle : pointages jour par jour et calcul du salaire."""
from datetime import date
from decimal import Decimal

from django.utils import timezone

from accounts.models import (
    AttendanceCorrection, DefaultSalary, MonthlySalary, StaffPayrollRate, WeeklyImport,
)

from .helpers import ApiTestCase, month_row


class SalarySheetTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.user = self.login_as('DRH')
        self.vacataire = self.make_staff('V-01', 'NGANTCHA ALAIN')
        self.permanent = self.make_staff('P-01', 'Permanent Test', employment_type='permanent')
        self.import_month([month_row('V-01', 'NGANTCHA ALAIN', {
            '2026-10-05': '07:20\n12:00',
            '2026-10-12': '07:20\n12:00',
            '2026-10-19': '07:20\n12:00',
        })])
        StaffPayrollRate.objects.create(staff=self.vacataire, effective_from=date(2026, 10, 1), amount=Decimal('1800'))

    def sheet(self, code='V-01', months='2026-10'):
        return self.client.get(f'/api/rh/salary/sheet/?department=NCIL&staffCode={code}&months={months}')

    def test_vacataire_jours_pointages_et_calcul_heures_x_taux(self):
        response = self.sheet()
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data['staff']['hourly'])
        month = data['months'][0]
        self.assertEqual(len(month['days']), 31)
        monday = next(day for day in month['days'] if day['date'] == '2026-10-05')
        self.assertEqual(monday['scans'], ['07:20', '12:00'])
        self.assertEqual((monday['lessons'], monday['paidHours']), (1, 1))
        self.assertEqual(month['totals']['paidHours'], 3)
        self.assertEqual(month['formula'], {'type': 'hourly', 'basis': 'lessons', 'singlePunchDays': 0, 'hours': 3, 'rate': '1800.00', 'rateFromDefault': False})
        self.assertEqual(month['amount'], '5400.00')
        # Même résultat que le tableau du module Salaire.
        row = next(item for item in self.client.get('/api/rh/salary/?department=NCIL&month=2026-10').json()['rows']
                   if item['code'] == 'V-01')
        self.assertEqual(row['calculation']['amount'], month['amount'])

    def test_plusieurs_mois_et_total(self):
        data = self.sheet(months='2026-11,2026-10').json()
        self.assertEqual([item['month'] for item in data['months']], ['2026-10', '2026-11'])
        self.assertFalse(data['months'][1]['attendanceAvailable'])
        # NCIL : total à payer = 5 400 - retenue de 5,5 % (297) = 5 103.
        self.assertEqual(data['total']['amount'], '5103.00')
        self.assertEqual(data['total']['paidHours'], 3)

    def test_permanent_salaire_fixe(self):
        MonthlySalary.objects.create(staff=self.permanent, month='2026-10', amount=Decimal('325000'))
        data = self.sheet('P-01').json()
        self.assertFalse(data['staff']['hourly'])
        self.assertEqual(data['months'][0]['formula']['type'], 'fixed')
        self.assertEqual(data['months'][0]['amount'], '0.00')
        self.assertEqual(
            (data['months'][0]['formula']['expectedDays'], data['months'][0]['formula']['absentDays']),
            (27, 27),
        )

    def test_inactif_exclu_de_toutes_les_periodes_sans_supprimer_salaire_historique(self):
        inactive = self.make_staff('I-01', 'Collaborateur inactif', is_active=False)
        self.import_month([
            month_row('V-01', 'NGANTCHA ALAIN', {'2026-10-05': '07:20\n12:00'}),
            month_row('I-01', inactive.name, {'2026-10-05': '07:20\n12:00'}),
        ])
        inactive.is_active = False
        inactive.save(update_fields=['is_active'])
        MonthlySalary.objects.create(staff=inactive, month='2026-10', amount=Decimal('100000'))

        for month in ('2026-10', '2026-12'):
            with self.subTest(month=month):
                codes = {
                    row['code'] for row in self.client.get(
                        f'/api/rh/salary/?department=NCIL&month={month}',
                    ).json()['rows']
                }
                self.assertNotIn('I-01', codes)
                self.assertIn('V-01', codes)

        self.assertTrue(MonthlySalary.objects.filter(staff=inactive, month='2026-10').exists())

    def test_sans_releve_le_prorata_n_est_pas_applique(self):
        MonthlySalary.objects.create(staff=self.permanent, month='2026-11', amount=Decimal('325000'))
        month = self.sheet('P-01', '2026-11').json()['months'][0]
        self.assertEqual(month['amount'], '325000.00')
        self.assertEqual(month['prorata']['warning'], 'missing_attendance')
        self.assertFalse(month['prorata']['applied'])

    def test_administration_cinq_jours_et_absence_regularisee_payee(self):
        person = self.make_staff('A-01', 'Administration Test', personnel_type='administration')
        other = self.make_staff('A-02', 'Administration Pointage', personnel_type='administration')
        scans = {
            f'2026-10-{day:02d}': '07:20'
            for day in range(1, 32)
            if date(2026, 10, day).weekday() < 5 and day not in {20, 21}
        }
        self.import_month([
            month_row('A-01', person.name, scans),
            month_row('A-02', other.name, {'2026-10-19': '07:20'}),
        ], personnel_type='administration')
        report = WeeklyImport.objects.get(school=person.school, month='2026-10', personnel_type='administration')
        AttendanceCorrection.objects.create(
            weekly_import=report, staff_member=person, date=date(2026, 10, 21), status='JUSTIFIED',
            reason='Absence régularisée', updated_by=self.user,
        )
        MonthlySalary.objects.create(staff=person, month='2026-10', amount=Decimal('220000'))

        month = self.sheet('A-01').json()['months'][0]

        self.assertEqual(month['formula']['expectedDays'], 22)
        self.assertEqual(month['formula']['absentDays'], 1)
        self.assertEqual(month['formula']['payableDays'], 19)
        self.assertEqual(month['formula']['denominatorDays'], 20)
        self.assertEqual(month['amount'], '209000.00')
        self.assertEqual(month['totals']['absentDays'], 1)
        payroll = self.client.get(
            '/api/rh/salary/?department=NCIL&month=2026-10&personnelType=administration',
        ).json()
        payroll_row = next(row for row in payroll['rows'] if row['code'] == 'A-01')
        self.assertEqual(payroll_row['prorata']['payableDays'], 19)
        self.assertEqual(payroll_row['prorata']['denominatorDays'], 20)
        self.assertEqual(payroll_row['payableAmount'], '209000.00')
        self.assertEqual(payroll['salaryTotal'], '209000.00')

    def test_administration_plafonne_le_prorata_a_20_unites(self):
        person = self.make_staff('A-01', 'Administration Test', personnel_type='administration')
        other = self.make_staff('A-02', 'Administration Pointage', personnel_type='administration')
        scans = {
            f'2026-10-{day:02d}': '07:20'
            for day in range(1, 32) if date(2026, 10, day).weekday() < 5
        }
        self.import_month([
            month_row('A-01', person.name, scans),
            month_row('A-02', other.name, {'2026-10-19': '07:20'}),
        ], personnel_type='administration')
        MonthlySalary.objects.create(staff=person, month='2026-10', amount=Decimal('220000'))

        row = next(item for item in self.client.get(
            '/api/rh/salary/?department=NCIL&month=2026-10&personnelType=administration',
        ).json()['rows'] if item['code'] == 'A-01')

        self.assertEqual(row['prorata']['expectedDays'], 22)
        self.assertEqual(row['prorata']['absentDays'], 0)
        self.assertEqual(row['prorata']['payableDays'], 20)
        self.assertEqual(row['prorata']['denominatorDays'], 20)
        self.assertEqual(row['payableAmount'], '220000.00')

    def test_collaborateur_permanent_une_absence_reduit_le_salaire_dune_unite_sur_12(self):
        scans = {
            f'2026-10-{day:02d}': '07:20\n12:00'
            for day in range(1, 32) if date(2026, 10, day).weekday() < 6 and day not in {17, 20}
        }
        self.import_month([
            month_row('V-01', 'NGANTCHA ALAIN', {'2026-10-05': '07:20\n12:00'}),
            month_row('P-01', self.permanent.name, scans),
        ])
        report = WeeklyImport.objects.filter(
            school=self.permanent.school, month='2026-10', personnel_type='collaborator',
            status='active',
        ).first()
        AttendanceCorrection.objects.create(
            weekly_import=report, staff_member=self.permanent, date=date(2026, 10, 17),
            status='JUSTIFIED', reason='Absence régularisée', updated_by=self.user,
        )
        MonthlySalary.objects.create(
            staff=self.permanent, month='2026-10', amount=Decimal('200000'),
        )

        payroll = self.client.get('/api/rh/salary/?department=NCIL&month=2026-10').json()
        row = next(item for item in payroll['rows'] if item['code'] == 'P-01')

        self.assertEqual(row['prorata']['expectedDays'], 27)
        self.assertEqual(row['prorata']['absentDays'], 1)
        self.assertEqual(row['prorata']['payableDays'], 11)
        self.assertEqual(row['prorata']['denominatorDays'], 12)
        self.assertEqual(row['prorata']['factor'], str(Decimal(11) / Decimal(12)))
        self.assertEqual(row['payableAmount'], '183333.33')

    def test_collaborateur_permanent_plafonne_le_prorata_a_12_unites(self):
        scans = {
            f'2026-10-{day:02d}': '07:20\n12:00'
            for day in range(1, 32) if date(2026, 10, day).weekday() < 6
        }
        self.import_month([
            month_row('V-01', 'NGANTCHA ALAIN', {'2026-10-05': '07:20\n12:00'}),
            month_row('P-01', self.permanent.name, scans),
        ])
        MonthlySalary.objects.create(
            staff=self.permanent, month='2026-10', amount=Decimal('200000'),
        )

        payroll = self.client.get('/api/rh/salary/?department=NCIL&month=2026-10').json()
        row = next(item for item in payroll['rows'] if item['code'] == 'P-01')

        self.assertEqual(row['prorata']['expectedDays'], 27)
        self.assertEqual(row['prorata']['absentDays'], 0)
        self.assertEqual(row['prorata']['payableDays'], 12)
        self.assertEqual(row['payableAmount'], '200000.00')

    def test_validation_conserve_le_salaire_du_mois_et_enregistre_le_salaire_a_payer(self):
        scans = {
            f'2026-10-{day:02d}': '07:20\n12:00'
            for day in range(1, 32) if date(2026, 10, day).weekday() < 6 and day not in {17, 20}
        }
        self.import_month([
            month_row('V-01', 'NGANTCHA ALAIN', {'2026-10-05': '07:20\n12:00'}),
            month_row('P-01', self.permanent.name, scans),
        ])
        report = WeeklyImport.objects.filter(
            school=self.permanent.school, month='2026-10', personnel_type='collaborator',
            status='active',
        ).first()
        AttendanceCorrection.objects.create(
            weekly_import=report, staff_member=self.permanent, date=date(2026, 10, 17),
            status='JUSTIFIED', reason='Absence régularisée', updated_by=self.user,
        )

        response = self.api('post', '/api/rh/salary/validate/', {
            'department': 'NCIL',
            'month': '2026-10',
            'rows': [{'staffCode': 'P-01', 'amount': '200000', 'workedHours': None}],
        })

        self.assertEqual(response.status_code, 200)
        salary = MonthlySalary.objects.get(staff=self.permanent, month='2026-10')
        self.assertEqual((salary.base_amount, salary.amount), (Decimal('200000.00'), Decimal('183333.33')))
        row = next(item for item in self.client.get('/api/rh/salary/?department=NCIL&month=2026-10').json()['rows']
                   if item['code'] == 'P-01')
        self.assertEqual((row['fixedAmount'], row['payableAmount']), ('200000.00', '183333.33'))

    def test_collaborateur_permanent_compte_les_presences_evaluees_sans_anticiper(self):
        self.import_month([
            month_row('V-01', 'NGANTCHA ALAIN', {'2026-10-05': '07:20\n12:00'}),
            month_row('P-01', self.permanent.name, {'2026-10-05': '07:20'}),
        ])
        MonthlySalary.objects.create(
            staff=self.permanent, month='2026-10', amount=Decimal('120000'),
        )

        payroll = self.client.get('/api/rh/salary/?department=NCIL&month=2026-10').json()
        row = next(item for item in payroll['rows'] if item['code'] == 'P-01')

        self.assertEqual(row['prorata']['evaluatedUntil'], '2026-10-05')
        self.assertEqual(row['prorata']['payableDays'], 1)
        self.assertEqual(row['prorata']['denominatorDays'], 12)
        self.assertEqual(row['payableAmount'], '10000.00')

    def test_salaire_valide_est_recalcule_si_les_absences_changent(self):
        MonthlySalary.objects.create(
            staff=self.permanent, month='2026-10', amount=Decimal('325000'),
            base_amount=Decimal('350000'), approved_at=timezone.now(),
        )
        month = self.sheet('P-01').json()['months'][0]
        self.assertEqual(month['amount'], '0.00')
        self.assertTrue(month['prorata']['applied'])
        self.assertTrue(month['formula']['outdated'])

        payroll = self.client.get('/api/rh/salary/?department=NCIL&month=2026-10').json()
        row = next(item for item in payroll['rows'] if item['code'] == 'P-01')
        self.assertEqual(row['payableAmount'], '0.00')
        self.assertTrue(row['outdated'])

    def test_absences_disponibles_meme_si_le_prorata_est_desactive(self):
        self.permanent.school.salary_prorata_enabled = False
        self.permanent.school.save(update_fields=['salary_prorata_enabled'])
        MonthlySalary.objects.create(staff=self.permanent, month='2026-10', amount=Decimal('325000'))

        month = self.sheet('P-01').json()['months'][0]

        self.assertEqual(month['amount'], '325000.00')
        self.assertTrue(month['prorata']['applicable'])
        self.assertEqual(month['prorata']['absentDays'], 27)
        self.assertFalse(month['prorata']['applied'])

    def test_parametres_invalides(self):
        self.assertEqual(self.sheet(months='').status_code, 400)
        self.assertEqual(self.sheet(months='2026-13').status_code, 400)
        self.assertEqual(self.sheet(months=','.join(f'2025-{m:02d}' for m in range(1, 13)) + ',2026-01').status_code, 400)
        self.assertEqual(self.sheet(code='INCONNU').status_code, 404)


class PresenceBasedFixedSalaryTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.person = self.make_staff('B-01', 'Collaborateur NCBS', school='NCBS')
        school = self.school('NCBS')
        school.salary_absence_divisor = 20
        school.save(update_fields=['salary_absence_divisor'])

    def import_presence(self):
        scans = {
            f'2026-10-{day:02d}': '07:20' if day == 7 else '07:20\n12:00'
            for day in range(1, 32)
            if date(2026, 10, day).weekday() < 5 and day != 6
        }
        return self.import_month(
            [month_row('B-01', self.person.name, scans)], department='NCBS',
        )

    def payroll_row(self):
        response = self.client.get(
            '/api/rh/salary/?department=NCBS&month=2026-10&personnelType=collaborator',
        )
        return response.json(), next(row for row in response.json()['rows'] if row['code'] == 'B-01')

    def test_ncbs_fixed_salary_deducts_absences_by_school_divisor(self):
        self.import_presence()
        MonthlySalary.objects.create(
            staff=self.person, month='2026-10', amount=Decimal('200000'),
            base_amount=Decimal('200000'),
        )

        payroll, row = self.payroll_row()
        self.assertFalse(row['hourly'])
        self.assertEqual(row['prorata']['expectedDays'], 22)
        self.assertEqual(row['prorata']['absentDays'], 1)
        self.assertEqual((row['prorata']['payableDays'], row['prorata']['denominatorDays']), (19, 20))
        self.assertEqual((row['fixedAmount'], row['payableAmount'], payroll['salaryTotal']),
                         ('200000.00', '190000.00', '190000.00'))

        validated = self.api('post', '/api/rh/salary/validate/', {
            'department': 'NCBS', 'month': '2026-10',
            'rows': [{'staffCode': 'B-01', 'amount': '200000', 'workedHours': None}],
        })
        self.assertEqual(validated.status_code, 200)
        salary = MonthlySalary.objects.get(staff=self.person, month='2026-10')
        self.assertEqual((salary.base_amount, salary.amount, salary.worked_hours),
                         (Decimal('200000.00'), Decimal('190000.00'), None))

    def test_ncbs_calculation_uses_the_divisor_saved_for_its_category(self):
        school = self.school('NCBS')
        school.salary_absence_divisors = {'collaborator': 4}
        school.save(update_fields=['salary_absence_divisors'])
        self.import_presence()
        MonthlySalary.objects.create(
            staff=self.person, month='2026-10', amount=Decimal('200000'),
            base_amount=Decimal('200000'),
        )

        payroll, row = self.payroll_row()

        self.assertEqual(payroll['absenceDivisor'], 4)
        self.assertEqual(row['absenceDivisor'], 4)
        self.assertEqual((row['prorata']['payableDays'], row['prorata']['denominatorDays']), (3, 4))
        self.assertEqual(row['payableAmount'], '150000.00')

    def test_ncbs_absence_rule_disabled_keeps_fixed_salary_unchanged(self):
        self.import_presence()
        school = self.school('NCBS')
        school.salary_prorata_enabled = False
        school.salary_absence_divisor = None
        school.save(update_fields=['salary_prorata_enabled', 'salary_absence_divisor'])
        MonthlySalary.objects.create(
            staff=self.person, month='2026-10', amount=Decimal('200000'),
            base_amount=Decimal('200000'),
        )

        _, row = self.payroll_row()
        self.assertEqual(row['prorata']['absentDays'], 1)
        self.assertFalse(row['prorata']['applied'])
        self.assertEqual(row['payableAmount'], '200000.00')

    def test_collaborateur_absent_du_releve_est_compte_absent_sur_les_jours_attendus(self):
        other = self.make_staff('B-02', 'Autre collaborateur NCBS', school='NCBS')
        scans = {
            f'2026-10-{day:02d}': '07:20\n12:00'
            for day in range(1, 32) if date(2026, 10, day).weekday() < 5
        }
        self.import_month(
            [month_row('B-02', other.name, scans)], department='NCBS',
        )
        MonthlySalary.objects.create(
            staff=self.person, month='2026-10', amount=Decimal('200000'),
            base_amount=Decimal('200000'),
        )

        _, row = self.payroll_row()
        self.assertEqual(row['prorata']['warning'], 'missing_attendance_row')
        self.assertEqual(row['prorata']['absentDays'], 22)
        self.assertEqual(row['payableAmount'], '0.00')

    def test_anciens_taux_et_salaires_horaires_ne_deviennent_pas_des_salaires_fixes(self):
        DefaultSalary.objects.create(
            school=self.person.school, personnel_type='collaborator', employment='',
            amount=Decimal('1000'),
        )
        old_salary = MonthlySalary.objects.create(
            staff=self.person, month='2026-10', amount=Decimal('5000'),
            worked_hours=Decimal('5'), approved_at=timezone.now(),
        )

        _, row = self.payroll_row()
        self.assertFalse(row['hourly'])
        self.assertTrue(row['legacyHourlySalary'])
        self.assertEqual(row['defaultRate'], '1000.00')
        self.assertIsNone(row['fixedAmount'])
        self.assertIsNone(row['payableAmount'])
        self.assertTrue(row['outdated'])
        self.assertTrue(MonthlySalary.objects.filter(pk=old_salary.pk, amount=Decimal('5000')).exists())
