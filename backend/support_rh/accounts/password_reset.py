"""« Mot de passe oublie » : demande au Fondateur, code provisoire a 4 chiffres.

Parcours :
1. Ecran de connexion -> « Mot de passe oublie ? » : l'utilisateur saisit son
   identifiant (et un message). Reponse identique que le compte existe ou non.
   Il recoit un lien « Suivre ma demande » (jeton secret, statut seulement).
2. Le Fondateur voit la demande (module Comptes) et l'accepte en definissant
   un code a 4 chiffres. Le code apparait sur le lien « Consulter ma demande »
   de l'appareil qui a fait la demande (decision du 23/10/2026) : le Fondateur
   doit donc verifier qui demande avant d'autoriser (adresse affichee).
3. Le titulaire se connecte avec ce code, puis doit choisir son propre mot de
   passe (mot de passe provisoire : API RH fermee tant qu'il ne l'a pas fait).

Un code de 4 chiffres est faible : il expire apres RESET_CODE_HOURS et il est
annule apres RESET_MAX_ATTEMPTS essais rates (il faut alors refaire une demande).
"""
import logging
import re
import secrets
from datetime import timedelta

from django.core.cache import cache
from django.db import transaction
from django.db.models import F
from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.http import require_GET, require_POST

from .login_names import accounts_with_login, login_name_of, school_codes_of
from .models import PasswordResetRequest
from .roles import role_for_user

logger = logging.getLogger(__name__)

RESET_CODE_HOURS = 48
RESET_MAX_ATTEMPTS = 5
# Anti abus : demandes par adresse IP et par heure.
RESET_REQUESTS_PER_HOUR = 5
CODE_PATTERN = re.compile(r'^\d{4}$')
SEQUENCES = '0123456789012', '9876543210987'
EXPIRED_MESSAGE = 'Code provisoire expiré ou annulé : refaites une demande « Mot de passe oublié ».'


def _views():
    from . import views  # import differe : views importe ce module pour la connexion
    return views


def is_weak_code(code):
    """0000, 1111… ou suite (1234, 4321, 7890) : trop faciles a deviner."""
    return len(set(code)) == 1 or any(code in sequence for sequence in SEQUENCES)


def generate_code():
    while True:
        code = f'{secrets.randbelow(10000):04d}'
        if not is_weak_code(code):
            return code


def _founder(request):
    """(utilisateur, None) si Fondateur connecte, sinon (None, reponse d'erreur)."""
    views = _views()
    if not request.user.is_authenticated:
        return None, views.error_response('Authentification requise.', 401)
    if role_for_user(request.user) != 'Fondateur':
        return None, views.error_response('Seul le Fondateur traite les demandes de mot de passe.', 403)
    return request.user, None


def _display_status(item):
    if item.status == 'approved' and item.code_expires_at and item.code_expires_at < timezone.now():
        return 'expired'
    return item.status


def matching_accounts(username, school=''):
    """Comptes designes par l'identifiant saisi (et l'ecole, si precisee)."""
    users = list(accounts_with_login(username).prefetch_related('schools_link__school'))
    if school:
        users = [user for user in users if not school_codes_of(user) or school in school_codes_of(user)]
    return users


def serialize_request(item):
    user = item.user
    # Identifiant partage, ecole non precisee : le Fondateur choisit le compte.
    candidates = [] if user or item.status != 'pending' else matching_accounts(item.username, item.school)
    return {
        'id': item.pk,
        'username': item.username,
        'school': item.school,
        'candidates': [
            {'id': other.pk, 'name': other.get_full_name() or login_name_of(other), 'role': role_for_user(other),
             'schools': sorted(school_codes_of(other)), 'active': other.is_active}
            for other in candidates
        ] if len(candidates) > 1 else [],
        'accountFound': user is not None,
        'name': (user.get_full_name() or user.get_username()) if user else '',
        'role': role_for_user(user) if user else None,
        'active': user.is_active if user else False,
        'message': item.message,
        'status': _display_status(item),
        'createdAt': item.created_at.isoformat(),
        'decidedBy': (item.decided_by.get_full_name() or item.decided_by.get_username()) if item.decided_by else '',
        'decidedAt': item.decided_at.isoformat() if item.decided_at else None,
        'decisionNote': item.decision_note,
        'codeExpiresAt': item.code_expires_at.isoformat() if item.code_expires_at else None,
        'ip': item.ip,
    }


