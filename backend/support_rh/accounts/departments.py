"""Les quatre écoles canoniques partagées par l'application RH et NCSS."""

DEPARTMENTS = (
    {
        "code": "NCBS",
        "name": "NCBS",
        "language": "Francais",
        "level": "Primaire",
    },
    {
        "code": "NCIIBS",
        "name": "NCIIBS",
        "language": "Anglais",
        "level": "Primaire",
    },
    {
        "code": "NCILII",
        "name": "NCILII",
        "language": "",
        "level": "",
    },
    {
        "code": "NCIL",
        "name": "NCIL",
        "language": "Anglais",
        "level": "Secondaire",
    },
)

DEPARTMENT_CODES = frozenset(item["code"] for item in DEPARTMENTS)


def ensure_departments(Department):
    """Crée les écoles canoniques manquantes. Retourne le nombre créé."""
    created = 0
    has_source_system = any(field.name == "source_system" for field in Department._meta.fields)
    for item in DEPARTMENTS:
        defaults = {
            "name": item["name"],
            "language": item["language"],
            "level": item["level"],
        }
        if has_source_system:
            defaults["source_system"] = "ncss"
        _, was_created = Department.objects.get_or_create(
            code=item["code"],
            defaults=defaults,
        )
        if was_created:
            created += 1
    return created
