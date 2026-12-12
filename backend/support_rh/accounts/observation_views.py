"""API du module Rapports : tableau des observations de la pointeuse.

GET /api/rh/reports/observations/?school=NCIL&personnelType=collaborator
    &month=2026-10&employment=permanent|vacataire

The response includes the roster and its punch status from each selected
report so the frontend can display only staff who actually clocked in.
"""
import logging
import re
from calendar import monthrange
from datetime import date

from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from . import attendance_analysis as aa
from . import observation_report as obs
from .employment import has_employment_status, load_report_employment
from .models import AttendanceCorrection, PunctualityPolicy, ReportSpecialDays, Staff, WeeklyImport
from .ncss_import import ImportFileError, NcssSyncError, current_month, sync_ncss
from .schools import resolve_school
from .teacher_views import _active_report, requested_month
from .views import authenticated_role, client_message, decision_author, error_response, read_json

logger = logging.getLogger(__name__)
EMPLOYMENT_FILTERS = ('', aa.PERMANENT, aa.VACATAIRE)
MONTH_RE = re.compile(r'^\d{4}-(0[1-9]|1[0-2])$')


@require_http_methods(['GET', 'PUT'])
def special_days(request):
    # Partages par Rapports et Suivi : l'un des deux modules suffit.
    _, error = authenticated_role(request, module='reports')
    if error:
        _, error = authenticated_role(request, module='followup')
    if error:
        return error
    school, error = resolve_school(request.user, request.GET.get('school'))
    if error:
        return error
    month, error = requested_month(request)
    if error:
        return error
    if not month:
        return error_response('Mois obligatoire.', 400)

    if request.method == 'PUT':
        payload = read_json(request)
        if not isinstance(payload, dict) or not isinstance(payload.get('dates'), list):
            return error_response('La liste des dates spéciales est invalide.', 400)
        dates = payload['dates']
        if len(dates) > 31 or any(
            not isinstance(value, str)
            or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value)
            or not _date_in_month(value, month)
            for value in dates
        ):
            return error_response('Chaque date spéciale doit appartenir au mois sélectionné.', 400)
        dates = sorted(set(dates))
        if dates:
            ReportSpecialDays.objects.update_or_create(
                user=request.user, school=school, month=month, defaults={'dates': dates},
            )
        else:
            ReportSpecialDays.objects.filter(user=request.user, school=school, month=month).delete()
    else:
        saved = ReportSpecialDays.objects.filter(user=request.user, school=school, month=month).first()
        dates = saved.dates if saved else []

    return JsonResponse({'school': school.code, 'month': month, 'dates': dates})


def _date_in_month(value, month):
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        return False
    return parsed.isoformat() == value and value.startswith(f'{month}-')


def _roster_person(person, school, personnel_type):
    code = person.get('code', '')
    status = ''
    if has_employment_status(personnel_type, school.code):
        staff = Staff.objects.filter(staff_code=code).only('employment_type').first()
        status = staff.employment_type if staff else aa.VACATAIRE
    return {
        'staffCode': code, 'name': person.get('name', ''), 'employment': status, 'workDays': [],
        'hasPunch': False, 'punchedDates': [], 'inLatestRoster': True, 'inCurrentRoster': True,
    }


def _roster_without_reports(current_roster, school, personnel_type, employment_filter):
    staff = [_roster_person(person, school, personnel_type) for person in current_roster.values()]
    return sorted((person for person in staff if not employment_filter or person['employment'] == employment_filter),
                  key=lambda item: (item['name'].casefold(), item['staffCode']))


