from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0062_salary_absence_divisor'),
    ]

    operations = [
        migrations.AddField(
            model_name='staff',
            name='is_hidden',
            field=models.BooleanField(default=False),
        ),
    ]
