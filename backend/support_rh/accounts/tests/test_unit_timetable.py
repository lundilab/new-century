"""Tests unitaires du module timetable.py (lecture/ecriture XLSX)."""
import tempfile
from pathlib import Path

from django.test import SimpleTestCase, override_settings
from openpyxl import load_workbook

from accounts import timetable

from .helpers import CLASSES, TimetableDirMixin


class TimetablePathTests(SimpleTestCase):
    def test_unknown_day_is_rejected(self):
        for value in ('dimanche', '../lundi', 'lundi.xlsx', ''):
            with self.subTest(value=value), self.assertRaises(ValueError):
                timetable.timetable_path(value)

    @override_settings(TIMETABLE_DIR='/srv/edt')
    def test_directory_comes_from_settings(self):
        self.assertEqual(str(timetable.timetable_path('lundi')), '/srv/edt/lundi.xlsx')

    @override_settings(TIMETABLE_DIR='/srv/edt')
    def test_personnel_categories_have_separate_directories(self):
        root = timetable.base_dir() / 'NCIL'
        self.assertEqual(timetable.timetable_dir('NCIL', 'driver'), root / 'Personnel chauffeur')
        self.assertEqual(timetable.timetable_dir('NCIL', 'cleaning'), root / 'Service d’entretien')

    def test_existing_category_folder_wins_across_school_folder_aliases(self):
        with tempfile.TemporaryDirectory() as temporary, override_settings(TIMETABLE_DIR=temporary):
            root = Path(temporary)
            (root / 'NCIL').mkdir()
            administration = root / 'Emploi de temps NCIL' / 'Administration'
            administration.mkdir(parents=True)
            self.assertEqual(timetable.timetable_dir('NCIL', 'administration'), administration)

    def test_legacy_cleaning_folder_remains_available(self):
        with tempfile.TemporaryDirectory() as temporary, override_settings(TIMETABLE_DIR=temporary):
            root = Path(temporary) / 'NCIL'
            legacy = root / 'Personnel de nettoyage'
            legacy.mkdir(parents=True)
            self.assertEqual(timetable.timetable_dir('NCIL', 'cleaning'), legacy)


class ReadDayGridTests(TimetableDirMixin, SimpleTestCase):
    def test_columns_and_slot_kinds(self):
        grid = timetable.read_day_grid('lundi')
        self.assertEqual(grid['columns'], CLASSES)
        kinds = [(s['time'], s['kind']) for s in grid['slots']]
        self.assertEqual(kinds, [
            ('07:30-08:25', 'course'),
            ('08:25-09:20', 'course'),
            ('10:00-10:20', 'break'),
            ('10:20-11:15', 'empty'),
        ])

    def test_break_label_and_course_cells(self):
        slots = timetable.read_day_grid('lundi')['slots']
        self.assertEqual(slots[2]['label'], 'SHORT BREAK')
        self.assertEqual(slots[0]['cells'], {'1A': 'MATHS\n(NGANTCHA ALAIN)', '1B': 'PHYSICS (JOHN DOE)', '2A': '', '2B': '', '3A': '', '3B': ''})

    def test_identical_text_in_almost_every_class_is_a_break(self):
        for class_code in ['1A', '1B', '2A', '2B', '3A']:
            timetable.write_cell('lundi', '10:20-11:15', class_code, 'ASSEMBLY')
        slot = timetable.read_day_grid('lundi')['slots'][3]
        self.assertEqual((slot['kind'], slot['label']), ('break', 'ASSEMBLY'))

    def test_missing_file_raises_file_not_found(self):
        (self.timetable_dir / 'jeudi.xlsx').unlink()
        with self.assertRaises(FileNotFoundError):
            timetable.read_day_grid('jeudi')


