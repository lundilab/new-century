"""Migration multi-ecoles (validee) : Department->School, StaffMember->Staff.

Renommages Django natifs (donnees preservees) + creation UserSchool.
"""
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0011_seed_official_departments"),
    ]

    operations = [
        migrations.RemoveIndex(model_name="staffmember", name="staff_dept_active_idx"),
        migrations.RemoveIndex(model_name="staffmember", name="staff_active_name_idx"),
        migrations.RemoveIndex(model_name="weeklyimport", name="weekly_week_start_idx"),
        migrations.RenameModel(old_name="Department", new_name="School"),
        migrations.RenameModel(old_name="StaffMember", new_name="Staff"),
        migrations.RenameField(model_name="staff", old_name="code", new_name="staff_code"),
        migrations.RenameField(model_name="staff", old_name="active", new_name="is_active"),
        migrations.RenameField(model_name="staff", old_name="department", new_name="school"),
        migrations.CreateModel(
            name="UserSchool",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("school", models.ForeignKey(on_delete=models.CASCADE, related_name="users_link", to="accounts.school")),
                ("user", models.ForeignKey(on_delete=models.CASCADE, related_name="schools_link", to="auth.user")),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("user", "school"), name="uniq_user_school")]},
        ),
    ]
