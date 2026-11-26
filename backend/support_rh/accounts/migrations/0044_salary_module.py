"""Expose the empty Salary module to Founder and HR profiles."""
from django.db import migrations


ROLES = ('Fondateur', 'DRH')


def add_salary_module(apps, schema_editor):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    for access in RoleModuleAccess.objects.filter(role_name__in=ROLES):
        modules = list(access.modules or [])
        if 'salary' in modules:
            continue
        if 'bonuses' in modules:
            modules.insert(modules.index('bonuses'), 'salary')
        elif 'punctuality' in modules:
            modules.insert(modules.index('punctuality') + 1, 'salary')
        else:
            modules.append('salary')
        access.modules = modules
        access.save(update_fields=['modules'])


def remove_salary_module(apps, schema_editor):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    for access in RoleModuleAccess.objects.filter(role_name__in=ROLES):
        if 'salary' in (access.modules or []):
            access.modules = [module for module in access.modules if module != 'salary']
            access.save(update_fields=['modules'])


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0043_alter_staffbonus_bonus_type'),
    ]

    operations = [
        migrations.RunPython(add_salary_module, remove_salary_module),
    ]
