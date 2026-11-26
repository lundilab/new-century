"""Identifiants de connexion partages entre ecoles.

Un meme identifiant (ex. « proviseur ») peut servir a plusieurs comptes s'ils
sont rattaches a des ecoles differentes : le proviseur de NCIL et celui de
NCILII se connectent tous deux avec « proviseur ». Un compte sans ecole
attribuee (Fondateur : toutes les ecoles) garde un identifiant unique.

Django impose un User.username unique : il devient une cle interne
(« proviseur », ou « proviseur@NCILII » si « proviseur » est deja pris),
jamais affichee ni saisie. L'identifiant saisi est AccountLogin.login_name.
"""
from django.contrib.auth.models import User
from django.db.models import Q

from .models import AccountLogin


def login_name_of(user):
    identity = getattr(user, 'login_identity', None) if user.pk else None
    try:
        return identity.login_name if identity else user.get_username()
    except AccountLogin.DoesNotExist:
        return user.get_username()


def set_login_name(user, login_name):
    AccountLogin.objects.update_or_create(user=user, defaults={'login_name': login_name})


def accounts_with_login(login_name):
    """Comptes portant cet identifiant (casse ignoree). Un compte sans
    identifiant enregistre (cree hors de l'application) se connecte avec son
    nom d'utilisateur."""
    return User.objects.filter(
        Q(login_identity__login_name__iexact=login_name)
        | Q(login_identity__isnull=True, username__iexact=login_name)
    ).distinct()


def school_codes_of(user):
    return {link.school.code for link in user.schools_link.select_related('school')}


def login_conflict(login_name, school_codes, exclude_pk=None):
    """Message d'erreur si l'identifiant ne peut pas etre attribue, sinon None.

    Autorise : memes identifiants, ecoles toutes differentes. Refuse : une
    ecole en commun, ou un des comptes sans ecole (acces a toutes les ecoles).
    """
    codes = set(school_codes or [])
    others = accounts_with_login(login_name)
    if exclude_pk is not None:
        others = others.exclude(pk=exclude_pk)
    for other in others.prefetch_related('schools_link__school'):
        other_codes = school_codes_of(other)
        if not codes or not other_codes:
            return (f'L’identifiant « {login_name} » est déjà utilisé. Il ne peut être partagé qu’entre comptes '
                    'rattachés à des écoles différentes (un compte sans école a accès à toutes les écoles).')
        common = codes & other_codes
        if common:
            return (f'L’identifiant « {login_name} » est déjà utilisé à {", ".join(sorted(common))}. '
                    'Un même identifiant n’est possible que pour des écoles différentes.')
    return None


def internal_username(login_name, school_codes, exclude_pk=None):
    """Cle interne unique : l'identifiant lui-meme s'il est libre, sinon
    « identifiant@ECOLE » (suffixe numerique en dernier recours)."""
    taken = User.objects.all() if exclude_pk is None else User.objects.exclude(pk=exclude_pk)
    if not taken.filter(username__iexact=login_name).exists():
        return login_name
    suffix = '-'.join(sorted(school_codes or [])) or 'compte'
    base = f'{login_name[:150 - len(suffix) - 4]}@{suffix}'
    candidate, number = base, 2
    while taken.filter(username__iexact=candidate).exists():
        candidate = f'{base}-{number}'
        number += 1
    return candidate
