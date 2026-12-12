"""Rapports hebdomadaires, journal des decisions, ponctualite et primes.

EDT factice : NGANTCHA ALAIN a cours le lundi 07:30, JOHN DOE lundi et mardi 07:30.
Octobre 2026 : semaine 2 = lun 5 -> dim 11, semaine 3 = lun 12 -> dim 18.
"""
from datetime import date
from decimal import Decimal

from django.utils import timezone

from accounts.models import (
    AttendanceCorrection,
    DecisionLog,
    MonthlySalary,
    MonthlySalaryRevision,
    StaffBonus,
    StaffPayrollRate,
    StaffPayrollRateRevision,
    WeeklyImport,
    WeeklyReport,
)

from .helpers import MONDAY, TUESDAY, ApiTestCase, month_row


class DecisionLogTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.user = self.login_as('DRH')
        self.import_id = self.import_month([month_row('T-01', 'Ngantcha Alain', {MONDAY: ''}, default='07:20\n15:00')]).json()['import']['id']

    def decide(self, status, reason=''):
        return self.api('post', '/api/rh/irregularities/', {'importId': self.import_id, 'staffCode': 'T-01', 'date': MONDAY, 'status': status, 'reason': reason})

    def test_every_decision_is_logged_with_previous_status(self):
        self.decide('JUSTIFIED', 'Certificat')
        self.decide('ABSENT', 'Certificat refusé')
        logs = list(DecisionLog.objects.values_list('previous_status', 'status', 'reason', 'decided_by'))
        self.assertEqual(logs, [('PENDING', 'JUSTIFIED', 'Certificat', self.user.pk), ('JUSTIFIED', 'ABSENT', 'Certificat refusé', self.user.pk)])
        self.assertEqual(DecisionLog.objects.first().school.code, 'NCIL')


class WeeklyReportTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.drh = self.login_as('DRH')
        # Pointages jusqu'au 31 : tout le mois est couvert par le fichier.
        self.import_id = self.import_month([
            month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-12': '07:50\n15:00'}, default='07:20\n15:00'),
            month_row('T-02', 'John Doe', default='07:10\n16:00'),
        ]).json()['import']['id']

    def reports(self, school='NCIL'):
        return self.client.get(f'/api/rh/reports/weekly/?school={school}').json()

    def decide(self, day, status, reason=''):
        return self.api('post', '/api/rh/irregularities/', {'importId': self.import_id, 'staffCode': 'T-01', 'date': day, 'status': status, 'reason': reason})

    def test_closed_weeks_get_an_automatic_report(self):
        # « Aujourd'hui » = 1er novembre : les 5 semaines d'octobre sont terminees.
        data = self.reports()
        self.assertEqual([r['weekStart'] for r in data['reports']], ['2026-10-26', '2026-10-19', '2026-10-12', '2026-10-05', '2026-10-01'])
        week2 = next(r for r in data['reports'] if r['weekStart'] == MONDAY)
        self.assertEqual((week2['version'], week2['automatic'], week2['weekEnd'], week2['outdated']), (1, True, '2026-10-11', False))
        self.assertEqual(week2['summary']['irregularities'], 1)
        # Ponctualite par seances : NGANTCHA manque son cours du lundi, JOHN DOE assure ses 2 cours.
        kpis = week2['kpis']
        self.assertEqual((kpis['sessions'], kpis['onTimeSessions'], kpis['missedSessions'], kpis['sessionPunctualityRate']), (3, 2, 1, 100.0))
        # Deuxieme consultation : rien de nouveau n'est cree.
        self.reports()
        self.assertEqual(WeeklyReport.objects.count(), 5)

    def test_week_not_finished_has_no_report_yet(self):
        self.today.return_value = date(2026, 10, 15)  # semaine 3 en cours
        starts = [r['weekStart'] for r in self.reports()['reports']]
        self.assertEqual(starts, [MONDAY, '2026-10-01'])

    def test_week_not_covered_by_the_file_has_no_report(self):
        # Fichier arrete au 6 : la semaine 2 n'est pas couverte en entier.
        self.import_month([month_row('X-01', 'Ngantcha Alain', {TUESDAY: '07:20\n15:00'})], department='NCILII')
        self.assertEqual([r['weekStart'] for r in self.reports('NCILII')['reports']], ['2026-10-01'])

    def test_sunday_without_punches_does_not_block_the_week(self):
        # Fichier arrete au samedi 10 (comme ncil-111026) : la semaine 2 est complete.
        self.import_month([month_row('X-01', 'Ngantcha Alain', {'2026-10-10': '07:20\n12:00'})], department='NCILII')
        self.assertEqual([r['weekStart'] for r in self.reports('NCILII')['reports']], [MONDAY, '2026-10-01'])
        self.today.return_value = date(2026, 10, 11)  # dimanche 11 : semaine pas encore terminee
        WeeklyReport.objects.filter(school__code='NCILII', week_start=MONDAY).delete()
        self.assertEqual([r['weekStart'] for r in self.reports('NCILII')['reports']], ['2026-10-01'])

    def test_report_freezes_decisions_and_detects_later_ones(self):
        self.decide(MONDAY, 'JUSTIFIED', 'Certificat médical')
        report = next(r for r in self.reports()['reports'] if r['weekStart'] == MONDAY)
        detail = self.client.get(f"/api/rh/reports/weekly/{report['id']}/").json()
        payload = detail['payload']
        self.assertEqual(payload['week'], {'index': 2, 'start': MONDAY, 'end': '2026-10-11'})
        self.assertEqual([(d['staffCode'], d['status'], d['reason']) for d in payload['decisions']], [('T-01', 'JUSTIFIED', 'Certificat médical')])
        self.assertEqual(payload['irregularities'][0]['status'], 'JUSTIFIED')
        self.assertEqual(payload['summary']['justified'], 1)
        self.assertEqual({s['code'] for s in payload['staff']}, {'T-01', 'T-02'})
        # Decision prise apres la generation : rapport a mettre a jour.
        self.decide(MONDAY, 'ABSENT', 'Certificat refusé')
        report = next(r for r in self.reports()['reports'] if r['weekStart'] == MONDAY)
        self.assertEqual((report['outdated'], report['newDecisions']), (True, 1))

    def test_regenerate_creates_a_new_version_and_keeps_the_old_one(self):
        report = next(r for r in self.reports()['reports'] if r['weekStart'] == MONDAY)
        self.decide(MONDAY, 'JUSTIFIED', 'Formation')
        response = self.api('post', f"/api/rh/reports/weekly/{report['id']}/regenerate/")
        self.assertEqual(response.status_code, 201)
        new = response.json()
        self.assertEqual((new['version'], new['outdated'], new['automatic'], new['payload']['summary']['justified']), (2, False, False, 1))
        latest = next(r for r in self.reports()['reports'] if r['weekStart'] == MONDAY)
        self.assertEqual((latest['version'], [v['version'] for v in latest['versions']]), (2, [2, 1]))
        old = self.client.get(f"/api/rh/reports/weekly/{report['id']}/").json()
        self.assertEqual(old['payload']['summary']['justified'], 0)

    def test_busy_database_does_not_break_the_reports_page(self):
        from unittest import mock

        from django.db import OperationalError

        with mock.patch('accounts.weekly_reports.create_report', side_effect=OperationalError('database is locked')):
            response = self.client.get('/api/rh/reports/weekly/?school=NCIL')
        self.assertEqual((response.status_code, response.json()['reports']), (200, []))
        # Consultation suivante : les rapports sont generes.
        self.assertEqual(len(self.reports()['reports']), 5)

    def test_reimport_after_report_regenerates_on_the_active_version(self):
        report = next(r for r in self.reports()['reports'] if r['weekStart'] == MONDAY)
        # Fichier plus recent du meme mois : le releve d'origine passe en « replaced ».
        new_import = self.import_month([
            month_row('T-01', 'Ngantcha Alain', {MONDAY: '07:25\n15:00'}, default='07:20\n15:00'),
            month_row('T-02', 'John Doe', default='07:10\n16:00'),
        ]).json()['import']
        self.assertEqual(new_import['version'], 2)
        # Pas de doublon de rapport pour une semaine deja rapportee.
        self.assertEqual(len([r for r in self.reports()['reports'] if r['weekStart'] == MONDAY]), 1)
        response = self.api('post', f"/api/rh/reports/weekly/{report['id']}/regenerate/")
        self.assertEqual(response.status_code, 201)
        payload = response.json()['payload']
        # La v2 du rapport repose sur le releve actif (v2). Le reimport ne met a
        # jour que la semaine en cours : le lundi 5 (semaine passee) est conserve.
        self.assertEqual((payload['import']['version'], payload['summary']['irregularities']), (2, 1))

    def test_regenerate_errors_and_permissions(self):
        report = self.reports()['reports'][0]
        self.assertEqual(self.client.get('/api/rh/reports/weekly/9999/').status_code, 404)
        self.assertEqual(self.api('post', '/api/rh/reports/weekly/9999/regenerate/').status_code, 404)
        self.assertEqual(self.client.get(f"/api/rh/reports/weekly/{report['id']}/regenerate/").status_code, 405)
        self.client.force_login(self.make_user('surveillant', 'Surveillant'))
        self.assertEqual(self.api('post', f"/api/rh/reports/weekly/{report['id']}/regenerate/").status_code, 403)
        self.client.logout()
        self.assertEqual(self.client.get('/api/rh/reports/weekly/?school=NCIL').status_code, 401)

    def test_reports_are_per_school_and_month(self):
        self.assertEqual(self.reports('NCILII')['reports'], [])
        self.assertEqual(self.client.get('/api/rh/reports/weekly/?school=NCIL&month=2026-09').json()['reports'], [])
        self.assertEqual(self.client.get('/api/rh/reports/weekly/?school=ZZ').status_code, 400)

    def test_permissions(self):
        report_id = self.reports()['reports'][0]['id']
        self.login_as('Proviseur')
        self.assertEqual(self.client.get('/api/rh/reports/weekly/?school=NCIL').status_code, 403)
        self.client.force_login(self.make_user('fondateur', 'Fondateur'))
        self.assertEqual(self.client.get(f'/api/rh/reports/weekly/{report_id}/').status_code, 200)
        self.assertEqual(self.client.get('/api/rh/reports/weekly/9999/').status_code, 404)


