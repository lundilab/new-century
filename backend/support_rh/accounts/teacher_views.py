"""API du module Collaborateurs : personnel d'une categorie, vue 360°.

Categories : collaborator (enseignants, croises avec l'EDT), aide,
administration (presence quotidienne, sans EDT), driver, cleaning.
"""
import logging
import re

from django.db.models import Count
from django.http import JsonResponse
from django.views.decorators.http import require_GET, require_POST

from . import teacher_stats as ts
from .attendance_analysis import (
    build_timetable_index,
    daily_start_for,
    evaluation_cutoff,
    match_timetable_names,
    norm_name,
    timetable_suggestions,
    visible_report_rows,
)
from .employment import has_employment_status, load_school_employment
from .models import AttendanceCorrection, PunctualityPolicy, School, Staff, WeeklyImport
from .schools import can_access_school, resolve_school
from .views import authenticated_role, error_response, read_json

logger = logging.getLogger(__name__)


def _context(request, module='collaborators'):
    """Ecole, releve actif du mois choisi (ou le plus recent), index EDT, seuil.

    Retourne (contexte, None) ou (None, reponse d'erreur).
    """
    _, error = authenticated_role(request, module=module)
    if error:
        return None, error
    school, error = resolve_school(request.user, request.GET.get('school'))
    if error:
        return None, error
    personnel_type = request.GET.get('personnelType', 'collaborator').strip() or 'collaborator'
    if personnel_type not in dict(WeeklyImport.PERSONNEL_TYPE_CHOICES):
        return None, error_response('Catégorie invalide.', 400)
    month, error = requested_month(request)
    if error:
        return None, error
    months, report = _active_report(school, month, personnel_type)
    policy = PunctualityPolicy.for_scope(school.code, personnel_type)
    daily_start = daily_start_for(personnel_type, policy, school.code)
    try:
        index = {} if daily_start else build_timetable_index(school.code, personnel_type)
        timetable_available = bool(index)
    except Exception:  # fichiers EDT illisibles : la liste reste consultable
        logger.exception('Emploi du temps illisible')
        index, timetable_available = {}, False
    grace = policy.grace
    rows = visible_report_rows(report.rows, school) if report else []
    matches = match_timetable_names([row['name'] for row in rows], index)
    edt_suggestions = timetable_suggestions([row['name'] for row in rows], index, matches)
    corrections = {}
    if report:
        for item in AttendanceCorrection.objects.filter(
            weekly_import=report, staff_member__is_active=True, staff_member__is_hidden=False,
        ).select_related('staff_member'):
            corrections.setdefault(item.staff_member.staff_code, {})[item.date.isoformat()] = (item.status, item.reason)
    return {
        'school': school,
        'months': months,
        'month': report.month if report else (month or None),
        'report': report,
        'index': index,
        'timetableAvailable': timetable_available,
        'grace': grace,
        'cutoff': evaluation_cutoff(rows) if report else None,
        'corrections': corrections,
        'personnelType': personnel_type,
        # Aide et administration : pas d'EDT, presence attendue chaque jour ouvre.
        'mode': 'daily' if daily_start else 'timetable',
        'dailyStart': daily_start,
        'employment': load_school_employment(school, personnel_type),
        'staff': {person.staff_code: person
                  for person in Staff.objects.filter(
                      school=school, personnel_type=personnel_type, is_active=True, is_hidden=False,
                  )},
        'teachers': ts.build_teachers(index, rows),
        # Noms EDT sans titulaire : personnes pointees possibles (a verifier).
        'suggestions': edt_suggestions,
        # Et l'inverse : personne pointee hors EDT -> noms EDT possibles.
        'edtSuggestions': _invert(edt_suggestions),
    }, None


def _invert(suggestions):
    """{nom EDT: [noms pointeuse]} -> {nom pointeuse: [noms EDT]}."""
    inverted = {}
    for tt_name, names in suggestions.items():
        for name in names:
            inverted.setdefault(name, []).append(tt_name)
    return {name: sorted(found) for name, found in inverted.items()}


def _category_counts(school):
    """Nombre de personnes actives par categorie (puces du module)."""
    counts = dict.fromkeys(dict(WeeklyImport.PERSONNEL_TYPE_CHOICES), 0)
    rows = Staff.objects.filter(
        school=school, is_active=True, is_hidden=False,
    ).values('personnel_type').annotate(total=Count('pk'))
    counts.update({row['personnel_type']: row['total'] for row in rows if row['personnel_type'] in counts})
    return counts


MONTH_RE = re.compile(r'^\d{4}-(0[1-9]|1[0-2])$')