@require_POST
def request_reset(request):
    """Demande anonyme depuis l'ecran de connexion."""
    views = _views()
    payload = views.read_json(request)
    if not isinstance(payload, dict):
        return views.error_response('Requête invalide.', 400)
    username = payload.get('username')
    message = payload.get('message', '')
    if not isinstance(username, str) or not username.strip() or len(username) > 150:
        return views.error_response('Indiquez votre identifiant.', 400)
    if not isinstance(message, str):
        return views.error_response('Message invalide.', 400)
    school = payload.get('school', '')
    if not isinstance(school, str):
        return views.error_response('École invalide.', 400)
    school = views.canonical_school_code(school.strip()) if school.strip() else ''
    username = username.strip()
    ip = views._client_ip(request)
    key = f'pwreset:ip:{ip}'
    count = cache.get(key, 0)
    if count >= RESET_REQUESTS_PER_HOUR:
        return views.error_response('Trop de demandes. Réessayez dans une heure ou adressez-vous directement au Fondateur.', 429)
    cache.set(key, count + 1, 3600)

    # Reponse identique que le compte existe, soit ambigu ou non : un
    # identifiant partage sans ecole est departage par le Fondateur.
    accounts = matching_accounts(username, school)
    user = accounts[0] if len(accounts) == 1 else None
    # Une seule demande en attente par identifiant (et ecole) : on renvoie son lien de suivi.
    existing = PasswordResetRequest.objects.filter(username__iexact=username, school=school, status='pending').first()
    if existing:
        if message.strip():
            existing.message = message.strip()[:300]
            existing.save(update_fields=['message'])
        item = existing
    else:
        item = PasswordResetRequest.objects.create(
            username=username[:150], school=school, user=user, message=message.strip()[:300],
            token=secrets.token_urlsafe(32), ip=ip[:64],
        )
    logger.info('Demande de mot de passe oublie pour %r (compte %s) depuis %s', username[:150], 'connu' if user else 'inconnu', ip)
    return JsonResponse({
        'token': item.token,
        'status': 'pending',
        'message': 'Demande transmise au Fondateur. Il vous communiquera un code provisoire à 4 chiffres.',
    }, status=201)


@require_GET
def reset_status(request):
    """Lien « Consulter ma demande » : statut, et le code une fois accepte."""
    views = _views()
    token = request.GET.get('token', '').strip()
    item = PasswordResetRequest.objects.filter(token=token).first() if token else None
    if item is None:
        return views.error_response('Demande introuvable.', 404)
    status = _display_status(item)
    return JsonResponse({
        'status': status,
        'username': item.username,
        'createdAt': item.created_at.isoformat(),
        'decidedAt': item.decided_at.isoformat() if item.decided_at else None,
        'note': item.decision_note if status == 'rejected' else '',
        'codeExpiresAt': item.code_expires_at.isoformat() if status == 'approved' and item.code_expires_at else None,
        # Visible tant que le code est valable ; efface des qu'il a servi.
        'code': item.code if status == 'approved' else '',
    })


@require_GET
def list_requests(request):
    _, error = _founder(request)
    if error:
        return error
    items = PasswordResetRequest.objects.select_related('user', 'decided_by')
    if request.GET.get('status', 'pending') == 'pending':
        items = items.filter(status='pending')
    else:
        items = items[:100]
    serialized = [serialize_request(item) for item in items]
    return JsonResponse({
        'requests': serialized,
        'pending': PasswordResetRequest.objects.filter(status='pending').count(),
    })


