"""Outils partages par les tests : EDT factice, comptes par role, client JSON.

Aucun test ne lit ni n'ecrit les vrais fichiers DATA_POINTEUSE : chaque test
recoit un dossier TIMETABLE_DIR temporaire contenant un EDT minimal connu.
"""
import json
import tempfile
from datetime import date
from pathlib import Path
from unittest import mock

from django.contrib.auth.models import Group, User
from django.core.cache import cache
from django.test import TestCase, override_settings

from accounts.models import School, Staff, UserSchool

# PBKDF2 rend la suite tres lente (>2 min) : MD5 suffit pour les tests.
FAST_HASHERS = ['django.contrib.auth.hashers.MD5PasswordHasher']
PASSWORD = 'TestPassword-2026!'
ROLES = ('Fondateur', 'DRH', 'Proviseur', 'Surveillant', 'Collaborateur', 'Admin')

# Octobre 2026 : le 4 est un dimanche, le 5 un lundi, le 6 un mardi.
SUNDAY = '2026-10-04'
MONDAY = '2026-10-05'
TUESDAY = '2026-10-06'
MONTH_HEADERS = [f'10-{day:02d}' for day in range(1, 32)]
TODAY = date(2026, 11, 1)

# 6 classes : l'heuristique "meme texte dans >= n-2 classes => pause" de
# read_day_grid se comporte alors comme sur les vrais fichiers (17 classes).
CLASSES = ['1A', '1B', '2A', '2B', '3A', '3B']
# Lundi : NGANTCHA ALAIN et JOHN DOE ont cours, MARIE CURIE aussi (2e creneau).
# Mardi : seul JOHN DOE a cours. Autres jours : aucun cours.
TIMETABLE = {
    'lundi': [
        ('07:30-08:25', {'1A': 'MATHS\n(NGANTCHA ALAIN)', '1B': 'PHYSICS (JOHN DOE)'}),
        ('08:25-09:20', {'2A': 'ENGLISH (MARIE CURIE)'}),
        ('10:00-10:20', 'SHORT BREAK'),
        ('10:20-11:15', {}),
    ],
    'mardi': [
        ('07:30-08:25', {'2A': 'CHEMISTRY (JOHN DOE)'}),
    ],
    'mercredi': [('07:30-08:25', {})],
    'jeudi': [('07:30-08:25', {})],
    'vendredi': [('07:30-08:25', {})],
    'samedi': [('07:30-08:25', {})],
}


def write_timetable(directory, days=TIMETABLE):
    """Ecrit lundi.xlsx ... samedi.xlsx au format des fichiers reels."""
    from openpyxl import Workbook

    for day, slots in days.items():
        wb = Workbook()
        ws = wb.active
        ws.append(['DAYS', 'TIME', *CLASSES])
        for row_index, (time_label, cells) in enumerate(slots, start=2):
            ws.cell(row=row_index, column=2, value=time_label)
            if isinstance(cells, str):
                ws.cell(row=row_index, column=3, value=cells)
                ws.merge_cells(start_row=row_index, start_column=3, end_row=row_index, end_column=2 + len(CLASSES))
                continue
            for col_index, class_code in enumerate(CLASSES, start=3):
                if cells.get(class_code):
                    ws.cell(row=row_index, column=col_index, value=cells[class_code])
        ws.cell(row=2, column=1, value=day.upper())
        if len(slots) > 1:
            ws.merge_cells(start_row=2, start_column=1, end_row=len(slots) + 1, end_column=1)
        wb.save(Path(directory) / f'{day}.xlsx')


class TimetableDirMixin:
    """Fournit self.timetable_dir, un EDT factice isole par test."""

    def setUp(self):
        super().setUp()
        self.timetable_dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        write_timetable(self.timetable_dir)
        self.enterContext(override_settings(TIMETABLE_DIR=str(self.timetable_dir)))
        # Imports NCSS : jamais dans le vrai dossier uploads/ du backend.
        self.upload_dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(override_settings(NCSS_UPLOAD_DIR=self.upload_dir))


