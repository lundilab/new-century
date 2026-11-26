from django.db import migrations


ALIASES = {
    'NCIL2': 'NCILII',
    'NC2BS': 'NCIIBS',
    'NCILBS': 'NCBS',
    'NCILBS2': 'NCIIBS',
    'NCILBSII': 'NCIIBS',
}
CANONICAL_CODES = ('NCIL', 'NCILII', 'NCBS', 'NCIIBS')


def canonicalize_school_aliases(apps, schema_editor):
    School = apps.get_model('accounts', 'School')
    UserSchool = apps.get_model('accounts', 'UserSchool')
    references = [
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

        for model, field_name in references:
            if model == School:
                continue
            old_rows = model.objects.filter(**{f'{field_name}_id': old_school.pk})
            if model == UserSchool:
                for row in old_rows:
                    if UserSchool.objects.filter(
                        user_id=row.user_id,
                        school_id=canonical_school.pk,
                    ).exists():
                        row.delete()
                    else:
                        setattr(row, f'{field_name}_id', canonical_school.pk)
                        row.save(update_fields=[field_name])
            else:
                old_rows.update(**{f'{field_name}_id': canonical_school.pk})
        old_school.delete()

    for school in School.objects.exclude(code__in=CANONICAL_CODES):
        UserSchool.objects.filter(school_id=school.pk).delete()
        linked_models = sorted({
            model._meta.label
            for model, field_name in references
            if model not in (School, UserSchool)
            and model.objects.filter(**{f'{field_name}_id': school.pk}).exists()
        })
        if linked_models:
            raise RuntimeError(
                f'Cannot remove obsolete school {school.code}; linked records exist in: '
                f'{", ".join(linked_models)}'
            )
        school.delete()

    defaults = {
        'NCIL': ('NCIL', 'Anglais', 'Secondaire'),
        'NCILII': ('NCILII', '', ''),
        'NCBS': ('NCBS', 'Francais', 'Primaire'),
        'NCIIBS': ('NCIIBS', 'Anglais', 'Primaire'),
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
        ('accounts', '0036_canonical_school_codes'),
    ]

    operations = [
        migrations.RunPython(canonicalize_school_aliases, migrations.RunPython.noop),
    ]
