from django.db import migrations, models
import django.core.validators


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0048_optional_payroll_rate_revision_note'),
    ]

    operations = [
        migrations.RenameField(
            model_name='monthlysalary',
            old_name='session_count',
            new_name='worked_hours',
        ),
        migrations.AlterField(
            model_name='monthlysalary',
            name='amount',
            field=models.DecimalField(
                decimal_places=2,
                max_digits=12,
                validators=[django.core.validators.MinValueValidator(0)],
            ),
        ),
    ]
