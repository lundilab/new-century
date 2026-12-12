from datetime import date, time

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from accounts.departments import ensure_departments
from accounts.models import NcssDepartment, NcssPunch, School, Staff

DEMO_STAFF = (
    {
        'code': 'DEMO-NCIL-001',
        'name': 'Demo Teacher One',
        'class_name': '1A',
        'subject': 'Mathematics',
    },
    {
        'code': 'DEMO-NCIL-002',
        'name': 'Demo Teacher Two',
        'class_name': '2A',
        'subject': 'Science',
    },
)

DEMO_PUNCHES = {
    'DEMO-NCIL-001': (
        (date(2026, 11, 2), time(7, 28)),
        (date(2026, 11, 3), time(7, 34)),
        (date(2026, 11, 4), time(7, 26)),
    ),
    'DEMO-NCIL-002': (
        (date(2026, 11, 2), time(7, 31)),
        (date(2026, 11, 3), time(7, 25)),
        (date(2026, 11, 4), time(7, 38)),
    ),
}


class Command(BaseCommand):
    help = 'Ajoute des collaborateurs et pointages fictifs pour une démonstration.'

    @transaction.atomic
    def handle(self, *args, **options):
        ensure_departments(School)
        school = School.objects.get(code='NCIL')
        department, _ = NcssDepartment.objects.get_or_create(
            school=school,
            name='Demo Department (fictional)',
            defaults={
                'remote_id': 'DEMO-NCIL-COLLABORATOR',
                'personnel_type': 'collaborator',
            },
        )
        if department.remote_id != 'DEMO-NCIL-COLLABORATOR' or department.personnel_type != 'collaborator':
            raise CommandError('Le département de démonstration existant ne correspond pas aux données fictives attendues.')

        created_staff = 0
        created_punches = 0
        staff_by_code = {}
        for item in DEMO_STAFF:
            staff, was_created = Staff.objects.get_or_create(
                staff_code=item['code'],
                defaults={
                    'name': item['name'],
                    'school': school,
                    'ncss_department': department,
                    'class_name': item['class_name'],
                    'subject': item['subject'],
                },
            )
            if (
                staff.name != item['name']
                or staff.school_id != school.pk
                or staff.ncss_department_id != department.pk
            ):
                raise CommandError(f'Le code {item["code"]} est déjà utilisé par une fiche différente.')
            staff_by_code[item['code']] = staff
            created_staff += int(was_created)

        for staff_code, punches in DEMO_PUNCHES.items():
            staff = staff_by_code[staff_code]
            for punch_date, arrival in punches:
                punch, was_created = NcssPunch.objects.get_or_create(
                    staff=staff,
                    date=punch_date,
                    defaults={
                        'heure_arrivee': arrival,
                        'month': punch_date.strftime('%Y-%m'),
                        'month_id': 'DEMO-2026-11',
                    },
                )
                if (
                    punch.heure_arrivee != arrival
                    or punch.month != punch_date.strftime('%Y-%m')
                    or punch.month_id != 'DEMO-2026-11'
                ):
                    raise CommandError(f'Le pointage fictif {staff_code} du {punch_date} existe avec des valeurs différentes.')
                created_punches += int(was_created)

        self.stdout.write(self.style.SUCCESS(
            f'Données fictives prêtes : {created_staff} collaborateur(s) et '
            f'{created_punches} pointage(s) créés.'
        ))