def requested_month(request):
    """Mois demande (?month=AAAA-MM) : (mois, None), ('', None) ou (None, erreur 400).

    Un mois valide sans releve n'est pas une erreur : le module l'affiche vide
    (mois global choisi dans la Vue d'ensemble, debut de mois...).
    """
    month = request.GET.get('month', '').strip()
    if month and not MONTH_RE.fullmatch(month):
        return None, error_response('Mois invalide : format AAAA-MM attendu.', 400)
    return month, None


def _active_report(school, month='', personnel_type='collaborator'):
    """Mois et releve actifs de la categorie demandee.

    Seul le releve retenu est charge en entier : les autres ne servent qu'a
    lister les mois (leurs pointages JSON ne sont pas lus).
    """
    active = WeeklyImport.objects.filter(school=school, status='active', personnel_type=personnel_type)
    months = list(active.order_by('-month').values_list('month', flat=True))
    target = month or (months[0] if months else '')
    return months, active.filter(month=target).first() if target else None


def _import_payload(ctx):
    report = ctx['report']
    if not report:
        return None
    return {
        'id': report.pk,
        'month': report.month,
        'version': report.version,
        'filename': report.original_filename,
        'evaluatedUntil': ctx['cutoff'],
    }


def _teacher_summary(ctx, teacher):
    profile = ts.timetable_profile(ctx['index'], teacher['keys'])
    row = teacher['row']
    person = ctx['staff'].get(row['code']) if row else None
    with_status = person is not None and has_employment_status(ctx['personnelType'], ctx['school'].code)
    if row is None:
        suggestions = ctx['suggestions'].get(teacher['id'], [])
    elif not teacher['keys'] and ctx['mode'] == 'timetable':
        suggestions = ctx['edtSuggestions'].get(row['name'], [])
    else:
        suggestions = []
    summary = {
        'id': teacher['id'],
        'name': row['name'] if row else teacher['id'].upper(),
        'staffCode': row['code'] if row else None,
        'staffId': person.pk if person else None,
        'personnelType': ctx['personnelType'],
        'employment': person.employment_type if with_status else '',
        'workDays': list(person.work_days or []) if with_status else [],
        # Sans pointage : noms de la pointeuse possibles ; hors EDT : noms EDT possibles.
        'suggestions': suggestions,
        'matched': row is not None,
        'inTimetable': bool(teacher['keys']),
        'timetableNames': teacher['keys'],
        'subjects': profile['subjects'],
        'classes': profile['classes'],
        'weeklyLessons': profile['weeklyLessons'],
        'weeklyHours': profile['weeklyHours'],
        'teachingDays': profile['teachingDays'],
        'stats': None,
    }
    days = []
    if row:
        days = ts.teacher_days(row, profile['byDay'], ctx['cutoff'], ctx['grace'], ctx['corrections'].get(row['code']),
                               ctx['employment'], ctx['dailyStart'])
        summary['stats'] = ts.aggregate(days)
    return summary, profile, days


def _rank(summaries):
    """Classement de ponctualite parmi les enseignants pointes de l'ecole."""
    ranked = sorted(
        (item for item in summaries if item['stats'] and item['stats']['punctualityRate'] is not None),
        key=lambda item: (-item['stats']['punctualityRate'], item['stats']['averageLateMinutes'], item['name']),
    )
    return {item['id']: position for position, item in enumerate(ranked, start=1)}, len(ranked)


@require_GET
def teachers(request):
    ctx, error = _context(request)
    if error:
        return error
    return JsonResponse(_teachers_payload(ctx))


