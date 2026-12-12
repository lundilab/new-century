import hashlib
import json
import logging
import re
import time
import unicodedata
from datetime import date, datetime, timedelta
from datetime import time as dt_time
from decimal import Decimal, InvalidOperation

from django.contrib.auth import authenticate, login, logout, update_session_auth_hash
from django.contrib.auth.models import Group, User
from django.contrib.auth.password_validation import validate_password
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.db.models import Count, Q, Sum
from django.http import JsonResponse
from django.middleware.csrf import get_token
from django.utils import timezone
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from .employment import display_employment
from .login_names import accounts_with_login, internal_username, login_conflict, login_name_of, school_codes_of, set_login_name
from .models import (
    AccountSecurity,
    AttendanceCorrection,
    DecisionLog,
    Department,
    PunctualityPolicy,
    RoleModuleAccess,
    StaffBonus,
    StaffMember,
    UserSchool,
    WeeklyImport,
)
from .roles import ROLE_PERMISSIONS, role_for_user
from .schools import (
    SCHOOL_FORBIDDEN,
    allowed_school_codes,
    can_access_school,
    canonical_school_code,
    scope_by_school,
)

VALID_MODULES = {module for role in ROLE_PERMISSIONS.values() for module in role['views']}
FOUNDER_REQUIRED_MODULES = {'overview', 'access', 'accounts'}
SCHOOL_ASSIGNMENT_REQUIRED_ROLES = {'DRH', 'Proviseur'}
# Aucune donnée métier prédéfinie : tout vient des fichiers mensuels importés.
# Les départements sont créés à l'import (get_or_create) et affichés depuis la DB.
DATE_HEADER = re.compile(r'^(\d{1,2})[-/](\d{1,2})(?:[-/](\d{2,4}))?$')
TIME_VALUE = re.compile(r'^(\d{1,2}):(\d{2})$')
SCAN_SEPARATOR = re.compile(r'(?:<br\s*/?>|&nbsp;|[\s,;])+', re.IGNORECASE)
# En-tetes acceptes pour les deux premieres colonnes du releve : export
# anglais de la pointeuse (« Staff Code », « Name ») ou francais
# (« Code du personnel », « Nom »).
STAFF_CODE_HEADERS = {'staff code', 'code du personnel', 'code personnel', 'code', 'matricule', 'id'}
STAFF_CODE_MAX = StaffMember._meta.get_field('staff_code').max_length
STAFF_NAME_MAX = StaffMember._meta.get_field('name').max_length
STAFF_NAME_HEADERS = {'name', 'nom', 'nom et prenom', 'nom prenom', 'nom complet', 'full name'}


def _header_key(value):
    text = unicodedata.normalize('NFKD', str(value or ''))
    text = ''.join(char for char in text if not unicodedata.combining(char)).lower()
    return re.sub(r'[^a-z0-9]+', ' ', text).strip()


def is_punch_header(header):
    return (isinstance(header, list) and len(header) >= 3
            and _header_key(header[0]) in STAFF_CODE_HEADERS and _header_key(header[1]) in STAFF_NAME_HEADERS)

logger = logging.getLogger(__name__)

# Limiteur anti force brute de la connexion : seuls les ECHECS comptent, par
# identifiant et par adresse IP ; un succes remet le compteur de l'identifiant
# a zero. Compteurs dans le cache partage (table PostgreSQL, voir CACHES) :
# la limite vaut pour tous les processus du serveur, pas pour un seul worker.
LOGIN_RATE_LIMIT = 5
LOGIN_IP_RATE_LIMIT = 20
LOGIN_RATE_WINDOW_SECONDS = 300


def _client_ip(request):
    return request.META.get('REMOTE_ADDR', '') or 'unknown'


def _failure_keys(username, ip=None):
    # Identifiant saisi librement : empreinte, pour une cle de cache toujours valide.
    digest = hashlib.sha256(username.lower().encode()).hexdigest()
    keys = [f'login-failures:user:{digest}']
    if ip is not None:
        keys.append(f'login-failures:ip:{ip}')
    return keys


def _recent_failures(key, now_ts):
    return [ts for ts in cache.get(key, []) if now_ts - ts < LOGIN_RATE_WINDOW_SECONDS]


def _login_rate_limited(username, ip=''):
    """Vrai si l'identifiant ou l'adresse IP a trop d'echecs recents."""
    now_ts = time.time()
    user_key, ip_key = _failure_keys(username, ip)
    return (len(_recent_failures(user_key, now_ts)) >= LOGIN_RATE_LIMIT
            or len(_recent_failures(ip_key, now_ts)) >= LOGIN_IP_RATE_LIMIT)


def _record_login_failure(username, ip=''):
    now_ts = time.time()
    for key in _failure_keys(username, ip):
        cache.set(key, [*_recent_failures(key, now_ts), now_ts], LOGIN_RATE_WINDOW_SECONDS)


def _reset_login_failures(username):
    cache.delete_many(_failure_keys(username))


def permissions_for_role(role_name):
    """Role permissions with DB overrides cached 60s (invalidated on update)."""
    if role_name not in ROLE_PERMISSIONS:
        raise KeyError(f'Unknown role: {role_name}')
    cache_key = f'role_modules:{role_name}'
    cached_modules = cache.get(cache_key)
    if cached_modules is None:
        try:
            cached_modules = RoleModuleAccess.objects.get(role_name=role_name).modules
        except RoleModuleAccess.DoesNotExist:
            cached_modules = None
        cache.set(cache_key, cached_modules, 60)
    permissions = dict(ROLE_PERMISSIONS[role_name])
    if cached_modules is not None:
        permissions['views'] = list(cached_modules)
    else:
        permissions['views'] = list(permissions['views'])
    permissions['actions'] = list(permissions['actions'])
    return permissions


def invalidate_role_cache(role_name):
    cache.delete(f'role_modules:{role_name}')


def error_response(message, status):
    return JsonResponse({'error': message}, status=status)


# Detail technique a ne jamais montrer a l'utilisateur (chemin, trace, SQL, HTML).
TECHNICAL_DETAIL = re.compile(
    r'traceback|errno|exception|file "|<\/?[a-z!]|(?:^|[\s\'"(])(?:/[\w.-]+){2,}|[a-z]:\\|\bsql\b|psycopg|django\.',
    re.IGNORECASE,
)


def client_message(exc, fallback):
    """Message d'une exception affichable au client, sinon fallback (detail journalise).

    Les erreurs metier (ImportFileError, TimetableFormatError, ValueError levees
    par nos fonctions) ont des messages clairs ; une exception venue d'une
    bibliotheque peut contenir un chemin de fichier ou une trace : elle est
    remplacee par un message generique et seulement ecrite dans les journaux.
    """
    text = str(exc).strip()
    if not text or len(text) > 300 or TECHNICAL_DETAIL.search(text):
        logger.warning('Message technique masque au client (%s) : %s', type(exc).__name__, text[:500])
        return fallback
    return text


def json_bad_request(request, exception=None):
    return error_response('Requête invalide.', 400)


def json_forbidden(request, exception=None):
    return error_response('Accès refusé.', 403)


def json_not_found(request, exception=None):
    return error_response('Ressource introuvable.', 404)


def json_server_error(request):
    return error_response('Erreur interne du serveur.', 500)


def json_csrf_failure(request, reason=''):
    # Jeton CSRF absent ou perime : JSON comme les autres erreurs (le frontend
    # affiche le message au lieu d'echouer sur une page HTML).
    return error_response('Session expirée ou jeton de sécurité manquant : rechargez la page.', 403)


def read_json(request):
    try:
        return json.loads(request.body or b'{}')
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None


@require_GET
@ensure_csrf_cookie
def csrf_token(request):
    return JsonResponse({'csrfToken': get_token(request)})


@require_GET
def health_check(request):
    """Endpoint de supervision (load balancer / Docker HEALTHCHECK)."""
    return JsonResponse({'status': 'ok'})


@require_POST
def login_view(request):
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)

    username = payload.get('username')
    password = payload.get('password')
    if not isinstance(username, str) or not isinstance(password, str):
        return error_response('Identifiant et mot de passe requis.', 400)
    username = username.strip()
    if not username or not password:
        return error_response('Identifiant et mot de passe requis.', 400)

    ip = _client_ip(request)
    if _login_rate_limited(username, ip):
        return error_response('Trop de tentatives de connexion. Réessayez dans quelques minutes.', 429)

    from . import password_reset

    school = payload.get('school', '')
    if not isinstance(school, str):
        return error_response('École invalide.', 400)
    school = canonical_school_code(school.strip()) if school.strip() else ''

    # Identifiant partage (ex. « proviseur » a NCIL et a NCILII) : chaque
    # compte qui le porte est essaye ; le mot de passe designe le bon compte.
    candidates = list(accounts_with_login(username).prefetch_related('schools_link__school'))
    if school:
        candidates = [user for user in candidates if not school_codes_of(user) or school in school_codes_of(user)]
    # Code provisoire « mot de passe oublie » expire : il ne fonctionne plus.
    expired = [message for user in candidates if (message := password_reset.before_login(user.get_username()))]
    if expired and len(candidates) == 1:
        return error_response(expired[0], 401)
    matches = [user for candidate in candidates
               if (user := authenticate(request, username=candidate.get_username(), password=password)) is not None]
    if not candidates:
        authenticate(request, username=username, password=password)  # meme duree de reponse
    if not matches:
        _record_login_failure(username, ip)
        logger.warning('Echec de connexion pour %r depuis %s', username[:150], ip)
        message = None
        for candidate in candidates:
            message = password_reset.after_failed_login(candidate.get_username()) or message
        return error_response(message or 'Identifiant ou mot de passe incorrect.', 401)
    if len(matches) > 1:
        # Meme identifiant ET meme mot de passe dans plusieurs ecoles : la
        # personne s'est authentifiee, on lui demande simplement son ecole.
        schools = sorted({code for user in matches for code in school_codes_of(user)})
        return JsonResponse({
            'error': f'Plusieurs comptes « {username} » existent : choisissez votre école.',
            'needSchool': True,
            'schools': schools,
        }, status=409)
    user = matches[0]
    _reset_login_failures(username)
    password_reset.after_successful_login(user)

    role = role_for_user(user)
    if role is None:
        return error_response('Aucun rôle valide n’est associé à ce compte. Contactez l’administrateur.', 403)

    login(request, user)
    return JsonResponse({'user': serialize_user(user, role)})


@require_GET
@ensure_csrf_cookie
def current_user(request):
    if not request.user.is_authenticated:
        return error_response('Authentification requise.', 401)

    role = role_for_user(request.user)
    if role is None:
        logout(request)
        return error_response('Aucun rôle valide n’est associé à ce compte.', 403)

    return JsonResponse({'user': serialize_user(request.user, role)})


def must_change_password(user):
    security = getattr(user, 'security', None) if user.is_authenticated else None
    try:
        return bool(security and security.must_change_password)
    except AccountSecurity.DoesNotExist:
        return False


