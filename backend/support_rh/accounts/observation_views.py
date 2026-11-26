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
from django.views.decorators.http import require_GET, require_http_methods

from . import attendance_analysis as aa
from . import observation_report as obs
from .employment import EMPLOYMENT_PERSONNEL_TYPES, load_report_employment
from .models import AttendanceCorrection, PunctualityPolicy, ReportSpecialDays, WeeklyImport
from .schools import resolve_school
from .teacher_views import _active_report, requested_month
from .views import authenticated_role, decision_author, error_response, read_json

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
    if employment_filter and personnel_type not in EMPLOYMENT_PERSONNEL_TYPES:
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

    policy = PunctualityPolicy.current()
    daily_start = aa.daily_start_for(personnel_type, policy, school.code)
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
    }
    if not reports:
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
        for person in (reports[-1].rows if reports else [])
        if person.get('code')
    }
    for active_report in reports:
        report_employment = load_report_employment(active_report)
        # Decision + auteur (nom, role au moment de la decision, date) : le
        # rapport dit qui a regularise chaque cas.
        corrections = {
            (item.staff_member.staff_code, item.date.isoformat()): (
                item.status, item.reason, decision_author(item.updated_by, item.updated_by_role, item.updated_at),
            )
            for item in AttendanceCorrection.objects.filter(weekly_import=active_report).select_related('staff_member', 'updated_by')
        }
        month_rows, cutoff = obs.build_observations(
            active_report, index=index, grace=policy.late_grace_minutes,
            employment=report_employment, daily_start=daily_start,
            corrections=corrections, employment_filter=employment_filter,
        )
        rows.extend(row for row in month_rows if row['date'] not in special_days)
        year, month_number = (int(value) for value in active_report.month.split('-'))
        report_staff_date = date(year, month_number, monthrange(year, month_number)[1]).isoformat()
        for person in active_report.rows:
            code = person.get('code', '')
            if not code:
                continue
            status = aa.employment_on(report_employment, code, report_staff_date) if personnel_type in EMPLOYMENT_PERSONNEL_TYPES else ''
            has_punch = any(day.get('scans') for day in person.get('days', []))
            previous = staff_by_code.get(code)
            punched_dates = {
                day['date']
                for day in person.get('days', [])
                if day.get('scans') and day.get('date')
            }
            staff_by_code[code] = {
                'staffCode': code,
                'name': person.get('name', ''),
                'employment': status,
                'workDays': list(aa.work_days_on(report_employment, code, report_staff_date)) if status == aa.PERMANENT else [],
                'hasPunch': has_punch or bool(previous and previous['hasPunch']),
                'punchedDates': sorted(punched_dates | set(previous['punchedDates'] if previous else [])),
                'inLatestRoster': code in latest_roster_codes,
            }
        import_summaries.append({
            'id': active_report.pk,
            'month': active_report.month,
            'version': active_report.version,
            'filename': active_report.original_filename,
            'evaluatedUntil': cutoff or None,
        })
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
