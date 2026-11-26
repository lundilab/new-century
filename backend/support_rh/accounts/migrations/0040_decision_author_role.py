"""Rôle de l'auteur d'une décision d'irrégularité (05/11/2026).

Les décisions déjà prises reçoivent le rôle actuel de leur auteur (seule
information disponible) ; les nouvelles enregistrent le rôle au moment de
la décision.
"""
from django.db import migrations, models

ROLES = ('Fondateur', 'DRH', 'Proviseur', 'Surveillant', 'Collaborateur', 'Admin')


def _role(user):
    if user.is_superuser:
        return 'Fondateur'
    names = [name for name in user.groups.values_list('name', flat=True) if name in ROLES]
    return names[0] if len(names) == 1 else ''


def fill_roles(apps, schema_editor):
    AttendanceCorrection = apps.get_model('accounts', 'AttendanceCorrection')
    DecisionLog = apps.get_model('accounts', 'DecisionLog')
    cache = {}
    for model, field, user_field in ((AttendanceCorrection, 'updated_by_role', 'updated_by'), (DecisionLog, 'decided_by_role', 'decided_by')):
        for item in model.objects.filter(**{field: ''}).select_related(user_field):
            user = getattr(item, user_field)
            if user.pk not in cache:
                cache[user.pk] = _role(user)
            setattr(item, field, cache[user.pk])
            item.save(update_fields=[field])


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0039_followup_module'),
    ]

    operations = [
        migrations.AddField(
            model_name='attendancecorrection',
            name='updated_by_role',
            field=models.CharField(blank=True, default='', max_length=40),
        ),
        migrations.AddField(
            model_name='decisionlog',
            name='decided_by_role',
            field=models.CharField(blank=True, default='', max_length=40),
        ),
        migrations.RunPython(fill_roles, migrations.RunPython.noop),
    ]
