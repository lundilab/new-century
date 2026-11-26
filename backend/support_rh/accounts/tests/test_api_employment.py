"""API du statut permanent / vacataire : import des grades, changement date, droits."""
from datetime import date

from accounts import employment as emp
from accounts.models import Staff, StaffEmploymentChange, UserSchool, WeeklyImport

from .helpers import MONDAY, TUESDAY, ApiTestCase, month_row


class EmploymentApiTests(ApiTestCase):
    GRADES = [
        ['Ngantcha Chamba Alain', 'TEACHER', 'MATHS', 'Perm'],
        ['John Doe', 'TEACHER', 'PHYSICS', 'Vac'],
        ['Mrs. Curie Marie', 'TEACHER', 'ENGLISH', 'Perm'],
        ['Inconnu Total', 'TEACHER', 'CSC', 'Perm'],
    ]

    def setUp(self):
        super().setUp()
        self.alain = self.make_staff('NC3-000', 'NGANTCHA ALAIN')
        self.john = self.make_staff('NC3-001', 'JOHN DOE')
        self.marie = self.make_staff('NC3-002', 'MARIE CURIE')

    def import_grades(self, rows=None, personnel_type='collaborator'):
        return self.api('post', '/api/rh/staff/employment/import/', {
            'school': 'NCIL', 'personnelType': personnel_type,
            'filename': 'perm_vaccat.xlsx', 'rows': rows or self.GRADES,
        })

    def test_drh_imports_grade_file(self):
        self.login_as('DRH')
        response = self.import_grades()
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        # Vacataire par defaut : seuls les permanents du fichier changent de statut.
        self.assertEqual(sorted(item['staffCode'] for item in data['applied']), ['NC3-000', 'NC3-002'])
        self.assertEqual([item['staffCode'] for item in data['unchanged']], ['NC3-001'])
        self.assertEqual([item['name'] for item in data['unmatched']], ['Inconnu Total'])
        self.alain.refresh_from_db()
        self.john.refresh_from_db()
        self.assertEqual((self.alain.employment_type, self.john.employment_type), ('permanent', 'vacataire'))
        self.assertEqual(self.alain.subject, 'MATHS')
        # Reimport identique : rien ne change.
        again = self.import_grades().json()
        self.assertEqual((len(again['applied']), len(again['unchanged'])), (0, 3))

    def test_import_does_not_override_a_manual_change(self):
        self.login_as('DRH')
        emp.set_employment(self.john, 'permanent', date(2026, 10, 10), work_days=['lundi'])
        data = self.import_grades().json()
        self.assertEqual([item['staffCode'] for item in data['keptManual']], ['NC3-001'])
        self.john.refresh_from_db()
        self.assertEqual(self.john.employment_type, 'permanent')

    def test_proviseur_cannot_change_status(self):
        self.login_as('Proviseur')
        self.assertEqual(self.import_grades().status_code, 403)
        url = f'/api/rh/staff/{self.john.pk}/employment/'
        self.assertEqual(self.api('post', url, {'employment': 'vacataire'}).status_code, 403)
        self.assertEqual(self.api('get', url).status_code, 200)

    def test_drh_changes_status_from_a_date(self):
        self.login_as('DRH')
        url = f'/api/rh/staff/{self.john.pk}/employment/'
        self.assertEqual(self.api('post', url, {'employment': 'vacataire', 'effectiveFrom': '2026-09-01'}).status_code, 200)
        # Un permanent sans jours coches est refuse.
        refused = self.api('post', url, {'employment': 'permanent', 'effectiveFrom': '2026-10-06'})
        self.assertEqual(refused.status_code, 400)
        self.assertIn('Cochez au moins un jour', refused.json()['error'])
        response = self.api('post', url, {'employment': 'permanent', 'workDays': ['lundi'], 'effectiveFrom': '2026-10-06', 'comment': 'Contrat CDI'})
        self.assertEqual(response.status_code, 200, response.content)
        staff = response.json()['staff']
        self.assertEqual(staff['employment'], 'permanent')
        self.assertEqual([(item['employment'], item['effectiveFrom']) for item in staff['history']],
                         [('vacataire', '2026-09-01'), ('permanent', '2026-10-06')])
        self.assertEqual(self.api('post', url, {'employment': 'cdd'}).status_code, 400)
        self.assertEqual(self.api('post', url, {'employment': 'permanent', 'effectiveFrom': '06/10'}).status_code, 400)

    def test_school_listing_counts(self):
        self.login_as('DRH')
        self.import_grades()
        data = self.api('get', '/api/rh/staff/employment/?school=NCIL').json()
        # Le fichier des grades ne donne pas les jours : 2 permanents a completer.
        self.assertEqual(data['counts'], {'permanent': 2, 'vacataire': 1, 'daysMissing': 2})
        alain = next(item for item in data['staff'] if item['code'] == 'NC3-000')
        self.assertEqual((alain['workDays'], alain['lessonsByDay']), ([], {'lundi': 1}))
        john = next(item for item in data['staff'] if item['code'] == 'NC3-001')
        self.assertEqual(john['lessonsByDay'], {'lundi': 1, 'mardi': 1})

    def test_staff_categories_are_filterable_and_only_collaborators_have_employment_status(self):
        self.login_as('DRH')
        driver = self.make_staff('CH-001', 'Chauffeur NCIL', personnel_type='driver')
        cleaner = self.make_staff('CL-001', 'Agent de nettoyage', personnel_type='cleaning')
        administration = self.make_staff('AD-001', 'Agent administratif', personnel_type='administration')

        for personnel_type, expected in (
            ('collaborator', {'NC3-000', 'NC3-001', 'NC3-002'}),
            ('administration', {administration.staff_code}),
            ('driver', {driver.staff_code}),
            ('cleaning', {cleaner.staff_code}),
        ):
            with self.subTest(personnel_type=personnel_type):
                response = self.api('get', f'/api/rh/staff/employment/?school=NCIL&personnelType={personnel_type}')
                self.assertEqual(response.status_code, 200, response.content)
                data = response.json()
                self.assertEqual({person['code'] for person in data['staff']}, expected)
                self.assertEqual(data['personnelType'], personnel_type)
                self.assertEqual(data['categoryCounts'], {
                    'collaborator': 3, 'administration': 1, 'driver': 1, 'cleaning': 1,
                })
                # Administration, chauffeurs : sans statut ; entretien : permanent / vacant.
                if personnel_type in ('collaborator', 'cleaning'):
                    self.assertIn('employment', data['staff'][0])
                else:
                    self.assertEqual(data['counts'], {})
                    self.assertNotIn('employment', data['staff'][0])

        self.assertEqual(self.api('get', '/api/rh/staff/employment/?school=NCIL&personnelType=unknown').status_code, 400)
        for person in (driver, administration):
            status_url = f'/api/rh/staff/{person.pk}/employment/'
            self.assertEqual(self.api('get', status_url).status_code, 400)
            self.assertEqual(self.api('post', status_url, {'employment': 'permanent'}).status_code, 400)
        self.assertEqual(self.import_grades(personnel_type='driver').status_code, 400)
        self.assertEqual(self.import_grades(personnel_type='administration').status_code, 400)

    def test_driver_import_does_not_apply_a_collaborator_employment_status(self):
        self.login_as('DRH')
        emp.set_employment(self.john, 'permanent', date(2026, 10, 1), work_days=['lundi'])
        response = self.import_month(
            [month_row('NC3-001', 'JOHN DOE', {MONDAY: '07:50\n15:00'})],
            personnel_type='driver',
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()['summary']['late'], 0)
        self.john.refresh_from_db()
        self.assertEqual(self.john.personnel_type, 'driver')

    def test_analysis_uses_status_of_the_day(self):
        # Lundi, JOHN DOE a cours 07:30-08:25 ; il badge deux fois a l'arrivee.
        self.login_as('DRH')
        rows = [month_row('NC3-001', 'JOHN DOE', {MONDAY: '07:20\n07:21'})]
        self.assertEqual(self.import_month(rows).status_code, 201)

        def monday_types():
            items = self.api('get', '/api/rh/irregularities/?department=NCIL').json()['irregularities']
            return sorted(item['type'] for item in items if item['staffCode'] == 'NC3-001' and item['date'] == MONDAY)

        # Vacataire (defaut) : double badge fusionne -> present a son cours.
        self.assertEqual(monday_types(), [])
        # Permanent le lundi : le double badge est un seul passage (arrivee a
        # 07:20, pas d'heure de fin) -> oubli de pointage, pas une absence
        # (regle du 2026-11-04, identique pour vacataires et permanents).
        emp.set_employment(self.john, 'permanent', date(2026, 10, 1), work_days=['lundi'])
        self.assertEqual(monday_types(), ['MISSING_PUNCH'])
        # Redevenu vacataire apres ce lundi : le lundi reste juge en permanent.
        emp.set_employment(self.john, 'vacataire', date(2026, 10, 6))
        self.assertEqual(monday_types(), ['MISSING_PUNCH'])
        self.assertEqual(StaffEmploymentChange.objects.filter(staff=self.john).count(), 2)

    def test_permanent_without_contract_days_uses_vacataire_daily_attendance(self):
        self.login_as('DRH')
        emp.set_employment(self.john, 'permanent', date(2000, 1, 1), source='import')
        rows = [month_row('NC3-001', 'JOHN DOE', {MONDAY: '07:50\n15:00', TUESDAY: '07:50\n15:00'})]
        summary = self.import_month(rows).json()['summary']
        # Sans jours contractuels renseignes, les jours de cours sont evalues comme un vacataire.
        self.assertEqual((summary['late'], summary['overtimeMinutes']), (2, 0))
        cases = self.api('get', '/api/rh/irregularities/?department=NCIL').json()['irregularities']
        john_cases = [(item['date'], item['type']) for item in cases if item['staffCode'] == 'NC3-001']
        self.assertEqual(john_cases, [(MONDAY, 'LATE'), (TUESDAY, 'LATE')])

    def test_contract_days_absence_and_overtime(self):
        # JOHN DOE, permanent les lundis : cours lundi et mardi 07:30-08:25 (EDT de test).
        self.login_as('DRH')
        emp.set_employment(self.john, 'permanent', date(2026, 10, 1), work_days=['lundi'])
        rows = [month_row('NC3-001', 'JOHN DOE', {
            MONDAY: '',                    # jour contractuel sans pointage -> absent
            TUESDAY: '07:20\n10:20',      # hors contrat : cours valide, 180 - 55 = 125 min sup.
            '2026-10-08': '08:00\n09:00',  # jeudi hors contrat sans cours -> 60 min sup.
            '2026-10-12': '08:00\n15:00',  # lundi contractuel : arrivée tardive, puis départ.
            '2026-10-20': '',              # mardi hors contrat, cours EDT mais aucune présence exigée.
        })]
        response = self.import_month(rows)
        self.assertEqual(response.status_code, 201, response.content)
        summary = response.json()['summary']
        self.assertEqual(summary['overtimeMinutes'], 125 + 60)
        self.assertEqual([(item['date'], item['minutes']) for item in summary['overtime']], [(TUESDAY, 125), ('2026-10-08', 60)])
        items = self.api('get', '/api/rh/irregularities/?department=NCIL').json()['irregularities']
        mine = [(item['date'], item['type']) for item in items if item['staffCode'] == 'NC3-001']
        self.assertIn((MONDAY, 'ABSENT'), mine)
        self.assertNotIn(TUESDAY, [day for day, _ in mine])
        self.assertNotIn('2026-10-20', [day for day, _ in mine])
        # Module Pointeuses : heures sup. de la semaine.
        weeks = self.api('get', '/api/rh/attendance/weeks/?school=NCIL').json()['weeks']
        week = next(item for item in weeks if item['start'] <= MONDAY <= item['end'])
        person = next(item for item in week['staff'] if item['code'] == 'NC3-001')
        self.assertEqual((person['stats']['overtimeMinutes'], person['workDays']), (185, ['lundi']))
        self.assertEqual(week['kpis']['overtimeMinutes'], 185)

        # Fiche Collaborateur : le retard contractuel et les heures sup. hors contrat
        # restent visibles par jour après import.
        detail = self.api(
            'get',
            '/api/rh/teachers/detail/?school=NCIL&teacher=NC3-001&month=2026-10',
        )
        self.assertEqual(detail.status_code, 200, detail.content)
        detail_data = detail.json()
        days = {item['date']: item for item in detail_data['days']}
        self.assertEqual(days['2026-10-12']['status'], 'LATE')
        self.assertGreater(days['2026-10-12']['lateMinutes'], 0)
        self.assertEqual(days[TUESDAY]['overtimeMinutes'], 125)
        self.assertEqual(days['2026-10-08']['overtimeMinutes'], 60)
        self.assertEqual((days['2026-10-20']['contractDay'], days['2026-10-20']['expected'],
                          days['2026-10-20']['missedLessons']),
                         (False, False, 0))
        self.assertNotEqual(days['2026-10-20']['status'], 'ABSENT')

    def test_drh_sets_work_days(self):
        self.login_as('DRH')
        url = f'/api/rh/staff/{self.john.pk}/employment/'
        response = self.api('post', url, {'employment': 'permanent', 'effectiveFrom': '2026-10-01', 'workDays': ['jeudi', 'lundi']})
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()['staff']['workDays'], ['lundi', 'jeudi'])
        self.assertEqual(response.json()['staff']['history'][0]['workDays'], ['lundi', 'jeudi'])
        response = self.api('post', url, {'employment': 'permanent', 'workDays': ['dimanche']})
        self.assertEqual(response.status_code, 400)
        self.assertIn('Jour inconnu', response.json()['error'])


class EmploymentApiErrorTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.person = self.make_staff('NC3-001', 'JOHN DOE')
        self.url = f'/api/rh/staff/{self.person.pk}/employment/'

    def test_anonymous_is_rejected(self):
        self.assertEqual(self.api('get', '/api/rh/staff/employment/?school=NCIL').status_code, 401)
        self.assertEqual(self.api('get', self.url).status_code, 401)

    def test_unknown_school(self):
        self.login_as('DRH')
        self.assertEqual(self.api('get', '/api/rh/staff/employment/?school=XYZ').status_code, 400)
        response = self.api('post', '/api/rh/staff/employment/import/', {'school': 'XYZ', 'rows': [['A', 'Perm']]})
        self.assertEqual(response.status_code, 400)

    def test_school_not_assigned_is_forbidden(self):
        user = self.login_as('DRH')
        UserSchool.objects.filter(user=user).delete()
        UserSchool.objects.create(user=user, school=self.school('NCILII'))
        self.assertEqual(self.api('get', '/api/rh/staff/employment/?school=NCIL').status_code, 403)
        self.assertEqual(self.api('get', self.url).status_code, 403)
        self.assertEqual(self.api('post', '/api/rh/staff/employment/import/', {'school': 'NCIL', 'rows': [['A', 'Perm']]}).status_code, 403)

    def test_import_payload_validation(self):
        self.login_as('DRH')
        url = '/api/rh/staff/employment/import/'
        self.assertEqual(self.api('post', url, '{oops').status_code, 400)
        self.assertEqual(self.api('post', url, {'school': 'NCIL', 'rows': []}).status_code, 400)
        self.assertEqual(self.api('post', url, {'school': 'NCIL', 'rows': 'texte'}).status_code, 400)
        response = self.api('post', url, {'school': 'NCIL', 'rows': [['Nom', 'Fonction', 'Matière']]})
        self.assertEqual(response.status_code, 400)
        self.assertIn('Aucune ligne reconnue', response.json()['error'])

    def test_change_payload_validation(self):
        self.login_as('DRH')
        self.assertEqual(self.api('post', self.url, '{oops').status_code, 400)
        self.assertEqual(self.api('post', self.url, {'employment': 'permanent', 'comment': 42}).status_code, 400)
        self.assertEqual(self.api('post', '/api/rh/staff/999999/employment/', {'employment': 'permanent'}).status_code, 404)

    def test_change_without_date_applies_from_today(self):
        self.login_as('DRH')
        response = self.api('post', self.url, {'employment': 'vacataire'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['staff']['history'][0]['effectiveFrom'], self.today.return_value.isoformat())

    def test_only_get_and_post(self):
        self.login_as('DRH')
        self.assertEqual(self.api('delete', self.url).status_code, 405)
        self.assertEqual(self.api('get', '/api/rh/staff/employment/import/').status_code, 405)


class EmploymentCorrectionTests(ApiTestCase):
    """Corriger les jours d'un permanent : s'applique à tous les mois (cas BESONG, 2026-11-04)."""

    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        # Pas dans l'EDT de test : seuls ses jours de présence le rendent attendu.
        rows = [month_row('NC3-196', 'Besong Ayuk Monic', {'2026-10-05': '', '2026-10-06': ''}, default='07:20\n15:00')]
        self.assertEqual(self.import_month(rows).status_code, 201)
        self.person = Staff.objects.get(staff_code='NC3-196')
        url = f'/api/rh/staff/{self.person.pk}/employment/'
        # Saisie initiale (fausse) : lundi, à partir du 27/10.
        self.api('post', url, {'employment': 'permanent', 'workDays': ['lundi'], 'effectiveFrom': '2026-10-27', 'mode': 'date'})
        # Changement daté d'aujourd'hui : mardi.
        self.api('post', url, {'employment': 'permanent', 'workDays': ['mardi'], 'effectiveFrom': '2026-11-03', 'mode': 'date'})
        self.url = url

    def absences(self):
        items = self.api('get', '/api/rh/irregularities/?department=NCIL').json()['irregularities']
        return sorted(item['date'] for item in items if item['staffCode'] == 'NC3-196' and item['type'] == 'ABSENT')

    def test_dated_change_keeps_old_days_for_past_months(self):
        # Le lundi 5 octobre reste jugé avec l'ancienne saisie (lundi) : c'est le problème signalé.
        self.assertEqual(self.absences(), ['2026-10-05'])

    def test_correction_applies_the_new_days_to_every_month(self):
        response = self.api('post', self.url, {'employment': 'permanent', 'workDays': ['mardi'], 'mode': 'correction', 'comment': 'jours faux'})
        self.assertEqual(response.status_code, 200, response.content)
        # Plus aucun lundi absent ; le mardi 6 (sans pointage) est une absence.
        self.assertEqual(self.absences(), ['2026-10-06'])
        history = response.json()['staff']['history']
        self.assertEqual(len(history), 1)
        self.assertEqual((history[0]['workDays'], history[0]['effectiveFrom']), (['mardi'], '2026-10-27'))
        self.assertIn('Correction, remplace : 2026-10-27 permanent lundi ; 2026-11-03 permanent mardi', history[0]['comment'])
        # Compteurs enregistrés (Vue d'ensemble) recalculés tout de suite.
        report = WeeklyImport.objects.get(status='active')
        self.assertEqual(report.summary['absent'], 1)

    def test_invalid_mode(self):
        response = self.api('post', self.url, {'employment': 'permanent', 'workDays': ['mardi'], 'mode': 'autre'})
        self.assertEqual(response.status_code, 400)
