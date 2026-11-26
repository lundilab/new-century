"""Importe un emploi du temps (format « par classe » ou « par jour »).

  python manage.py import_timetable NCILII "../../DATA_POINTEUSE/Emploi de temps NCILII/"*.xlsx --personnel-type collaborator
  python manage.py import_timetable NCIL lundi.xlsx --day lundi
"""
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from accounts import timetable
from accounts import timetable_import as ti
from accounts.departments import DEPARTMENT_CODES
from accounts.schools import canonical_school_code


class Command(BaseCommand):
    help = "Remplace l'emploi du temps d'une école (tout l'EDT ou un jour) depuis des classeurs .xlsx."

    def add_arguments(self, parser):
        parser.add_argument("school")
        parser.add_argument("files", nargs="+")
        parser.add_argument("--day", choices=sorted(timetable.DAY_KEYS))
        parser.add_argument("--personnel-type", choices=sorted(timetable.PERSONNEL_TYPE_FOLDERS))
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, school, files, day=None, personnel_type=None, dry_run=False, **options):
        school = canonical_school_code(school)
        if school not in DEPARTMENT_CODES:
            raise CommandError(f"École inconnue : {school}")
        paths = [Path(name) for name in files]
        missing = [str(path) for path in paths if not path.is_file()]
        if missing:
            raise CommandError(f"Fichier introuvable : {', '.join(missing)}")
        handles = [(path.name, path.open("rb")) for path in paths]
        try:
            grids, source = ti.build_grids(handles, "day" if day else "all", day)
        except ti.TimetableFormatError as exc:
            raise CommandError(str(exc)) from exc
        finally:
            for _name, handle in handles:
                handle.close()
        summary = ti.summarize(grids, source)
        for item in summary["days"]:
            self.stdout.write(f"{item['day']:<9} {item['classes']} classes · {item['slots']} créneaux · {item['lessons']} cours")
        self.stdout.write(f"Enseignants : {', '.join(summary['teachers'])}")
        if dry_run:
            self.stdout.write("Aperçu seulement (--dry-run) : rien n'a été écrit.")
            return
        archive = ti.replace_timetable(grids, school, personnel_type)
        directory = timetable.timetable_dir(school, personnel_type)
        self.stdout.write(self.style.SUCCESS(f"EDT {school} écrit dans {directory}" + (f" (ancien archivé : {archive})" if archive else "")))
