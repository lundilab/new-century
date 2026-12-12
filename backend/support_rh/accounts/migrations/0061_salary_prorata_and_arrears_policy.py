from django.db import migrations, models


def copy_existing_salary_bases(apps, schema_editor):
    MonthlySalary = apps.get_model('accounts', 'MonthlySalary')
    alias = schema_editor.connection.alias
    for salary in MonthlySalary.objects.using(alias).filter(base_amount__isnull=True).iterator():
        salary.base_amount = salary.amount
        salary.save(update_fields=['base_amount'])


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0060_school_salary_deduction'),
    ]

    operations = [
        migrations.AddField(
            model_name='school',
            name='salary_prorata_enabled',
            field=models.BooleanField(default=True),
        ),
        migrations.AddField(
            model_name='school',
            name='salary_arrears_enabled',
            field=models.BooleanField(default=True),
        ),
        migrations.AddField(
            model_name='monthlysalary',
            name='base_amount',
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=12, null=True),
        ),
        migrations.RunPython(copy_existing_salary_bases, migrations.RunPython.noop),
    ]