def set_password_flag(user, must_change):
    AccountSecurity.objects.update_or_create(
        user=user,
        defaults={'must_change_password': must_change, 'password_changed_at': timezone.now()},
    )


@require_POST
def change_own_password(request):
    """Chaque utilisateur change son mot de passe (ancien mot de passe exige)."""
    if not request.user.is_authenticated:
        return error_response('Authentification requise.', 401)
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    current = payload.get('currentPassword')
    new = payload.get('newPassword')
    if not isinstance(current, str) or not isinstance(new, str) or not current or not new:
        return error_response('Mot de passe actuel et nouveau mot de passe requis.', 400)
    username = login_name_of(request.user)
    ip = _client_ip(request)
    # Meme protection anti force brute que la connexion.
    if _login_rate_limited(username, ip):
        return error_response('Trop de tentatives. Réessayez dans quelques minutes.', 429)
    if not request.user.check_password(current):
        _record_login_failure(username, ip)
        return error_response('Le mot de passe actuel est incorrect.', 400)
    if new == current:
        return error_response('Le nouveau mot de passe doit être différent de l’actuel.', 400)
    if len(new) < 3:
        return error_response('Le nouveau mot de passe doit contenir au moins 3 caractères.', 400)
    with transaction.atomic():
        request.user.set_password(new)
        request.user.save(update_fields=['password'])
        set_password_flag(request.user, False)
    # La session courante reste ouverte ; les autres sessions du compte sont invalidees.
    update_session_auth_hash(request, request.user)
    _reset_login_failures(username)
    logger.info('Mot de passe change par son titulaire : %s', username)
    return JsonResponse({'user': serialize_user(request.user, role_for_user(request.user))})


@require_POST
def logout_view(request):
    logout(request)
    return JsonResponse({'ok': True})


@require_http_methods(['GET', 'PATCH'])
def role_access(request):
    if not request.user.is_authenticated:
        return error_response('Authentification requise.', 401)

    role = role_for_user(request.user)
    if role != 'Fondateur':
        return error_response('Seul le Fondateur peut consulter et modifier les modules.', 403)

    if request.method == 'GET':
        return JsonResponse({'roles': {name: permissions_for_role(name) for name in ROLE_PERMISSIONS}})

    payload = read_json(request)
    role_name = payload.get('role') if isinstance(payload, dict) else None
    modules = payload.get('modules') if isinstance(payload, dict) else None
    if role_name not in ROLE_PERMISSIONS or not isinstance(modules, list):
        return error_response('Profil ou liste de modules invalide.', 400)
    if any(not isinstance(module, str) for module in modules) or len(set(modules)) != len(modules):
        return error_response('La liste des modules contient des valeurs invalides.', 400)
    if not set(modules).issubset(VALID_MODULES):
        return error_response('Un ou plusieurs modules sont inconnus.', 400)
    if role_name == 'Fondateur' and not FOUNDER_REQUIRED_MODULES.issubset(modules):
        return error_response('Le Fondateur doit conserver les modules Vue d’ensemble, Accès & rôles et Comptes.', 400)

    access, _ = RoleModuleAccess.objects.update_or_create(
        role_name=role_name,
        defaults={'modules': modules},
    )
    invalidate_role_cache(role_name)
    return JsonResponse({
        'role': role_name,
        'modules': access.modules,
        'permissions': permissions_for_role(role_name),
    })


def serialize_account(user, role, request_user):
    return {
        'id': user.pk,
        'username': login_name_of(user),
        'name': user.get_full_name() or login_name_of(user),
        'firstName': user.first_name,
        'lastName': user.last_name,
        'email': user.email,
        'role': role,
        'active': user.is_active,
        'protected': user.pk != request_user.pk and (
            user.is_superuser or (role == 'Fondateur' and not request_user.is_superuser)
        ),
        'canDelete': user.pk != request_user.pk and not user.is_superuser,
        'schools': sorted(link.school.code for link in user.schools_link.all()),
        'mustChangePassword': must_change_password(user),
    }


def parse_account_schools(payload):
    """Ecoles attribuees (liste de codes) : (codes, None), (None, None) si absent, ou (None, erreur)."""
    if 'schools' not in payload:
        return None, None
    codes = payload['schools']
    if not isinstance(codes, list) or not all(isinstance(code, str) for code in codes):
        return None, error_response('Les écoles attribuées doivent être une liste de codes.', 400)
    codes = sorted({canonical_school_code(code) for code in codes if code.strip()})
    known = set(Department.objects.filter(code__in=codes).values_list('code', flat=True))
    if set(codes) - known:
        return None, error_response(f"École inconnue : {', '.join(sorted(set(codes) - known))}.", 400)
    return codes, None


def assign_account_schools(user, codes):
    UserSchool.objects.filter(user=user).delete()
    UserSchool.objects.bulk_create([UserSchool(user=user, school=school) for school in Department.objects.filter(code__in=codes)])


def validate_required_account_schools(role, school_codes):
    if role in SCHOOL_ASSIGNMENT_REQUIRED_ROLES and not school_codes:
        return error_response('Un compte DRH ou Proviseur doit être attribué à au moins une école.', 400)
    return None


def validate_account_email(email):
    if not email:
        return None  # email facultatif
    try:
        validate_email(email)
    except ValidationError:
        return error_response('Adresse e-mail invalide.', 400)
    if len(email) > 254:
        return error_response('L’adresse e-mail ne peut pas dépasser 254 caractères.', 400)
    return None


def validate_account_names(first_name, last_name):
    # PostgreSQL refuse un texte plus long que la colonne (SQLite l'acceptait).
    if len(first_name) > 150 or len(last_name) > 150:
        return error_response('Le prénom et le nom ne peuvent pas dépasser 150 caractères.', 400)
    return None


def paginate_queryset(queryset, request, *, default_limit=200, max_limit=500):
    """Pagination ?limit=&offset= bornée — bonne pratique DRF-like sans DRF."""
    try:
        limit = int(request.GET.get('limit', default_limit))
        offset = int(request.GET.get('offset', 0))
    except (TypeError, ValueError):
        return None, error_response('Paramètres de pagination invalides.', 400)
    limit = max(1, min(limit, max_limit))
    offset = max(0, offset)
    total = queryset.count()
    return {'items': list(queryset[offset:offset + limit]), 'total': total, 'limit': limit, 'offset': offset}, None


def paginate_queryset_list(items, request, *, default_limit=200, max_limit=500):
    """Pagination d'une liste Python (irrégularités calculées en mémoire)."""
    try:
        limit = int(request.GET.get('limit', default_limit))
        offset = int(request.GET.get('offset', 0))
    except (TypeError, ValueError):
        return None, error_response('Paramètres de pagination invalides.', 400)
    limit = max(1, min(limit, max_limit))
    offset = max(0, offset)
    return {'items': items[offset:offset + limit], 'total': len(items), 'limit': limit, 'offset': offset}, None


def user_accounts(request):
    if not request.user.is_authenticated:
        return error_response('Authentification requise.', 401)

    actor_role = role_for_user(request.user)
    if actor_role is None:
        return error_response('Aucun rôle valide n’est associé à ce compte.', 403)
    if 'accounts' not in permissions_for_role(actor_role)['views']:
        return error_response('Le module Comptes ne vous est pas attribué.', 403)

    if request.method == 'GET':
        users = []
        for user in User.objects.select_related('security', 'login_identity').prefetch_related('groups', 'schools_link__school').order_by('login_identity__login_name', 'username'):
            role = role_for_user(user)
            users.append(serialize_account(user, role, request.user))
        available_roles = {
            name: permissions_for_role(name)
            for name in ROLE_PERMISSIONS
            if (name != 'Fondateur' or request.user.is_superuser)
        }
        return JsonResponse({'users': users, 'roles': available_roles})

    if request.method != 'POST':
        if request.method in ('PATCH', 'PUT', 'DELETE'):
            return update_or_delete_account(request, actor_role)
        return error_response('Méthode non autorisée.', 405)

    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)

    username = payload.get('username', '').strip() if isinstance(payload.get('username', ''), str) else ''
    first_name = payload.get('firstName', '').strip() if isinstance(payload.get('firstName', ''), str) else ''
    last_name = payload.get('lastName', '').strip() if isinstance(payload.get('lastName', ''), str) else ''
    email = payload.get('email', '').strip() if isinstance(payload.get('email', ''), str) else ''
    password = payload.get('password', '')
    role = payload.get('role', '')
    is_active = payload.get('active', True)
    if any(not isinstance(payload.get(field, ''), str) for field in ('username', 'firstName', 'lastName', 'email', 'password', 'role')):
        return error_response('Les champs du compte doivent être du texte.', 400)

    if not username or not password or role not in ROLE_PERMISSIONS:
        return error_response('Nom d’utilisateur, mot de passe et rôle sont requis.', 400)
    if not isinstance(is_active, bool):
        return error_response('Le statut actif doit être vrai ou faux.', 400)
    if len(username) > 150:
        return error_response('Le nom d’utilisateur ne peut pas dépasser 150 caractères.', 400)
    email_error = validate_account_email(email) or validate_account_names(first_name, last_name)
    if email_error:
        return email_error
    if role == 'Fondateur' and not request.user.is_superuser:
        return error_response('Seul le superadministrateur peut créer un compte Fondateur.', 403)
    school_codes, schools_error = parse_account_schools(payload)
    if schools_error:
        return schools_error
    # Meme identifiant permis seulement pour des ecoles differentes.
    conflict = login_conflict(username, school_codes)
    if conflict:
        return error_response(conflict, 409)
    school_assignment_error = validate_required_account_schools(role, school_codes)
    if school_assignment_error:
        return school_assignment_error

    user = User(username=internal_username(username, school_codes), first_name=first_name, last_name=last_name, email=email, is_active=is_active)
    try:
        # Similarite jugee sur l'identifiant saisi, pas sur la cle interne.
        validate_password(password, user=User(username=username, first_name=first_name, last_name=last_name, email=email))
    except ValidationError as error:
        return JsonResponse({'error': ' '.join(error.messages)}, status=400)

    with transaction.atomic():
        user.set_password(password)
        user.save()
        set_login_name(user, username)
        user.groups.add(Group.objects.get_or_create(name=role)[0])
        # Mot de passe initial choisi par un administrateur : a changer a la 1re connexion.
        set_password_flag(user, True)
        if school_codes:
            assign_account_schools(user, school_codes)
    logger.info('Account created: %s (role=%s) by %s', username, role, request.user.get_username())
    return JsonResponse({
        'user': serialize_account(user, role, request.user),
    }, status=201)


