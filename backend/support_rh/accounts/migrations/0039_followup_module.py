"""Module Suivi (05/11/2026) : ajoute aux modules deja enregistres des profils Fondateur, DRH et Proviseur."""
from django.db import migrations

ROLES = ('Fondateur', 'DRH', 'Proviseur')


def add_followup(apps, schema_editor):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    for access in RoleModuleAccess.objects.filter(role_name__in=ROLES):
        modules = list(access.modules or [])
        if 'followup' in modules:
            continue
        anchor = next((module for module in ('reports', 'punctuality') if module in modules), None)
        modules.insert(modules.index(anchor) + 1 if anchor else len(modules), 'followup')
        access.modules = modules
        access.save(update_fields=['modules'])


def remove_followup(apps, schema_editor):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    for access in RoleModuleAccess.objects.all():
        if 'followup' in (access.modules or []):
            access.modules = [module for module in access.modules if module != 'followup']
            access.save(update_fields=['modules'])


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0038_report_special_days'),
    ]

    operations = [
        migrations.RunPython(add_followup, remove_followup),
    ]
