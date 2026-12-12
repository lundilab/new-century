"""API du statut permanent / vacataire (module Collaborateurs).

- GET  /api/rh/staff/employment/?school=NCIL      statuts des collaborateurs
- POST /api/rh/staff/employment/import/           fichier des grades (DRH / Fondateur)
- GET  /api/rh/staff/<id>/employment/             historique d'un collaborateur
- POST /api/rh/staff/<id>/employment/             changement de statut (et jours d'un permanent) a une date (DRH / Fondateur)
"""
import logging
from datetime import date

from django.db.models import Count
from django.http import JsonResponse
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from . import attendance_analysis as aa
from . import employment as emp
from .models import PERSONNEL_TYPE_CHOICES, Staff, WeeklyImport
from .schools import SCHOOL_FORBIDDEN, can_access_school, resolve_school
from .views import authenticated_role, client_message, error_response, read_json, refresh_report_summaries

logger = logging.getLogger(__name__)


def _school(request, code):
    return resolve_school(request.user, code)


def _lessons_by_day(school, staff, personnel_type='collaborator'):
    """{code: {jour: nombre de cours a l'EDT}} : aide a cocher les jours d'un permanent."""
    try:
        index = aa.build_timetable_index(school.code, personnel_type)
    except Exception:  # EDT illisible : la liste reste utilisable
        logger.exception('Emploi du temps illisible')
        return {}
    matches = aa.match_timetable_names([person.name for person in staff], index)
    result = {}
    for person in staff:
        names = matches.get(aa.norm_name(person.name), [])
        counts = {day: len(aa.lessons_for_day(index, names, day)) for day in emp.WEEKDAYS}
        result[person.staff_code] = {day: count for day, count in counts.items() if count}
    return result


def _serialize_staff(person, history, lessons_by_day=None):
    result = {
        'id': person.pk,
        'code': person.staff_code,
        'name': person.name,
        'subject': person.subject,
        'personnelType': person.personnel_type,
        'lessonsByDay': (lessons_by_day or {}).get(person.staff_code, {}),
    }
    if emp.has_employment_status(person.personnel_type, person.school.code):
        result.update({
            'employment': person.employment_type,
            'workDays': list(person.work_days or []),
            'history': [emp.serialize_change(change) for change in history],
        })
    return result


@require_GET
def school_employment(request):
    _, error = authenticated_role(request, module='collaborators')
    if error:
        return error
    school, error = _school(request, request.GET.get('school'))
    if error:
        return error
    personnel_type = request.GET.get('personnelType', 'collaborator').strip()
    if personnel_type not in dict(PERSONNEL_TYPE_CHOICES):
        return error_response('Catégorie invalide.', 400)
    staff = list(Staff.objects.filter(
        school=school, is_active=True, is_hidden=False, personnel_type=personnel_type,
    ).select_related('school').prefetch_related('employment_changes__changed_by'))
    has_employment_status = emp.has_employment_status(personnel_type, school.code)
    counts = (
        {kind: sum(1 for person in staff if person.employment_type == kind) for kind in emp.EMPLOYMENT_TYPES}
        if has_employment_status else {}
    )
    # Permanents (fichier des grades) dont les jours restent a cocher.
    if has_employment_status:
        counts['daysMissing'] = sum(1 for person in staff if person.employment_type == emp.PERMANENT and not person.work_days)
    lessons = _lessons_by_day(school, staff, personnel_type)
    category_counts = {
        item['personnel_type']: item['total']
        for item in Staff.objects.filter(school=school, is_active=True, is_hidden=False)
        .values('personnel_type').annotate(total=Count('pk'))
    }
    return JsonResponse({
        'school': {'code': school.code, 'name': school.name},
        'personnelType': personnel_type,
        'counts': counts,
        'categoryCounts': category_counts,
        'staff': [_serialize_staff(person, person.employment_changes.all(), lessons) for person in staff],
    })