def update_or_delete_account(request, actor_role):
    try:
        user_id = int(request.GET.get('id', ''))
        target = User.objects.get(pk=user_id)
    except (TypeError, ValueError, User.DoesNotExist):
        return error_response('Compte introuvable.', 404)

    target_role = role_for_user(target)
    if target_role == 'Fondateur' and target.pk != request.user.pk and not request.user.is_superuser:
        return error_response('Seul le superadministrateur peut modifier un autre compte Fondateur.', 403)

    if request.method == 'DELETE':
        if target.pk == request.user.pk or target.is_superuser:
            return error_response('Vous ne pouvez pas supprimer votre propre compte ou un superutilisateur.', 403)
        username = target.get_username()
        target.delete()
        logger.info('Account deleted: %s by %s', username, request.user.get_username())
        return JsonResponse({'ok': True, 'id': user_id})

    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)

    text_fields = ('username', 'firstName', 'lastName', 'email', 'password', 'role')
    if any(field in payload and not isinstance(payload[field], str) for field in text_fields):
        return error_response('Les champs du compte doivent être du texte.', 400)

    current_login = login_name_of(target)
    username = payload.get('username', current_login).strip() if isinstance(payload.get('username', current_login), str) else ''
    first_name = payload.get('firstName', target.first_name).strip() if isinstance(payload.get('firstName', target.first_name), str) else ''
    last_name = payload.get('lastName', target.last_name).strip() if isinstance(payload.get('lastName', target.last_name), str) else ''
    email = payload.get('email', target.email).strip() if isinstance(payload.get('email', target.email), str) else ''
    role = payload.get('role', target_role)
    password = payload.get('password', '')
    is_active = payload.get('active', target.is_active)

    if not username or len(username) > 150 or role not in ROLE_PERMISSIONS:
        return error_response('Nom d’utilisateur ou rôle invalide.', 400)
    if not isinstance(is_active, bool):
        return error_response('Le statut actif doit être vrai ou faux.', 400)
    email_error = validate_account_email(email) or validate_account_names(first_name, last_name)
    if email_error:
        return email_error
    if target.is_superuser and (role != 'Fondateur' or not is_active):
        return error_response('Le rôle Fondateur et le statut actif du superutilisateur sont protégés.', 403)
    if target.pk == request.user.pk and role != actor_role:
        return error_response('Vous ne pouvez pas modifier votre propre rôle.', 403)
    if target.pk == request.user.pk and not is_active:
        return error_response('Vous ne pouvez pas désactiver votre propre compte.', 403)
    if role == 'Fondateur' and not request.user.is_superuser and target.pk != request.user.pk:
        return error_response('Seul le superadministrateur peut attribuer le rôle Fondateur.', 403)
    school_codes, schools_error = parse_account_schools(payload)
    if schools_error:
        return schools_error
    current_school_codes = list(target.schools_link.values_list('school__code', flat=True))
    effective_school_codes = current_school_codes if school_codes is None else school_codes
    # Identifiant ou ecoles modifies : le partage reste limite a des ecoles differentes.
    conflict = login_conflict(username, effective_school_codes, exclude_pk=target.pk)
    if conflict:
        return error_response(conflict, 409)
    if role in SCHOOL_ASSIGNMENT_REQUIRED_ROLES and not effective_school_codes and (
        school_codes is not None or any(field != 'password' for field in payload)
    ):
        school_assignment_error = validate_required_account_schools(role, effective_school_codes)
        if school_assignment_error:
            return school_assignment_error
    if school_codes is not None and target.pk == request.user.pk and role != 'Fondateur':
        return error_response('Vous ne pouvez pas modifier vos propres écoles.', 403)
    if password:
        if not isinstance(password, str):
            return error_response('Le mot de passe doit être du texte.', 400)
        try:
            validate_password(password, user=User(username=username, first_name=first_name, last_name=last_name, email=email))
        except ValidationError as error:
            return JsonResponse({'error': ' '.join(error.messages)}, status=400)

    if username != current_login or school_codes is not None:
        target.username = internal_username(username, effective_school_codes, exclude_pk=target.pk)
    target.first_name = first_name
    target.last_name = last_name
    target.email = email
    target.is_active = is_active
    with transaction.atomic():
        if password:
            target.set_password(password)
        target.save()
        set_login_name(target, username)
        if password:
            # Reinitialise par un tiers : provisoire. Par soi-meme : definitif.
            set_password_flag(target, target.pk != request.user.pk)
        target.groups.set([Group.objects.get_or_create(name=role)[0]])
        if school_codes is not None:
            assign_account_schools(target, school_codes)

    logger.info('Account updated: %s (role=%s) by %s', username, role, request.user.get_username())
    return JsonResponse({
        'user': serialize_account(target, role, request.user),
    })


def serialize_user(user, role):
    return {
        'id': user.pk,
        'username': login_name_of(user),
        'name': user.get_full_name() or login_name_of(user),
        'email': user.email,
        'role': role,
        'canCreateFounder': user.is_superuser,
        'permissions': permissions_for_role(role),
        # None = toutes les ecoles ; une liste (eventuellement vide) limite l'acces.
        'schools': sorted(allowed) if (allowed := allowed_school_codes(user)) is not None else None,
        'mustChangePassword': must_change_password(user),
    }


def authenticated_role(request, module=None, actions=()):
    if not request.user.is_authenticated:
        return None, error_response('Authentification requise.', 401)
    role = role_for_user(request.user)
    if role is None:
        return None, error_response('Aucun rôle valide n’est associé à ce compte.', 403)
    permissions = permissions_for_role(role)
    if module and module not in permissions['views']:
        return None, error_response('Ce module ne vous est pas attribué.', 403)
    if actions and not any(action in permissions['actions'] for action in actions):
        return None, error_response('Cette action ne vous est pas autorisée.', 403)
    return role, None


@require_GET
def departments(request):
    _, error = authenticated_role(request)
    if error:
        return error
    # annotate() évite 1 requête COUNT par département (N+1).
    from .departments import DEPARTMENT_CODES

    qs = scope_by_school(
        Department.objects.filter(code__in=DEPARTMENT_CODES).annotate(
            active_staff=Count('staff', filter=Q(staff__is_active=True, staff__is_hidden=False)),
        ),
        request.user,
        'code',
    )
    return JsonResponse({'departments': [serialize_department(department) for department in qs]})


def serialize_department(department):
    staff_count = getattr(department, 'active_staff', None)
    if staff_count is None:
        staff_count = department.staff.filter(is_active=True, is_hidden=False).count()
    return {
        'code': department.code,
        'name': department.name,
        'language': department.language,
        'level': department.level,
        'staffCount': staff_count,
    }


@require_http_methods(['GET', 'PATCH'])
def staff_directory(request):
    if request.method == 'PATCH':
        role, error = authenticated_role(request, module='collaborators', actions=('manage_staff',))
        if error:
            return error
        payload = read_json(request)
        code = request.GET.get('code', '').strip()
        if not isinstance(payload, dict) or not code:
            return error_response('Collaborateur ou modification invalide.', 400)
        try:
            person = StaffMember.objects.get(staff_code=code)
        except StaffMember.DoesNotExist:
            return error_response('Collaborateur introuvable.', 404)
        if not can_access_school(request.user, person.school.code):
            return error_response(SCHOOL_FORBIDDEN, 403)
        class_name = payload.get('className', person.class_name)
        subject = payload.get('subject', person.subject)
        department_code = payload.get('department', person.school.code)
        if not all(isinstance(value, str) for value in (class_name, subject, department_code)):
            return error_response('Classe, matière et département doivent être du texte.', 400)
        department_code = canonical_school_code(department_code)
        try:
            department = Department.objects.get(code=department_code)
        except Department.DoesNotExist:
            return error_response('Département inconnu.', 400)
        from .departments import DEPARTMENT_CODES

        if department.code not in DEPARTMENT_CODES:
            return error_response('École inconnue : choisissez NCBS, NCIL, NCIIBS ou NCILII.', 400)
        person.class_name = class_name.strip()[:100]
        person.subject = subject.strip()[:120]
        person.school = department
        person.save(update_fields=['class_name', 'subject', 'school'])
        return JsonResponse(serialize_staff(person))

    role, error = authenticated_role(request, module='collaborators')
    if error:
        return error
    staff = scope_by_school(
        StaffMember.objects.select_related('school', 'user').filter(is_active=True, is_hidden=False),
        request.user,
    )
    department_code = canonical_school_code(request.GET.get('department', ''))
    personnel_type = request.GET.get('personnelType', '').strip()
    class_name = request.GET.get('class', '').strip()
    search = request.GET.get('q', '').strip()
    if department_code:
        staff = staff.filter(school__code=department_code)
    if personnel_type:
        staff = staff.filter(personnel_type=personnel_type)
    if class_name:
        staff = staff.filter(class_name__iexact=class_name)
    if search:
        staff = staff.filter(Q(name__icontains=search) | Q(staff_code__icontains=search) | Q(subject__icontains=search))
    if role == 'Collaborateur':
        staff = staff.filter(user=request.user)
    classes = list(staff.exclude(class_name='').values_list('class_name', flat=True).distinct().order_by('class_name'))
    ordered = staff.order_by('name')
    total = ordered.count()
    page, page_error = paginate_queryset(ordered, request)
    if page_error:
        return page_error
    results = [serialize_staff(person) for person in page['items']]
    return JsonResponse({'staff': results, 'classes': classes, 'count': len(results), 'total': total, 'limit': page['limit'], 'offset': page['offset']})


def serialize_staff(person):
    return {
        'id': person.pk,
        'code': person.staff_code,
        'name': person.name,
        'department': person.school.code,
        'departmentName': person.school.name,
        'className': person.class_name,
        'subject': person.subject,
        'employment': display_employment(person),
        'personnelType': person.personnel_type,
    }


def parse_date_header(value, week_start):
    """Parse un en-tête de colonne mensuel (ex: 10-01) vers une vraie date.

    Le fichier mensuel contient 28-31 colonnes (10-01...10-31) sans année.
    L'année est déduite : on accepte toute date du même mois calendaire que
    week_start (utilisé comme 1er du mois), sans contrainte "lundi + 6 jours".
    Les objets datetime/date (lus par read-excel-file) passent tels quels.
    """
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    match = DATE_HEADER.fullmatch(str(value or '').strip())
    if not match:
        return None
    first, second, explicit_year = match.groups()
    month, day = int(first), int(second)
    if explicit_year:
        year = int(explicit_year)
        year += 2000 if year < 100 else 0
        try:
            return date(year, month, day)
        except ValueError:
            return None
    # Mois du relevé = mois de week_start (= 1er du mois côté frontend).
    for year in (week_start.year - 1, week_start.year, week_start.year + 1):
        try:
            candidate = date(year, month, day)
        except ValueError:
            continue
        if candidate.year == week_start.year and candidate.month == week_start.month:
            return candidate
    return None


def scan_values(value):
    if value is None:
        return []
    if isinstance(value, (int, float)):
        value = str(value)
    if not isinstance(value, str):
        return []
    scans = []
    # Separateurs : retour a la ligne, virgule, point-virgule, espace, et la
    # balise HTML <br> de NCSS (« 07:13<br>15:57 » = arrivee puis depart).
    for line in SCAN_SEPARATOR.split(value):
        candidate = line.strip()
        if TIME_VALUE.fullmatch(candidate):
            hour, minute = map(int, candidate.split(':'))
            if hour < 24 and minute < 60:
                scans.append(f'{hour:02d}:{minute:02d}')
    return scans