class WriteCellTests(TimetableDirMixin, SimpleTestCase):
    def cell(self, day, slot_time, class_code):
        slot = next(s for s in timetable.read_day_grid(day)['slots'] if s['time'] == slot_time)
        return slot['cells'][class_code]

    def test_write_updates_only_the_target_cell(self):
        timetable.write_cell('lundi', '07:30-08:25', '2A', '  BIOLOGY (JANE ROE)  ')
        self.assertEqual(self.cell('lundi', '07:30-08:25', '2A'), 'BIOLOGY (JANE ROE)')
        self.assertEqual(self.cell('lundi', '07:30-08:25', '1A'), 'MATHS\n(NGANTCHA ALAIN)')

    def test_empty_value_clears_the_cell(self):
        timetable.write_cell('lundi', '07:30-08:25', '1B', '   ')
        self.assertEqual(self.cell('lundi', '07:30-08:25', '1B'), '')

    def test_writing_into_a_break_unmerges_and_keeps_other_classes_on_break(self):
        timetable.write_cell('lundi', '10:00-10:20', '1B', 'MATHS (NGANTCHA ALAIN)')
        slot = next(s for s in timetable.read_day_grid('lundi')['slots'] if s['time'] == '10:00-10:20')
        self.assertEqual(slot['cells']['1B'], 'MATHS (NGANTCHA ALAIN)')
        self.assertEqual({v for k, v in slot['cells'].items() if k != '1B'}, {'SHORT BREAK'})
        # Un cours avec enseignant dans le creneau : il compte (les autres classes restent en pause).
        self.assertEqual(slot['kind'], 'course')
        wb = load_workbook(self.timetable_dir / 'lundi.xlsx')
        merged = [str(r) for r in wb.active.merged_cells.ranges]
        self.assertNotIn('C4:H4', merged)
        # La colonne jour fusionnee (A) ne doit pas etre touchee.
        self.assertIn('A2:A5', merged)

    def test_unknown_class_or_slot_raise_value_error(self):
        with self.assertRaisesMessage(ValueError, 'Classe inconnue'):
            timetable.write_cell('lundi', '07:30-08:25', '9Z', 'X')
        with self.assertRaisesMessage(ValueError, 'Creneau introuvable'):
            timetable.write_cell('lundi', '23:00-23:55', '1A', 'X')

    def test_missing_file_raises_file_not_found(self):
        (self.timetable_dir / 'samedi.xlsx').unlink()
        with self.assertRaises(FileNotFoundError):
            timetable.write_cell('samedi', '07:30-08:25', '1A', 'X')


class DayOverviewTests(TimetableDirMixin, SimpleTestCase):
    def test_overview_lists_six_days_with_counts(self):
        days = {d['day']: d for d in timetable.day_overview()}
        self.assertEqual(list(days), ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'])
        self.assertEqual((days['lundi']['courses'], days['lundi']['breaks'], days['lundi']['classes']), (2, 1, 6))
        self.assertEqual(days['mercredi']['courses'], 0)

    def test_missing_or_corrupt_files_are_reported_not_raised(self):
        (self.timetable_dir / 'mardi.xlsx').unlink()
        (self.timetable_dir / 'mercredi.xlsx').write_bytes(b'pas un xlsx')
        days = {d['day']: d for d in timetable.day_overview()}
        self.assertFalse(days['mardi']['exists'])
        self.assertTrue(days['mercredi']['exists'])
        self.assertEqual(days['mercredi']['slots'], 0)


class SafeWriteTests(TimetableDirMixin, SimpleTestCase):
    """Ecriture atomique et verrou par ecole (corrections du 23/10/2026)."""

    def test_failed_save_keeps_the_original_file_and_leaves_no_temporary(self):
        from unittest import mock

        path = timetable.timetable_path('lundi')
        before = path.read_bytes()

        def crash(self, filename):
            with open(filename, 'wb') as handle:
                handle.write(b'partiel')
            raise OSError('disque plein')

        with mock.patch('openpyxl.Workbook.save', crash), self.assertRaises(OSError):
            timetable.write_cell('lundi', '10:20-11:15', '1A', 'HISTORY (A)')
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual([p.name for p in path.parent.iterdir() if p.name.startswith('.lundi-')], [])

    def test_concurrent_cell_edits_are_all_kept(self):
        import threading

        cells = ['1A', '1B', '2A', '2B', '3A', '3B']
        threads = [threading.Thread(target=timetable.write_cell, args=('lundi', '10:20-11:15', code, f'COURS {code} (X)'))
                   for code in cells]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        slot = next(s for s in timetable.read_day_grid('lundi')['slots'] if s['time'] == '10:20-11:15')
        self.assertEqual(slot['cells'], {code: f'COURS {code} (X)' for code in cells})

    def test_lock_is_reentrant_in_the_same_thread(self):
        with timetable.school_lock('NCIL'), timetable.school_lock('NCIL'):
            timetable.write_cell('lundi', '10:20-11:15', '1A', 'OK (A)')
