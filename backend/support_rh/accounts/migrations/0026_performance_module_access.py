"""Module Performance (23/10/2026) : ouvert aux roles qui voient deja Collaborateurs."""
from django.db import migrations


def add_performance(apps, schema_editor):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    for access in RoleModuleAccess.objects.all():
        modules = list(access.modules or [])
        if 'collaborators' in modules and 'performance' not in modules:
            modules.insert(modules.index('collaborators') + 1, 'performance')
            access.modules = modules
            access.save(update_fields=['modules'])


def remove_performance(apps, schema_editor):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    for access in RoleModuleAccess.objects.all():
        if 'performance' in (access.modules or []):
            access.modules = [module for module in access.modules if module != 'performance']
            access.save(update_fields=['modules'])


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0025_everyone_vacataire_by_default'),
    ]

    operations = [
        migrations.RunPython(add_performance, remove_performance),
    ]
