"""Commande « manage.py audit_donnees » (lecture seule)."""
import io

from django.core.management import CommandError, call_command

from accounts.models import WeeklyImport

from .helpers import ApiTestCase, month_row


class AuditDonneesCommandTests(ApiTestCase):
    def run_audit(self, *args):
        out = io.StringIO()
        call_command('audit_donnees', *args, stdout=out)
        return out.getvalue()

    def test_rapports_and_irregularites_agree_and_nothing_is_written(self):
        self.login_as('DRH')
        self.import_month([
            month_row('T-01', 'Ngantcha Alain', {'2026-10-05': '', '2026-10-12': '07:29\n07:30'}, default='07:20\n15:00'),
            month_row('X-09', 'Hors Edt', default='07:20\n15:00'),
        ])
        before = list(WeeklyImport.objects.values_list('pk', 'version', 'status'))
        output = self.run_audit('--month', '2026-10')
        self.assertIn('identiques dans les deux modules', output)
        self.assertNotIn('Rapports seulement', output)
        # Contrôle 3 : collaborateur pointé hors EDT signalé.
        self.assertIn('X-09 Hors Edt', output)
        self.assertEqual(list(WeeklyImport.objects.values_list('pk', 'version', 'status')), before)

    def test_requires_data_and_month_for_ncss(self):
        with self.assertRaisesMessage(CommandError, 'Aucun relevé actif'):
            self.run_audit('--month', '2030-01')
        with self.assertRaisesMessage(CommandError, '--ncss demande un mois'):
            self.run_audit('--ncss')
