from django.db import migrations, models


def assign_staff_personnel_types(apps, schema_editor):
    Staff = apps.get_model('accounts', 'Staff')
    WeeklyImport = apps.get_model('accounts', 'WeeklyImport')
    db_alias = schema_editor.connection.alias
    category_by_staff = {}
    imports = WeeklyImport.objects.using(db_alias).filter(status='active').order_by('imported_at', 'pk')
    for report in imports.iterator():
        if not isinstance(report.rows, list):
            continue
        for row in report.rows:
            if isinstance(row, dict) and row.get('code'):
                category_by_staff[(report.school_id, row['code'])] = report.personnel_type

    for (school_id, staff_code), personnel_type in category_by_staff.items():
        Staff.objects.using(db_alias).filter(
            school_id=school_id, staff_code=staff_code,
        ).update(personnel_type=personnel_type)


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0031_weeklyimport_personnel_types'),
    ]

    operations = [
        migrations.AddField(
            model_name='staff',
            name='personnel_type',
            field=models.CharField(
                choices=[
                    ('collaborator', 'Collaborateur'),
                    ('administration', 'Administration'),
                    ('driver', 'Personnel chauffeur'),
                    ('cleaning', 'Personnel de nettoyage'),
                ],
                default='collaborator',
                max_length=20,
            ),
        ),
        migrations.RunPython(assign_staff_personnel_types, migrations.RunPython.noop),
    ]
