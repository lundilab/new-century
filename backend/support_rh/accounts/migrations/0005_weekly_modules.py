from django.db import migrations


DEFAULT_MODULES = {
    'Fondateur': ['overview', 'collaborators', 'attendance', 'irregularities', 'punctuality', 'bonuses', 'reports', 'access', 'accounts'],
    'DRH': ['overview', 'collaborators', 'attendance', 'irregularities', 'punctuality', 'bonuses', 'reports'],
    'Proviseur': ['overview', 'collaborators', 'attendance', 'irregularities', 'punctuality'],
    'Surveillant': ['overview', 'attendance', 'irregularities'],
    'Collaborateur': ['overview'],
    'Admin': ['overview', 'accounts'],
}


def update_role_modules(apps, schema_editor):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    database = schema_editor.connection.alias
    for role_name, modules in DEFAULT_MODULES.items():
        RoleModuleAccess.objects.using(database).get_or_create(
            role_name=role_name,
            defaults={'modules': modules},
        )
        if role_name == 'Fondateur':
            access = RoleModuleAccess.objects.using(database).get(role_name=role_name)
            access.modules = list(dict.fromkeys([*access.modules, *modules]))
            access.save(update_fields=['modules'])


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0004_department_punctualitypolicy_staffmember_staffbonus_and_more'),
    ]

    operations = [
        migrations.RunPython(update_role_modules, migrations.RunPython.noop),
    ]