@require_GET
def observations(request):
    _, error = authenticated_role(request, module='reports')
    if error:
        return error
    school, error = resolve_school(request.user, request.GET.get('school'))
    if error:
        return error
    personnel_type = request.GET.get('personnelType', 'collaborator').strip() or 'collaborator'
    if personnel_type not in dict(WeeklyImport.PERSONNEL_TYPE_CHOICES):
        return error_response('Catégorie invalide.', 400)
    employment_filter = request.GET.get('employment', '').strip()
    if employment_filter not in EMPLOYMENT_FILTERS:
        return error_response('Statut invalide (permanent ou vacataire).', 400)
    if employment_filter and not has_employment_status(personnel_type, school.code):
        return error_response('Le statut permanent / vacataire ne concerne que les collaborateurs.', 400)
    month, error = requested_month(request)
    if error:
        return error
    available_months, report = _active_report(school, month, personnel_type)
    selected_months = None
    if 'months' in request.GET:
        raw_months = request.GET.get('months', '').split(',')
        if not raw_months or any(not MONTH_RE.fullmatch(value) for value in raw_months):
            return error_response('Mois invalides : chaque mois doit respecter le format AAAA-MM.', 400)
        selected_months = sorted(set(raw_months))
        report = None
        reports = list(WeeklyImport.objects.filter(
            school=school,
            status='active',
            personnel_type=personnel_type,
            month__in=selected_months,
        ).order_by('month'))
    else:
        reports = [report] if report else []

    policy = PunctualityPolicy.for_scope(school.code, personnel_type)
    daily_start = aa.daily_start_for(personnel_type, policy, school.code)
    # Liste ACTUELLE de la pointeuse (décision du 2026-12-01) : relevé du mois
    # le plus récent synchronisé depuis NCSS (normalement le mois en cours).
    # « Jamais venu » = personne de cette liste sans pointage sur la période.
    roster_report = (WeeklyImport.objects.filter(school=school, personnel_type=personnel_type, status='active')
                     .order_by('-month').first())
    current_roster_rows = aa.visible_report_rows(roster_report.rows, school) if roster_report else []
    current_roster = {person.get('code'): person for person in current_roster_rows if person.get('code')}
    selected_months = selected_months if selected_months is not None else (
        [report.month] if report else ([month] if month else [])
    )
    if selected_months and report is None and len(selected_months) == 1:
        report = reports[0] if reports else None
    special_days = {
        date_value
        for saved_days in ReportSpecialDays.objects.filter(
            user=request.user, school=school, month__in=selected_months,
        ).values_list('dates', flat=True)
        for date_value in (saved_days or [])
    } if selected_months else set()
    payload = {
        'school': {'code': school.code, 'name': school.name},
        'personnelType': personnel_type,
        'employmentFilter': employment_filter,
        'mode': 'daily' if daily_start else 'timetable',
        'dailyStart': daily_start,
        'graceMinutes': policy.late_grace_minutes,
        'months': available_months,
        'selectedMonths': selected_months,
        'month': report.month if report else (month or (selected_months[-1] if selected_months else None)),
        'import': None,
        'imports': [],
        'timetableAvailable': None,
        'rows': [],
        'staff': [],
        'counts': obs.summarize([]),
        'typeLabels': obs.TYPE_LABELS,
        'specialDays': sorted(special_days),
        'roster': {
            'month': roster_report.month if roster_report else None,
            'currentMonth': current_month(),
            'syncedAt': roster_report.imported_at.isoformat() if roster_report else None,
            'count': len(current_roster),
        },
    }
    if not reports:
        # Aucun relevé sur la période : toute la liste actuelle est sans pointage.
        payload['staff'] = _roster_without_reports(current_roster, school, personnel_type, employment_filter)
        return JsonResponse(payload)
    try:
        index = {} if daily_start else aa.build_timetable_index(school.code, personnel_type)
    except Exception:  # EDT illisible : observations de pointage seules
        logger.exception('Emploi du temps illisible (%s)', school.code)
        index = {}
    rows = []
    import_summaries = []
    staff_by_code = {}
    latest_roster_codes = {
        person.get('code', '')
        for person in (aa.visible_report_rows(reports[-1].rows, school) if reports else [])
        if person.get('code')
    }
    for active_report in reports:
        active_rows = aa.visible_report_rows(active_report.rows, school)
        report_employment = load_report_employment(active_report)
        # Decision + auteur (nom, role au moment de la decision, date) : le
        # rapport dit qui a regularise chaque cas.
        corrections = {
            (item.staff_member.staff_code, item.date.isoformat()): (
                item.status, item.reason, decision_author(item.updated_by, item.updated_by_role, item.updated_at),
            )
            for item in AttendanceCorrection.objects.filter(
                weekly_import=active_report, staff_member__is_active=True, staff_member__is_hidden=False,
            ).select_related('staff_member', 'updated_by')
        }
        month_rows, cutoff = obs.build_observations(
            active_report, index=index, grace=policy.grace,
            employment=report_employment, daily_start=daily_start,
            corrections=corrections, employment_filter=employment_filter,
        )
        rows.extend(row for row in month_rows if row['date'] not in special_days)
        year, month_number = (int(value) for value in active_report.month.split('-'))
        report_staff_date = date(year, month_number, monthrange(year, month_number)[1]).isoformat()
        for person in active_rows:
            code = person.get('code', '')
            if not code:
                continue
            status = aa.employment_on(report_employment, code, report_staff_date) if has_employment_status(personnel_type, school.code) else ''
            has_punch = any(day.get('scans') for day in person.get('days', []))
            previous = staff_by_code.get(code)
            punched_dates = {
                day['date']
                for day in person.get('days', [])
                if day.get('scans') and day.get('date')
            }
            staff_by_code[code] = {
                # Mois des relevés où la personne figure (pointeuse) : une
                # personne retirée de la pointeuse en cours de période reste
                # visible (« jamais venu ») avec ses mois de présence.
                'rosterMonths': sorted({*(previous['rosterMonths'] if previous else []), active_report.month}),
                'staffCode': code,
                'name': person.get('name', ''),
                'employment': status,
                'workDays': list(aa.work_days_on(report_employment, code, report_staff_date)) if status == aa.PERMANENT else [],
                'hasPunch': has_punch or bool(previous and previous['hasPunch']),
                'punchedDates': sorted(punched_dates | set(previous['punchedDates'] if previous else [])),
                'inLatestRoster': code in latest_roster_codes,
                'inCurrentRoster': code in current_roster,
            }
        import_summaries.append({
            'id': active_report.pk,
            'month': active_report.month,
            'version': active_report.version,
            'filename': active_report.original_filename,
            'evaluatedUntil': cutoff or None,
        })
    # Personnes de la liste actuelle absentes des relevés de la période :
    # aucun pointage possible sur ces mois.
    for code, person in current_roster.items():
        if code not in staff_by_code:
            staff_by_code[code] = {
                **_roster_person(person, school, personnel_type),
                'rosterMonths': [],
            }
    rows.sort(key=lambda item: (item['name'].casefold(), item['date']))
    staff = sorted(
        (person for person in staff_by_code.values() if not employment_filter or person['employment'] == employment_filter),
        key=lambda item: (item['name'].casefold(), item['staffCode']),
    )
    payload.update({
        'import': import_summaries[0] if len(import_summaries) == 1 else None,
        'imports': import_summaries,
        'timetableAvailable': bool(index) if not daily_start else None,
        'rows': rows,
        'staff': staff,
        'counts': obs.summarize(rows),
    })
    return JsonResponse(payload)


