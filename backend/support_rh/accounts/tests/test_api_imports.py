"""Import mensuel du releve de pointage : validation, analyse EDT, archives."""
from accounts.models import Staff, WeeklyImport

from .helpers import MONDAY, MONTH_HEADERS, SUNDAY, TUESDAY, ApiTestCase, month_row


class MonthlyImportValidationTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')

    def post(self, **overrides):
        payload = {
            'department': 'NCIL',
            'filename': 'releve.xls',
            'weekStart': '2026-10-01',
            'rows': [['Staff Code', 'Name', *MONTH_HEADERS], month_row('MI-01', 'Alpha')],
        }
        payload.update(overrides)
        return self.api('post', '/api/rh/weekly-imports/', payload)

    def assert_rejected(self, response, fragment):
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn(fragment, response.json()['error'])
        self.assertEqual(WeeklyImport.objects.count(), 0)
        self.assertEqual(Staff.objects.count(), 0)

    def test_invalid_json_body(self):
        self.assertEqual(self.api('post', '/api/rh/weekly-imports/', '{oops').status_code, 400)

    def test_missing_required_fields(self):
        for field in ('department', 'filename', 'weekStart'):
            with self.subTest(field=field):
                self.assert_rejected(self.post(**{field: '  '}), 'requis')

    def test_invalid_personnel_type(self):
        response = self.post(personnelType='other')
        self.assertEqual(response.status_code, 400)
        self.assertIn('Catégorie invalide', response.json()['error'])
        self.assertEqual(WeeklyImport.objects.count(), 0)

    def test_unknown_department(self):
        self.assert_rejected(self.post(department='NCIL3'), 'Département invalide')

    def test_department_code_is_case_insensitive(self):
        self.assertEqual(self.post(department=' ncil2 ').status_code, 201)
        self.assertEqual(WeeklyImport.objects.get().school.code, 'NCILII')

    def test_invalid_month(self):
        self.assert_rejected(self.post(weekStart='2026-13-01'), 'invalide')

    def test_any_day_of_month_is_normalised_to_the_first(self):
        self.assertEqual(self.post(weekStart='2026-10-17').status_code, 201)
        report = WeeklyImport.objects.get()
        self.assertEqual((str(report.week_start), report.month), ('2026-10-01', '2026-10'))

    def test_header_must_start_with_staff_code_and_name(self):
        self.assert_rejected(self.post(rows=[['Personne', 'Classe', '10-01'], ['A', 'B', '']]), 'Colonnes attendues')

    def test_french_header_of_the_punch_clock_is_accepted(self):
        # Export francais de la pointeuse : « Code du personnel », « Nom ».
        response = self.post(rows=[['Code du personnel', 'Nom', '10-01'], ['A', 'B', '07:01\n15:38']])
        self.assertEqual(response.status_code, 201, response.content)

    def test_column_outside_the_month(self):
        self.assert_rejected(self.post(rows=[['Staff Code', 'Name', '11-01'], ['A', 'B', '']]), 'hors du mois')

    def test_duplicate_date_columns(self):
        self.assert_rejected(self.post(rows=[['Staff Code', 'Name', '10-01', '10/01'], ['A', 'B', '', '']]), 'double')

    def test_needs_at_least_one_staff_row_and_at_most_1000(self):
        self.assert_rejected(self.post(rows=[['Staff Code', 'Name', '10-01']]), 'entre 1 et 1000')
        too_many = [['Staff Code', 'Name', '10-01']] + [[f'C{i}', 'X', ''] for i in range(1001)]
        self.assert_rejected(self.post(rows=too_many), 'entre 1 et 1000')

    def test_missing_code_or_name(self):
        self.assert_rejected(self.post(rows=[['Staff Code', 'Name', '10-01'], ['', 'Alpha', '']]), 'ligne 2')

    def test_duplicate_staff_code(self):
        rows = [['Staff Code', 'Name', '10-01'], ['A', 'Alpha', ''], ['A', 'Alpha bis', '']]
        self.assert_rejected(self.post(rows=rows), 'double : A')

    def test_short_rows_are_padded_as_absent(self):
        rows = [['Staff Code', 'Name', '10-01', '10-02'], ['A', 'Alpha', '07:50']]
        self.assertEqual(self.post(rows=rows).status_code, 201)
        days = WeeklyImport.objects.get().rows[0]['days']
        self.assertEqual([d['status'] for d in days], ['PRESENT', 'ABSENT'])


