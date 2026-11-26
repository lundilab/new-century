from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0030_weeklyimport_personnel_type'),
    ]

    operations = [
        migrations.AlterField(
            model_name='weeklyimport',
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
    ]
