from django.db import migrations


ADD_TIMETABLE_MODULES = {
    'Fondateur': ['timetable'],
    'DRH': ['timetable'],
    'Proviseur': ['timetable'],
    'Surveillant': ['timetable'],
}


def add_timetable_modules(apps, schema_editor):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    database = schema_editor.connection.alias
    for role_name, modules in ADD_TIMETABLE_MODULES.items():
        access, _ = RoleModuleAccess.objects.using(database).get_or_create(
            role_name=role_name,
            defaults={'modules': []},
        )
        access.modules = list(dict.fromkeys([*access.modules, *modules]))
        access.save(update_fields=['modules'])


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0008_attendancecorrection_correction_import_date_idx_and_more'),
    ]

    operations = [
        migrations.RunPython(add_timetable_modules, migrations.RunPython.noop),
    ]
