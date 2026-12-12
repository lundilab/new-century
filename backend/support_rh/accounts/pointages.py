"""API des imports NCSS et des pointages mensuels normalises."""
import json
import logging
import re
import shutil
import uuid
from calendar import monthrange
from datetime import date
from pathlib import Path

from django.conf import settings
from django.db.models import Q
from django.http import JsonResponse
from django.views.decorators.http import require_GET, require_POST

from .departments import DEPARTMENT_CODES
from .models import PERSONNEL_TYPE_CHOICES, NcssDepartment, NcssPunch, School, Staff, WeeklyImport
from .ncss_import import ImportFileError, NcssSyncError, import_export_file, sync_ncss
from .schools import SCHOOL_FORBIDDEN, can_access_school, canonical_school_code, scope_by_school
from .views import authenticated_role, client_message, error_response

logger = logging.getLogger(__name__)
MONTH_RE = re.compile(r'^\d{4}-(0[1-9]|1[0-2])$')
MAX_UPLOAD_SIZE = 10 * 1024 * 1024


def _month(value):
    value = str(value or '').strip()
    if not MONTH_RE.fullmatch(value):
        return None
    try:
        date(int(value[:4]), int(value[5:]), 1)
    except ValueError:
        return None
    return value


def _visible_ncss_schools(user):
    return scope_by_school(
        School.objects.filter(source_system='ncss', code__in=DEPARTMENT_CODES),
        user,
        'code',
    )



@require_GET
def schools(request):
    _, error = authenticated_role(request, module='attendance')
    if error:
        return error
    return JsonResponse({
        'ecoles': list(_visible_ncss_schools(request.user).values('code', 'name')),
    })


@require_GET
def departments(request):
    _, error = authenticated_role(request, module='attendance')
    if error:
        return error
    school_code = canonical_school_code(request.GET.get('ecole', ''))
    queryset = NcssDepartment.objects.select_related('school')
    if school_code:
        school = _visible_ncss_schools(request.user).filter(code=school_code).first()
        if school is None:
            return error_response('Ecole inconnue ou non autorisee.', 403)
        queryset = queryset.filter(school=school)
    else:
        queryset = queryset.filter(school__in=_visible_ncss_schools(request.user))
    return JsonResponse({
        'departements': [
            {
                'id': item.pk,
                'remoteId': item.remote_id,
                'ecole': item.school.code,
                'nom': item.name,
                'personnelType': item.personnel_type,
            }
            for item in queryset
        ],
    })


@require_GET
def months(request):
    _, error = authenticated_role(request, module='attendance')
    if error:
        return error
    queryset = NcssPunch.objects.filter(staff__school__in=_visible_ncss_schools(request.user))
    school_code = canonical_school_code(request.GET.get('ecole', ''))
    if school_code:
        if not _visible_ncss_schools(request.user).filter(code=school_code).exists():
            return error_response('Ecole inconnue ou non autorisee.', 403)
        queryset = queryset.filter(staff__school__code=school_code)
    return JsonResponse({'mois': list(queryset.order_by('-month').values_list('month', flat=True).distinct())})


@require_GET
def pointages(request):
    _, error = authenticated_role(request, module='attendance')
    if error:
        return error
    month = _month(request.GET.get('mois'))
    if month is None:
        return error_response('Le parametre mois doit respecter le format AAAA-MM.', 400)
    school_code = canonical_school_code(request.GET.get('ecole', ''))
    department_name = request.GET.get('departement', '').strip()
    personnel_type = request.GET.get('personnelType', '').strip()
    if personnel_type and personnel_type not in dict(PERSONNEL_TYPE_CHOICES):
        return error_response('Catégorie invalide.', 400)
    search = request.GET.get('search', '').strip()
    try:
        limit = int(request.GET.get('limit', '500'))
        offset = int(request.GET.get('offset', '0'))
    except ValueError:
        return error_response('Pagination invalide.', 400)
    if not 1 <= limit <= 500 or offset < 0:
        return error_response('Pagination invalide (limit 1-500, offset positif ou nul).', 400)

    staff = Staff.objects.filter(
        school__in=_visible_ncss_schools(request.user),
        is_active=True,
        is_hidden=False,
        ncss_department__isnull=False,
        ncss_punches__month=month,
    )
    if school_code:
        if not _visible_ncss_schools(request.user).filter(code=school_code).exists():
            return error_response('Ecole inconnue ou non autorisee.', 403)
        staff = staff.filter(school__code=school_code)
    if personnel_type:
        staff = staff.filter(personnel_type=personnel_type)
    if department_name:
        staff = staff.filter(
            Q(ncss_department__name=department_name)
            | Q(ncss_department__remote_id=department_name)
        )
    if search:
        staff = staff.filter(Q(staff_code__icontains=search) | Q(name__icontains=search))
    staff = staff.select_related('school', 'ncss_department').distinct().order_by('staff_code')
    total = staff.count()
    selected_staff = list(staff[offset:offset + limit])
    staff_ids = [person.pk for person in selected_staff]
    punch_rows = NcssPunch.objects.filter(
        staff_id__in=staff_ids,
        month=month,
    ).values_list('staff_id', 'date', 'heure_arrivee')
    punches = {}
    for staff_id, day, arrival in punch_rows:
        punches.setdefault(staff_id, {})[day.day] = arrival.strftime('%H:%M') if arrival else '-'

    # Vue detaillee : tous les pointages du jour (arrivee, depart...) tels que
    # le releve synchronise les donne. Aucun retard ni absence n'est calcule ici.
    wanted = {person.staff_code for person in selected_staff}
    scans_by_code = {}
    reports = WeeklyImport.objects.filter(
        school__in={person.school_id for person in selected_staff},
        month=month,
        status='active',
    ).only('pk', 'rows')
    for report in reports:
        for row in report.rows or []:
            code = row.get('code')
            if code not in wanted:
                continue
            for day in row.get('days') or []:
                scans = [scan for scan in day.get('scans') or [] if scan]
                if scans and len(day.get('date', '')) == 10:
                    scans_by_code.setdefault(code, {})[day['date'][8:10]] = scans

    day_count = monthrange(int(month[:4]), int(month[5:]))[1]
    rows = []
    for person in selected_staff:
        person_punches = punches.get(person.pk, {})
        rows.append({
            'ecole': person.school.code,
            'departement': person.ncss_department.name,
            'code': person.staff_code,
            'nom': person.name,
            'days': {
                f'{day:02d}': person_punches.get(day, '-')
                for day in range(1, day_count + 1)
            },
            'pointages': scans_by_code.get(person.staff_code, {}),
        })
    return JsonResponse({'total': total, 'limit': limit, 'offset': offset, 'rows': rows})


