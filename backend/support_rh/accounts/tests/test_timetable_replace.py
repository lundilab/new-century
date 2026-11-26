"""Remplacement d'un emploi du temps (un jour / global) et format « par classe » (NCILII)."""
import io
from pathlib import Path

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, override_settings
from openpyxl import Workbook, load_workbook

from accounts import timetable
from accounts import timetable_import as ti
from accounts.attendance_analysis import build_timetable_index

from .helpers import ApiTestCase

PERIODS = ['7h30-8h15', '8h15-9h00', '09h45-10h00', '10h00-10h45']
# Classe -> jour -> [(matiere, enseignant)] par periode (la 3e est la pause).
CLASS_DAYS = {
    '6ème': {'LUNDI': [('ANGLAIS', 'NGANOSI'), ('MATHS', 'KUICHEU'), None, ('Français', 'MBUNTO')],
             'MARDI': [('EPS', 'SEUKAP'), ('', ''), None, ('TM', 'MBOUA')]},
    '5ème': {'LUNDI': [('Français', 'MBASSI'), ('Français', 'MBASSI'), None, ('TM', 'MBOUA')],
             'MARDI': [('MATHS', 'MASSEMBLA'), ('MATHS', 'MASSEMBLA'), None, ('TM', 'MBOUA')]},
}


def class_workbook(classes=CLASS_DAYS):
    """Classeur au format des fichiers « EMPLOI DE TEMPS_ncil2-6E.xlsx »."""
    wb = Workbook()
    wb.remove(wb.active)
    for label, days in classes.items():
        ws = wb.create_sheet(f'CLASE DE {label}')
        ws['A2'] = 'EMPLOI DE TEMPS'
        ws['A3'] = f'CLASSE DE {label} '
        ws.cell(row=6, column=1, value='Périodes')
        ws.cell(row=7, column=1, value='Jours')
        for index, period in enumerate(PERIODS, start=2):
            ws.cell(row=6, column=index, value=period)
        row = 8
        for day, lessons in days.items():
            ws.cell(row=row, column=1, value=day)
            ws.merge_cells(start_row=row, start_column=1, end_row=row + 1, end_column=1)
            for index, lesson in enumerate(lessons, start=2):
                if lesson:
                    ws.cell(row=row, column=index, value=lesson[0] or None)
                    ws.cell(row=row + 1, column=index, value=lesson[1] or None)
            row += 2
        ws.merge_cells(start_row=6, start_column=4, end_row=row - 1, end_column=4)  # pause sur toute la hauteur
        ws.cell(row=row + 1, column=4, value='LE PRINCIPAL')
    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


def day_workbook(rows, sheet='Feuille1'):
    wb = Workbook()
    ws = wb.active
    ws.title = sheet
    ws.append(['DAYS', 'TIME', '6E', '5E'])
    for row in rows:
        ws.append(['', *row])
    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


