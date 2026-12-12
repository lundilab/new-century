from django.db import migrations, models


PERSONNEL_TYPE_CHOICES = [
    ('collaborator', 'Collaborateur'),
    ('aide', 'Aide'),
    ('administration', 'Administration'),
    ('driver', 'Personnel chauffeur'),
    ('cleaning', 'Service d’entretien'),
]


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0064_school_salary_absence_divisors'),
    ]

    operations = [
        migrations.AlterField(
            model_name='staff',
            name='personnel_type',
            field=models.CharField(choices=PERSONNEL_TYPE_CHOICES, default='collaborator', max_length=20),
        ),
        migrations.AlterField(
            model_name='ncssdepartment',
            name='personnel_type',
            field=models.CharField(choices=PERSONNEL_TYPE_CHOICES, max_length=20),
        ),
        migrations.AlterField(
            model_name='weeklyimport',
            name='personnel_type',
            field=models.CharField(choices=PERSONNEL_TYPE_CHOICES, default='collaborator', max_length=20),
        ),
        migrations.AlterField(
            model_name='defaultsalary',
            name='personnel_type',
            field=models.CharField(choices=PERSONNEL_TYPE_CHOICES, max_length=20),
        ),
    ]