@require_GET
def staff_alignment_preview(request):
    """Aperçu sans écriture des collaborateurs absents de la pointeuse et de l'EDT."""
    _, error = authenticated_role(request, module='collaborators', actions=('manage_staff',))
    if error:
        return error

    month = request.GET.get('month', '').strip()
    if month and not MONTH_RE.fullmatch(month):
        return error_response('Mois invalide : format AAAA-MM attendu.', 400)

    schools = list(School.objects.filter(code__in=('NCIL', 'NCILII')).order_by('code'))
    if len(schools) != 2:
        return error_response('Les écoles NCIL et NCIL2 ne sont pas toutes configurées.', 409)
    if any(not can_access_school(request.user, school.code) for school in schools):
        return error_response('Vous devez avoir accès à NCIL et NCIL2 pour prévisualiser leur alignement.', 403)

    results = []
    for school in schools:
        active_imports = WeeklyImport.objects.filter(
            school=school, personnel_type='collaborator', status='active',
        )
        selected_month = month or active_imports.order_by('-month').values_list('month', flat=True).first()
        report = active_imports.filter(month=selected_month).first() if selected_month else None
        if not selected_month or report is None:
            results.append({
                'school': school.code,
                'month': selected_month or '',
                'verifiable': False,
                'reason': 'Aucun relevé actif pour le mois sélectionné.',
                'candidates': [],
            })
            continue

        try:
            timetable = build_timetable_index(school.code, 'collaborator')
        except Exception:
            logger.exception('EDT illisible pendant l’aperçu d’alignement (%s)', school.code)
            results.append({
                'school': school.code,
                'month': selected_month,
                'verifiable': False,
                'reason': 'Emploi du temps illisible : aucun retrait ne peut être confirmé.',
                'candidates': [],
            })
            continue
        if not timetable:
            results.append({
                'school': school.code,
                'month': selected_month,
                'verifiable': False,
                'reason': 'Emploi du temps vide ou indisponible : aucun retrait ne peut être confirmé.',
                'candidates': [],
            })
            continue

        punch_codes = {
            str(row.get('code', '')).strip()
            for row in report.rows
            if row.get('code')
        }
        timetable_names = set(timetable)
        candidates = [
            {
                'staffCode': staff.staff_code,
                'name': staff.name,
                'inPunch': staff.staff_code in punch_codes,
                'inTimetable': norm_name(staff.name) in timetable_names,
            }
            for staff in Staff.objects.filter(
                school=school,
                personnel_type='collaborator',
                is_active=True,
                is_hidden=False,
            ).order_by('name', 'staff_code')
            if staff.staff_code not in punch_codes and norm_name(staff.name) not in timetable_names
        ]
        results.append({
            'school': school.code,
            'month': selected_month,
            'verifiable': True,
            'punchImportId': report.pk,
            'punchImportVersion': report.version,
            'timetableTeachers': len(timetable_names),
            'activeCollaborators': Staff.objects.filter(
                school=school, personnel_type='collaborator', is_active=True, is_hidden=False,
            ).count(),
            'candidateCount': len(candidates),
            'candidates': candidates,
        })

    return JsonResponse({'previewOnly': True, 'written': False, 'schools': results})


@require_POST
def staff_alignment_apply(request):
    """Désactive les collaborateurs absents d'un côté du rapprochement EDT/pointeuse.

    Suppression logique uniquement : la fiche, les historiques et les relations
    sont conservés. Aucun collaborateur absent des deux listes n'est touché.
    """
    _, error = authenticated_role(request, module='collaborators', actions=('manage_staff',))
    if error:
        return error

    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    month = str(payload.get('month', '')).strip()
    if not MONTH_RE.fullmatch(month):
        return error_response('Mois invalide : format AAAA-MM attendu.', 400)

    schools = list(School.objects.filter(code__in=('NCIL', 'NCILII')).order_by('code'))
    if len(schools) != 2:
        return error_response('Les écoles NCIL et NCIL2 ne sont pas toutes configurées.', 409)
    if any(not can_access_school(request.user, school.code) for school in schools):
        return error_response('Vous devez avoir accès à NCIL et NCIL2 pour traiter cet alignement.', 403)

    results = []
    for school in schools:
        report = WeeklyImport.objects.filter(
            school=school,
            personnel_type='collaborator',
            status='active',
            month=month,
        ).first()
        if report is None:
            results.append({
                'school': school.code,
                'month': month,
                'processed': False,
                'reason': 'Aucun relevé actif pour le mois sélectionné.',
                'timetableOnly': [],
                'punchOnly': [],
                'deactivatedCount': 0,
            })
            continue
        try:
            timetable = build_timetable_index(school.code, 'collaborator')
        except Exception:
            logger.exception('EDT illisible pendant le traitement d’alignement (%s)', school.code)
            results.append({
                'school': school.code,
                'month': month,
                'processed': False,
                'reason': 'Emploi du temps illisible : aucun retrait n’a été confirmé.',
                'timetableOnly': [],
                'punchOnly': [],
                'deactivatedCount': 0,
            })
            continue
        if not timetable:
            results.append({
                'school': school.code,
                'month': month,
                'processed': False,
                'reason': 'Emploi du temps vide : aucun retrait n’a été confirmé.',
                'timetableOnly': [],
                'punchOnly': [],
                'deactivatedCount': 0,
            })
            continue

        punch_codes = {
            str(row.get('code', '')).strip()
            for row in report.rows
            if row.get('code')
        }
        timetable_names = set(timetable)
        active_staff = list(Staff.objects.filter(
            school=school,
            personnel_type='collaborator',
            is_active=True,
            is_hidden=False,
        ).order_by('name', 'staff_code'))

        timetable_only = [
            person for person in active_staff
            if norm_name(person.name) in timetable_names
            and person.staff_code not in punch_codes
        ]
        punch_only = [
            person for person in active_staff
            if person.staff_code in punch_codes
            and norm_name(person.name) not in timetable_names
        ]

        deactivated = []
        for person in timetable_only + punch_only:
            if person.pk not in {item.pk for item in deactivated}:
                deactivated.append(person)
        for person in deactivated:
            person.is_active = False
        if deactivated:
            Staff.objects.bulk_update(deactivated, ['is_active'])

        results.append({
            'school': school.code,
            'month': month,
            'processed': True,
            'reason': '',
            'timetableOnly': [
                {'staffCode': person.staff_code, 'name': person.name}
                for person in timetable_only
            ],
            'punchOnly': [
                {'staffCode': person.staff_code, 'name': person.name}
                for person in punch_only
            ],
            'deactivatedCount': len(deactivated),
        })

    return JsonResponse({
        'previewOnly': False,
        'written': True,
        'schools': results,
        'deactivatedCount': sum(item['deactivatedCount'] for item in results),
    })


