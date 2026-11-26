"""Vues API du module Emploi du temps (DATA_POINTEUSE, par école et catégorie)."""
import logging

from django.contrib.auth import get_user_model
from django.http import JsonResponse
from django.views.decorators.http import require_GET, require_http_methods

from . import timetable
from .schools import SCHOOL_FORBIDDEN, can_access_school, canonical_school_code
from .views import authenticated_role, client_message, error_response, read_json

logger = logging.getLogger(__name__)


MAX_SLOTS = timetable.MAX_SLOTS


def _school(request):
    """Ecole de l'EDT (?school=). Absente : NCIL (fichiers historiques)."""
    from .departments import DEPARTMENT_CODES

    code = canonical_school_code(request.GET.get("school", timetable.LEGACY_SCHOOL)) or timetable.LEGACY_SCHOOL
    if code not in DEPARTMENT_CODES:
        return None, error_response("École inconnue : vérifiez le code de l’école.", 400)
    if not can_access_school(request.user, code):
        return None, error_response(SCHOOL_FORBIDDEN, 403)
    return code, None


def _personnel_type(request):
    value = request.GET.get("personnelType") or request.POST.get("personnelType") or "collaborator"
    if value not in timetable.PERSONNEL_TYPE_FOLDERS:
        return None, error_response("Type de personnel invalide.", 400)
    return value, None


def _principal_name(school):
    """Nom du compte Proviseur affecte a l'etablissement demande."""
    user_model = get_user_model()
    principal = (
        user_model.objects
        .filter(is_active=True, groups__name='Proviseur', schools_link__school__code=school)
        .exclude(first_name='', last_name='')
        .distinct()
        .order_by('pk')
        .first()
    )
    return principal.get_full_name() if principal else ''


def _timetable_error(exc):
    if isinstance(exc, FileNotFoundError):
        # Jamais le chemin du fichier sur le serveur.
        logger.warning("Emploi du temps introuvable : %s", exc)
        return error_response("Fichier d'emploi du temps introuvable pour ce jour.", 404)
    if isinstance(exc, ValueError):
        return error_response(client_message(exc, "Emploi du temps invalide."), 400)
    logger.exception("Erreur module emploi du temps")
    return error_response("Impossible de lire l'emploi du temps.", 500)


@require_GET
def timetable_days(request):
    _, error = authenticated_role(request, module="timetable")
    if error:
        return error
    school, error = _school(request)
    if error:
        return error
    personnel_type, error = _personnel_type(request)
    if error:
        return error
    try:
        days = timetable.day_overview(school, personnel_type)
    except Exception as exc:
        return _timetable_error(exc)
    return JsonResponse({
        "days": days, "school": school, "personnelType": personnel_type,
        "directory": str(timetable.timetable_dir(school, personnel_type)),
        "principalName": _principal_name(school),
    })


@require_GET
def timetable_day(request, day):
    _, error = authenticated_role(request, module="timetable")
    if error:
        return error
    school, error = _school(request)
    if error:
        return error
    personnel_type, error = _personnel_type(request)
    if error:
        return error
    try:
        grid = timetable.read_day_grid(day, school, personnel_type)
    except Exception as exc:
        return _timetable_error(exc)
    meta = next((d for d in timetable.DAY_FILES if d[0] == day), (day, day, ""))
    return JsonResponse({
        "day": meta[0], "label": meta[1], "english": meta[2], "school": school, "personnelType": personnel_type,
        "file": f"{meta[0]}.xlsx",
        "columns": grid["columns"], "slots": grid["slots"],
        "principalName": _principal_name(school),
    })


@require_http_methods(["PATCH"])
def timetable_cell(request, day):
    _, error = authenticated_role(
        request, module="timetable", actions=("manage_timetable",))
    if error:
        return error
    school, error = _school(request)
    if error:
        return error
    personnel_type, error = _personnel_type(request)
    if error:
        return error
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response("Requete invalide.", 400)
    slot_time = payload.get("slot", "")
    class_code = payload.get("classCode", payload.get("class_code", ""))
    value = payload.get("value", "")
    if not isinstance(slot_time, str) or not slot_time.strip():
        return error_response("Creneau manquant.", 400)
    if not isinstance(class_code, str) or not class_code.strip():
        return error_response("Classe manquante.", 400)
    if not isinstance(value, str):
        return error_response("Valeur invalide.", 400)
    if len(value) > 500:
        return error_response("Valeur trop longue (500 caracteres max).", 400)
    try:
        timetable.write_cell(day, slot_time.strip(), class_code.strip(), value, school, personnel_type)
    except Exception as exc:
        return _timetable_error(exc)
    logger.info("EDT %s modifie (%s / %s) par %s",
                day, slot_time, class_code, request.user.get_username())
    try:
        grid = timetable.read_day_grid(day, school, personnel_type)
    except Exception as exc:
        return _timetable_error(exc)
    return JsonResponse({"ok": True, "day": day,
                         "columns": grid["columns"], "slots": grid["slots"]})