class MonthlyImportAnalysisTests(ApiTestCase):
    """Le croisement s'appuie sur l'EDT factice : NGANTCHA ALAIN a cours le lundi."""
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True


    def setUp(self):
        super().setUp()
        self.user = self.login_as('Fondateur')

    def test_absence_only_on_course_days_and_lateness_against_policy(self):
        # Delai de grace 5 min : retard si arrivee apres 07:35 pour un cours de 07:30.
        self.api('patch', '/api/rh/punctuality-policy/', {'standardStart': '07:30', 'graceMinutes': 5})
        response = self.import_month([
            # NGANTCHA (cours le lundi 07:30) : absent le 5, en retard le 12 ; le mardi
            # (sans cours) une arrivee tardive n'est jamais un retard.
            month_row('T-01', 'Ngantcha Alain', {MONDAY: '', '2026-10-12': '07:45\n15:30', TUESDAY: '10:00\n15:30'}, default='07:20\n15:30'),
            # JOHN DOE (lundi et mardi 07:30) : 07:35 = dans le delai de grace.
            month_row('T-02', 'John Doe', {TUESDAY: '07:35\n15:30'}, default='07:20\n15:30'),
            month_row('T-03', 'Agent Sans Cours'),  # jamais absent : aucun cours
        ])
        self.assertEqual(response.status_code, 201, response.content)
        summary = response.json()['summary']
        found = {(i['staffCode'], i['date'], i['status']) for i in summary['irregularities']}
        self.assertEqual(found, {('T-01', MONDAY, 'ABSENT'), ('T-01', '2026-10-12', 'LATE')})
        self.assertTrue(summary['timetableMatched'])
        self.assertEqual((summary['absent'], summary['late'], summary['staffCount']), (1, 1, 3))

        monday = next(d for d in summary['dailySummary'] if d['date'] == MONDAY)
        self.assertEqual((monday['expected'], monday['present'], monday['rate']), (2, 1, 50.0))

    def test_import_upserts_staff_and_freezes_the_report(self):
        Staff.objects.create(staff_code='T-01', name='Ancien nom', school=self.school('NCILII'), is_active=False)
        response = self.import_month([month_row('T-01', 'Nouveau Nom'), month_row('T-02', 'Autre')])
        self.assertEqual(response.status_code, 201)
        staff = Staff.objects.get(staff_code='T-01')
        self.assertEqual((staff.name, staff.school.code, staff.is_active), ('Nouveau Nom', 'NCIL', True))
        report = WeeklyImport.objects.get()
        self.assertEqual((report.filename, report.month, report.imported_by), ('releve.xls', '2026-10', self.user))
        self.assertEqual(report.summary['department'], 'NCIL')

    def test_failed_reimport_leaves_the_active_version_untouched(self):
        first = self.import_month([month_row('T-01', 'Alpha')]).json()['import']['id']
        response = self.import_month([month_row('', 'Sans code')])
        self.assertEqual(response.status_code, 400)
        self.assertEqual(WeeklyImport.objects.get(pk=first).status, 'active')
        self.assertEqual(WeeklyImport.objects.count(), 1)

    def test_same_month_for_another_department_is_allowed(self):
        self.assertEqual(self.import_month([month_row('T-01', 'A')]).status_code, 201)
        self.assertEqual(self.import_month([month_row('T-02', 'B')], department='NCILII').status_code, 201)

    def test_personnel_categories_have_independent_active_reports_and_versions(self):
        reports = {
            personnel_type: self.import_month(
                [month_row(f'{personnel_type}-01', f'Personnel {personnel_type}')],
                personnel_type=personnel_type,
            )
            for personnel_type in ('collaborator', 'administration', 'driver', 'cleaning')
        }
        self.assertTrue(all(response.status_code == 201 for response in reports.values()))
        self.assertEqual(WeeklyImport.objects.filter(status='active').count(), 4)
        self.assertEqual(
            {report.personnel_type: report.version for report in WeeklyImport.objects.filter(status='active')},
            {'collaborator': 1, 'administration': 1, 'driver': 1, 'cleaning': 1},
        )
        self.assertEqual(
            {person.staff_code: person.personnel_type for person in Staff.objects.all()},
            {
                'collaborator-01': 'collaborator',
                'administration-01': 'administration',
                'driver-01': 'driver',
                'cleaning-01': 'cleaning',
            },
        )
        self.assertEqual(reports['driver'].json()['import']['personnelType'], 'driver')

    def test_different_file_starts_new_version_without_merging_old_rows(self):
        self.import_month([month_row('T-01', 'Alpha', {MONDAY: '07:20\n15:00'})])
        response = self.import_month(
            [month_row('A-01', 'Agent', {'2026-10-06': '07:30\n15:00'})],
            filename='administration-octobre.xls',
            mode='new',
        )
        self.assertEqual(response.status_code, 201, response.content)
        active = WeeklyImport.objects.get(status='active')
        self.assertEqual((active.personnel_type, active.version, active.filename), ('collaborator', 2, 'administration-octobre.xls'))
        self.assertEqual([row['code'] for row in active.rows], ['A-01'])
        self.assertEqual(WeeklyImport.objects.get(version=1).status, 'replaced')

    def test_missing_timetable_files_still_import(self):
        for path in self.timetable_dir.glob('*.xlsx'):
            path.unlink()
        response = self.import_month([month_row('T-01', 'Ngantcha Alain')])
        self.assertEqual(response.status_code, 201)
        # Aucun fichier : index vide, donc aucune absence detectable.
        self.assertEqual(response.json()['summary']['absent'], 0)


