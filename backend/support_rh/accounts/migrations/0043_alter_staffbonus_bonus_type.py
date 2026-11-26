from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0042_account_login_names'),
    ]

    operations = [
        migrations.AlterField(
            model_name='staffbonus',
            name='bonus_type',
            field=models.CharField(
                choices=[
                    ('PUNCTUALITY', 'Ponctualité'),
                    ('ATTENDANCE', 'Assiduité'),
                    ('PERFORMANCE', 'Performance'),
                    ('RESPONSIBILITY', 'Charges supplémentaires'),
                    ('DEVELOPMENT', 'Développement professionnel'),
                    ('TEAMWORK', 'Esprit d’équipe'),
                    ('SPECIAL', 'Prime exceptionnelle'),
                ],
                max_length=20,
            ),
        ),
    ]
