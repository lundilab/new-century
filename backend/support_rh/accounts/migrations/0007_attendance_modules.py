from django.db import migrations


ADDITIONAL_MODULES = {
    'Fondateur': ['irregularities', 'punctuality', 'bonuses'],
    'DRH': ['irregularities', 'punctuality', 'bonuses'],
    'Proviseur': ['irregularities', 'punctuality'],
    'Surveillant': ['irregularities'],
}


def add_attendance_modules(apps, schema_editor):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    database = schema_editor.connection.alias
    for role_name, modules in ADDITIONAL_MODULES.items():
        access, _ = RoleModuleAccess.objects.using(database).get_or_create(
            role_name=role_name,
            defaults={'modules': []},
        )
        access.modules = list(dict.fromkeys([*access.modules, *modules]))
        access.save(update_fields=['modules'])


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0006_seed_departments'),
    ]

    operations = [
        migrations.RunPython(add_attendance_modules, migrations.RunPython.noop),
    ]