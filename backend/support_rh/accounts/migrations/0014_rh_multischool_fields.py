"""Champs multi-ecoles valides : month, PunchRecord, Irregularity, Bonus..."""
from datetime import date

from django.db import migrations, models


def backfill_import_fields(apps, schema_editor):
    WeeklyImport = apps.get_model("accounts", "WeeklyImport")
    # order_by() : l'ordering historique reference encore department__code.
    for imp in WeeklyImport.objects.order_by():
        changed = False
        if not imp.month and imp.week_start:
            imp.month = imp.week_start.strftime("%Y-%m")
            changed = True
        if not imp.filename and imp.original_filename:
            imp.filename = imp.original_filename
            changed = True
        if not imp.raw_payload and imp.rows:
            imp.raw_payload = imp.rows
            changed = True
        if changed:
            imp.save(update_fields=["month", "filename", "raw_payload"])


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0013_alter_school_language_alter_school_level_and_more"),
    ]

    operations = [
        migrations.RemoveConstraint(model_name="weeklyimport", name="unique_weekly_import_per_department"),
        migrations.SeparateDatabaseAndState(
            database_operations=[
                migrations.RunSQL(
                    "ALTER TABLE accounts_weeklyimport RENAME COLUMN department_id TO school_id",
                    reverse_sql="ALTER TABLE accounts_weeklyimport RENAME COLUMN school_id TO department_id",
                ),
            ],
            state_operations=[
                migrations.RenameField(model_name="weeklyimport", old_name="department", new_name="school"),
            ],
        ),
        migrations.AddField(model_name="weeklyimport", name="month", field=models.CharField(default="", max_length=7)),
        migrations.AddField(model_name="weeklyimport", name="filename", field=models.CharField(default="", max_length=255)),
        migrations.AddField(model_name="weeklyimport", name="status", field=models.CharField(choices=[("active", "Active"), ("replaced", "Remplacee")], default="active", max_length=10)),
        migrations.AddField(model_name="weeklyimport", name="raw_payload", field=models.JSONField(blank=True, default=list)),
        migrations.AddField(model_name="weeklyimport", name="is_readonly", field=models.BooleanField(default=True)),
        migrations.AddField(model_name="weeklyimport", name="version", field=models.PositiveIntegerField(default=1)),
        migrations.AlterField(model_name="weeklyimport", name="week_start", field=models.DateField(blank=True, null=True)),
        migrations.RunPython(backfill_import_fields, migrations.RunPython.noop),
        migrations.CreateModel(
            name="PunchRecord",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("date", models.DateField()),
                ("check_in", models.TimeField(blank=True, null=True)),
                ("check_out", models.TimeField(blank=True, null=True)),
                ("source_import", models.ForeignKey(on_delete=models.CASCADE, related_name="punches", to="accounts.weeklyimport")),
                ("staff", models.ForeignKey(on_delete=models.CASCADE, related_name="punches", to="accounts.staff")),
            ],
            options={
                "constraints": [models.UniqueConstraint(fields=("staff", "date", "source_import"), name="uniq_punch")],
                "indexes": [models.Index(fields=["date"], name="punch_date_idx")],
            },
        ),
        migrations.CreateModel(
            name="Irregularity",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("date", models.DateField()),
                ("type", models.CharField(choices=[("late", "Retard"), ("absent", "Absence"), ("early_leave", "Depart anticipe"), ("missing_punch", "Oubli de pointage")], max_length=15)),
                ("status", models.CharField(choices=[("pending", "En attente"), ("justified", "Justifiee"), ("unjustified", "Non justifiee")], default="pending", max_length=12)),
                ("comment", models.CharField(blank=True, max_length=500)),
                ("reviewed_by", models.ForeignKey(blank=True, null=True, on_delete=models.SET_NULL, to="auth.user")),
                ("staff", models.ForeignKey(on_delete=models.PROTECT, related_name="irregularities", to="accounts.staff")),
            ],
            options={"ordering": ["date", "staff__name"]},
        ),
        migrations.CreateModel(
            name="Bonus",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("month", models.CharField(default="", max_length=7)),
                ("amount", models.DecimalField(decimal_places=2, max_digits=12)),
                ("computed_from", models.JSONField(blank=True, default=dict)),
                ("status", models.CharField(default="pending", max_length=12)),
                ("staff", models.ForeignKey(on_delete=models.CASCADE, related_name="computed_bonuses", to="accounts.staff")),
            ],
        ),
        migrations.AddField(
            model_name="attendancecorrection",
            name="staff",
            field=models.ForeignKey(blank=True, null=True, on_delete=models.PROTECT, related_name="attendance_corrections_alias", to="accounts.staff"),
        ),
        migrations.AddField(
            model_name="punctualitypolicy",
            name="school",
            field=models.ForeignKey(blank=True, null=True, on_delete=models.SET_NULL, related_name="policies", to="accounts.school"),
        ),
        migrations.AddField(
            model_name="punctualitypolicy",
            name="late_threshold_minutes",
            field=models.PositiveSmallIntegerField(default=0),
        ),
        migrations.AddField(
            model_name="punctualitypolicy",
            name="effective_from",
            field=models.DateField(default=date.today),
        ),
        migrations.AddField(
            model_name="punctualitypolicy",
            name="version",
            field=models.PositiveIntegerField(default=1),
        ),
        migrations.AddConstraint(
            model_name="weeklyimport",
            constraint=models.UniqueConstraint(fields=("school", "week_start"), name="unique_weekly_import_per_department"),
        ),
        migrations.AddConstraint(
            model_name="weeklyimport",
            constraint=models.UniqueConstraint(fields=("school", "month", "version"), name="uniq_school_month_version"),
        ),
    ]
