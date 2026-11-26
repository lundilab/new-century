"""Isolation multi-ecoles : ecoles visibles, filtrage, permissions."""
SCHOOL_FORBIDDEN = "Cette école ne vous est pas attribuée."
SCHOOL_UNKNOWN = "École inconnue : choisissez NCBS, NCIL, NCIIBS ou NCILII."

SCHOOL_CODE_ALIASES = {
    "NCILBS": "NCBS",
    "NC2BS": "NCIIBS",
    "NCILBS2": "NCIIBS",
    "NCILBSII": "NCIIBS",
    # Anciennes variantes : NCIL2 est la même école que NCILII.
    "NCIL2": "NCILII",
}


def canonical_school_code(code):
    """Convertit les anciens codes d'école vers le code canonique NCSS."""
    normalized = str(code or "").strip().upper()
    return SCHOOL_CODE_ALIASES.get(normalized, normalized)


def allowed_school_codes(user):
    """Codes des ecoles accessibles, ou None si l'utilisateur les voit toutes.

    Fondateur / superuser : toutes. DRH et Proviseur sans attribution : aucune.
    Les autres roles sans attribution gardent l'acces historique a toutes les ecoles.
    """
    from .roles import role_for_user

    if not user.is_authenticated:
        return set()
    role = role_for_user(user)
    if user.is_superuser or role == "Fondateur":
        return None
    codes = {
        canonical_school_code(code)
        for code in user.schools_link.values_list("school__code", flat=True)
    }
    if not codes and role in {"DRH", "Proviseur"}:
        return set()
    return codes or None


def can_access_school(user, code):
    allowed = allowed_school_codes(user)
    return allowed is None or canonical_school_code(code) in allowed


def scope_by_school(queryset, user, field="school__code"):
    """Restreint un queryset aux ecoles accessibles (inchange si acces total)."""
    allowed = allowed_school_codes(user)
    return queryset if allowed is None else queryset.filter(**{f"{field}__in": allowed})


def resolve_school(user, code):
    """Ecole designee par son code, si l'utilisateur y a acces.

    Retourne (ecole, None) ou (None, reponse JSON 400 / 403). Point de
    controle unique des vues qui recoivent ?school= : le refus ne depend pas
    du seul middleware.
    """
    from django.http import JsonResponse

    from .departments import DEPARTMENT_CODES
    from .models import School

    code = canonical_school_code(code)
    school = School.objects.filter(code=code, code__in=DEPARTMENT_CODES).first() if code else None
    if school is None:
        return None, JsonResponse({"error": SCHOOL_UNKNOWN}, status=400)
    if not can_access_school(user, school.code):
        return None, JsonResponse({"error": SCHOOL_FORBIDDEN}, status=403)
    return school, None
