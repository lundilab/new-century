"""Règles par école (2026-12-01) : retard par école / catégorie, statut
permanent / vacataire réservé aux écoles avec emploi du temps, grades."""
from datetime import date, datetime, time
from decimal import Decimal

from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.employment import has_employment_status
from accounts.models import DefaultSalary, MonthlySalary, PunctualityPolicy

from .helpers import ApiTestCase, month_row


class LatenessRuleTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')

    def policy(self, school='', personnel_type=''):
        return self.client.get(f'/api/rh/punctuality-policy/?school={school}&personnelType={personnel_type}').json()

    def test_cascade_categorie_ecole_generale(self):
        general = PunctualityPolicy.current()
        self.assertEqual(self.policy('NCBS', 'administration')['source'], 'general')
        saved = self.api('patch', '/api/rh/punctuality-policy/', {
            'school': 'NCBS', 'personnelType': '', 'standardStart': '07:30', 'graceMinutes': 5}).json()
        self.assertEqual((saved['source'], saved['standardStart'], saved['graceMinutes']), ('school', '07:30', 5))
        self.api('patch', '/api/rh/punctuality-policy/', {
            'school': 'NCBS', 'personnelType': 'driver', 'standardStart': '06:30', 'graceMinutes': 0})
        resolve = PunctualityPolicy.resolver()
        self.assertEqual(resolve('NCBS', 'driver').standard_start, time(6, 30))
        self.assertEqual(resolve('NCBS', 'administration').standard_start, time(7, 30))
        self.assertEqual(resolve('NCIL', 'administration').pk, general.pk)
        # Alias NC2BS -> NCIIBS : règle générale tant que rien n'est réglé.
        self.assertEqual(resolve('NC2BS', 'collaborator').pk, general.pk)

    def test_retirer_une_regle_revient_au_niveau_superieur(self):
        self.api('patch', '/api/rh/punctuality-policy/', {'school': 'NCBS', 'standardStart': '07:30', 'graceMinutes': 5})
        self.api('patch', '/api/rh/punctuality-policy/', {'school': 'NCBS', 'personnelType': 'administration', 'graceMinutes': 15})
        after = self.api('delete', '/api/rh/punctuality-policy/', {'school': 'NCBS', 'personnelType': 'administration'}).json()
        self.assertEqual((after['source'], after['graceMinutes']), ('school', 5))
        self.assertEqual(self.api('delete', '/api/rh/punctuality-policy/', {'school': ''}).status_code, 400)

    def test_validation(self):
        self.assertEqual(self.api('patch', '/api/rh/punctuality-policy/', {'personnelType': 'driver', 'graceMinutes': 5}).status_code, 400)
        self.assertEqual(self.api('patch', '/api/rh/punctuality-policy/', {'school': 'NCBS', 'graceMinutes': 500}).status_code, 400)
        self.assertEqual(self.api('patch', '/api/rh/punctuality-policy/', {'school': 'XYZ', 'graceMinutes': 5}).status_code, 400)


