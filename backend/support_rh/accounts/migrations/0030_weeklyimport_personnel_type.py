from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0029_shared_cache_table'),
    ]

    operations = [
        migrations.RemoveConstraint(
            model_name='weeklyimport',
            name='uniq_active_import_per_school_month',
        ),
        migrations.RemoveConstraint(
            model_name='weeklyimport',
            name='uniq_school_month_version',
        ),
        migrations.AddField(
            model_name='weeklyimport',
            name='personnel_type',
            field=models.CharField(
                choices=[('collaborator', 'Collaborateur'), ('administration', 'Administration')],
                default='collaborator',
                max_length=20,
            ),
        ),
        migrations.AddConstraint(
            model_name='weeklyimport',
            constraint=models.UniqueConstraint(
                condition=models.Q(('status', 'active')),
                fields=('school', 'month', 'personnel_type'),
                name='uniq_active_import_per_school_month_type',
            ),
        ),
        migrations.AddConstraint(
            model_name='weeklyimport',
            constraint=models.UniqueConstraint(
                fields=('school', 'month', 'personnel_type', 'version'),
                name='uniq_school_month_type_version',
            ),
        ),
    ]
