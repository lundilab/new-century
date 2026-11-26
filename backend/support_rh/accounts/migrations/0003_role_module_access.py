from django.db import migrations, models


DEFAULT_MODULES = {
    'Fondateur': ['overview', 'collaborators', 'attendance', 'irregularities', 'punctuality', 'bonuses', 'reports', 'access', 'accounts'],
    'DRH': ['overview', 'collaborators', 'attendance', 'irregularities', 'punctuality', 'bonuses', 'reports'],
    'Proviseur': ['overview', 'collaborators', 'attendance', 'irregularities', 'punctuality'],
    'Surveillant': ['overview', 'attendance', 'irregularities'],
    'Collaborateur': ['overview'],
    'Admin': ['overview', 'accounts'],
}


def create_default_role_access(apps, schema_editor):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    database = schema_editor.connection.alias
    for role_name, modules in DEFAULT_MODULES.items():
        RoleModuleAccess.objects.using(database).get_or_create(
            role_name=role_name,
            defaults={'modules': modules},
        )


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0002_collaborator_group'),
    ]

    operations = [
        migrations.CreateModel(
            name='RoleModuleAccess',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('role_name', models.CharField(max_length=40, unique=True)),
                ('modules', models.JSONField(default=list)),
            ],
            options={'ordering': ['role_name']},
        ),
        migrations.RunPython(create_default_role_access, migrations.RunPython.noop),
    ]