@require_POST
def approve_request(request, request_id):
    """Le Fondateur accepte : code a 4 chiffres (saisi ou genere), affiche une fois."""
    views = _views()
    founder, error = _founder(request)
    if error:
        return error
    payload = views.read_json(request)
    payload = payload if isinstance(payload, dict) else {}
    code = payload.get('code') or generate_code()
    if not isinstance(code, str) or not CODE_PATTERN.match(code):
        return views.error_response('Le code doit comporter exactement 4 chiffres.', 400)
    if is_weak_code(code):
        return views.error_response('Code trop facile à deviner (ex. 0000, 1234) : choisissez-en un autre.', 400)
    with transaction.atomic():
        item = PasswordResetRequest.objects.select_for_update(of=('self',)).select_related('user').filter(pk=request_id).first()
        if item is None:
            return views.error_response('Demande introuvable.', 404)
        if item.status != 'pending':
            return views.error_response('Cette demande a déjà été traitée.', 409)
        user = item.user
        if user is None:
            # Identifiant partage : le Fondateur designe le compte (userId).
            candidates = {other.pk: other for other in matching_accounts(item.username, item.school)}
            chosen = payload.get('userId')
            if len(candidates) > 1 and chosen not in candidates:
                return views.error_response('Plusieurs comptes portent cet identifiant : choisissez le compte concerné.', 400)
            user = candidates.get(chosen) if len(candidates) > 1 else None
            if user is None:
                return views.error_response('Aucun compte ne correspond à cet identifiant : refusez la demande.', 400)
            item.user = user
        if not user.is_active:
            return views.error_response('Ce compte est désactivé : réactivez-le d’abord dans Comptes.', 400)
        if user.is_superuser or role_for_user(user) == 'Fondateur':
            return views.error_response('Compte Fondateur : utilisez « manage.py changepassword » sur le serveur.', 400)
        user.set_password(code)
        user.save(update_fields=['password'])
        views.set_password_flag(user, True)
        now = timezone.now()
        item.status = 'approved'
        item.decided_by = founder
        item.decided_at = now
        item.code_expires_at = now + timedelta(hours=RESET_CODE_HOURS)
        item.code = code
        item.failed_attempts = 0
        item.save()
        # Les autres demandes encore ouvertes de ce compte sont closes.
        (PasswordResetRequest.objects.filter(user=user, status__in=('pending', 'approved'))
         .exclude(pk=item.pk).update(status='expired', code=''))
    views._reset_login_failures(login_name_of(user))
    logger.info('Code provisoire defini par %s pour %s', founder.get_username(), user.get_username())
    return JsonResponse({'request': serialize_request(item), 'code': code})


@require_POST
def reject_request(request, request_id):
    views = _views()
    founder, error = _founder(request)
    if error:
        return error
    payload = views.read_json(request)
    note = payload.get('note', '') if isinstance(payload, dict) else ''
    if not isinstance(note, str):
        return views.error_response('Motif invalide.', 400)
    with transaction.atomic():
        item = PasswordResetRequest.objects.select_for_update(of=('self',)).select_related('user').filter(pk=request_id).first()
        if item is None:
            return views.error_response('Demande introuvable.', 404)
        if item.status != 'pending':
            return views.error_response('Cette demande a déjà été traitée.', 409)
        item.status = 'rejected'
        item.decided_by = founder
        item.decided_at = timezone.now()
        item.decision_note = note.strip()[:300]
        item.save()
    logger.info('Demande de mot de passe de %r refusee par %s', item.username, founder.get_username())
    return JsonResponse({'request': serialize_request(item)})


# --- Connexion avec un code provisoire -------------------------------------

def active_reset(username, lock=False):
    items = PasswordResetRequest.objects.select_related('user')
    if lock:
        items = items.select_for_update(of=('self',))
    return items.filter(user__username=username, status='approved').order_by('-decided_at').first()


def expire(item):
    """Code expire ou trop d'essais : le code ne fonctionne plus."""
    with transaction.atomic():
        item.status = 'expired'
        item.code = ''
        item.save(update_fields=['status', 'code'])
        if item.user:
            item.user.set_unusable_password()
            item.user.save(update_fields=['password'])
    logger.warning('Code provisoire de %s annule (expire ou trop d’essais)', item.username)


def before_login(username):
    """Message d'erreur si le code provisoire du compte est expire, sinon None."""
    item = active_reset(username)
    if item and item.code_expires_at and item.code_expires_at < timezone.now():
        expire(item)
        return EXPIRED_MESSAGE
    return None


def after_failed_login(username):
    """Compte les essais rates sur un code provisoire ; l'annule au-dela du seuil.

    Increment atomique sous verrou : des essais envoyes en parallele sont tous
    comptes (sinon un code a 4 chiffres pourrait etre essaye bien plus de
    RESET_MAX_ATTEMPTS fois).
    """
    with transaction.atomic():
        item = active_reset(username, lock=True)
        if item is None:
            return None
        PasswordResetRequest.objects.filter(pk=item.pk).update(failed_attempts=F('failed_attempts') + 1)
        item.refresh_from_db(fields=['failed_attempts'])
        if item.failed_attempts >= RESET_MAX_ATTEMPTS:
            expire(item)
            return EXPIRED_MESSAGE
    return None


def after_successful_login(user):
    PasswordResetRequest.objects.filter(user=user, status='approved').update(status='used', code='')
