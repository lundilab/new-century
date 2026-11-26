from io import StringIO
from decimal import Decimal
from tempfile import TemporaryDirectory
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from django.core.management import call_command
from openpyxl import Workbook

from accounts.models import StaffPayrollRate
from accounts.management.commands.import_payroll_rates import Command, normalized_name

from .helpers import ApiTestCase


class PayrollRateImportTests(ApiTestCase):
    def workbook(self, directory):
        path = Path(directory) / 'payroll.xlsx'
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = 'PARAMETRES'
        sheet.cell(8, 2, 'Mme NGANOSI Emma')
        sheet.cell(8, 6, 1700)
        sheet.cell(9, 2, 'Collaborateur Inconnu')
        sheet.cell(9, 6, 1500)
        workbook.save(path)
        return path

    def test_normalized_name_ignores_titles_and_name_order(self):
        self.assertEqual(normalized_name('Mme Abba Moussa Fatia'), normalized_name('Fatia Moussa Abba'))
        self.assertEqual(normalized_name('Mme Abba Moussa Fatia'), 'ABBA FATIA MOUSSA')

    def test_pdf_reader_extracts_hourly_rate_and_contract_type(self):
        output = (
            ' 1 Mme NGANOSI Emma                       DIPES II        Vacataire   1 700F   0 FCFA\n'
            ' 2 Mme Combined Name / Other Name           DIPES II        Vacataire   2 000F   0 FCFA\n'
            ' 3 Ndokmo Hermann                           DIPES I      Part-Time   2 000XAF      0 XAF\n'
        )
        with mock.patch(
            'accounts.management.commands.import_payroll_rates.subprocess.run',
            return_value=SimpleNamespace(stdout=output),
        ) as run:
            _source, rows = Command()._read_pdf(Path('payroll.pdf'))

        self.assertEqual(
            rows,
            [
                (1, 'Mme NGANOSI Emma', Decimal('1700.00'), 'vacataire'),
                (2, 'Mme Combined Name / Other Name', Decimal('2000.00'), 'vacataire'),
                (3, 'Ndokmo Hermann', Decimal('2000.00'), 'vacataire'),
            ],
        )
        self.assertEqual(run.call_args.args[0][:2], ['pdftotext', '-layout'])

    def test_import_previews_by_default_and_only_imports_exact_names(self):
        self.make_staff('NII-28', 'NGANOSI Emma', school='NCILII')
        with TemporaryDirectory() as directory:
            path = self.workbook(directory)
            preview = StringIO()
            call_command('import_payroll_rates', nc2il_workbook=str(path), stdout=preview)

            self.assertIn('À analyser', preview.getvalue())
            self.assertFalse(StaffPayrollRate.objects.exists())

            call_command('import_payroll_rates', nc2il_workbook=str(path), apply=True, stdout=StringIO())
            rate = StaffPayrollRate.objects.get(staff__staff_code='NII-28')
            self.assertEqual((rate.amount, rate.effective_from.isoformat()), (1700, '2025-09-01'))
            self.assertEqual(rate.revisions.count(), 1)