@require_http_methods(['GET', 'POST'])
def weekly_imports(request):
    from .attendance_analysis import (
        analyze_rows,
        daily_start_for,
        evaluation_cutoff,
        is_regularized,
        visible_report_rows,
    )
    from .departments import DEPARTMENT_CODES, ensure_departments
    from .employment import has_employment_status, load_employment
    from .import_merge import merge_monthly_rows

    if request.method == 'GET':
        _, error = authenticated_role(request, module='attendance')
        if error:
            return error
        include_pending = request.GET.get('includePending') == '1'
        report_query = WeeklyImport.objects.select_related('school', 'imported_by')
        if not include_pending:
            # Liste : les pointages (rows) ne sont pas charges, le resume suffit.
            report_query = report_query.defer('rows', 'raw_payload')
        reports = scope_by_school(report_query, request.user).order_by('-week_start', '-version')
        # Par defaut : version active de chaque mois ; ?status=all inclut les versions remplacees.
        if request.GET.get('status') != 'all':
            reports = reports.filter(status='active')
        department_code = canonical_school_code(request.GET.get('department', ''))
        if department_code:
            reports = reports.filter(school__code=department_code)
        page, page_error = paginate_queryset(reports, request, default_limit=100, max_limit=200)
        if page_error:
            return page_error
        serialized_imports = [serialize_import_summary(report) for report in page['items']]
        if include_pending:
            from .employment import load_report_employment

            page_reports = page['items']
            corrections = {
                (correction.weekly_import_id, correction.staff_member.staff_code, correction.date.isoformat()): correction.status
                for correction in AttendanceCorrection.objects.filter(weekly_import__in=page_reports).select_related('staff_member')
            }
            policy_for = PunctualityPolicy.resolver()
            for report, serialized in zip(page_reports, serialized_imports, strict=True):
                policy = policy_for(report.school.code, report.personnel_type)
                report_rows = visible_report_rows(report.rows, report.school)
                cutoff = evaluation_cutoff(report_rows) or ''
                analysis = analyze_rows(
                    report_rows,
                    grace_minutes=policy.grace,
                    cutoff=cutoff,
                    school=report.school.code,
                    employment=load_report_employment(report),
                    personnel_type=report.personnel_type,
                    daily_start=daily_start_for(report.personnel_type, policy, report.school.code),
                )
                pending = [
                    item for item in analysis['irregularities']
                    if (report.pk, item['staffCode'], item['date']) not in corrections
                ]
                serialized['pendingIrregularStaff'] = sorted({item['staffCode'] for item in pending})
                serialized['pendingIrregularCounts'] = {
                    'absent': sum(item['status'] == 'ABSENT' for item in pending),
                    'late': sum(item['status'] == 'LATE' for item in pending),
                }
                # Decisions deja prises : « erreur, present a l'heure » retire la
                # personne des irreguliers et compte le jour comme une presence.
                cancelled = {
                    (item['staffCode'], item['date']) for item in analysis['irregularities']
                    if corrections.get((report.pk, item['staffCode'], item['date'])) == 'PRESENT'
                }
                # Irréguliers : jamais une irrégularité régularisée (justifiée, excusée, présent).
                regularized = {
                    (item['staffCode'], item['date']) for item in analysis['irregularities']
                    if is_regularized(corrections.get((report.pk, item['staffCode'], item['date'])))
                }
                serialized['irregularStaff'] = sorted({
                    item['staffCode'] for item in analysis['irregularities']
                    if item['status'] in IRREGULAR_PERSON_STATUSES and item['staffCode']
                    and (item['staffCode'], item['date']) not in regularized
                })
                daily = analysis['dailySummary']
                present = sum(entry['present'] for entry in daily) + sum(
                    1 for item in analysis['irregularities'] if item['status'] == 'ABSENT' and (item['staffCode'], item['date']) in cancelled
                )
                serialized['rate'] = round(present / max(sum(entry['expected'] for entry in daily), 1) * 100, 1)
        return JsonResponse({
            'imports': serialized_imports,
            'total': page['total'],
            'limit': page['limit'],
            'offset': page['offset'],
        })

    role, error = authenticated_role(request, module='attendance', actions=('import_attendance',))
    if error:
        return error
    ensure_departments(Department)
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    department_code = payload.get('department')
    filename = payload.get('filename')
    week_start_value = payload.get('weekStart')
    source_rows = payload.get('rows')
    if not all(isinstance(value, str) and value.strip() for value in (department_code, filename, week_start_value)):
        return error_response('Département, nom du fichier et mois du relevé sont requis.', 400)
    department_code = canonical_school_code(department_code)
    if department_code not in DEPARTMENT_CODES:
        return error_response('Département invalide : choisissez NCBS, NCIL, NCIIBS ou NCILII.', 400)
    try:
        week_start = date.fromisoformat(week_start_value)
    except ValueError:
        return error_response('La date du relevé mensuel est invalide.', 400)
    # Relevé mensuel : week_start = 1er jour du mois (ex: 2026-10-01 pour 10-01...10-31).
    # On normalise au 1er du mois pour que la contrainte d'unicité soit mensuelle.
    week_start = week_start.replace(day=1)
    if not isinstance(source_rows, list) or len(source_rows) < 2 or len(source_rows) > 1001:
        return error_response('Le classeur doit contenir un en-tête et entre 1 et 1000 collaborateurs.', 400)
    # Departements officiels uniquement : jamais de creation a la volee.
    try:
        department = Department.objects.get(code=department_code)
    except Department.DoesNotExist:
        return error_response('Département inconnu.', 400)
    if not can_access_school(request.user, department.code):
        return error_response(SCHOOL_FORBIDDEN, 403)

    header = source_rows[0]
    if not is_punch_header(header):
        return error_response('Colonnes attendues : Staff Code (ou Code du personnel), Name (ou Nom), puis une colonne par jour du mois.', 400)
    dated_columns = []
    for index, column in enumerate(header[2:], start=2):
        parsed_date = parse_date_header(column, week_start)
        if parsed_date is None:
            return error_response(f'La date de colonne « {column} » est invalide ou hors du mois {week_start.strftime("%Y-%m")}.', 400)
        dated_columns.append((index, parsed_date))
    if len({day for _, day in dated_columns}) != len(dated_columns):
        return error_response('Le classeur contient des dates de colonne en double.', 400)
    if len(dated_columns) < 1 or len(dated_columns) > 31:
        return error_response('Le relevé doit contenir 1 à 31 colonnes de jours du mois.', 400)

    normalized_rows = []
    staff_updates = []
    seen_codes = set()
    for row_number, source_row in enumerate(source_rows[1:], start=2):
        if not isinstance(source_row, list) or len(source_row) < 2:
            return error_response(f'Ligne {row_number} invalide.', 400)
        code = str(source_row[0] or '').strip()
        name = str(source_row[1] or '').strip()
        if not code or not name:
            return error_response(f'Code ou nom manquant à la ligne {row_number}.', 400)
        if len(code) > STAFF_CODE_MAX or len(name) > STAFF_NAME_MAX:
            return error_response(f'Ligne {row_number} : code (80 caractères) ou nom (180 caractères) trop long.', 400)
        if code in seen_codes:
            return error_response(f'Code collaborateur en double : {code}.', 400)
        seen_codes.add(code)
        daily = []
        for column_index, day in dated_columns:
            cell_value = source_row[column_index] if column_index < len(source_row) else None
            scans = scan_values(cell_value)
            daily.append({
                'date': day.isoformat(),
                'scans': scans,
                'firstScan': scans[0] if scans else None,
                'status': 'PRESENT' if scans else 'ABSENT',
            })
        normalized_rows.append({'code': code, 'name': name, 'days': daily})
        staff_updates.append((code, name))

    month = week_start.strftime('%Y-%m')
    # « week » fusionne la semaine en cours ; « replace » remplace le mois ;
    # « new » archive le relevé actif et démarre un nouveau fichier sans fusion.
    personnel_type = payload.get('personnelType', 'collaborator')
    if personnel_type not in dict(WeeklyImport.PERSONNEL_TYPE_CHOICES):
        return error_response('Catégorie invalide.', 400)
    mode = payload.get('mode', 'week')
    if mode not in ('week', 'replace', 'new'):
        return error_response('Mode d’import invalide (week, replace ou new).', 400)
    try:
        with transaction.atomic():
            # Version n+1 ; l'ancien relevé est archivé avant l'activation du nouveau.
            previous = (WeeklyImport.objects.select_for_update()
                        .filter(school=department, month=month, personnel_type=personnel_type, status='active').first())
            merge_info = None
            # La synchronisation NCSS (appel interne, jamais une requete HTTP) remplace le mois entier.
            # Remplacer tout le mois : Fondateur et DRH (décision du 2026-12-01).
            if previous and mode == 'replace' and role not in REPLACE_REPORT_ROLES and not getattr(request, 'ncss_sync', False):
                return error_response('Seuls le Fondateur et la DRH peuvent remplacer un relevé entier ; les autres imports mettent à jour la semaine en cours.', 403)
            if previous and mode == 'week':
                normalized_rows, merge_info = merge_monthly_rows(previous.rows, normalized_rows)
            elif previous:
                merge_info = {'mode': mode, 'updatedFrom': None, 'keptUntil': None, 'addedStaff': [], 'changedDays': None}
            report_rows = visible_report_rows(normalized_rows, department)
            cutoff = evaluation_cutoff(report_rows)
            last_version = (WeeklyImport.objects.filter(school=department, month=month, personnel_type=personnel_type)
                            .order_by('-version').values_list('version', flat=True).first() or 0)
            _upsert_staff(staff_updates, department, personnel_type)
            policy = PunctualityPolicy.for_scope(department.code, personnel_type)
            grace = policy.grace
            employment = (
                load_employment(StaffMember.objects.filter(
                    staff_code__in=[row['code'] for row in normalized_rows],
                    school=department,
                    personnel_type=personnel_type,
                ))
                if has_employment_status(personnel_type, department.code) else {}
            )
            analysis = analyze_rows(
                report_rows, grace_minutes=grace,
                cutoff=cutoff or '', school=department.code,
                employment=employment, personnel_type=personnel_type,
                daily_start=daily_start_for(personnel_type, policy, department.code),
            )
            summary = {
                'department': department.code,
                'departmentName': department.name,
                'personnelType': personnel_type,
                'month': week_start.strftime('%Y-%m'),
                'filename': filename[:255],
                'staffCount': len(report_rows),
                'days': sorted({day.isoformat() for _, day in dated_columns}),
                **analysis_summary_fields(analysis),
                'version': last_version + 1,
                'replacedImportId': previous.pk if previous else None,
                'merge': merge_info,
            }
            if previous:
                previous.status = 'replaced'
                previous.save(update_fields=['status'])
            report = WeeklyImport.objects.create(
                school=department,
                personnel_type=personnel_type,
                week_start=week_start,
                month=month,
                version=last_version + 1,
                original_filename=filename[:255],
                filename=filename[:255],
                imported_by=request.user,
                rows=normalized_rows,
                summary=summary,
            )
            if previous and mode != 'new':
                previous.corrections.update(weekly_import=report)
    except IntegrityError:
        # Deux imports simultanes du meme mois : le second echoue proprement.
        return error_response('Un autre import de ce relevé est en cours. Réessayez dans un instant.', 409)
    return JsonResponse({'import': serialize_import_summary(report), 'rowsImported': len(normalized_rows), 'summary': summary}, status=201)


