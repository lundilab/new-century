"""Commande « manage.py import_timetable » (format par classe, NCILII)."""
import io
import tempfile
from pathlib import Path

from django.core.management import CommandError, call_command
from django.test import SimpleTestCase, override_settings

from accounts import timetable

from .test_timetable_replace import class_workbook


class ImportTimetableCommandTests(SimpleTestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(override_settings(TIMETABLE_DIR=str(self.base)))
        self.source = self.base / 'source'
        self.source.mkdir()
        self.file = self.source / 'EMPLOI DE TEMPS_ncil2-6E.xlsx'
        self.file.write_bytes(class_workbook())

    def run_command(self, *args):
        out = io.StringIO()
        call_command('import_timetable', *args, stdout=out)
        return out.getvalue()

    def test_dry_run_writes_nothing(self):
        output = self.run_command('NCILII', str(self.file), '--dry-run')
        self.assertIn('lundi', output)
        self.assertIn('Aperçu seulement', output)
        self.assertFalse(timetable.timetable_path('lundi', 'NCILII').exists())

    def test_import_writes_the_school_timetable(self):
        output = self.run_command('ncil2', str(self.file))
        self.assertIn('EDT NCILII écrit', output)
        self.assertTrue(timetable.timetable_path('lundi', 'NCILII').exists())
        grid = timetable.read_day_grid('lundi', 'NCILII')
        self.assertTrue(any(slot['kind'] == 'course' for slot in grid['slots']))

    def test_single_day(self):
        self.run_command('NCILII', str(self.file), '--day', 'mardi')
        self.assertTrue(timetable.timetable_path('mardi', 'NCILII').exists())

    def test_import_can_target_a_personnel_category(self):
        self.run_command('NCILII', str(self.file), '--personnel-type', 'driver')
        self.assertTrue(timetable.timetable_path('lundi', 'NCILII', 'driver').exists())
        self.assertFalse(timetable.timetable_path('lundi', 'NCILII', 'administration').exists())

    def test_errors(self):
        with self.assertRaisesMessage(CommandError, 'École inconnue'):
            self.run_command('NCIL9', str(self.file))
        with self.assertRaisesMessage(CommandError, 'Fichier introuvable'):
            self.run_command('NCILII', str(self.source / 'absent.xlsx'))
        bad = self.source / 'edt.pdf'
        bad.write_bytes(b'%PDF')
        with self.assertRaises(CommandError):
            self.run_command('NCILII', str(bad))