@override_settings(PASSWORD_HASHERS=FAST_HASHERS)
class ApiTestCase(TimetableDirMixin, TestCase):
    """Base des tests d'API : etat global remis a zero + helpers."""

    def setUp(self):
        super().setUp()
        # Le cache des permissions (60 s) et le rate-limit survivent au
        # rollback de la base : on les vide pour isoler chaque test.
        cache.clear()
        # « Aujourd'hui » fige apres octobre 2026 : tout le mois est revolu,
        # les resultats ne dependent pas de la date d'execution des tests.
        self.today = self.enterContext(mock.patch('accounts.attendance_analysis.today_local', return_value=TODAY))

    def make_user(self, username, role=None, *, superuser=False, schools=None, **extra):
        if superuser:
            return User.objects.create_superuser(username=username, password=PASSWORD, **extra)
        user = User.objects.create_user(username=username, password=PASSWORD, **extra)
        if role:
            user.groups.add(Group.objects.get_or_create(name=role)[0])
        if role in {'DRH', 'Proviseur'}:
            assigned_schools = (
                School.objects.values_list('pk', flat=True)
                if schools is None
                else School.objects.filter(code__in=schools).values_list('pk', flat=True)
            )
            UserSchool.objects.bulk_create([UserSchool(user=user, school_id=school_id) for school_id in assigned_schools])
        return user

    def login_as(self, role):
        user = self.make_user(f'user-{role.lower()}', role)
        self.client.force_login(user)
        return user

    def api(self, method, url, payload=None, **extra):
        kwargs = dict(extra)
        if payload is not None:
            kwargs['data'] = payload if isinstance(payload, (str, bytes)) else json.dumps(payload)
            kwargs['content_type'] = 'application/json'
        return getattr(self.client, method.lower())(url, **kwargs)

    def school(self, code='NCIL'):
        return School.objects.get(code=code)

    def make_staff(self, code, name, school='NCIL', **extra):
        return Staff.objects.create(staff_code=code, name=name, school=self.school(school), **extra)

    def make_permanents(self, rows, school='NCIL'):
        """Declare permanents les collaborateurs des lignes, sur leurs jours de cours.

        Les jours contractuels du permanent sont ceux de ses cours a l'EDT :
        on verifie sa presence et ses horaires d'arrivee/depart ces jours-la.
        """
        from accounts import employment

        for code, name, *_ in rows:
            days = course_days(name, school)
            if not days:
                continue
            person = Staff.objects.filter(staff_code=code).first() or self.make_staff(code, name, school)
            employment.set_employment(person, 'permanent', date(2000, 1, 1), work_days=days)

    # Classes qui testent les regles specifiques du permanent sur ses jours de cours.
    permanent_teachers = False

    def import_month(self, rows, department='NCIL', month_start='2026-10-01', filename='releve.xls', mode=None, permanent=None, personnel_type='collaborator'):
        if self.permanent_teachers if permanent is None else permanent:
            self.make_permanents(rows, department)
        month = month_start[5:7]
        headers = MONTH_HEADERS if month == '10' else [f'{month}-{day:02d}' for day in range(1, 29)]
        return self.api('post', '/api/rh/weekly-imports/', {
            'department': department,
            'filename': filename,
            'weekStart': month_start,
            'rows': [['Staff Code', 'Name', *headers], *rows],
            'personnelType': personnel_type,
            **({'mode': mode} if mode else {}),
        })


def course_days(name, school='NCIL'):
    """Jours ou l'EDT (de test) donne cours a ce nom : ['lundi', 'mardi']..."""
    from accounts import attendance_analysis as aa

    index = aa.build_timetable_index(school)
    names = aa.match_timetable_names([name], index).get(aa.norm_name(name), [])
    return [day for day in ('lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi') if aa.lessons_for_day(index, names, day)]


def permanents_on_course_days(rows, index):
    """Historique « permanent sur ses jours de cours » pour analyze_rows (tests purs)."""
    from accounts import attendance_analysis as aa

    matches = aa.match_timetable_names([row['name'] for row in rows], index)
    history = {}
    for row in rows:
        names = matches.get(aa.norm_name(row['name']), [])
        days = tuple(day for day in ('lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi') if aa.lessons_for_day(index, names, day))
        if days:
            history[row['code']] = [('2000-01-01', 'permanent', days)]
    return history


def month_row(code, name, scans_by_date=None, default=''):
    """Ligne de releve : scans_by_date = {'2026-10-05': '07:45\\n12:00'}.

    default : valeur des jours non precises (ex. '07:20' = present a l'heure).
    """
    scans_by_date = scans_by_date or {}
    cells = [scans_by_date.get(f'2026-10-{day:02d}', default) for day in range(1, 32)]
    return [code, name, *cells]


# Tous les lundis d'octobre 2026 (Ngantcha Alain y a cours).
MONDAYS = ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']
