"""Recalcule les compteurs enregistres des releves actifs avec le moteur actuel.

  python manage.py recalculer_resumes              # aperçu : montre les écarts, n'écrit rien
  python manage.py recalculer_resumes --appliquer  # met à jour les résumés

Les compteurs d'un releve (absences, retards, taux, irregularites) sont
calcules a l'import puis enregistres. Ils deviennent anciens quand la date
limite avance (debut de mois), quand les regles changent, ou quand une
synchronisation identique ne cree pas de nouvelle version. Seuls ces champs
sont recalcules (meme code que l'import) ; pointages, version, justifications
et historique ne sont pas touches.
"""
from django.core.management.base import BaseCommand
from django.db import transaction

from accounts.models import WeeklyImport
from accounts.views import refresh_report_summaries


class Command(BaseCommand):
    help = 'Recalcule les compteurs enregistrés des relevés actifs (aperçu par défaut, --appliquer pour écrire).'

    def add_arguments(self, parser):
        parser.add_argument('--month', help='Mois AAAA-MM (par défaut : tous les relevés actifs).')
        parser.add_argument('--appliquer', action='store_true', help='Écrire les nouveaux compteurs (sinon : aperçu seulement).')

    def handle(self, *args, month=None, appliquer=False, **options):
        reports = WeeklyImport.objects.filter(status='active').select_related('school').order_by('month', 'school__code', 'personnel_type')
        if month:
            reports = reports.filter(month=month)
        with transaction.atomic():
            changes = refresh_report_summaries(reports, write=appliquer)
        for report, diff in changes:
            self.stdout.write(f'{report.school.code} · {report.personnel_type} · {report.month} (v{report.version}) : ' + ', '.join(diff))
        changed = len(changes)
        if not changed:
            self.stdout.write(self.style.SUCCESS('Tous les compteurs enregistrés sont à jour.'))
        elif appliquer:
            self.stdout.write(self.style.SUCCESS(f'{changed} relevé(s) mis à jour.'))
        else:
            self.stdout.write(self.style.WARNING(f'{changed} relevé(s) à mettre à jour : relancez avec --appliquer.'))
