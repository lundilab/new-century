from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError

from accounts.departments import DEPARTMENT_CODES
from accounts.ncss_import import ImportFileError, NcssSyncError, sync_ncss, system_import_user
from accounts.schools import canonical_school_code


class Command(BaseCommand):
    help = 'Synchronise la pointeuse NCSS (mois en cours par defaut ; toutes les ecoles et categories, ou un perimetre).'

    def add_arguments(self, parser):
        parser.add_argument('--month', help='Mois AAAA-MM ; par defaut, le mois en cours (Africa/Dakar).')
        parser.add_argument('--ecole', help='Une seule ecole (NCBS, NCIL, NCIIBS, NCILII) ; par defaut toutes.')
        parser.add_argument('--categorie', choices=['collaborator', 'administration', 'driver', 'cleaning'],
                            help='Une seule categorie de personnel ; par defaut toutes.')
        parser.add_argument('--username', help='Compte superutilisateur a utiliser pour tracer l import.')

    def handle(self, *args, **options):
        try:
            user = (
                get_user_model().objects.filter(username=options['username'], is_superuser=True).first()
                if options['username']
                else system_import_user()
            )
        except NcssSyncError as exc:
            raise CommandError(str(exc)) from exc
        if user is None:
            raise CommandError('Le compte demande est introuvable ou ne possede pas les droits Fondateur.')
        try:
            school = canonical_school_code(options['ecole'] or '') or None
            if school and school not in DEPARTMENT_CODES:
                raise CommandError(f'Ecole inconnue : {school}')
            result = sync_ncss(options['month'] or '', user, school, options['categorie'])
        except (ImportFileError, NcssSyncError) as exc:
            raise CommandError(str(exc)) from exc
        self.stdout.write(self.style.SUCCESS(
            f'{result["rowsImported"]} lignes NCSS importees pour {result["month"]}.'
        ))