class ImportArchiveTests(ApiTestCase):
    # Regles d'un permanent sur ses jours de cours (retard, depart, oubli).
    permanent_teachers = True

    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')
        # NGANTCHA (cours le lundi 07:30) : absent le 5, en retard le 12 (dernier pointage).
        first = self.import_month([month_row('T-01', 'Ngantcha Alain', {'2026-10-12': '08:00\n15:00'})])
        self.report_id = first.json()['import']['id']
        self.import_month([month_row('T-02', 'B')], department='NCILII', month_start='2026-09-01')

    def test_list_is_sorted_newest_first_and_filterable(self):
        imports = self.client.get('/api/rh/weekly-imports/').json()['imports']
        self.assertEqual([i['month'] for i in imports], ['2026-10', '2026-09'])
        only = self.client.get('/api/rh/weekly-imports/?department=NCILII').json()
        self.assertEqual((only['total'], only['imports'][0]['department']), (1, 'NCILII'))

    def test_summary_fields(self):
        item = self.client.get('/api/rh/weekly-imports/?department=NCIL').json()['imports'][0]
        self.assertEqual(item['staffCount'], 1)
        # Dernier pointage du fichier : lundi 12 => les lundis 19 et 26 sont « a venir ».
        self.assertEqual((item['absent'], item['late']), (1, 1))
        self.assertEqual((item['evaluatedUntil'], item['upcomingDays']), ('2026-10-12', 19))
        self.assertTrue(item['readOnly'])

    def test_detail_and_frozen_report(self):
        detail = self.client.get(f'/api/rh/weekly-imports/{self.report_id}/').json()
        monday = next(d for d in detail['rows'][0]['days'] if d['date'] == MONDAY)
        self.assertEqual((monday['status'], monday['effectiveStatus'], monday['corrected']), ('ABSENT', 'ABSENT', False))
        report = self.client.get(f'/api/rh/weekly-imports/{self.report_id}/report/').json()
        self.assertEqual(report['summary']['irregular'], 2)

    def test_unknown_import_returns_404(self):
        self.assertEqual(self.client.get('/api/rh/weekly-imports/9999/').status_code, 404)
        self.assertEqual(self.client.get('/api/rh/weekly-imports/9999/report/').status_code, 404)

    def test_surveillant_can_read_imports_but_not_reports(self):
        self.login_as('Surveillant')
        self.assertEqual(self.client.get(f'/api/rh/weekly-imports/{self.report_id}/').status_code, 200)
        self.assertEqual(self.client.get(f'/api/rh/weekly-imports/{self.report_id}/report/').status_code, 403)

    def test_pagination_params(self):
        page = self.client.get('/api/rh/weekly-imports/?limit=1&offset=1').json()
        self.assertEqual((page['total'], len(page['imports']), page['imports'][0]['month']), (2, 1, '2026-09'))
        self.assertEqual(self.client.get('/api/rh/weekly-imports/?limit=x').status_code, 400)

    def test_sunday_is_never_an_absence_in_the_frozen_report(self):
        report = self.client.get(f'/api/rh/weekly-imports/{self.report_id}/report/').json()
        self.assertNotIn(SUNDAY, {i['date'] for i in report['summary']['irregularities']})