class LessonLeadTests(ApiTestCase):
    """Enseignants avec EDT (2026-12-01) : vacataires N minutes avant LEUR cours ;
    permanents à une heure fixe (optionnelle)."""

    LESSONS = [{'time': '07:30 - 08:15', 'subject': 'MATHS', 'class': '1A'},
               {'time': '10:00 - 10:45', 'subject': 'MATHS', 'class': '2A'}]
    LATE_LESSON = [{'time': '10:00 - 10:45', 'subject': 'MATHS', 'class': '2A'}]

    def test_vacataire_10_min_avant_son_cours(self):
        from accounts import attendance_analysis as aa
        grace = aa.LessonGrace(0, lead=10)
        self.assertEqual(aa.evaluate_day(['09:50', '11:00'], self.LATE_LESSON, grace, aa.VACATAIRE)['status'], 'PRESENT')
        late = aa.evaluate_day(['09:55', '11:00'], self.LATE_LESSON, grace, aa.VACATAIRE)
        self.assertEqual((late['status'], late['lateMinutes'], late['expectedArrival']), ('LATE', 5, '09:50'))
        # Sans avance : 09:55 est à l'heure pour un cours à 10:00.
        self.assertEqual(aa.evaluate_day(['09:55', '11:00'], self.LATE_LESSON, 0, aa.VACATAIRE)['status'], 'PRESENT')

    def test_permanent_heure_fixe_07_10(self):
        from accounts import attendance_analysis as aa
        fixed = aa.LessonGrace(0, lead=10, permanent_start=7 * 60 + 10)
        late = aa.evaluate_day(['07:20', '15:00'], self.LESSONS, fixed, aa.PERMANENT, True)
        self.assertEqual((late['status'], late['lateMinutes'], late['expectedArrival']), ('LATE', 10, '07:10'))
        # À l'heure pour ses cours : séances non comptées en retard.
        self.assertEqual([lesson['result'] for lesson in late['lessons']], ['ok', 'ok'])
        self.assertEqual(aa.evaluate_day(['07:05', '15:00'], self.LESSONS, fixed, aa.PERMANENT, True)['status'], 'PRESENT')

    def test_permanent_sans_heure_fixe_n_applique_pas_l_avance_des_vacataires(self):
        from accounts import attendance_analysis as aa
        grace = aa.LessonGrace(0, lead=20)
        day = aa.evaluate_day(['07:25', '15:00'], self.LESSONS, grace, aa.PERMANENT, True)
        self.assertEqual(day['status'], 'PRESENT')

    def test_api_regle_permanents_et_vacataires(self):
        self.login_as('DRH')
        saved = self.api('patch', '/api/rh/punctuality-policy/', {
            'school': 'NCIL', 'personnelType': 'collaborator', 'graceMinutes': 0,
            'leadMinutes': 10, 'permanentFixedStart': True, 'standardStart': '07:10'}).json()
        self.assertEqual((saved['leadMinutes'], saved['permanentFixedStart'], saved['standardStart']), (10, True, '07:10'))
        grace = PunctualityPolicy.for_scope('NCIL', 'collaborator').grace
        self.assertEqual((grace.lead, grace.permanent_start), (10, 430))
        self.assertEqual(self.api('patch', '/api/rh/punctuality-policy/', {
            'school': 'NCIL', 'personnelType': 'collaborator', 'leadMinutes': 500}).status_code, 400)


class EmploymentScopeTests(ApiTestCase):
    def test_statut_seulement_pour_les_ecoles_avec_edt(self):
        self.assertTrue(has_employment_status('collaborator', 'NCIL'))
        self.assertTrue(has_employment_status('collaborator', 'NCIL2'))
        self.assertFalse(has_employment_status('collaborator', 'NCBS'))
        self.assertFalse(has_employment_status('collaborator', 'NC2BS'))
        self.assertFalse(has_employment_status('cleaning', 'NCBS'))
        self.assertTrue(has_employment_status('cleaning', 'NCIL'))
        self.assertFalse(has_employment_status('administration', 'NCIL'))

    def test_statut_refuse_pour_un_collaborateur_ncbs(self):
        self.login_as('DRH')
        person = self.make_staff('B-01', 'Enseignant NCBS', school='NCBS')
        response = self.api('post', f'/api/rh/staff/{person.pk}/employment/', {'employment': 'permanent', 'workDays': ['lundi']})
        self.assertEqual(response.status_code, 400)


