from django.db import migrations


ROLE_NAMES = ('Fondateur', 'DRH', 'Proviseur', 'Surveillant', 'Collaborateur', 'Admin')


def create_role_groups(apps, schema_editor):
    Group = apps.get_model('auth', 'Group')
    for role_name in ROLE_NAMES:
        Group.objects.using(schema_editor.connection.alias).get_or_create(name=role_name)


class Migration(migrations.Migration):
    initial = True

    dependencies = [
        ('auth', '0012_alter_user_first_name_max_length'),
    ]

    operations = [
        migrations.RunPython(create_role_groups, migrations.RunPython.noop),
    ]