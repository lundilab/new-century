"""Commande « manage.py recalculer_resumes »."""
import io

from django.core.management import call_command

from accounts.models import WeeklyImport

from .helpers import ApiTestCase, month_row


class RecalculerResumesCommandTests(ApiTestCase):
    def run_command(self, *args):
        out = io.StringIO()
        call_command('recalculer_resumes', *args, stdout=out)
        return out.getvalue()

    def test_preview_then_apply_only_the_counters(self):
        self.login_as('DRH')
        self.import_month([month_row('T-01', 'Ngantcha Alain', {'2026-10-05': ''}, default='07:20\n15:00')])
        report = WeeklyImport.objects.get()
        expected_absent = report.summary['absent']
        # Compteurs anciens (ex. calculés avant un changement de règle).
        report.summary = {**report.summary, 'absent': 99, 'rate': 1.0}
        report.save(update_fields=['summary'])
        rows, version = report.rows, report.version

        output = self.run_command()
        self.assertIn(f'absent 99 → {expected_absent}', output)
        self.assertIn('--appliquer', output)
        self.assertEqual(WeeklyImport.objects.get().summary['absent'], 99)  # aperçu : rien n'est écrit

        self.assertIn('1 relevé(s) mis à jour', self.run_command('--appliquer'))
        report.refresh_from_db()
        self.assertEqual(report.summary['absent'], expected_absent)
        self.assertEqual((report.rows, report.version, report.summary['filename']), (rows, version, 'releve.xls'))
        self.assertIn('Tous les compteurs enregistrés sont à jour', self.run_command())