@require_http_methods(["POST"])
def timetable_upload(request, day):
    """Remplace tout un jour depuis une grille envoyee par le front.

    Body: {columns: [...], slots: [{time, cells: {...}}]}.
    Reconstruit le fichier en conservant l'en-tete et la colonne jour.
    """
    _, error = authenticated_role(
        request, module="timetable", actions=("manage_timetable",))
    if error:
        return error
    school, error = _school(request)
    if error:
        return error
    personnel_type, error = _personnel_type(request)
    if error:
        return error
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response("Requete invalide.", 400)
    columns = payload.get("columns")
    slots = payload.get("slots")
    if not isinstance(columns, list) or not isinstance(slots, list):
        return error_response("Grille manquante (columns + slots).", 400)
    if len(slots) > MAX_SLOTS:
        return error_response(f"Trop de creneaux (maximum {MAX_SLOTS}).", 400)
    columns = [str(c).strip()[:40] for c in columns if str(c).strip()][:30]
    if not columns:
        return error_response("Aucune colonne de classe.", 400)
    from .timetable_import import archive_current

    try:
        # Ancienne version archivee : l'enregistrement peut etre annule (restauration).
        with timetable.school_lock(school):
            archive = archive_current([day], school, personnel_type)
            timetable.write_day_grid(day, school, columns, slots, personnel_type)
    except ValueError as exc:
        return error_response(client_message(exc, "Grille d'emploi du temps invalide."), 400)
    except Exception:
        logger.exception("Echec reecriture emploi du temps %s", day)
        return error_response("Echec de l'enregistrement du fichier.", 500)
    logger.info("EDT %s reecrit (%d creneaux) par %s",
                day, len(slots), request.user.get_username())
    return JsonResponse({"ok": True, "day": day, "slots": len(slots), "archive": archive.rsplit("/", 1)[-1] if archive else None})


@require_http_methods(["POST"])
def timetable_replace(request):
    """Remplace l'EDT d'une ecole : un jour (scope=day&day=lundi) ou tout l'EDT (scope=all).

    multipart : files (un ou plusieurs .xlsx), scope, day, dryRun=1 pour un apercu
    sans ecriture. Les fichiers remplaces sont archives dans _archives/.
    """
    from . import timetable_import as ti

    _, error = authenticated_role(request, module="timetable", actions=("manage_timetable",))
    if error:
        return error
    school, error = _school(request)
    if error:
        return error
    personnel_type, error = _personnel_type(request)
    if error:
        return error
    scope = request.POST.get("scope", "all")
    day = request.POST.get("day", "").strip().lower()
    if scope not in ("day", "all"):
        return error_response("Portée invalide : « day » ou « all ».", 400)
    if scope == "day" and day not in timetable.DAY_KEYS:
        return error_response("Choisissez le jour à remplacer.", 400)
    files = [(handle.name, handle) for handle in request.FILES.getlist("files")]
    try:
        grids, source = ti.build_grids(files, scope, day or None)
    except ti.TimetableFormatError as exc:
        return error_response(client_message(exc, "Fichier d'emploi du temps invalide."), 400)
    summary = ti.summarize(grids, source)
    if request.POST.get("dryRun") in ("1", "true"):
        return JsonResponse({
            "ok": True, "dryRun": True, "school": school,
            "personnelType": personnel_type, "scope": scope, **summary,
        })
    try:
        archive = ti.replace_timetable(grids, school, personnel_type)
    except Exception:
        logger.exception("Echec du remplacement de l'EDT %s", school)
        return error_response("Echec de l'enregistrement de l'emploi du temps.", 500)
    logger.info("EDT %s remplace (%s : %s) par %s", school, scope, ", ".join(grids), request.user.get_username())
    return JsonResponse({
        "ok": True, "dryRun": False, "school": school, "personnelType": personnel_type, "scope": scope, **summary,
        "archived": bool(archive), "archive": archive.rsplit("/", 1)[-1] if archive else None, "days": summary["days"], "overview": timetable.day_overview(school, personnel_type),
    })


@require_http_methods(["GET", "POST"])
def timetable_archives(request):
    """GET : versions archivees de l'EDT. POST {archive} : restaure cette version."""
    from . import timetable_import as ti

    actions = ("manage_timetable",) if request.method == "POST" else ()
    _, error = authenticated_role(request, module="timetable", actions=actions)
    if error:
        return error
    school, error = _school(request)
    if error:
        return error
    personnel_type, error = _personnel_type(request)
    if error:
        return error
    if request.method == "GET":
        return JsonResponse({
            "school": school, "personnelType": personnel_type,
            "archives": ti.list_archives(school, personnel_type),
        })
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response("Requete invalide.", 400)
    try:
        days, backup = ti.restore_archive(payload.get("archive"), school, personnel_type)
    except ti.TimetableFormatError as exc:
        return error_response(client_message(exc, "Fichier d'emploi du temps invalide."), 400)
    logger.info("EDT %s restaure depuis %s (%s) par %s", school, payload.get("archive"), ", ".join(days), request.user.get_username())
    return JsonResponse({"ok": True, "school": school, "restored": days, "archived": bool(backup),
                         "backup": backup.rsplit("/", 1)[-1] if backup else None,
                         "overview": timetable.day_overview(school, personnel_type)})
