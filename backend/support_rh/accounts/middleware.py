"""Garde-fous transverses de l'API RH."""
import json

from django.http import JsonResponse

from .schools import SCHOOL_FORBIDDEN, allowed_school_codes, canonical_school_code

SCHOOL_KEYS = ("school", "department")


def _requested_schools(request):
    """Codes d'ecole cites dans la requete (query string et corps JSON)."""
    codes = {request.GET.get(key, "") for key in SCHOOL_KEYS}
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and request.content_type == "application/json":
        try:
            payload = json.loads(request.body or b"{}")
        except (ValueError, UnicodeDecodeError):
            payload = None
        items = [payload] if isinstance(payload, dict) else []
        if isinstance(payload, dict) and isinstance(payload.get("items"), list):
            items += [item for item in payload["items"] if isinstance(item, dict)]
        for item in items:
            codes.update(item.get(key) for key in SCHOOL_KEYS if isinstance(item.get(key), str))
    # Alias (ncil2, NCILBS…) ramenés au code canonique : même contrôle que les vues.
    return {canonical_school_code(code) for code in codes if code and code.strip()}


CHANGE_PASSWORD_MESSAGE = "Choisissez d’abord votre nouveau mot de passe (mot de passe provisoire)."
# Seules routes ouvertes avec un mot de passe provisoire : de quoi se connecter,
# lire son profil et changer de mot de passe. Tout le reste de /api/ (RH, NCSS,
# comptes, rôles, demandes de réinitialisation) attend le nouveau mot de passe.
PASSWORD_CHANGE_OPEN_PATHS = frozenset({
    "/api/health/",
    "/api/auth/csrf/",
    "/api/auth/login/",
    "/api/auth/me/",
    "/api/auth/logout/",
    "/api/auth/password/",
    "/api/auth/password-reset/",
    "/api/auth/password-reset/status/",
})


class PasswordChangeMiddleware:
    """Mot de passe provisoire : l'API reste fermee tant qu'il n'a pas ete change."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if (
            request.path.startswith("/api/")
            and request.path not in PASSWORD_CHANGE_OPEN_PATHS
            and request.user.is_authenticated
        ):
            from .views import must_change_password

            if must_change_password(request.user):
                return JsonResponse({"error": CHANGE_PASSWORD_MESSAGE, "code": "password_change_required"}, status=403)
        return self.get_response(request)


class SchoolScopeMiddleware:
    """Refuse (403) toute requete /api/rh/ visant une ecole non attribuee."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.path.startswith("/api/rh/") and request.user.is_authenticated:
            allowed = allowed_school_codes(request.user)
            if allowed is not None:
                from .models import School

                requested = _requested_schools(request)
                known = set(School.objects.filter(code__in=requested).values_list("code", flat=True))
                if not known <= allowed:
                    return JsonResponse({"error": SCHOOL_FORBIDDEN}, status=403)
        return self.get_response(request)


class ApiNoStoreMiddleware:
    """Réponses de l'API jamais mises en cache (navigateur, proxy) : chaque
    écran relit les données à jour du serveur, en particulier après une
    synchronisation de la pointeuse."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        if request.path.startswith("/api/"):
            response["Cache-Control"] = "no-store"
            # Une API JSON ne charge rien et ne s'affiche jamais dans un cadre.
            response.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
            response.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
        return response
