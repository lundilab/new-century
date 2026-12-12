from django.db import migrations, models


def enable_existing_ncil_deduction(apps, schema_editor):
    School = apps.get_model('accounts', 'School')
    School.objects.using(schema_editor.connection.alias).filter(code='NCIL').update(
        salary_deduction_enabled=True,
    )


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0059_bank_account_and_arrears'),
    ]

    operations = [
        migrations.AddField(
            model_name='school',
            name='salary_deduction_enabled',
            field=models.BooleanField(default=False),
        ),
        migrations.RunPython(enable_existing_ncil_deduction, migrations.RunPython.noop),
    ]