def _upsert_staff(staff_updates, department, personnel_type='collaborator'):
    """Collaborateurs du releve : crees ou mis a jour (nom, ecole, actif) en lot."""
    existing = StaffMember.objects.in_bulk([code for code, _ in staff_updates], field_name='staff_code')
    created, changed = [], []
    for code, name in staff_updates:
        person = existing.get(code)
        if person is None:
            created.append(StaffMember(
                staff_code=code, name=name, school=department, is_active=True,
                personnel_type=personnel_type,
            ))
        else:
            is_active = not person.is_hidden
            if (person.name, person.school_id, person.is_active, person.personnel_type) == (
                name, department.pk, is_active, personnel_type,
            ):
                continue
            person.name, person.school, person.is_active = name, department, is_active
            person.personnel_type = personnel_type
            changed.append(person)
    StaffMember.objects.bulk_create(created)
    StaffMember.objects.bulk_update(changed, ['name', 'school', 'is_active', 'personnel_type'])


@require_POST
def weekly_import_rollback(request, import_id):
    """Annule un import : la version precedente du mois redevient active.

    Les justifications reviennent sur la version precedente ; l'import annule
    reste consultable (status=cancelled). Sans version precedente, le mois
    n'a plus de releve actif.
    """
    _, error = authenticated_role(request, module='attendance', actions=('import_attendance',))
    if error:
        return error
    with transaction.atomic():
        try:
            report = scope_by_school(WeeklyImport.objects.select_for_update().select_related('school'), request.user).get(pk=import_id)
        except WeeklyImport.DoesNotExist:
            return error_response('Relevé introuvable.', 404)
        if report.status != 'active':
            return error_response('Seule la version active d’un relevé peut être annulée.', 409)
        summary = report.summary if isinstance(report.summary, dict) else {}
        previous = (WeeklyImport.objects.select_for_update()
                    .filter(pk=summary.get('replacedImportId'), school=report.school, month=report.month, status='replaced').first())
        report.status = 'cancelled'
        report.save(update_fields=['status'])
        if previous:
            report.corrections.update(weekly_import=previous)
            previous.status = 'active'
            previous.save(update_fields=['status'])
    logger.info('Import %s (%s %s v%s) annule par %s', report.pk, report.school.code, report.month, report.version, request.user.get_username())
    return JsonResponse({
        'cancelled': serialize_import_summary(report),
        'import': serialize_import_summary(previous) if previous else None,
    })


@require_GET
def weekly_import_detail(request, import_id):
    _, error = authenticated_role(request, module='attendance')
    if error:
        return error
    try:
        report = scope_by_school(WeeklyImport.objects.select_related('school'), request.user).get(pk=import_id)
    except WeeklyImport.DoesNotExist:
        return error_response('Relevé introuvable.', 404)
    from .attendance_analysis import evaluation_cutoff, visible_report_rows

    corrections = {
        (correction.staff_member.staff_code, correction.date.isoformat()): correction
        for correction in report.corrections.select_related('staff_member')
    }
    report_rows = visible_report_rows(report.rows, report.school)
    cutoff = evaluation_cutoff(report_rows) or ''
    rows = []
    for item in report_rows:
        daily = []
        for entry in item['days']:
            correction = corrections.get((item['code'], entry['date']))
            # status = valeur figee du fichier ; effectiveStatus = justification,
            # sinon « a venir » apres la date limite, sinon le statut figé.
            status = 'UPCOMING' if entry['date'] > cutoff else entry['status']
            daily.append({
                **entry,
                'effectiveStatus': correction.status if correction else status,
                'correctionReason': correction.reason if correction else '',
                'corrected': correction is not None,
            })
        rows.append({'code': item['code'], 'name': item['name'], 'days': daily})
    return JsonResponse({'import': serialize_import_summary(report), 'rows': rows, 'readOnly': True, 'evaluatedUntil': cutoff or None})


# Une irregularite = une personne absente ou en retard en cours (pas une seance).
IRREGULAR_PERSON_STATUSES = ('ABSENT', 'LATE', 'MISSED_LESSON')


def irregular_staff_codes(summary):
    """Codes des personnes absentes ou en retard au moins une fois dans le releve."""
    return sorted({
        item['staffCode'] for item in summary.get('irregularities') or []
        if item.get('status') in IRREGULAR_PERSON_STATUSES and item.get('staffCode')
    })


def analysis_summary_fields(analysis):
    """Champs du resume d'un releve calcules par le moteur (import et recalcul).

    Source unique : l'import et la commande « recalculer_resumes » produisent
    exactement les memes compteurs (absences, retards, taux...).
    """
    irregularities = analysis['irregularities']
    daily = analysis['dailySummary']
    count = lambda status: sum(1 for item in irregularities if item['status'] == status)  # noqa: E731
    return {
        'dailySummary': daily,
        'timetableMatched': analysis['timetableMatched'],
        'timetableUnmatched': analysis['timetableUnmatched'],
        'present': sum(entry['present'] for entry in daily),
        'absent': count('ABSENT'),
        'late': count('LATE'),
        'earlyLeave': count('EARLY_LEAVE'),
        'missingPunch': count('MISSING_PUNCH'),
        'missedLesson': count('MISSED_LESSON'),
        # Heures supplementaires des permanents hors de leurs jours contractuels.
        'overtime': analysis['overtime'],
        'overtimeMinutes': sum(item['minutes'] for item in analysis['overtime']),
        'irregular': len(irregularities),
        'rate': round(sum(entry['present'] for entry in daily) / max(sum(entry['expected'] for entry in daily), 1) * 100, 1),
        'irregularities': irregularities,
        'evaluatedUntil': analysis['evaluatedUntil'],
        'upcomingDays': len(analysis['upcomingDays']),
    }


def refresh_report_summaries(reports, write=True):
    """Recalcule les compteurs enregistres de releves (meme code que l'import).

    Retourne [(releve, ecarts)] pour les releves dont un compteur change.
    write=False : apercu seulement.
    """
    from .attendance_analysis import analyze_rows, daily_start_for, evaluation_cutoff, visible_report_rows
    from .employment import load_report_employment

    policy_for = PunctualityPolicy.resolver()
    watched = ('absent', 'late', 'earlyLeave', 'missingPunch', 'missedLesson', 'irregular', 'rate', 'evaluatedUntil')
    changed = []
    for report in reports:
        policy = policy_for(report.school.code, report.personnel_type)
        report_rows = visible_report_rows(report.rows, report.school)
        analysis = analyze_rows(
            report_rows, grace_minutes=policy.grace, cutoff=evaluation_cutoff(report_rows) or '',
            school=report.school.code, employment=load_report_employment(report), personnel_type=report.personnel_type,
            daily_start=daily_start_for(report.personnel_type, policy, report.school.code),
        )
        fresh = analysis_summary_fields(analysis)
        old = report.summary or {}
        diff = [f'{key} {old.get(key)} → {fresh[key]}' for key in watched if old.get(key) != fresh[key]]
        if not diff:
            continue
        changed.append((report, diff))
        if write:
            report.summary = {**old, **fresh}
            report.save(update_fields=['summary'])
    return changed


def _visible_report_summary(report):
    from .attendance_analysis import norm_name, visible_report_rows

    summary = dict(report.summary) if isinstance(report.summary, dict) else {}
    visible_rows = visible_report_rows(report.rows, report.school)
    visible_codes = {row.get('code') for row in visible_rows}
    hidden_codes = {row.get('code') for row in report.rows or []} - visible_codes
    summary['irregularities'] = [
        item for item in summary.get('irregularities', []) if item.get('staffCode') not in hidden_codes
    ]
    summary['overtime'] = [
        item for item in summary.get('overtime', []) if item.get('staffCode') not in hidden_codes
    ]
    summary['staffCount'] = len(visible_rows)
    if summary.get('timetableUnmatched'):
        from .models import Staff

        hidden_names = {
            norm_name(name) for name in Staff.objects.filter(
                school=report.school,
            ).filter(
                Q(is_active=False) | Q(is_hidden=True),
            ).values_list('name', flat=True)
        }
        summary['timetableUnmatched'] = [
            name for name in summary['timetableUnmatched'] if norm_name(name) not in hidden_names
        ]
    return summary, visible_rows


def serialize_import_summary(report):
    summary, visible_rows = _visible_report_summary(report)
    visible_codes = {row.get('code') for row in visible_rows}
    staff_count = summary.get('staffCount')
    if staff_count is None:  # releve ancien sans resume complet
        staff_count = len(visible_rows)
    return {
        'id': report.pk,
        'department': report.department.code,
        'departmentName': report.department.name,
        'personnelType': report.personnel_type,
        'weekStart': report.week_start.isoformat(),
        'month': summary.get('month', report.week_start.strftime('%Y-%m')),
        'filename': report.original_filename,
        'importedAt': report.imported_at.isoformat(),
        'importedBy': report.imported_by.get_full_name() or report.imported_by.username,
        'staffCount': staff_count,
        'present': summary.get('present', 0),
        'absent': summary.get('absent', 0),
        'late': summary.get('late', 0),
        'irregular': len(summary.get('irregularities', [])) if 'irregularities' in summary else summary.get('irregular', 0),
        'irregularStaff': sorted(code for code in irregular_staff_codes(summary) if code in visible_codes),
        'rate': summary.get('rate', 0),
        'timetableMatched': summary.get('timetableMatched', False),
        'evaluatedUntil': summary.get('evaluatedUntil'),
        'upcomingDays': summary.get('upcomingDays', 0),
        'version': report.version,
        'status': report.status,
        'readOnly': True,
    }


@require_GET
def import_report(request, import_id):
    """Rapport fige d'un import = archive du module Rapports."""
    _, error = authenticated_role(request, module='reports')
    if error:
        return error
    try:
        report = scope_by_school(WeeklyImport.objects.select_related('school', 'imported_by'), request.user).get(pk=import_id)
    except WeeklyImport.DoesNotExist:
        return error_response('Rapport introuvable.', 404)
    summary, _ = _visible_report_summary(report)
    return JsonResponse({'import': serialize_import_summary(report), 'summary': summary})