@require_POST
def import_upload(request):
    _, error = authenticated_role(request, module='attendance', actions=('import_attendance',))
    if error:
        return error
    uploaded = request.FILES.get('file')
    if uploaded is None:
        return error_response('Fichier CSV ou JSON requis dans le champ « file ».', 400)
    if uploaded.size > MAX_UPLOAD_SIZE:
        return error_response('Le fichier depasse la limite de 10 Mo.', 413)
    suffix = Path(uploaded.name).suffix.lower()
    if suffix not in ('.csv', '.json'):
        return error_response('Formats acceptes : CSV ou JSON.', 400)

    upload_dir = Path(getattr(settings, 'NCSS_UPLOAD_DIR', Path(settings.BASE_DIR) / 'uploads'))
    upload_dir.mkdir(parents=True, exist_ok=True)
    saved_path = upload_dir / f'{uuid.uuid4().hex}{suffix}'
    try:
        with saved_path.open('xb') as destination:
            for chunk in uploaded.chunks():
                destination.write(chunk)
        result = import_export_file(saved_path, uploaded.name, request.user)
    except ImportFileError as exc:
        logger.warning('Import NCSS refuse (%s) : %s', uploaded.name, exc)
        saved_path.unlink(missing_ok=True)
        return error_response(client_message(exc, 'Fichier de pointage invalide.'), 400)
    except OSError:
        logger.exception('Impossible de sauvegarder le fichier importe.')
        saved_path.unlink(missing_ok=True)
        return error_response('Impossible de sauvegarder le fichier importe.', 500)

    archive_dir = upload_dir / 'processed'
    archive_dir.mkdir(parents=True, exist_ok=True)
    archived_path = archive_dir / f'{uuid.uuid4().hex}{suffix}'
    try:
        shutil.move(str(saved_path), str(archived_path))
    except OSError:
        # Les donnees sont deja enregistrees : un 500 ferait croire a un echec
        # et pousserait a reimporter. On signale seulement l'archivage rate.
        logger.exception('Import termine, mais archivage du fichier impossible.')
        result = {**result, 'warning': 'Import terminé, mais le fichier n’a pas pu être archivé.'}
    return JsonResponse(result, status=201)


@require_POST
def sync(request):
    _, error = authenticated_role(request, module='attendance', actions=('import_attendance',))
    if error:
        return error
    try:
        payload = json.loads(request.body or b'{}')
    except (UnicodeDecodeError, json.JSONDecodeError):
        return error_response('Requete JSON invalide.', 400)
    if not isinstance(payload, dict):
        return error_response('Requete JSON invalide.', 400)
    month = payload.get('mois', '')
    if month and _month(month) is None:
        return error_response('Le parametre mois doit respecter le format AAAA-MM.', 400)
    # Perimetre : general (rien), une ecole, une categorie, ou les deux.
    school = canonical_school_code(payload.get('ecole', ''))
    if school and school not in DEPARTMENT_CODES:
        return error_response('Ecole inconnue : choisissez NCBS, NCIL, NCIIBS ou NCILII.', 400)
    if school and not can_access_school(request.user, school):
        return error_response(SCHOOL_FORBIDDEN, 403)
    personnel_type = str(payload.get('personnelType') or '').strip()
    if personnel_type and personnel_type not in dict(PERSONNEL_TYPE_CHOICES):
        return error_response('Catégorie invalide.', 400)
    try:
        result = sync_ncss(month, request.user, school or None, personnel_type or None)
    except (ImportFileError, NcssSyncError) as exc:
        logger.warning('Synchronisation NCSS impossible : %s', exc)
        return error_response(client_message(exc, 'La synchronisation NCSS a échoué. Réessayez plus tard.'), 502)
    return JsonResponse({**result, 'scope': {'ecole': school or None, 'personnelType': personnel_type or None}}, status=201)
