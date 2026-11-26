from django.db import migrations

ALIASES = {
    'NCILBS': 'NCBS',
    'NCILBS2': 'NCIIBS',
    'NCILBSII': 'NCIIBS',
}
CANONICAL_CODES = ('NCBS', 'NCIL', 'NCIIBS', 'NCILII')


def canonicalize_school_codes(apps, schema_editor):
    School = apps.get_model('accounts', 'School')
    UserSchool = apps.get_model('accounts', 'UserSchool')
    related_fields = [
        (model, field.name)
        for model in apps.get_models()
        for field in model._meta.fields
        if getattr(getattr(field, 'remote_field', None), 'model', None) == School
    ]

    for alias, canonical in ALIASES.items():
        old_school = School.objects.filter(code=alias).first()
        if old_school is None:
            continue

        canonical_school = School.objects.filter(code=canonical).first()
        if canonical_school is None:
            old_school.code = canonical
            old_school.name = canonical
            old_school.source_system = 'ncss'
            old_school.save()
            continue

        for model, field_name in related_fields:
            if model == School:
                continue
            old_links = model.objects.filter(**{f'{field_name}_id': old_school.pk})
            if model == UserSchool:
                for link in old_links:
                    if UserSchool.objects.filter(user_id=link.user_id, school_id=canonical_school.pk).exists():
                        link.delete()
                    else:
                        setattr(link, f'{field_name}_id', canonical_school.pk)
                        link.save(update_fields=[field_name])
            else:
                old_links.update(**{f'{field_name}_id': canonical_school.pk})

        old_school.delete()

    for school in School.objects.exclude(code__in=CANONICAL_CODES):
        UserSchool.objects.filter(school_id=school.pk).delete()
        linked_records = [
            model._meta.label
            for model, field_name in related_fields
            if model not in (School, UserSchool)
            and model.objects.filter(**{f'{field_name}_id': school.pk}).exists()
        ]
        if linked_records:
            raise RuntimeError(
                f'Cannot remove obsolete school {school.code}; linked records exist in: '
                f'{", ".join(sorted(set(linked_records)))}'
            )
        school.delete()

    defaults = {
        'NCBS': ('NCBS', 'Francais', 'Primaire'),
        'NCIL': ('NCIL', 'Anglais', 'Secondaire'),
        'NCIIBS': ('NCIIBS', 'Anglais', 'Primaire'),
        'NCILII': ('NCILII', '', ''),
    }
    for code, (name, language, level) in defaults.items():
        school, _ = School.objects.get_or_create(code=code, defaults={'name': name})
        school.name = name
        school.language = language
        school.level = level
        school.source_system = 'ncss'
        school.save(update_fields=['name', 'language', 'level', 'source_system'])


class Migration(migrations.Migration):
    dependencies = [
        ('accounts', '0035_ncss_checksum'),
    ]

    operations = [
        migrations.RunPython(canonicalize_school_codes, migrations.RunPython.noop),
    ]