class PunctualityRankingDetailsTests(ApiTestCase):
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True

    def setUp(self):
        super().setUp()
        self.login_as('DRH')

    def test_ranking_details_month_filter_and_teacher_id(self):
        import_id = self.import_month([
            month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-12': '07:50', '2026-10-19': ''}, default='07:20\n15:00'),
            month_row('T-02', 'Agent Administratif', default='07:00\n17:00'),
        ]).json()['import']['id']
        self.api('post', '/api/rh/irregularities/', {'importId': import_id, 'staffCode': 'T-01', 'date': '2026-10-19', 'status': 'JUSTIFIED'})
        data = self.client.get('/api/rh/punctuality/?department=NCIL&month=2026-10').json()
        self.assertEqual((data['month'], data['months']), ('2026-10', ['2026-10']))
        [row] = data['ranking']
        self.assertEqual(row['teacherId'], 'ngantcha alain')
        self.assertEqual((row['courseDays'], row['absentDays'], row['justifiedDays'], row['lateDays'], row['lateMinutesTotal']), (4, 1, 1, 1, 20))
        self.assertEqual((row['attendedDays'], row['attendanceRate'], row['earlyLeaveDays'], row['earlyLeaveMinutesTotal'], row['missingPunchDays']), (2, 50.0, 0, 0, 1))
        # Seances : lundi 5 manque, 12 en retard, 19 justifie (non compte), 26 a l'heure.
        self.assertEqual((row['sessions'], row['onTimeSessions'], row['lateSessions'], row['missedSessions'], row['sessionPunctualityRate']), (3, 1, 1, 1, 50.0))
        self.assertEqual(self.client.get('/api/rh/punctuality/?department=NCIL&month=2026-09').json()['ranking'], [])

    def test_equal_rate_tie_break_favours_fewer_absences(self):
        # Les deux sont a 100 % a l'heure ; NGANTCHA a une absence (lundi 5), JOHN DOE aucune.
        self.import_month([
            month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-12': '07:20\n15:00'}),
            month_row('T-02', 'John Doe', {MONDAY: '07:20\n15:00', TUESDAY: '07:20\n15:00', '2026-10-12': '07:20\n15:00'}),
        ])
        ranking = self.client.get('/api/rh/punctuality/?department=NCIL').json()['ranking']
        self.assertEqual([(r['code'], r['punctualityRate'], r['absentDays']) for r in ranking], [('T-02', 100.0, 0), ('T-01', 100.0, 1)])

    def test_teacher_detail_by_staff_code(self):
        self.import_month([month_row('T-01', 'Ngantcha Alain', default='07:20\n15:00')])
        data = self.client.get('/api/rh/teachers/detail/?school=NCIL&teacher=T-01').json()
        self.assertEqual(data['teacher']['id'], 'ngantcha alain')

    def test_policy_grace_only_update_keeps_start_time(self):
        data = self.api('patch', '/api/rh/punctuality-policy/', {'graceMinutes': 15}).json()
        self.assertEqual({key: data[key] for key in ('standardStart', 'graceMinutes')}, {'standardStart': '08:00', 'graceMinutes': 15})


class MonthlySalaryTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.user = self.login_as('DRH')
        self.permanent = self.make_staff(
            'P-01', 'Permanent Test', employment_type='permanent',
        )
        self.vacataire = self.make_staff('V-01', 'Vacataire Test')
        self.cleaning = self.make_staff(
            'C-01', 'Agent Entretien', personnel_type='cleaning',
        )

    def read(self, query='department=NCIL&month=2026-10'):
        return self.client.get(f'/api/rh/salary/?{query}')

    def save(self, code, amount='250000'):
        return self.api('post', '/api/rh/salary/', {
            'staffCode': code,
            'department': 'NCIL',
            'month': '2026-10',
            'amount': amount,
        })

    def test_staff_categories_and_status_filters_include_vacant(self):
        self.assertEqual(self.read().status_code, 200)
        filtered = self.read('department=NCIL&month=2026-10&personnelType=cleaning&employment=vacant')
        self.assertEqual([(row['code'], row['employment']) for row in filtered.json()['rows']], [('C-01', 'vacant')])
        permanent = self.read('department=NCIL&month=2026-10&employment=permanent')
        self.assertEqual([row['code'] for row in permanent.json()['rows']], ['P-01'])

    def test_fixed_salary_needs_no_justification_and_keeps_a_revision_history(self):
        created = self.save('P-01', '325000')
        self.assertEqual(created.status_code, 201)
        self.assertEqual(created.json()['salary']['amount'], '325000.00')
        self.assertFalse(created.json()['salary']['approved'])
        updated = self.save('P-01', '340000')
        self.assertEqual(updated.status_code, 200)

        [salary] = MonthlySalary.objects.filter(staff=self.permanent)
        revision = MonthlySalaryRevision.objects.filter(salary=salary).order_by('pk').first()
        self.assertEqual((revision.previous_amount, revision.amount, revision.reason), (None, Decimal('325000.00'), ''))
        self.assertEqual(MonthlySalaryRevision.objects.filter(salary=salary).count(), 2)
        last = MonthlySalaryRevision.objects.filter(salary=salary).order_by('-pk').first()
        self.assertEqual((last.previous_amount, last.amount, last.previous_reason), (Decimal('325000.00'), Decimal('340000.00'), ''))

        data = self.read().json()
        row = next(item for item in data['rows'] if item['code'] == 'P-01')
        self.assertEqual(row['salary']['amount'], '340000.00')
        self.assertEqual(row['revisions'][0]['amount'], '340000.00')
        self.assertEqual(row['revisions'][1]['amount'], '325000.00')

    def test_bonus_is_reported_separately_and_never_added_to_salary(self):
        self.save('P-01', '180000')
        StaffBonus.objects.create(
            staff_member=self.permanent,
            bonus_type='PERFORMANCE',
            title='Projet pédagogique',
            amount=Decimal('25000.00'),
            awarded_on=date(2026, 10, 31),
            awarded_by=self.user,
        )
        data = self.read().json()
        self.assertEqual((data['salaryTotal'], data['bonusTotal'], data['bonusesIncluded']), ('180000.00', '25000.00', False))
        row = next(item for item in data['rows'] if item['code'] == 'P-01')
        self.assertEqual(row['bonusTotal'], '25000.00')
        self.assertEqual(row['bonuses'][0]['title'], 'Projet pédagogique')

    def test_invalid_pay_period_amount_and_school_scope_are_rejected(self):
        self.assertEqual(self.save('P-01', amount='-1').status_code, 400)
        self.assertEqual(self.save('P-01', amount='1.001').status_code, 400)
        self.assertEqual(self.read('department=NCIL&month=2026-13').status_code, 400)
        self.client.force_login(self.make_user('restricted-drh', 'DRH', schools=['NCIL']))
        self.assertEqual(self.read('department=NCILII&month=2026-10').status_code, 403)

    def test_payroll_rate_is_revisable_and_salary_counts_only_hours_worked(self):
        teacher = self.make_staff('T-01', 'NGANTCHA ALAIN')
        self.assertEqual(self.api('post', '/api/rh/salary/rates/', {
            'staffCode': teacher.staff_code,
            'department': 'NCIL',
            'effectiveFrom': '2026-10-01',
            'amount': '1700',
        }).status_code, 201)
        self.api('post', '/api/rh/salary/rates/', {
            'staffCode': teacher.staff_code,
            'department': 'NCIL',
            'effectiveFrom': '2026-10-01',
            'amount': '1800',
        })

        report_response = self.import_month([month_row('T-01', 'NGANTCHA ALAIN', {
            '2026-10-05': '07:20\n12:00',
            '2026-10-26': '07:20\n12:00',
        })])
        report = WeeklyImport.objects.get(pk=report_response.json()['import']['id'])
        AttendanceCorrection.objects.create(
            weekly_import=report,
            staff_member=teacher,
            date=date(2026, 10, 12),
            status='JUSTIFIED',
            updated_by=self.user,
        )

        data = self.read().json()
        row = next(item for item in data['rows'] if item['code'] == 'T-01')
        self.assertEqual(row['payRate']['amount'], '1800.00')
        self.assertEqual(row['calculation']['status'], 'ready')
        self.assertEqual(
            (row['calculation']['scheduledHours'], row['calculation']['workedHours'],
             row['calculation']['justifiedHours'], row['calculation']['unpaidHours'],
             row['calculation']['amount']),
            (4, 2, 1, 2, '3600.00'),
        )
        self.assertEqual(StaffPayrollRate.objects.filter(staff=teacher).count(), 1)
        self.assertEqual(StaffPayrollRateRevision.objects.filter(payroll_rate__staff=teacher).count(), 2)

    def test_missing_hourly_rate_is_reported_instead_of_returning_a_blank_calculation(self):
        teacher = self.make_staff('T-01', 'NGANTCHA ALAIN')
        self.import_month([month_row('T-01', 'NGANTCHA ALAIN', {'2026-10-05': '07:20\n12:00'})])

        row = next(item for item in self.read().json()['rows'] if item['code'] == 'T-01')
        self.assertEqual(row['calculation']['problem'], 'missing_payroll_rate')
        self.assertEqual(row['calculation']['message'], 'Taux horaire non renseigné.')

    def test_global_validation_saves_a_monthly_snapshot_and_worked_hours(self):
        self.vacataire.name = 'NGANTCHA ALAIN'
        self.vacataire.save(update_fields=['name'])
        self.import_month([month_row('V-01', 'NGANTCHA ALAIN', {
            '2026-10-05': '07:20\n12:00',
            '2026-10-12': '07:20\n12:00',
            '2026-10-19': '07:20\n12:00',
        })])
        StaffPayrollRate.objects.create(
            staff=self.vacataire,
            effective_from=date(2026, 10, 1),
            amount=Decimal('1800'),
        )
        stale = self.api('post', '/api/rh/salary/validate/', {
            'department': 'NCIL',
            'month': '2026-10',
            'rows': [{'staffCode': 'V-01', 'amount': '5400', 'workedHours': 2}],
        })
        self.assertEqual(stale.status_code, 409)

        response = self.api('post', '/api/rh/salary/validate/', {
            'department': 'NCIL',
            'month': '2026-10',
            'rows': [
                {'staffCode': 'P-01', 'amount': '325000', 'workedHours': None},
                {'staffCode': 'V-01', 'amount': '5400', 'workedHours': 3},
            ],
        })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['validated'], 2)
        permanent_salary = MonthlySalary.objects.get(staff=self.permanent, month='2026-10')
        self.assertEqual((permanent_salary.amount, permanent_salary.base_amount, permanent_salary.worked_hours),
                         (Decimal('0.00'), Decimal('325000.00'), None))
        self.assertIsNotNone(permanent_salary.approved_at)
        self.assertEqual(permanent_salary.approved_by, self.user)
        casual_salary = MonthlySalary.objects.get(staff=self.vacataire, month='2026-10')
        self.assertEqual((casual_salary.amount, casual_salary.worked_hours), (Decimal('5400.00'), 3))

        row = next(item for item in self.read().json()['rows'] if item['code'] == 'V-01')
        self.assertTrue(row['salary']['approved'])
        self.assertEqual(row['salary']['workedHours'], 3)

    def test_vacataire_with_no_worked_hours_can_be_validated_at_zero(self):
        self.vacataire.name = 'NGANTCHA ALAIN'
        self.vacataire.save(update_fields=['name'])
        import_response = self.import_month([
            month_row('V-01', 'NGANTCHA ALAIN', {'2026-10-06': '07:30\n12:00'}),
        ])
        self.assertEqual(import_response.status_code, 201)
        StaffPayrollRate.objects.create(
            staff=self.vacataire,
            effective_from=date(2026, 10, 1),
            amount=Decimal('1800'),
        )

        response = self.api('post', '/api/rh/salary/validate/', {
            'department': 'NCIL',
            'month': '2026-10',
            'rows': [{'staffCode': 'V-01', 'amount': '0', 'workedHours': 0}],
        })

        self.assertEqual(response.status_code, 200)
        salary = MonthlySalary.objects.get(staff=self.vacataire, month='2026-10')
        self.assertEqual((salary.amount, salary.worked_hours), (Decimal('0.00'), 0))

    def test_global_validation_rejects_staff_from_another_school(self):
        self.assertEqual(self.api('post', '/api/rh/salary/validate/', {
            'department': 'NCIL',
            'month': '2026-10',
            'rows': [{'staffCode': 'UNKNOWN', 'amount': '1000', 'workedHours': 1}],
        }).status_code, 400)

    def test_payroll_rate_validation_and_school_scope(self):
        self.assertEqual(self.api('post', '/api/rh/salary/rates/', {
            'staffCode': 'V-01',
            'department': 'NCIL',
            'effectiveFrom': '2026-10-01',
            'amount': '0',
        }).status_code, 400)
        self.client.force_login(self.make_user('restricted-drh-rates', 'DRH', schools=['NCIL']))
        self.assertEqual(self.api('post', '/api/rh/salary/rates/', {
            'staffCode': 'V-01',
            'department': 'NCILII',
            'effectiveFrom': '2026-10-01',
            'amount': '1700',
        }).status_code, 403)

    def test_changing_the_rate_after_approval_recalculates_the_salary(self):
        # Bug du 2026-12-01 : un salaire validé restait figé après un changement de taux.
        self.vacataire.name = 'NGANTCHA ALAIN'
        self.vacataire.save(update_fields=['name'])
        self.import_month([month_row('V-01', 'NGANTCHA ALAIN', {
            '2026-10-05': '07:20\n12:00', '2026-10-12': '07:20\n12:00', '2026-10-19': '07:20\n12:00',
        })])
        self.api('post', '/api/rh/salary/rates/', {'staffCode': 'V-01', 'department': 'NCIL', 'effectiveFrom': '2026-10-01', 'amount': '1800'})
        self.assertEqual(self.api('post', '/api/rh/salary/validate/', {
            'department': 'NCIL', 'month': '2026-10', 'rows': [{'staffCode': 'V-01', 'amount': '5400', 'workedHours': 3}],
        }).status_code, 200)
        changed = self.api('post', '/api/rh/salary/rates/', {'staffCode': 'V-01', 'department': 'NCIL', 'effectiveFrom': '2026-10-01', 'amount': '2000'})
        self.assertEqual(changed.json()['reopenedMonths'], ['2026-10'])
        row = next(item for item in self.read().json()['rows'] if item['code'] == 'V-01')
        self.assertFalse(row['salary']['approved'])
        self.assertEqual(row['calculation']['amount'], '6000.00')
        self.assertEqual(self.api('post', '/api/rh/salary/validate/', {
            'department': 'NCIL', 'month': '2026-10', 'rows': [{'staffCode': 'V-01', 'amount': '6000', 'workedHours': 3}],
        }).status_code, 200)
        salary = MonthlySalary.objects.get(staff=self.vacataire, month='2026-10')
        self.assertEqual((salary.amount, salary.approved_at is not None), (Decimal('6000.00'), True))

    def test_approved_salary_flagged_when_calculation_changes(self):
        self.vacataire.name = 'NGANTCHA ALAIN'
        self.vacataire.save(update_fields=['name'])
        self.import_month([month_row('V-01', 'NGANTCHA ALAIN', {'2026-10-05': '07:20\n12:00'})])
        StaffPayrollRate.objects.create(staff=self.vacataire, effective_from=date(2026, 10, 1), amount=Decimal('2000'))
        # Montant validé avant (ancien calcul) : signalé « à revalider ».
        MonthlySalary.objects.create(staff=self.vacataire, month='2026-10', amount=Decimal('1700'),
                                     worked_hours=Decimal('1'), approved_at=timezone.now())
        row = next(item for item in self.read().json()['rows'] if item['code'] == 'V-01')
        self.assertTrue(row['outdated'])

    def test_ncbs_fixed_salary_adjusted_by_presence_divisor(self):
        person = self.make_staff('NCBS-01', 'Daily Presence Test', school='NCBS')
        school = self.school('NCBS')
        school.salary_absence_divisor = 20
        school.save(update_fields=['salary_absence_divisor'])

        scans = {
            f'2026-10-{day:02d}': '07:20' if day == 7 else '07:20\n12:00'
            for day in range(1, 32)
            if date(2026, 10, day).weekday() < 5 and day != 6
        }
        self.import_month([
            month_row('NCBS-01', 'Daily Presence Test', scans),
        ], department='NCBS')
        MonthlySalary.objects.create(
            staff=person,
            month='2026-10',
            amount=Decimal('200000'),
            base_amount=Decimal('200000'),
        )

        data = self.client.get(
            '/api/rh/salary/?department=NCBS&month=2026-10&personnelType=collaborator'
        ).json()
        row = next(item for item in data['rows'] if item['code'] == 'NCBS-01')

        self.assertFalse(row['hourly'])
        self.assertEqual(row['employment'], '')
        self.assertTrue(row['separateFixedSalary'])
        self.assertIsNone(row['calculation'])
        self.assertEqual(
            (row['prorata']['expectedDays'],
             row['prorata']['absentDays'],
             row['prorata']['payableDays'],
             row['prorata']['denominatorDays']),
            (22, 1, 19, 20),
        )
        self.assertEqual(
            (row['fixedAmount'], row['payableAmount'], data['salaryTotal']),
            ('200000.00', '190000.00', '190000.00'),
        )

        sheet = self.client.get(
            '/api/rh/salary/sheet/?department=NCBS&staffCode=NCBS-01&months=2026-10'
        ).json()['months'][0]
        self.assertEqual(sheet['formula']['type'], 'fixed')
        self.assertIsNone(sheet['formula']['hours'])
        self.assertIsNone(sheet['formula']['rate'])
        self.assertEqual(sheet['formula']['baseAmount'], '200000.00')
        self.assertEqual(
            (sheet['formula']['expectedDays'],
             sheet['formula']['absentDays'],
             sheet['formula']['payableDays'],
             sheet['formula']['denominatorDays']),
            (22, 1, 19, 20),
        )
        self.assertIsNone(sheet['totals']['paidHours'])
        self.assertEqual(sheet['amount'], '190000.00')

        validated = self.api('post', '/api/rh/salary/validate/', {
            'department': 'NCBS',
            'month': '2026-10',
            'rows': [{
                'staffCode': 'NCBS-01',
                'amount': '200000',
                'workedHours': None,
            }],
        })
        self.assertEqual(validated.status_code, 200)
        self.assertEqual(validated.json()['validated'], 1)

        salary = MonthlySalary.objects.get(staff=person, month='2026-10')
        self.assertEqual(
            (salary.base_amount, salary.amount, salary.worked_hours),
            (Decimal('200000'), Decimal('190000'), None),
        )

class BonusBatchTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.make_staff('A', 'Alpha')
        self.make_staff('B', 'Beta')
        self.make_staff('C', 'Gamma', 'NCILII')

    def item(self, code, **extra):
        return {'staffCode': code, 'bonusType': 'PUNCTUALITY', 'title': 'Ponctualité octobre', 'amount': '15000', 'awardedOn': '2026-10-31', 'department': 'NCIL', **extra}

    def test_batch_creates_all_and_skips_duplicate_punctuality_bonus(self):
        self.assertEqual(self.api('post', '/api/rh/bonuses/', self.item('A')).status_code, 201)
        response = self.api('post', '/api/rh/bonuses/', {'items': [self.item('A'), self.item('B')]})
        self.assertEqual(response.status_code, 201)
        data = response.json()
        self.assertEqual(([b['staffCode'] for b in data['created']], [s['staffCode'] for s in data['skipped']]), (['B'], ['A']))
        self.assertEqual(StaffBonus.objects.count(), 2)

    def test_single_duplicate_is_409_but_other_types_are_allowed(self):
        self.api('post', '/api/rh/bonuses/', self.item('A'))
        self.assertEqual(self.api('post', '/api/rh/bonuses/', self.item('A')).status_code, 409)
        self.assertEqual(self.api('post', '/api/rh/bonuses/', self.item('A', bonusType='SPECIAL')).status_code, 201)
        # Mois suivant : a nouveau possible.
        self.assertEqual(self.api('post', '/api/rh/bonuses/', self.item('A', awardedOn='2026-11-30')).status_code, 201)

    def test_batch_is_all_or_nothing_on_invalid_item(self):
        response = self.api('post', '/api/rh/bonuses/', {'items': [self.item('A'), self.item('B', amount='-5')]})
        self.assertEqual(response.status_code, 400)
        self.assertIn('Prime n°2', response.json()['error'])
        self.assertEqual(StaffBonus.objects.count(), 0)

    def test_staff_must_belong_to_the_school(self):
        response = self.api('post', '/api/rh/bonuses/', self.item('C'))
        self.assertEqual(response.status_code, 400)
        self.assertIn('n’appartient pas', response.json()['error'])

    def test_month_filter(self):
        self.api('post', '/api/rh/bonuses/', self.item('A'))
        self.api('post', '/api/rh/bonuses/', self.item('B', awardedOn='2026-11-02'))
        codes = [b['staffCode'] for b in self.client.get('/api/rh/bonuses/?department=NCIL&month=2026-10').json()['bonuses']]
        self.assertEqual(codes, ['A'])
        self.assertEqual(self.client.get('/api/rh/bonuses/?month=octobre').status_code, 400)
