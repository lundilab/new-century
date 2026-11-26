"""Rapproche les noms de la pointeuse et ceux de l'emploi du temps d'une école.

Les noms de la pointeuse sont souvent incomplets ou écrits autrement que dans
l'EDT (TAME / TAMEH FRANCIS BOYEN). Le script indique qui est retrouvé, qui
est probable (à confirmer) et quels enseignants de l'EDT sont absents de la
pointeuse.

  python manage.py rapprocher_noms NCIL
  python manage.py rapprocher_noms NCIL --month 2026-10 --xlsx rapprochement-ncil.xlsx
"""
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from openpyxl import Workbook
from openpyxl.styles import Font

from accounts.attendance_analysis import build_timetable_index, name_match_report
from accounts.departments import DEPARTMENT_CODES
from accounts.models import WeeklyImport
from accounts.schools import canonical_school_code


class Command(BaseCommand):
    help = "Rapproche les noms du relevé de pointage actif et ceux de l'emploi du temps de l'école."

    def add_arguments(self, parser):
        parser.add_argument("school")
        parser.add_argument("--month", help="AAAA-MM (par défaut : le relevé actif le plus récent)")
        parser.add_argument("--xlsx", help="Écrit aussi le rapport dans ce classeur .xlsx")

    def handle(self, school, month=None, xlsx=None, **options):
        school = canonical_school_code(school)
        if school not in DEPARTMENT_CODES:
            raise CommandError(f"École inconnue : {school}")
        reports = WeeklyImport.objects.filter(school__code=school, status="active", personnel_type="collaborator")
        if month:
            reports = reports.filter(month=month)
        report = reports.order_by("-month").first()
        if report is None:
            raise CommandError(f"Aucun relevé de pointage actif pour {school}" + (f" en {month}." if month else "."))
        index = build_timetable_index(school)
        if not index:
            raise CommandError(f"Emploi du temps {school} introuvable ou vide.")
        result = name_match_report(report.rows, index)
        self._print(school, report.month, result)
        if xlsx:
            path = Path(xlsx)
            self._write_xlsx(path, result)
            self.stdout.write(self.style.SUCCESS(f"Rapport écrit dans {path}"))

    def _print(self, school, month, result):
        write = self.stdout.write
        write(f"Rapprochement {school} · relevé {month}")
        write(f"\nRetrouvés dans l'EDT ({len(result['matched'])})")
        for item in result["matched"]:
            write(f"  {item['code']:<10} {item['name']:<35} = {' / '.join(item['timetableNames'])} ({item['lessons']} cours)")
        write(f"\nProbables, à confirmer ({len(result['probable'])})")
        for item in result["probable"]:
            write(f"  EDT « {item['timetableName']} » ({item['lessons']} cours) -> {' / '.join(item['candidates'])}")
        write(f"\nEnseignants de l'EDT absents de la pointeuse ({len(result['missing'])})")
        for item in result["missing"]:
            write(f"  EDT « {item['timetableName']} » ({item['lessons']} cours)")
        write(f"\nPointeuse sans cours à l'EDT ({len(result['noTimetable'])})")
        for item in result["noTimetable"]:
            write(f"  {item['code']:<10} {item['name']}")

    def _write_xlsx(self, path, result):
        sheets = [
            ("Retrouvés", ["Code", "Nom pointeuse", "Nom(s) EDT", "Cours"],
             [[i["code"], i["name"], " / ".join(i["timetableNames"]), i["lessons"]] for i in result["matched"]]),
            ("Probables", ["Nom EDT", "Cours", "Candidats pointeuse"],
             [[i["timetableName"], i["lessons"], " / ".join(i["candidates"])] for i in result["probable"]]),
            ("Absents pointeuse", ["Nom EDT", "Cours"],
             [[i["timetableName"], i["lessons"]] for i in result["missing"]]),
            ("Sans cours EDT", ["Code", "Nom pointeuse"],
             [[i["code"], i["name"]] for i in result["noTimetable"]]),
        ]
        workbook = Workbook()
        workbook.remove(workbook.active)
        for title, header, rows in sheets:
            sheet = workbook.create_sheet(title)
            sheet.append(header)
            for cell in sheet[1]:
                cell.font = Font(bold=True)
            for row in rows:
                sheet.append(row)
            for column in sheet.columns:
                sheet.column_dimensions[column[0].column_letter].width = max(10, min(60, max(len(str(c.value or "")) for c in column) + 2))
        workbook.save(path)
