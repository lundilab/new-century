"""Module Video assistance (27/10/2026) : remplace le module Performance (meme place, memes roles)."""
from django.db import migrations


def _rename(apps, old, new):
    RoleModuleAccess = apps.get_model('accounts', 'RoleModuleAccess')
    for access in RoleModuleAccess.objects.all():
        modules = list(access.modules or [])
        if old in modules:
            modules = [module for module in modules if module != new]
            modules[modules.index(old)] = new
            access.modules = modules
            access.save(update_fields=['modules'])


def performance_to_video(apps, schema_editor):
    _rename(apps, 'performance', 'video')


def video_to_performance(apps, schema_editor):
    _rename(apps, 'video', 'performance')


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0032_staff_personnel_type'),
    ]

    operations = [
        migrations.RunPython(performance_to_video, video_to_performance),
    ]
