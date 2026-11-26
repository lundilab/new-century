"""Rapprochement des noms pointeuse <-> EDT (« manage.py rapprocher_noms »)."""
import io
import tempfile
from pathlib import Path

from django.core.management import CommandError, call_command
from django.test import SimpleTestCase
from openpyxl import load_workbook

from accounts import attendance_analysis as aa

from .helpers import ApiTestCase, month_row

LESSON = {'time': '07:30 - 08:15', 'subject': 'MATHS', 'class': '1A'}


class NameMatchReportTests(SimpleTestCase):
    def test_sorts_timetable_and_punch_names_into_four_lists(self):
        index = {
            'tame francis': {'lundi': [LESSON, LESSON]},  # nom EDT abrege
            'klara pepa': {'lundi': [LESSON]},             # prenom absent de la pointeuse
            'tama david': {'mardi': [LESSON]},             # pas dans la pointeuse
        }
        rows = [
            {'code': 'A', 'name': 'TAMEH FRANCIS BOYEN'},
            {'code': 'B', 'name': 'PEPA FOMEKONG Jusmick'},
            {'code': 'C', 'name': 'MENKEJEU Arnaud'},
        ]
        report = aa.name_match_report(rows, index)
        self.assertEqual(report['matched'], [{'code': 'A', 'name': 'TAMEH FRANCIS BOYEN', 'timetableNames': ['tame francis'], 'lessons': 2}])
        self.assertEqual(report['probable'], [{'timetableName': 'klara pepa', 'lessons': 1, 'candidates': ['PEPA FOMEKONG Jusmick']}])
        self.assertEqual(report['missing'], [{'timetableName': 'tama david', 'lessons': 1}])
        self.assertEqual([item['code'] for item in report['noTimetable']], ['B', 'C'])


class RapprocherNomsCommandTests(ApiTestCase):
    def run_command(self, *args):
        out = io.StringIO()
        call_command('rapprocher_noms', *args, stdout=out)
        return out.getvalue()

    def test_reports_active_import_and_writes_workbook(self):
        self.login_as('Fondateur')
        self.import_month([month_row('MI-01', 'NGANTCHA Alain Chamba'), month_row('MI-02', 'MENKEJEU Arnaud')])
        path = Path(self.enterContext(tempfile.TemporaryDirectory())) / 'rapport.xlsx'
        output = self.run_command('ncil', '--xlsx', str(path))
        self.assertIn('Retrouvés dans l\'EDT (1)', output)
        self.assertIn('ngantcha alain', output)
        self.assertIn('EDT « john doe »', output)
        self.assertIn('MENKEJEU Arnaud', output)
        workbook = load_workbook(path)
        self.assertEqual(workbook.sheetnames, ['Retrouvés', 'Probables', 'Absents pointeuse', 'Sans cours EDT'])
        self.assertEqual(workbook['Retrouvés']['B2'].value, 'NGANTCHA Alain Chamba')

    def test_without_active_import(self):
        with self.assertRaisesMessage(CommandError, 'Aucun relevé de pointage actif pour NCIL'):
            self.run_command('NCIL')