@require_http_methods(['GET', 'POST', 'PATCH', 'DELETE'])
def irregularities(request):
    if request.method == 'GET':
        _, error = authenticated_role(request, module='irregularities')
        if error:
            return error
        from .attendance_analysis import (
            analyze_rows,
            daily_start_for,
            evaluation_cutoff,
            visible_report_rows,
        )
        from .employment import has_employment_status, load_report_employment

        imports = scope_by_school(WeeklyImport.objects.select_related('school').filter(status='active'), request.user)
        week_start = request.GET.get('weekStart')
        department = canonical_school_code(request.GET.get('department', ''))
        personnel_type = request.GET.get('personnelType', '').strip()
        month = request.GET.get('month', '').strip()
        if personnel_type and personnel_type not in dict(WeeklyImport.PERSONNEL_TYPE_CHOICES):
            return error_response('Catégorie invalide.', 400)
        if month:
            try:
                date.fromisoformat(f'{month}-01')
            except ValueError:
                return error_response('Mois invalide (AAAA-MM).', 400)
            if not re.fullmatch(r'\d{4}-(0[1-9]|1[0-2])', month):
                return error_response('Mois invalide (AAAA-MM).', 400)
        if week_start:
            try:
                imports = imports.filter(week_start=date.fromisoformat(week_start))
            except ValueError:
                return error_response('Date de relevé invalide (AAAA-MM-JJ).', 400)
        if department:
            imports = imports.filter(school__code=department)
        if request.GET.get('pendingCounts') == '1':
            if not month:
                month = imports.order_by('-month').values_list('month', flat=True).first() or ''
            if month:
                imports = imports.filter(month=month)
            reports = list(imports)
            corrections = {
                (item.weekly_import_id, item.staff_member.staff_code, item.date.isoformat())
                for item in AttendanceCorrection.objects.filter(
                    weekly_import__in=reports, staff_member__is_active=True, staff_member__is_hidden=False,
                ).select_related('staff_member')
            }
            policy_for = PunctualityPolicy.resolver()
            pending_staff = {personnel_type: set() for personnel_type, _label in WeeklyImport.PERSONNEL_TYPE_CHOICES}
            for report in reports:
                policy = policy_for(report.school.code, report.personnel_type)
                report_rows = visible_report_rows(report.rows, report.school)
                analysis = analyze_rows(
                    report_rows,
                    grace_minutes=policy.grace,
                    cutoff=evaluation_cutoff(report.rows) or '',
                    school=report.school.code,
                    employment=load_report_employment(report),
                    personnel_type=report.personnel_type,
                    daily_start=daily_start_for(report.personnel_type, policy, report.school.code),
                )
                for item in analysis['irregularities']:
                    correction_key = (report.pk, item['staffCode'], item['date'])
                    if report.personnel_type in pending_staff and correction_key not in corrections:
                        pending_staff[report.personnel_type].add(item['staffCode'])
            counts = {personnel_type: len(staff_codes) for personnel_type, staff_codes in pending_staff.items()}
            return JsonResponse({'month': month or None, 'pendingCounts': counts})
        if month:
            imports = imports.filter(month=month)
        if personnel_type:
            imports = imports.filter(personnel_type=personnel_type)
        corrections = {
            (item.weekly_import_id, item.staff_member.staff_code, item.date.isoformat()): item
            for item in AttendanceCorrection.objects.filter(
                weekly_import__in=imports, staff_member__is_active=True, staff_member__is_hidden=False,
            ).select_related('staff_member')
        }
        policy_for = PunctualityPolicy.resolver()
        irregularities_list = []
        evaluated_until = {}
        # Meme moteur qu'a l'import (croisement EDT), recalcule a chaque
        # consultation : la date limite avance avec le temps et les reimports.
        for report in imports:
            policy = policy_for(report.school.code, report.personnel_type)
            report_rows = visible_report_rows(report.rows, report.school)
            cutoff = evaluation_cutoff(report_rows)
            evaluated_until[report.pk] = cutoff
            analysis = analyze_rows(
                report_rows, grace_minutes=policy.grace, cutoff=cutoff or '',
                school=report.school.code, employment=load_report_employment(report),
                personnel_type=report.personnel_type,
                daily_start=daily_start_for(report.personnel_type, policy, report.school.code),
            )
            rows_by_code = {row['code']: row for row in report_rows}
            corrected = {(code, day) for (import_id, code, day) in corrections if import_id == report.pk}
            detected_days = {(item['staffCode'], item['date']) for item in analysis['irregularities']}
            # Une justification s'applique a toute la journee (tous ses types).
            for item in analysis['irregularities']:
                correction = corrections.get((report.pk, item['staffCode'], item['date']))
                irregularities_list.append({
                    'importId': report.pk,
                    'department': report.school.code,
                    'weekStart': report.week_start.isoformat(),
                    **{key: item[key] for key in ('staffCode', 'staffName', 'date', 'firstScan', 'lastScan', 'expected', 'minutes', 'lessons', 'missedLessons')},
                    'employment': item['employment'] if has_employment_status(report.personnel_type, report.school.code) else '',
                    'lessonTime': item.get('lessonTime'),
                    'type': item['status'],
                    'status': correction.status if correction else item['status'],
                    'detectedStatus': item['status'],
                    'detail': item['reason'],
                    'reason': correction.reason if correction else '',
                    'correctionId': correction.pk if correction else None,
                })
            # Corrections saisies sur un jour sans irregularite detectee.
            for staff_code, day in sorted(corrected - detected_days, key=lambda key: (key[1], key[0])):
                correction = corrections[(report.pk, staff_code, day)]
                row = rows_by_code.get(staff_code, {})
                first_scan = next((entry.get('firstScan') for entry in row.get('days', []) if entry['date'] == day), None)
                irregularities_list.append({
                    'importId': report.pk, 'department': report.school.code, 'weekStart': report.week_start.isoformat(),
                    'staffCode': staff_code, 'staffName': row.get('name', staff_code), 'date': day,
                    'firstScan': first_scan, 'lastScan': None, 'expected': '', 'minutes': 0, 'lessons': 0, 'missedLessons': 0,
                    'type': None, 'status': correction.status, 'detectedStatus': None, 'detail': '',
                    'reason': correction.reason, 'correctionId': correction.pk, 'employment': '',
                })
        irregularities_list.sort(key=lambda item: (item['date'], item['staffName'], item['type'] or ''))
        page, page_error = paginate_queryset_list(irregularities_list, request)
        if page_error:
            return page_error
        return JsonResponse({
            'irregularities': page['items'],
            'evaluatedUntil': {str(key): value for key, value in evaluated_until.items()},
            'total': page['total'],
            'limit': page['limit'],
            'offset': page['offset'],
        })

    role, error = authenticated_role(request, module='irregularities', actions=('manage_staff',))
    if error:
        return error
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    if request.method == 'DELETE':
        return undo_correction(request, payload, role)
    valid_statuses = {choice[0] for choice in AttendanceCorrection.STATUS_CHOICES}
    status = payload.get('status')
    reason = payload.get('reason', '')
    if status not in valid_statuses or not isinstance(reason, str):
        return error_response('Statut ou motif de correction invalide.', 400)
    if request.method == 'POST':
        try:
            report_id = int(payload.get('importId'))
            report = scope_by_school(WeeklyImport.objects.all(), request.user).get(pk=report_id)
            staff = StaffMember.objects.get(
                staff_code=payload.get('staffCode'), school=report.school,
                is_active=True, is_hidden=False,
            )
            correction_date = date.fromisoformat(payload.get('date', ''))
        except (WeeklyImport.DoesNotExist, StaffMember.DoesNotExist, TypeError, ValueError):
            return error_response('Relevé, collaborateur ou date introuvable.', 404)
        if not report.week_start <= correction_date <= (report.week_start + timedelta(days=32)).replace(day=1) - timedelta(days=1):
            return error_response('La date est hors du mois importé.', 400)
    else:
        try:
            correction = scope_by_school(AttendanceCorrection.objects.select_related('weekly_import', 'staff_member'), request.user, 'weekly_import__school__code').get(pk=payload.get('id'))
        except (AttendanceCorrection.DoesNotExist, TypeError, ValueError):
            return error_response('Correction introuvable.', 404)
    # Correction et journal des decisions : enregistres ensemble ou pas du tout.
    with transaction.atomic():
        if request.method == 'POST':
            previous = (AttendanceCorrection.objects.select_for_update()
                        .filter(weekly_import=report, staff_member=staff, date=correction_date).values_list('status', flat=True).first())
            correction, _ = AttendanceCorrection.objects.update_or_create(
                weekly_import=report,
                staff_member=staff,
                date=correction_date,
                defaults={'status': status, 'reason': reason[:500], 'updated_by': request.user, 'updated_by_role': role},
            )
        else:
            previous = correction.status
            correction.status = status
            correction.reason = reason[:500]
            correction.updated_by = request.user
            correction.updated_by_role = role
            correction.save()
        # Journal des decisions : base des rapports hebdomadaires.
        DecisionLog.objects.create(
            weekly_import=correction.weekly_import,
            school=correction.weekly_import.school,
            staff_code=correction.staff_member.staff_code,
            staff_name=correction.staff_member.name,
            date=correction.date,
            previous_status=previous or 'PENDING',
            status=correction.status,
            reason=correction.reason,
            decided_by=request.user,
            decided_by_role=role,
        )
    return JsonResponse(serialize_correction(correction))


def undo_correction(request, payload, role=''):
    """Retour en arriere : la decision est retiree, le cas redevient « a traiter »."""
    try:
        correction = scope_by_school(
            AttendanceCorrection.objects.select_related('weekly_import__school', 'staff_member'), request.user, 'weekly_import__school__code',
        ).get(pk=payload.get('id'))
    except (AttendanceCorrection.DoesNotExist, TypeError, ValueError):
        return error_response('Décision introuvable.', 404)
    with transaction.atomic():
        DecisionLog.objects.create(
            weekly_import=correction.weekly_import,
            school=correction.weekly_import.school,
            staff_code=correction.staff_member.staff_code,
            staff_name=correction.staff_member.name,
            date=correction.date,
            previous_status=correction.status,
            status='PENDING',
            reason='Décision annulée',
            decided_by=request.user,
            decided_by_role=role,
        )
        removed = serialize_correction(correction)
        correction.delete()
    return JsonResponse({'deleted': removed})


def decision_author(user, role, at):
    """Auteur d'une décision : nom, rôle au moment de la décision, date."""
    return {
        'name': user.get_full_name() or user.get_username(),
        'role': role or role_for_user(user) or '',
        'at': at.isoformat() if at else None,
    }


def serialize_correction(correction):
    return {
        'decidedBy': decision_author(correction.updated_by, correction.updated_by_role, correction.updated_at),
        'id': correction.pk,
        'importId': correction.weekly_import_id,
        'staffCode': correction.staff_member.staff_code,
        'staffName': correction.staff_member.name,
        'date': correction.date.isoformat(),
        'status': correction.status,
        'reason': correction.reason,
        'updatedAt': correction.updated_at.isoformat(),
    }