class ConversionTests(SimpleTestCase):
    def grids(self, scope='all', day=None):
        return ti.build_grids([('EMPLOI DE TEMPS_ncil2-6E.xlsx', io.BytesIO(class_workbook()))], scope, day)

    def test_class_format_becomes_one_grid_per_day(self):
        grids, source = self.grids()
        self.assertEqual(source, 'classes')
        self.assertEqual(list(grids), ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'])
        monday = grids['lundi']
        self.assertEqual(monday['columns'], ['6E', '5E'])
        self.assertEqual([slot['time'] for slot in monday['slots']], ['07:30-08:15', '08:15-09:00', '09:45-10:00', '10:00-10:45'])
        self.assertEqual(monday['slots'][0]['cells'], {'6E': 'ANGLAIS\n(NGANOSI)', '5E': 'Français\n(MBASSI)'})
        self.assertEqual(monday['slots'][2]['cells'], {'6E': 'SHORT BREAK', '5E': 'SHORT BREAK'})

    def test_days_absent_from_the_new_timetable_have_no_lesson(self):
        grids, _ = self.grids()
        self.assertTrue(all(not value for slot in grids['mercredi']['slots'] for value in slot['cells'].values()))

    def test_day_scope_keeps_only_that_day(self):
        grids, _ = self.grids('day', 'mardi')
        self.assertEqual(list(grids), ['mardi'])
        self.assertEqual(grids['mardi']['slots'][1]['cells'], {'6E': '', '5E': 'MATHS\n(MASSEMBLA)'})

    def test_day_missing_from_the_file_is_an_error(self):
        with self.assertRaisesMessage(ti.TimetableFormatError, 'vendredi'):
            self.grids('day', 'vendredi')

    def test_time_and_class_normalisation(self):
        self.assertEqual(ti.normalize_time('9H00-9h45'), '09:00-09:45')
        self.assertEqual(ti.normalize_time('07:30 - 08:15'), '07:30-08:15')
        self.assertEqual(ti.class_code('CLASSE DE 6ème ', 'x'), '6E')
        self.assertEqual(ti.class_code('CLASSE DE 2nde C', 'x'), '2NDE C')
        self.assertEqual(ti.day_key('Mercredi'), 'mercredi')
        self.assertEqual(ti.day_key('jeudi.xlsx'), 'jeudi')

    def test_day_format_with_sheet_named_after_the_day(self):
        data = day_workbook([['07:30-08:25', 'MATHS (A B)', ''], ['10:00-10:20', 'SHORT BREAK', '']], sheet='JEUDI')
        grids, source = ti.build_grids([('edt.xlsx', io.BytesIO(data))], 'all')
        self.assertEqual(source, 'days')
        self.assertEqual(grids['jeudi']['slots'][1]['cells'], {'6E': 'SHORT BREAK', '5E': 'SHORT BREAK'})
        self.assertTrue(all(not v for slot in grids['lundi']['slots'] for v in slot['cells'].values()))

    def test_rejects_unreadable_or_foreign_files(self):
        with self.assertRaisesMessage(ti.TimetableFormatError, 'xlsx'):
            ti.build_grids([('edt.pdf', io.BytesIO(b'%PDF'))], 'all')
        with self.assertRaisesMessage(ti.TimetableFormatError, 'illisible'):
            ti.build_grids([('edt.xlsx', io.BytesIO(b'pas un zip'))], 'all')
        empty = io.BytesIO()
        Workbook().save(empty)
        with self.assertRaisesMessage(ti.TimetableFormatError, 'Aucun emploi du temps reconnu'):
            ti.build_grids([('vide.xlsx', io.BytesIO(empty.getvalue()))], 'all')


class ReplaceApiTests(ApiTestCase):
    url = '/api/rh/timetable/replace/?school=NCILII'

    def setUp(self):
        super().setUp()
        self.login_as('Fondateur')

    def post(self, scope='all', day='', dry=False, files=None, url=None):
        files = files if files is not None else [SimpleUploadedFile('EMPLOI DE TEMPS_ncil2-6E.xlsx', class_workbook())]
        data = {'scope': scope, 'day': day, 'files': files}
        if dry:
            data['dryRun'] = '1'
        return self.client.post(url or self.url, data)

    def test_dry_run_previews_without_writing(self):
        response = self.post(dry=True)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual((body['dryRun'], body['source'], body['classes']), (True, 'classes', ['6E', '5E']))
        self.assertIn('nganosi', body['teachers'])
        self.assertFalse((self.timetable_dir / 'NCILII').exists())

    def test_global_replacement_writes_six_days_used_by_attendance(self):
        response = self.post()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(list((self.timetable_dir / 'NCILII').glob('*.xlsx'))), 6)
        index = build_timetable_index('NCILII')
        self.assertEqual(index['nganosi']['lundi'], [{'time': '07:30-08:15', 'subject': 'ANGLAIS', 'class': '6E'}])
        # Meme cours dans les deux classes : ce n'est pas une pause.
        self.assertEqual({lesson['class'] for lesson in index['mboua']['mardi']}, {'6E', '5E'})
        self.assertEqual(next(d for d in response.json()['overview'] if d['day'] == 'lundi')['breaks'], 1)

    def test_day_replacement_changes_only_that_day_and_archives_it(self):
        self.post()
        before = (self.timetable_dir / 'NCILII' / 'lundi.xlsx').read_bytes()
        data = day_workbook([['07:30-08:15', 'CHIMIE (NOUVEAU PROF)', '']])
        response = self.post('day', 'mardi', files=[SimpleUploadedFile('mardi.xlsx', data)])
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['archived'])
        self.assertEqual((self.timetable_dir / 'NCILII' / 'lundi.xlsx').read_bytes(), before)
        tuesday = timetable.read_day_grid('mardi', 'NCILII')
        self.assertEqual(tuesday['slots'][0]['cells']['6E'], 'CHIMIE (NOUVEAU PROF)')
        archives = list((self.timetable_dir / 'NCILII' / '_archives').glob('*/mardi.xlsx'))
        self.assertEqual(len(archives), 1)
        self.assertIn('MASSEMBLA', str([c.value for row in load_workbook(archives[0]).active.iter_rows() for c in row]))

    def test_validation_errors(self):
        self.assertEqual(self.post(scope='week').status_code, 400)
        self.assertEqual(self.post(scope='day', day='dimanche').status_code, 400)
        self.assertEqual(self.post(files=[]).json()['error'], 'Aucun fichier envoyé.')

    def test_permissions_and_school_isolation(self):
        self.client.logout()
        self.login_as('Surveillant')
        self.assertEqual(self.post().status_code, 403)
        self.client.logout()
        from accounts.models import UserSchool

        drh = self.login_as('DRH')
        UserSchool.objects.filter(user=drh).delete()
        UserSchool.objects.create(user=drh, school=self.school('NCIL'))
        self.assertEqual(self.post().status_code, 403)


class SchoolFolderTests(SimpleTestCase):
    def test_emploi_de_temps_folders_are_found(self):
        import tempfile

        with tempfile.TemporaryDirectory() as folder, override_settings(TIMETABLE_DIR=folder):
            base = Path(folder)
            (base / 'Emploi de temps NCILII').mkdir()
            # Dossier cree mais vide : c'est la que l'EDT sera ecrit.
            self.assertEqual(timetable.timetable_dir('NCILII'), base / 'Emploi de temps NCILII')
            self.assertEqual(timetable.timetable_dir('NCBS'), base / 'NCBS')
            (base / 'NCILBS').mkdir()
            (base / 'NCILBS' / 'lundi.xlsx').write_bytes(b'')
            self.assertEqual(timetable.timetable_dir('NCBS'), base / 'NCILBS')
            (base / 'Emploi de temps NCIL').mkdir()
            (base / 'Emploi de temps NCIL' / 'lundi.xlsx').write_bytes(b'')
            (base / 'mardi.xlsx').write_bytes(b'')
            # « NCIL » ne confond pas « NCILII », le dossier avec fichiers passe avant la racine.
            self.assertEqual(timetable.timetable_dir('NCIL'), base / 'Emploi de temps NCIL')
            self.assertEqual(timetable.timetable_dir('NCILII'), base / 'Emploi de temps NCILII')