class DefaultSalaryTests(ApiTestCase):
    """Salaire par défaut par école et catégorie (remplace les grades, 2026-12-01)."""

    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.permanent = self.make_staff('P-01', 'Permanent Test', employment_type='permanent')
        self.ncbs = self.make_staff('B-01', 'Enseignant NCBS', school='NCBS')

    def set_default(self, amount, school='NCIL', personnel_type='collaborator', employment=None):
        if employment is None:
            # NCIL / NCILII : collaborateurs et entretien ont un statut (permanents par défaut ici).
            employment = 'permanent' if personnel_type in ('collaborator', 'cleaning') and school in ('NCIL', 'NCILII') else ''
        return self.api('post', '/api/rh/salary/defaults/', {
            'department': school, 'personnelType': personnel_type, 'employment': employment, 'amount': amount})

    def rows(self, school='NCIL'):
        return {row['code']: row for row in self.client.get(f'/api/rh/salary/?department={school}&month=2026-10').json()['rows']}

    def test_monthly_salaries_loads_fixed_defaults_in_bulk(self):
        self.set_default('250000')
        for index in range(2, 6):
            self.make_staff(f'P-{index:02}', f'Permanent {index}', employment_type='permanent')

        with CaptureQueriesContext(connection) as captured:
            response = self.client.get('/api/rh/salary/?department=NCIL&month=2026-10')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()['rows']), 5)
        table = DefaultSalary._meta.db_table.lower()
        default_queries = [
            query for query in captured.captured_queries
            if table in query['sql'].lower()
        ]
        self.assertEqual(len(default_queries), 1)

    def test_salaire_par_defaut_prerempli_et_modifiable(self):
        self.assertEqual(self.set_default('250000').status_code, 200)
        row = self.rows()['P-01']
        self.assertEqual((row['defaultAmount'], row['hourly']), ('250000.00', False))
        sheet = self.client.get('/api/rh/salary/sheet/?department=NCIL&staffCode=P-01&months=2026-10').json()['months'][0]
        self.assertEqual((sheet['amount'], sheet['formula']['fromDefault']), ('250000.00', True))
        MonthlySalary.objects.create(staff=self.permanent, month='2026-10', amount=Decimal('275000'))
        sheet = self.client.get('/api/rh/salary/sheet/?department=NCIL&staffCode=P-01&months=2026-10').json()['months'][0]
        self.assertEqual((sheet['amount'], sheet['formula']['fromDefault']), ('275000.00', False))

    def test_changer_le_defaut_met_a_jour_les_calculs(self):
        # Bug du 2026-12-01 : défaut 2 600, salaire validé, défaut 2 500 -> restait à 2 600.
        self.make_staff('P-02', 'Permanent Deux', employment_type='permanent')
        self.make_staff('P-03', 'Permanent Manuel', employment_type='permanent')
        self.set_default('2600')
        validate = self.api('post', '/api/rh/salary/validate/', {'department': 'NCIL', 'month': '2026-10', 'rows': [
            {'staffCode': 'P-01', 'amount': '2600', 'workedHours': None},
            {'staffCode': 'P-03', 'amount': '90000', 'workedHours': None},  # montant propre à la personne
        ]})
        self.assertEqual(validate.status_code, 200)
        self.assertTrue(MonthlySalary.objects.get(staff=self.permanent, month='2026-10').from_default)
        self.set_default('2500')
        rows = self.rows()
        # Validé en octobre, défaut changé après (décembre) : mois antérieur conservé.
        self.assertEqual((rows['P-01']['fixedAmount'], rows['P-01']['outdated']), ('2600.00', False))
        # Non validé : suit le défaut actuel.
        self.assertEqual((rows['P-02']['fixedAmount'], rows['P-02']['outdated']), ('2500.00', False))
        # Montant saisi pour la personne : inchangé.
        self.assertEqual((rows['P-03']['fixedAmount'], rows['P-03']['outdated']), ('90000.00', False))

    def test_defaut_change_apres_validation_du_mois_courant(self):
        from accounts.models import DefaultSalary
        self.set_default('2600')
        MonthlySalary.objects.create(staff=self.permanent, month='2026-12', amount=Decimal('2600'),
                                     from_default=True, approved_at=timezone.now())
        self.set_default('2500')
        DefaultSalary.objects.filter(school__code='NCIL').update(updated_at=timezone.make_aware(datetime(2026, 12, 1, 12)))
        row = {item['code']: item for item in self.client.get('/api/rh/salary/?department=NCIL&month=2026-12').json()['rows']}['P-01']
        self.assertEqual((row['fixedAmount'], row['outdated'], row['salary']['amount']), ('2500.00', True, '2600.00'))
        # Revalidation au nouveau montant.
        self.assertEqual(self.api('post', '/api/rh/salary/validate/', {'department': 'NCIL', 'month': '2026-12', 'rows': [
            {'staffCode': 'P-01', 'amount': '2500', 'workedHours': None}]}).status_code, 200)
        salary = MonthlySalary.objects.get(staff=self.permanent, month='2026-12')
        self.assertEqual((salary.amount, salary.from_default), (Decimal('2500.00'), True))

    def test_par_categorie_et_par_ecole(self):
        self.set_default('250000')
        self.set_default('150000', personnel_type='administration')
        data = self.client.get('/api/rh/salary/defaults/?department=NCIL').json()
        amounts = {(item['personnelType'], item['employment'], item['kind']): item['amount'] for item in data['defaults']}
        self.assertEqual(amounts, {
            ('collaborator', 'permanent', 'monthly'): '250000.00', ('collaborator', 'vacataire', 'hourly'): None,
            ('administration', '', 'monthly'): '150000.00', ('driver', '', 'monthly'): None,
            ('cleaning', 'permanent', 'monthly'): None, ('cleaning', 'vacataire', 'monthly'): None,
        })
        ncbs = self.client.get('/api/rh/salary/defaults/?department=NCBS').json()['defaults']
        self.assertEqual({(item['personnelType'], item['kind']) for item in ncbs},
                         {('collaborator', 'hourly'), ('administration', 'hourly'), ('driver', 'hourly'), ('cleaning', 'hourly')})
        # Retrait : montant vide.
        self.set_default('')
        self.assertIsNone(self.rows()['P-01']['defaultAmount'])

    def test_permanents_vacataires_et_vacants_ont_chacun_leur_defaut(self):
        self.make_staff('V-01', 'NGANTCHA ALAIN')  # vacataire payé à l'heure
        self.make_staff('E-01', 'Agent Permanent', personnel_type='cleaning', employment_type='permanent')
        self.make_staff('E-02', 'Agent Vacant', personnel_type='cleaning')
        self.set_default('300000')                                        # collaborateurs permanents
        self.set_default('2500', employment='vacataire')                  # taux horaire des vacataires
        self.set_default('80000', personnel_type='cleaning')              # entretien permanent
        self.set_default('40000', personnel_type='cleaning', employment='vacataire')  # entretien vacant
        rows = self.rows()
        self.assertEqual(rows['P-01']['fixedAmount'], '300000.00')
        self.assertEqual((rows['V-01']['hourly'], rows['V-01']['defaultRate'], rows['V-01']['fixedAmount']), (True, '2500.00', None))
        cleaning = {row['code']: row for row in self.client.get('/api/rh/salary/?department=NCIL&month=2026-10&personnelType=cleaning').json()['rows']}
        self.assertEqual((cleaning['E-01']['fixedAmount'], cleaning['E-02']['fixedAmount']), ('80000.00', '40000.00'))

    def test_taux_horaire_par_defaut_utilise_sans_taux_propre(self):
        from accounts.models import StaffPayrollRate
        vacataire = self.make_staff('V-01', 'NGANTCHA ALAIN')
        self.import_month([month_row('V-01', 'NGANTCHA ALAIN', {'2026-10-05': '07:20\n12:00', '2026-10-12': '07:20\n12:00'})])
        self.set_default('2500', employment='vacataire')
        calc = self.rows()['V-01']['calculation']
        self.assertEqual((calc['rate'], calc['amount'], calc['rateFromDefault']), ('2500.00', '5000.00', True))
        # Un taux propre l'emporte sur le défaut.
        StaffPayrollRate.objects.create(staff=vacataire, effective_from=date(2026, 10, 1), amount=Decimal('3000'))
        calc = self.rows()['V-01']['calculation']
        self.assertEqual((calc['rate'], calc['amount'], calc['rateFromDefault']), ('3000.00', '6000.00', False))
        # NCBS : taux horaire par défaut de la catégorie.
        self.set_default('1000', school='NCBS')
        self.assertEqual(self.rows('NCBS')['B-01']['defaultRate'], '1000.00')

    def test_validation(self):
        self.assertEqual(self.set_default('0').status_code, 400)
        self.assertEqual(self.set_default('1000', personnel_type='administration', employment='permanent').status_code, 400)
        self.assertEqual(self.set_default('abc').status_code, 400)
        self.assertEqual(self.set_default('1000', personnel_type='autre').status_code, 400)

    def test_ncbs_tout_le_personnel_est_en_salaire_fixe_sans_statut(self):
        self.make_staff('B-02', 'Agent NCBS', school='NCBS', personnel_type='administration')
        rows = {**self.rows('NCBS'), **{row['code']: row for row in self.client.get(
            '/api/rh/salary/?department=NCBS&month=2026-10&personnelType=administration').json()['rows']}}
        for code in ('B-01', 'B-02'):
            self.assertEqual((rows[code]['hourly'], rows[code]['hasStatus'], rows[code]['employment']), (False, False, ''))
            self.assertTrue(rows[code]['separateFixedSalary'])