@require_GET
def punctuality_ranking(request):
    _, error = authenticated_role(request, module='punctuality')
    if error:
        return error
    policy_for = PunctualityPolicy.resolver()
    year_value = request.GET.get('year')
    department = canonical_school_code(request.GET.get('department', ''))
    personnel_type = request.GET.get('personnelType', '').strip()
    reports = scope_by_school(WeeklyImport.objects.select_related('school').filter(status='active'), request.user)
    if year_value:
        try:
            year = int(year_value)
        except ValueError:
            return error_response('Année invalide.', 400)
        reports = reports.filter(week_start__year=year)
    if department:
        reports = reports.filter(school__code=department)
    if personnel_type:
        if personnel_type not in ('collaborator', 'cleaning', 'administration', 'driver'):
            return error_response('Type de personnel invalide.', 400)
        reports = reports.filter(personnel_type=personnel_type)
    month = request.GET.get('month', '').strip()
    if month:
        reports = reports.filter(month=month)
    report_list = list(reports)
    corrections = {
        (correction.weekly_import_id, correction.staff_member.staff_code, correction.date.isoformat()): correction.status
        for correction in AttendanceCorrection.objects.filter(
            weekly_import__in=report_list, staff_member__is_active=True, staff_member__is_hidden=False,
        ).select_related('staff_member')
    }
    from .attendance_analysis import (
        DAY_FILE_BY_WEEKDAY,
        build_timetable_index,
        daily_start_for,
        employment_on,
        evaluate_staff_day,
        evaluation_cutoff,
        lessons_for_day,
        match_timetable_names,
        norm_name,
        session_counts,
        session_punctuality_rate,
    )
    from .employment import has_employment_status, load_report_employment

    scores = {}
    for report in report_list:
        policy = policy_for(report.school.code, report.personnel_type)
        daily_start = daily_start_for(report.personnel_type, policy, report.school.code)
        try:
            index = {} if daily_start else build_timetable_index(report.school.code, report.personnel_type)
        except Exception:  # EDT illisible : classement sans cours plutot qu'une erreur 500
            logger.exception('Emploi du temps illisible (%s)', report.school.code)
            index = {}
        from .attendance_analysis import visible_report_rows

        report_rows = visible_report_rows(report.rows, report.school)
        matches = match_timetable_names([row['name'] for row in report_rows], index)
        cutoff = evaluation_cutoff(report_rows) or ''
        employment = load_report_employment(report)
        for row in report_rows:
            names = matches.get(norm_name(row['name']), [])
            if not names and not daily_start:
                continue  # pas dans l'EDT : pas de cours, pas de ponctualite mesurable
            entry_score = scores.setdefault(row['code'], {
                'code': row['code'], 'name': row['name'], 'department': report.school.code,
                # Administration, chauffeurs : sans statut permanent / vacataire.
                'employment': employment_on(employment, row['code'], '9999-12-31') if has_employment_status(report.personnel_type, report.school.code) else '',
                # Fiche 360° depuis le classement : nom EDT, sinon code de pointeuse.
                'teacherId': names[0] if names else row['code'],
                'personnelType': report.personnel_type,
                'eligibleDays': 0, 'punctualDays': 0, 'lateMinutes': [], 'courseDays': 0,
                'lateDays': 0, 'absentDays': 0, 'justifiedDays': 0, 'attendedDays': 0,
                'earlyLeaveDays': 0, 'earlyLeaveMinutesTotal': 0, 'missingPunchDays': 0,
                'sessions': 0, 'onTimeSessions': 0, 'lateSessions': 0, 'missedSessions': 0,
            })
            for day in row['days']:
                if day['date'] > cutoff:
                    continue
                weekday = date.fromisoformat(day['date']).weekday()
                day_key = DAY_FILE_BY_WEEKDAY.get(weekday)
                evaluation = evaluate_staff_day(day.get('scans') or [], lessons_for_day(index, names, day_key), policy.grace,
                                                employment, row['code'], day['date'], day_key, daily_start)
                if not evaluation['expected']:
                    continue
                entry_score['courseDays'] += 1
                correction_status = corrections.get((report.pk, row['code'], day['date']))
                excused = correction_status in ('JUSTIFIED', 'EXCUSED')
                corrected_present = correction_status == 'PRESENT'
                if corrected_present or (not excused and correction_status != 'ABSENT' and evaluation['status'] in ('PRESENT', 'LATE')):
                    entry_score['attendedDays'] += 1
                    if not excused and evaluation['earlyLeaveMinutes']:
                        entry_score['earlyLeaveDays'] += 1
                        entry_score['earlyLeaveMinutesTotal'] += evaluation['earlyLeaveMinutes']
                    if not excused and evaluation['missingPunch']:
                        entry_score['missingPunchDays'] += 1
                for key, value in session_counts(evaluation, correction_status).items():
                    entry_score[key] += value
                if excused:
                    entry_score['justifiedDays'] += 1
                elif correction_status == 'ABSENT' or (evaluation['status'] == 'ABSENT' and correction_status != 'PRESENT'):
                    entry_score['absentDays'] += 1
                # Une correction « Present » l'emporte sur la detection (y compris une absence).
                if correction_status in ('ABSENT', 'JUSTIFIED', 'EXCUSED') or (evaluation['status'] == 'ABSENT' and correction_status != 'PRESENT'):
                    continue
                entry_score['eligibleDays'] += 1
                entry_score['lateMinutes'].append(evaluation['lateMinutes'])
                if evaluation['status'] == 'PRESENT' or correction_status == 'PRESENT':
                    entry_score['punctualDays'] += 1
                else:
                    entry_score['lateDays'] += 1
    ranking = []
    for item in scores.values():
        eligible = item.pop('eligibleDays')
        punctual = item.pop('punctualDays')
        delays = item.pop('lateMinutes')
        if not item['courseDays']:
            continue
        item['lateMinutesTotal'] = sum(delays)
        item['eligibleDays'] = eligible
        item['punctualDays'] = punctual
        item['attendanceRate'] = round(item['attendedDays'] / item['courseDays'] * 100, 1) if item['courseDays'] else None
        item['punctualityRate'] = round(punctual / eligible * 100, 1) if eligible else 0
        item['averageLateMinutes'] = round(sum(delays) / len(delays), 1) if delays else 0
        item['sessionPunctualityRate'] = session_punctuality_rate(item)
        ranking.append(item)
    # Departage : moins d'absences, puis plus de jours evalues, puis retard moyen.
    ranking.sort(key=lambda item: (-item['punctualityRate'], item['absentDays'], -item['eligibleDays'], item['averageLateMinutes'], item['name']))
    page, page_error = paginate_queryset_list(ranking, request)
    if page_error:
        return page_error
    return JsonResponse({
        'year': int(year_value) if year_value else None,
        'month': month or None,
        'months': sorted({report.month for report in report_list}, reverse=True),
        # Règle affichée : celle du périmètre choisi (école, catégorie).
        'standardStart': policy_for(department, personnel_type).standard_start.strftime('%H:%M'),
        'graceMinutes': policy_for(department, personnel_type).late_grace_minutes,
        'ranking': page['items'],
        'total': page['total'],
        'limit': page['limit'],
        'offset': page['offset'],
    })


# Rôles qui peuvent remplacer un relevé entier lors d'un réimport.
REPLACE_REPORT_ROLES = ('Fondateur', 'DRH')

POLICY_PERSONNEL_TYPES = ('collaborator', 'aide', 'administration', 'driver', 'cleaning')


def _serialize_policy(rule, source=''):
    return {
        'id': rule.pk,
        'school': rule.school.code if rule.school_id else '',
        'personnelType': rule.personnel_type,
        'standardStart': rule.standard_start.strftime('%H:%M'),
        'graceMinutes': rule.late_grace_minutes,
        # Enseignants avec EDT : vacataires N minutes avant leur 1er cours ;
        # permanents à l'heure fixe standardStart si permanentFixedStart.
        'leadMinutes': rule.lesson_lead_minutes,
        'permanentFixedStart': rule.permanent_fixed_start,
        'source': source,
        'updatedAt': rule.updated_at.isoformat() if rule.updated_at else None,
        'updatedBy': (rule.updated_by.get_full_name() or rule.updated_by.get_username()) if rule.updated_by else '',
    }


def _policy_source(rule):
    if not rule.school_id:
        return 'general'
    return 'category' if rule.personnel_type else 'school'


def _policy_scope(payload_or_query, user):
    """(code école, catégorie) validés ; '' = règle générale / toutes catégories."""
    school_code = canonical_school_code(str(payload_or_query.get('school', '') or ''))
    personnel_type = str(payload_or_query.get('personnelType', '') or '').strip()
    if personnel_type and personnel_type not in POLICY_PERSONNEL_TYPES:
        return None, None, error_response('Catégorie invalide.', 400)
    if personnel_type and not school_code:
        return None, None, error_response('Choisissez une école pour régler une catégorie.', 400)
    if school_code:
        if not Department.objects.filter(code=school_code).exists():
            return None, None, error_response('École inconnue.', 400)
        if not can_access_school(user, school_code):
            return None, None, error_response(SCHOOL_FORBIDDEN, 403)
    return school_code, personnel_type, None


def _refresh_policy_scope(school_code, personnel_type):
    """Compteurs enregistrés des relevés concernés recalculés avec la nouvelle règle."""
    reports = WeeklyImport.objects.filter(status='active').select_related('school')
    if school_code:
        reports = reports.filter(school__code=school_code)
    if personnel_type:
        reports = reports.filter(personnel_type=personnel_type)
    refresh_report_summaries(reports)