@require_POST
def employment_import(request):
    _, error = authenticated_role(request, module='collaborators', actions=('manage_staff',))
    if error:
        return error
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    school, error = _school(request, payload.get('school'))
    if error:
        return error
    personnel_type = payload.get('personnelType', 'collaborator')
    if not emp.has_employment_status(personnel_type, school.code):
        return error_response('Le statut permanent / vacataire concerne uniquement les enseignants de NCIL et NCIL2 (écoles avec emploi du temps).', 400)
    rows = payload.get('rows')
    if not isinstance(rows, list) or not rows or len(rows) > 2000:
        return error_response('Le fichier des grades est vide ou trop volumineux.', 400)
    result = emp.import_grades(school, rows, user=request.user, personnel_type=personnel_type)
    _refresh_counters(school, personnel_type)
    if not result['entries']:
        return error_response('Aucune ligne reconnue : colonnes attendues Nom | Fonction | Matière | Perm/Vac.', 400)
    logger.info('Fichier des grades %s importe pour %s par %s : %s statut(s) appliques',
                str(payload.get('filename', ''))[:120], school.code, request.user.get_username(), len(result['applied']))
    return JsonResponse({'school': school.code, **result})


def _refresh_counters(school, personnel_type):
    """Compteurs enregistres (Vue d'ensemble) recalcules apres un changement de statut."""
    refresh_report_summaries(WeeklyImport.objects.filter(school=school, personnel_type=personnel_type, status='active')
                             .select_related('school'))


@require_http_methods(['GET', 'POST'])
def staff_employment(request, staff_id):
    if request.method == 'GET':
        _, error = authenticated_role(request, module='collaborators')
    else:
        _, error = authenticated_role(request, module='collaborators', actions=('manage_staff',))
    if error:
        return error
    try:
        person = Staff.objects.select_related('school').get(pk=staff_id)
    except Staff.DoesNotExist:
        return error_response('Collaborateur introuvable.', 404)
    if not can_access_school(request.user, person.school.code):
        return error_response(SCHOOL_FORBIDDEN, 403)
    if not emp.has_employment_status(person.personnel_type, person.school.code):
        return error_response('Le statut permanent / vacataire concerne uniquement les enseignants de NCIL et NCIL2 (écoles avec emploi du temps).', 400)
    if request.method == 'POST':
        payload = read_json(request)
        if not isinstance(payload, dict):
            return error_response('Requête invalide.', 400)
        employment = payload.get('employment')
        if employment not in emp.EMPLOYMENT_TYPES:
            return error_response('Statut invalide : permanent ou vacataire.', 400)
        # « correction » : les jours étaient faux, le statut s'applique à tous les
        # mois ; « date » : changement de contrat à partir d'une date.
        mode = payload.get('mode', 'date')
        if mode not in ('correction', 'date'):
            return error_response('Mode invalide : correction ou date.', 400)
        try:
            effective_from = date.fromisoformat(str(payload.get("effectiveFrom") or aa.today_local().isoformat()))
        except ValueError:
            return error_response('Date d’effet invalide.', 400)
        comment = payload.get('comment', '')
        if not isinstance(comment, str):
            return error_response('Commentaire invalide.', 400)
        try:
            emp.set_employment(person, employment, effective_from, user=request.user, comment=comment.strip(),
                               work_days=payload.get('workDays'), replace_history=mode == 'correction')
        except ValueError as exc:
            return error_response(client_message(exc, 'Statut invalide.'), 400)
        person.refresh_from_db()
        logger.info('Statut de %s : %s %s %s (par %s)', person.staff_code, employment,
                    ','.join(person.work_days or []),
                    'correction de tout l historique' if mode == 'correction' else f'a partir du {effective_from}',
                    request.user.get_username())
        _refresh_counters(person.school, person.personnel_type)
    history = person.employment_changes.select_related('changed_by').order_by('effective_from', 'changed_at')
    return JsonResponse({
        'staff': _serialize_staff(
            person, history, _lessons_by_day(person.school, [person], person.personnel_type),
        ),
    })
