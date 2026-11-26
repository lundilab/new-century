from django.db import migrations

from accounts.departments import ensure_departments


def seed_official_departments(apps, schema_editor):
    Department = apps.get_model("accounts", "Department")
    ensure_departments(Department)


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0010_weeklyimport_summary"),
    ]

    operations = [
        migrations.RunPython(seed_official_departments, migrations.RunPython.noop),
    ]