@require_http_methods(['GET', 'PATCH', 'DELETE'])
def punctuality_policy(request):
    """Définition du retard par école et catégorie (décision du 2026-12-01).

    GET ?school=&personnelType= : règle effective du périmètre + toutes les règles.
    PATCH {school, personnelType, standardStart, graceMinutes} : crée ou modifie
    la règle de ce périmètre (school vide = règle générale).
    DELETE {school, personnelType} : retire une règle d'école ou de catégorie,
    le périmètre reprend la règle du niveau supérieur.
    """
    role, error = authenticated_role(request, module='punctuality')
    if error:
        return error
    source = request.GET if request.method == 'GET' else read_json(request)
    if not isinstance(source, dict) and request.method != 'GET':
        return error_response('Requête invalide.', 400)
    school_code, personnel_type, error = _policy_scope(source, request.user)
    if error:
        return error
    if request.method != 'GET':
        if role != 'Fondateur' and 'manage_staff' not in permissions_for_role(role)['actions']:
            return error_response('Seul le Fondateur ou la DRH peut régler le retard.', 403)
        school = Department.objects.get(code=school_code) if school_code else None
        if request.method == 'DELETE':
            if not school_code:
                return error_response('La règle générale ne peut pas être supprimée.', 400)
            PunctualityPolicy.objects.filter(school=school, personnel_type=personnel_type).delete()
        else:
            existing = (PunctualityPolicy.objects.filter(school=school, personnel_type=personnel_type).order_by('pk').first()
                        if school else PunctualityPolicy.current())
            # Nouvelle règle : part de la règle actuellement appliquée au périmètre.
            base = existing or PunctualityPolicy.for_scope(school_code, personnel_type)
            try:
                start = dt_time.fromisoformat(source['standardStart']) if source.get('standardStart') else base.standard_start
                grace = int(source.get('graceMinutes', base.late_grace_minutes))
                lead = int(source.get('leadMinutes', base.lesson_lead_minutes))
            except (TypeError, ValueError):
                return error_response('Heure, délai de grâce ou avance invalide.', 400)
            if not 0 <= grace <= 120:
                return error_response('Le délai de grâce doit être entre 0 et 120 minutes.', 400)
            if not 0 <= lead <= 180:
                return error_response('L’arrivée avant le cours doit être entre 0 et 180 minutes.', 400)
            rule = existing or PunctualityPolicy(school=school, personnel_type=personnel_type)
            rule.standard_start = start
            rule.late_grace_minutes = grace
            rule.lesson_lead_minutes = lead
            if 'permanentFixedStart' in source:
                rule.permanent_fixed_start = bool(source.get('permanentFixedStart'))
            rule.updated_by = request.user
            rule.save()
        _refresh_policy_scope(school_code, personnel_type)
    effective = PunctualityPolicy.for_scope(school_code, personnel_type)
    rules = scope_by_school(PunctualityPolicy.objects.select_related('school', 'updated_by').exclude(school__isnull=True),
                            request.user, 'school__code')
    general = PunctualityPolicy.current()
    return JsonResponse({
        'scope': {'school': school_code, 'personnelType': personnel_type},
        **_serialize_policy(effective, _policy_source(effective)),
        'general': _serialize_policy(general, 'general'),
        'rules': [_serialize_policy(rule, _policy_source(rule))
                  for rule in sorted(rules, key=lambda item: (item.school.code, item.personnel_type))],
    })


@require_http_methods(['GET', 'POST', 'DELETE'])
def bonuses(request):
    if request.method == 'DELETE':
        return delete_bonuses(request)
    if request.method == 'GET':
        _, error = authenticated_role(request, module='bonuses')
        if error:
            return error
        records = scope_by_school(StaffBonus.objects.select_related('staff_member', 'staff_member__school', 'awarded_by'), request.user, 'staff_member__school__code').order_by('-awarded_on', 'staff_member__name')
        department = canonical_school_code(request.GET.get('department', ''))
        year_value = request.GET.get('year', '').strip()
        month_value = request.GET.get('month', '').strip()
        if department:
            records = records.filter(staff_member__school__code=department)
        # Primes existantes de l'ecole (pour rechercher une prime precise) et mois concernes.
        school_records = records
        bonus_type = request.GET.get('type', '').strip()
        title = request.GET.get('title', '').strip()
        staff_code = request.GET.get('staff', '').strip()
        search = request.GET.get('q', '').strip()
        personnel_type = request.GET.get('category', '').strip()
        employment = request.GET.get('employment', '').strip()
        subject = request.GET.get('subject', '').strip()
        class_name = request.GET.get('class', '').strip()
        if bonus_type:
            records = records.filter(bonus_type=bonus_type)
        if title:
            records = records.filter(title=title)
        if staff_code:
            records = records.filter(staff_member__staff_code=staff_code)
        if personnel_type:
            records = records.filter(staff_member__personnel_type=personnel_type)
        if employment:
            records = records.filter(staff_member__employment_type=employment)
        if subject:
            records = records.filter(staff_member__subject__iexact=subject)
        if class_name:
            records = records.filter(staff_member__class_name__iexact=class_name)
        if search:
            records = records.filter(Q(staff_member__name__icontains=search) | Q(staff_member__staff_code__icontains=search) | Q(title__icontains=search) | Q(note__icontains=search))
        if month_value:
            try:
                year, month_number = (int(part) for part in month_value.split('-'))
            except ValueError:
                return error_response('Mois invalide (AAAA-MM).', 400)
            records = records.filter(awarded_on__year=year, awarded_on__month=month_number)
        if year_value:
            try:
                records = records.filter(awarded_on__year=int(year_value))
            except ValueError:
                return error_response('Année invalide.', 400)
        page, page_error = paginate_queryset(records, request, max_limit=2000)
        if page_error:
            return page_error
        catalog = (school_records.values('title', 'bonus_type').annotate(count=Count('id')).order_by('title'))
        return JsonResponse({
            'bonuses': [serialize_bonus(item) for item in page['items']],
            'titles': [{'title': item['title'], 'bonusType': item['bonus_type'], 'count': item['count']} for item in catalog],
            'months': [value.strftime('%Y-%m') for value in school_records.dates('awarded_on', 'month', order='DESC')],
            'amountTotal': _amount_total(records),
            'total': page['total'],
            'limit': page['limit'],
            'offset': page['offset'],
        })

    _, error = authenticated_role(request, module='bonuses', actions=('manage_bonuses',))
    if error:
        return error
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    # Attribution groupee (validation d'une simulation) : tout ou rien.
    if 'items' in payload:
        items = payload.get('items')
        if not isinstance(items, list) or not 1 <= len(items) <= 500:
            return error_response('Liste de primes invalide (1 à 500).', 400)
        prepared = []
        skipped = []
        # Ponctualite deja retenue dans ce lot (collaborateur, annee, mois).
        punctuality_in_batch = set()
        for index, item in enumerate(items, start=1):
            bonus, problem = _prepare_bonus(item, request.user)
            if not problem and bonus.bonus_type == 'PUNCTUALITY':
                key = (bonus.staff_member_id, bonus.awarded_on.year, bonus.awarded_on.month)
                problem = 'duplicate' if key in punctuality_in_batch else None
                punctuality_in_batch.add(key)
            if problem == 'duplicate':
                skipped.append({'staffCode': item.get('staffCode') if isinstance(item, dict) else None, 'reason': 'Prime de ponctualité déjà attribuée ce mois-ci.'})
                continue
            if problem:
                return error_response(f'Prime n°{index} : {problem}', 400)
            prepared.append(bonus)
        with transaction.atomic():
            for bonus in prepared:
                bonus.save()
        return JsonResponse({'created': [serialize_bonus(bonus) for bonus in prepared], 'skipped': skipped}, status=201)
    bonus, problem = _prepare_bonus(payload, request.user)
    if problem == 'duplicate':
        return error_response('Une prime de ponctualité a déjà été attribuée à ce collaborateur pour ce mois.', 409)
    if problem:
        return error_response(problem, 400)
    bonus.save()
    return JsonResponse(serialize_bonus(bonus), status=201)


def _amount_total(records):
    """Somme des montants calculee en base, au centime (meme rendu quel que soit le SGBD)."""
    total = records.aggregate(total=Sum('amount'))['total']
    return str(total.quantize(Decimal('0.01'))) if total is not None else '0'


def delete_bonuses(request):
    """DELETE ?ids=1,2,3 : retire des primes (retour en arriere apres une attribution)."""
    _, error = authenticated_role(request, module='bonuses', actions=('manage_bonuses',))
    if error:
        return error
    try:
        ids = sorted({int(value) for value in request.GET.get('ids', '').split(',') if value.strip()})
    except ValueError:
        return error_response('Identifiants de primes invalides.', 400)
    if not 1 <= len(ids) <= 500:
        return error_response('Indiquez de 1 à 500 primes à retirer.', 400)
    records = scope_by_school(StaffBonus.objects.select_related('staff_member', 'staff_member__school', 'awarded_by'), request.user, 'staff_member__school__code').filter(pk__in=ids)
    removed = [serialize_bonus(item) for item in records]
    if len(removed) != len(ids):
        return error_response('Prime introuvable.', 404)
    records.delete()
    logger.info('Primes retirees %s par %s', ids, request.user.get_username())
    return JsonResponse({'deleted': removed})


def _prepare_bonus(payload, user):
    """Valide une prime (sans l'enregistrer). Retourne (prime, None) ou (None, probleme)."""
    if not isinstance(payload, dict):
        return None, 'Requête invalide.'
    try:
        staff = StaffMember.objects.select_related('school').get(
            staff_code=payload.get('staffCode'), is_active=True, is_hidden=False,
        )
        awarded_on = date.fromisoformat(payload.get('awardedOn', ''))
        amount = Decimal(str(payload.get('amount', '')))
    except (StaffMember.DoesNotExist, TypeError, ValueError, InvalidOperation):
        return None, 'Collaborateur, date ou montant invalide.'
    bonus_type = payload.get('bonusType')
    title = payload.get('title')
    note = payload.get('note', '')
    valid_types = {choice[0] for choice in StaffBonus.BONUS_TYPES}
    if bonus_type not in valid_types or not isinstance(title, str) or not title.strip() or not amount.is_finite() or amount < 0 or not isinstance(note, str):
        return None, 'Type, intitulé, montant ou note invalide.'
    if not can_access_school(user, staff.school.code):
        return None, SCHOOL_FORBIDDEN
    school = payload.get('department')
    if school and staff.school.code != school:
        return None, f'{staff.name} n’appartient pas à l’école {school}.'
    if bonus_type == 'PUNCTUALITY' and StaffBonus.objects.filter(
        staff_member=staff, bonus_type='PUNCTUALITY', awarded_on__year=awarded_on.year, awarded_on__month=awarded_on.month,
    ).exists():
        return None, 'duplicate'
    return StaffBonus(
        staff_member=staff,
        bonus_type=bonus_type,
        title=title.strip()[:160],
        amount=amount,
        awarded_on=awarded_on,
        note=note[:500],
        awarded_by=user,
    ), None


def serialize_bonus(bonus):
    return {
        'id': bonus.pk,
        'staffCode': bonus.staff_member.staff_code,
        'staffName': bonus.staff_member.name,
        'department': bonus.staff_member.school.code,
        'bonusType': bonus.bonus_type,
        'title': bonus.title,
        'amount': str(bonus.amount),
        'awardedOn': bonus.awarded_on.isoformat(),
        'note': bonus.note,
        'awardedBy': bonus.awarded_by.get_full_name() or bonus.awarded_by.username,
        'category': bonus.staff_member.personnel_type,
        'employment': display_employment(bonus.staff_member),
        'subject': bonus.staff_member.subject,
        'className': bonus.staff_member.class_name,
    }


@require_GET
def report_months(request):
    """Tous les mois ayant un relevé actif (écoles accessibles), du plus récent au
    plus ancien. Sans limite : sert au sélecteur de mois global, qui doit rester
    complet après des années d'utilisation (la liste des relevés, elle, est paginée)."""
    _, error = authenticated_role(request)
    if error:
        return error
    reports = scope_by_school(WeeklyImport.objects.filter(status='active'), request.user)
    school = canonical_school_code(request.GET.get('school', ''))
    if school:
        reports = reports.filter(school__code=school)
    personnel_type = request.GET.get('personnelType', '').strip()
    if personnel_type:
        reports = reports.filter(personnel_type=personnel_type)
    months = sorted(set(reports.values_list('month', flat=True)), reverse=True)
    return JsonResponse({'months': [month for month in months if month]})
