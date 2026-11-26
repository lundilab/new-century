from django.db import migrations


# Mode 100% import : aucune donnée métier prédéfinie.
# Les départements sont créés à la volée lors de l'import du relevé mensuel
# (POST /api/rh/weekly-imports/ -> get_or_create). Migration conservée vide
# pour ne pas casser la chaîne 0005 -> 0006 -> 0007.


def create_departments(apps, schema_editor):
    return None


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0005_weekly_modules'),
    ]

    operations = [
        migrations.RunPython(create_departments, migrations.RunPython.noop),
    ]