def _teachers_payload(ctx):
    summaries = [_teacher_summary(ctx, teacher)[0] for teacher in ctx['teachers']]
    ranks, total = _rank(summaries)
    for item in summaries:
        item['rank'] = ranks.get(item['id'])
    summaries.sort(key=lambda item: (not item['matched'], item['name']))
    return {
        'school': {'code': ctx['school'].code, 'name': ctx['school'].name},
        **_category_payload(ctx),
        'categoryCounts': _category_counts(ctx['school']),
        'import': _import_payload(ctx),
        'months': ctx['months'],
        'month': ctx['month'],
        'timetableAvailable': ctx['timetableAvailable'],
        'graceMinutes': ctx['grace'],
        'rankedTotal': total,
        'teachers': summaries,
    }


def _category_payload(ctx):
    return {'personnelType': ctx['personnelType'], 'mode': ctx['mode'], 'dailyStart': ctx['dailyStart']}


@require_GET
def teacher_detail(request):
    ctx, error = _context(request)
    if error:
        return error
    teacher_id = request.GET.get('teacher', '').strip()
    # Identifiant EDT ou code collaborateur (ouverture depuis Ponctualite / Pointages).
    teacher = next((item for item in ctx['teachers'] if teacher_id in item['keys'] or (item['row'] and item['row'].get('code') == teacher_id)), None)
    if teacher is None:
        return error_response('Personne introuvable dans cette catégorie pour ce relevé.', 404)
    summaries = []
    detail = None
    for item in ctx['teachers']:
        summary, profile, days = _teacher_summary(ctx, item)
        summaries.append(summary)
        if item is teacher:
            detail = (summary, profile, days)
    ranks, total = _rank(summaries)
    summary, profile, days = detail
    summary['rank'] = ranks.get(summary['id'])
    return JsonResponse({
        'school': {'code': ctx['school'].code, 'name': ctx['school'].name},
        **_category_payload(ctx),
        'import': _import_payload(ctx),
        'months': ctx['months'],
        'graceMinutes': ctx['grace'],
        'rankedTotal': total,
        'teacher': summary,
        'timetable': profile['byDay'],
        'days': days,
    })


def _weeks_view(request, module):
    """Releve actif de l'ecole decoupe par semaine (Pointages / Irregularites)."""
    _, error = authenticated_role(request, module=module)
    if error:
        return error
    school, error = resolve_school(request.user, request.GET.get('school'))
    if error:
        return error
    month, error = requested_month(request)
    if error:
        return error
    personnel_type = request.GET.get('personnelType', 'collaborator').strip()
    if personnel_type not in dict(WeeklyImport.PERSONNEL_TYPE_CHOICES):
        return error_response('Catégorie invalide.', 400)
    months, report = _active_report(school, month, personnel_type)
    payload = {
        'school': {'code': school.code, 'name': school.name},
        'months': months,
        'month': report.month if report else (month or None),
        'import': None,
        'weeks': [],
    }
    if report is None:
        return JsonResponse(payload)
    from .weekly_reports import compute_weeks

    computed = compute_weeks(report)
    payload['import'] = {
        'id': report.pk,
        'month': report.month,
        'version': report.version,
        'filename': report.original_filename,
        'personnelType': report.personnel_type,
        'evaluatedUntil': computed['cutoff'],
    }
    # Categorie sans emploi du temps (Administration, chauffeurs, entretien,
    # NCBS / NCIIBS) : la pointeuse fait foi, l'absence d'EDT n'est pas un manque.
    payload['mode'] = 'daily' if computed['dailyStart'] else 'timetable'
    payload['dailyStart'] = computed['dailyStart']
    payload['timetableAvailable'] = None if computed['dailyStart'] else bool(computed['index'])
    payload['graceMinutes'] = computed['grace']
    payload['weeks'] = computed['weeks']
    return JsonResponse(payload)


@require_GET
def attendance_weeks(request):
    return _weeks_view(request, 'attendance')


@require_GET
def irregularity_weeks(request):
    return _weeks_view(request, 'irregularities')