MAX_REFRESH_MONTHS = 6


@require_POST
def refresh_from_punch_clock(request):
    """Relit la pointeuse NCSS avant un rapport (décision du 2026-12-01).

    {months: ["2026-10", ...]} : chaque mois demandé + le mois en cours (liste
    actuelle de la pointeuse) est relu dans NCSS, toutes écoles et catégories
    accessibles. NCSS fait foi : les relevés enregistrés sont remplacés (une
    nouvelle version seulement si les données ont changé).
    """
    _, error = authenticated_role(request, module='reports')
    if error:
        return error
    payload = read_json(request)
    months = payload.get('months') if isinstance(payload, dict) else None
    if not isinstance(months, list) or not all(isinstance(item, str) and MONTH_RE.fullmatch(item) for item in months):
        return error_response('Mois invalides : liste de mois AAAA-MM attendue.', 400)
    targets = sorted(set(months) | {current_month()})
    if len(targets) > MAX_REFRESH_MONTHS:
        return error_response(f'Choisissez au plus {MAX_REFRESH_MONTHS - 1} mois à relire.', 400)
    results = []
    for month in targets:
        try:
            result = sync_ncss(month, request.user)
            results.append({'month': month, 'ok': True, 'people': result['rowsImported']})
        except (ImportFileError, NcssSyncError) as exc:
            logger.warning('Lecture de la pointeuse NCSS impossible (%s) : %s', month, exc)
            results.append({'month': month, 'ok': False, 'error': client_message(exc, 'Lecture de la pointeuse impossible.')})
    status = 200 if any(item['ok'] for item in results) else 502
    return JsonResponse({'readAt': timezone.now().isoformat(), 'months': results}, status=status)