class BankAccountAndArrearsTests(ApiTestCase):
    """Paie : numéro de compte verrouillé (Fondateur, DRH le corrigent) et arriérés."""

    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.person = self.make_staff('P-01', 'Permanent Test', employment_type='permanent')

    def account(self, account, unlock=False):
        return self.api('post', '/api/rh/salary/account/', {'department': 'NCIL', 'staffCode': 'P-01', 'account': account, 'unlock': unlock})

    def test_compte_verrouille_puis_corrige_avec_historique(self):
        self.assertEqual(self.account('CM21 1000 2000').status_code, 200)
        self.assertEqual(self.account('CM21 9999').status_code, 409)  # verrouillé
        corrected = self.account('CM21 9999', unlock=True).json()
        self.assertEqual(corrected['bankAccount'], 'CM21 9999')
        self.assertEqual([(item['previousAccount'], item['account']) for item in corrected['history']],
                         [('CM21 1000 2000', 'CM21 9999'), ('', 'CM21 1000 2000')])
        self.assertEqual(self.account('<script>').status_code, 400)

    def test_proviseur_ne_peut_pas_modifier(self):
        self.login_as('Proviseur')
        self.assertEqual(self.account('CM21 1000 2000').status_code, 403)

    def test_arrieres_ajoutes_au_total(self):
        # NCILII garde les arriérés (NCIL a une retenue de 5,5 % à la place).
        self.make_staff('P-02', 'Permanent NCILII', school='NCILII', employment_type='permanent')
        self.api('post', '/api/rh/salary/', {'staffCode': 'P-02', 'department': 'NCILII', 'month': '2026-10', 'amount': '300000'})
        saved = self.api('post', '/api/rh/salary/arrears/', {'department': 'NCILII', 'staffCode': 'P-02', 'month': '2026-10', 'amount': '25000', 'reason': 'Rappel septembre'})
        self.assertEqual(saved.status_code, 200)
        data = self.client.get('/api/rh/salary/?department=NCILII&month=2026-10').json()
        row = next(item for item in data['rows'] if item['code'] == 'P-02')
        self.assertEqual((row['arrears']['amount'], row['totalAmount'], data['arrearsTotal']), ('25000.00', '325000.00', '25000.00'))
        self.assertEqual((row['deduction'], row['deductionRate'], data['deductionRate']), (None, None, None))
        sheet = self.client.get('/api/rh/salary/sheet/?department=NCILII&staffCode=P-02&months=2026-10').json()
        self.assertEqual((sheet['months'][0]['totalAmount'], sheet['total']['amount']), ('325000.00', '325000.00'))
        # Montant vide : arriérés retirés.
        self.api('post', '/api/rh/salary/arrears/', {'department': 'NCILII', 'staffCode': 'P-02', 'month': '2026-10', 'amount': ''})
        row = next(item for item in self.client.get('/api/rh/salary/?department=NCILII&month=2026-10').json()['rows'] if item['code'] == 'P-02')
        self.assertEqual((row['arrears'], row['totalAmount']), (None, '300000.00'))

    def test_retenue_et_arrieres_sont_cumulables(self):
        self.api('post', '/api/rh/salary/', {'staffCode': 'P-01', 'department': 'NCIL', 'month': '2026-10', 'amount': '300000'})
        saved = self.api('post', '/api/rh/salary/arrears/', {
            'department': 'NCIL', 'staffCode': 'P-01', 'month': '2026-10', 'amount': '25000',
        })
        self.assertEqual(saved.status_code, 200)
        data = self.client.get('/api/rh/salary/?department=NCIL&month=2026-10').json()
        row = next(item for item in data['rows'] if item['code'] == 'P-01')
        self.assertEqual((row['arrears']['amount'], row['deductionRate'], row['deduction']),
                         ('25000.00', '5.5', {'rate': '5.5', 'amount': '16500.00'}))
        self.assertEqual((row['totalAmount'], data['deductionTotal'], data['arrearsTotal']),
                         ('308500.00', '16500.00', '25000.00'))
        sheet = self.client.get('/api/rh/salary/sheet/?department=NCIL&staffCode=P-01&months=2026-10').json()
        self.assertEqual((sheet['months'][0]['deduction']['amount'], sheet['months'][0]['arrears']['amount'],
                          sheet['months'][0]['totalAmount'], sheet['total']['amount']),
                         ('16500.00', '25000.00', '308500.00', '308500.00'))

    def test_regle_retenue_configurable_et_isolee_par_ecole(self):
        person = self.make_staff('P-02', 'Permanent NCILII', school='NCILII', employment_type='permanent')
        self.api('post', '/api/rh/salary/', {
            'staffCode': person.staff_code, 'department': 'NCILII', 'month': '2026-10', 'amount': '300000',
        })
        self.api('post', '/api/rh/salary/arrears/', {
            'department': 'NCILII', 'staffCode': person.staff_code, 'month': '2026-10', 'amount': '25000',
        })
        initial = self.client.get('/api/rh/salary/?department=NCILII&month=2026-10').json()
        self.assertFalse(initial['deductionEnabled'])
        row = next(item for item in initial['rows'] if item['code'] == person.staff_code)
        self.assertEqual((row['totalAmount'], row['arrears']['amount']), ('325000.00', '25000.00'))

        enabled = self.api('post', '/api/rh/salary/deduction/', {
            'department': 'NCILII', 'enabled': True,
        })
        self.assertEqual((enabled.status_code, enabled.json()['deductionRate']), (200, '5.5'))
        deducted = self.client.get('/api/rh/salary/?department=NCILII&month=2026-10').json()
        row = next(item for item in deducted['rows'] if item['code'] == person.staff_code)
        self.assertTrue(deducted['deductionEnabled'])
        self.assertEqual((row['totalAmount'], row['deduction']['amount'], row['arrears']['amount']),
                         ('308500.00', '16500.00', '25000.00'))
        self.assertTrue(self.school('NCIL').salary_deduction_enabled)

        self.api('post', '/api/rh/salary/deduction/', {'department': 'NCILII', 'enabled': False})
        restored = self.client.get('/api/rh/salary/?department=NCILII&month=2026-10').json()
        row = next(item for item in restored['rows'] if item['code'] == person.staff_code)
        self.assertFalse(restored['deductionEnabled'])
        self.assertEqual((row['totalAmount'], row['arrears']['amount']), ('325000.00', '25000.00'))

    def test_regles_de_paie_persistantes_par_ecole(self):
        response = self.api('post', '/api/rh/salary/policy/', {
            'department': 'NCILII', 'prorataEnabled': False, 'arrearsEnabled': False,
        })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            (response.json()['prorataEnabled'], response.json()['arrearsEnabled']),
            (False, False),
        )
        self.assertTrue(self.school('NCIL').salary_prorata_enabled)
        self.assertTrue(self.school('NCIL').salary_arrears_enabled)
        self.assertFalse(self.school('NCILII').salary_prorata_enabled)
        self.assertFalse(self.school('NCILII').salary_arrears_enabled)

        invalid = self.api('post', '/api/rh/salary/policy/', {
            'department': 'NCILII', 'prorataEnabled': 'false',
        })
        self.assertEqual(invalid.status_code, 400)

    def test_diviseur_d_absence_est_valide_et_persiste_par_ecole(self):
        self.assertEqual(self.api('post', '/api/rh/salary/policy/', {
            'department': 'NC2BS', 'prorataEnabled': True,
        }).status_code, 400)
        self.assertEqual(self.api('post', '/api/rh/salary/policy/', {
            'department': 'NCBS', 'prorataEnabled': True, 'absenceDivisor': 0,
        }).status_code, 400)

        saved = self.api('post', '/api/rh/salary/policy/', {
            'department': 'NC2BS', 'prorataEnabled': True, 'absenceDivisor': 20,
        })
        self.assertEqual(saved.status_code, 200)
        self.assertEqual((saved.json()['department'], saved.json()['absenceDivisor']), ('NCIIBS', 20))
        self.assertEqual(self.school('NCIIBS').salary_absence_divisor, 20)
        self.assertIsNone(self.school('NCIL').salary_absence_divisor)

    def test_diviseur_d_absence_persiste_par_categorie_et_reste_dans_le_releve(self):
        school = self.school('NCBS')
        school.salary_absence_divisor = 21
        school.save(update_fields=['salary_absence_divisor'])

        collaborator = self.api('post', '/api/rh/salary/policy/', {
            'department': 'NCBS',
            'personnelType': 'collaborator',
            'absenceDivisor': 4,
        })
        administration = self.api('post', '/api/rh/salary/policy/', {
            'department': 'NCBS',
            'personnelType': 'administration',
            'absenceDivisor': 20,
        })

        self.assertEqual(collaborator.status_code, 200)
        self.assertEqual(collaborator.json()['absenceDivisor'], 4)
        self.assertEqual(administration.status_code, 200)
        self.assertEqual(administration.json()['absenceDivisor'], 20)
        self.assertEqual(self.school('NCBS').salary_absence_divisors, {
            'collaborator': 4,
            'administration': 20,
        })
        self.assertEqual(self.school('NCBS').salary_absence_divisor, 21)

        collaborator_payroll = self.client.get(
            '/api/rh/salary/?department=NCBS&month=2026-10&personnelType=collaborator',
        ).json()
        administration_payroll = self.client.get(
            '/api/rh/salary/?department=NCBS&month=2026-10&personnelType=administration',
        ).json()
        self.assertEqual(collaborator_payroll['absenceDivisor'], 4)
        self.assertEqual(administration_payroll['absenceDivisor'], 20)

        self.assertEqual(self.api('post', '/api/rh/salary/policy/', {
            'department': 'NCBS',
            'personnelType': 'invalid',
            'absenceDivisor': 8,
        }).status_code, 400)

    def test_regle_retenue_refuse_les_valeurs_invalides(self):
        self.assertEqual(self.api('post', '/api/rh/salary/deduction/', {
            'department': 'NCILII', 'enabled': 'false',
        }).status_code, 400)
        self.assertEqual(self.api('post', '/api/rh/salary/deduction/', {
            'department': 'INCONNUE', 'enabled': False,
        }).status_code, 400)


class AdministrationStatusTests(ApiTestCase):
    """2026-12-01 : l'administration (et les chauffeurs) de NCIL / NCILII s'affichent
    « permanent », jamais « vacataire » ; NCBS / NCIIBS restent sans statut."""

    def test_statut_affiche_de_l_administration(self):
        from accounts.employment import display_employment
        self.login_as('DRH')
        ncil = self.make_staff('A-1', 'Agent NCIL', personnel_type='administration')
        driver = self.make_staff('D-1', 'Chauffeur NCIL', personnel_type='driver')
        ncbs = self.make_staff('A-2', 'Agent NCBS', school='NCBS', personnel_type='administration')
        self.assertEqual([display_employment(person) for person in (ncil, driver, ncbs)], ['permanent', 'permanent', ''])
        rows = {row['code']: row for row in self.client.get('/api/rh/salary/?department=NCIL&month=2026-10&personnelType=administration').json()['rows']}
        self.assertEqual(rows['A-1']['employment'], 'permanent')
        staff = {item['code']: item for item in self.client.get('/api/rh/staff/?department=NCIL&personnelType=administration').json()['staff']}
        self.assertEqual(staff['A-1']['employment'], 'permanent')
