"""API du module Suivi : evolution du personnel par ecole et categorie.

GET /api/rh/followup/?school=NCIL&personnelType=collaborator
    &period=month&month=2026-10      (semaine par semaine)
    &period=year&year=2026           (annee scolaire 2026-2027, mois par mois)
    &lateMinutes=15                  (retard au-dela de 15 min ; defaut : politique)
"""
import re

from django.http import JsonResponse
from django.views.decorators.http import require_GET

from . import attendance_analysis as aa
from . import followup as fu
from .models import PunctualityPolicy, ReportSpecialDays, WeeklyImport
from .schools import resolve_school
from .teacher_views import requested_month
from .views import authenticated_role, error_response


@require_GET
def followup(request):
    _, error = authenticated_role(request, module='followup')
    if error:
        return error
    school, error = resolve_school(request.user, request.GET.get('school'))
    if error:
        return error
    personnel_type = request.GET.get('personnelType', 'collaborator').strip() or 'collaborator'
    if personnel_type not in dict(WeeklyImport.PERSONNEL_TYPE_CHOICES):
        return error_response('Catégorie invalide.', 400)
    period = request.GET.get('period', 'month').strip() or 'month'
    if period not in ('month', 'year'):
        return error_response('Période invalide (month ou year).', 400)
    policy = PunctualityPolicy.for_scope(school.code, personnel_type)
    late_text = request.GET.get('lateMinutes', '').strip()
    if late_text and not (late_text.isdigit() and int(late_text) <= fu.MAX_LATE_MINUTES):
        return error_response(f'Délai de retard invalide : entre 0 et {fu.MAX_LATE_MINUTES} minutes.', 400)
    # Délai choisi dans le module (ou celui de la règle) + avance avant le cours de la règle.
    late_minutes = aa.LessonGrace(int(late_text), lead=policy.lesson_lead_minutes) if late_text else policy.grace

    available = list(WeeklyImport.objects.filter(school=school, status='active', personnel_type=personnel_type)
                     .order_by('-month').values_list('month', flat=True).distinct())
    years = sorted({fu.school_year_of(month) for month in available}, reverse=True)
    if period == 'month':
        month, error = requested_month(request)
        if error:
            return error
        month = month or (available[0] if available else '')
        months = [month] if month else []
        year = fu.school_year_of(month) if month else None
    else:
        year_text = request.GET.get('year', '').strip()
        if year_text and not re.fullmatch(r'\d{4}', year_text):
            return error_response('Année invalide : format AAAA attendu.', 400)
        year = int(year_text) if year_text else (years[0] if years else None)
        months = fu.school_year_months(year) if year else []
        month = None

    daily_start = aa.daily_start_for(personnel_type, policy, school.code)
    special_days = sorted({
        value for dates in ReportSpecialDays.objects.filter(user=request.user, school=school, month__in=months)
        .values_list('dates', flat=True) for value in dates or []
    })
    payload = {
        'school': {'code': school.code, 'name': school.name},
        'personnelType': personnel_type,
        'mode': 'daily' if daily_start else 'timetable',
        'dailyStart': daily_start,
        'period': period,
        'month': month,
        'year': year,
        'months': available,
        'years': years,
        'lateMinutes': late_minutes,
        'defaultLateMinutes': policy.late_grace_minutes,
        'specialDays': special_days,
        **fu.build_followup(school, personnel_type, period, months, late_minutes, daily_start, set(special_days)),
    }
    return JsonResponse(payload)


@require_GET
def followup_person(request):
    """Vue globale d'une personne sur un mois (module Suivi).

    GET /api/rh/followup/person/?school=NCIL&personnelType=collaborator
        &month=2026-10&staffCode=EXAMPLE-001&lateMinutes=15

    Identité (statut, école, matières, classes), pointages jour par jour,
    irrégularités observées avec la décision prise dans Irrégularités,
    pourcentages de présence / absence / retard (jours spéciaux exclus).
    """
    from datetime import date as date_type

    from . import observation_report as obs
    from . import teacher_views as tv

    ctx, error = tv._context(request, module='followup')
    if error:
        return error
    policy = PunctualityPolicy.for_scope(ctx['school'].code, ctx['personnelType'])
    late_text = request.GET.get('lateMinutes', '').strip()
    if late_text and not (late_text.isdigit() and int(late_text) <= fu.MAX_LATE_MINUTES):
        return error_response(f'Délai de retard invalide : entre 0 et {fu.MAX_LATE_MINUTES} minutes.', 400)
    ctx['grace'] = (aa.LessonGrace(int(late_text), lead=policy.lesson_lead_minutes) if late_text else policy.grace)
    code = request.GET.get('staffCode', '').strip()
    teacher = next((item for item in ctx['teachers'] if item['row'] and item['row'].get('code') == code), None)
    school = ctx['school']
    base = {
        'school': {'code': school.code, 'name': school.name},
        'personnelType': ctx['personnelType'],
        'mode': ctx['mode'],
        'months': ctx['months'],
        'month': ctx['month'],
        'lateMinutes': ctx['grace'],
        'endOfDay': '15:10',
    }
    if ctx['report'] is None:
        return JsonResponse({**base, 'import': None, 'person': None})
    if teacher is None:
        return error_response('Personne introuvable dans ce relevé.', 404)

    summary, profile, days = tv._teacher_summary(ctx, teacher)
    row = teacher['row']
    special = set(ReportSpecialDays.objects.filter(user=request.user, school=school, month=ctx['month'])
                  .values_list('dates', flat=True).first() or [])
    raw_days = {day.get('date'): day for day in row.get('days', [])}
    corrections = ctx['corrections'].get(code, {})
    from .models import AttendanceCorrection
    from .views import decision_author

    authors = {
        item.date.isoformat(): decision_author(item.updated_by, item.updated_by_role, item.updated_at)
        for item in AttendanceCorrection.objects.filter(weekly_import=ctx['report'], staff_member__staff_code=code).select_related('updated_by')
    }
    counts = dict.fromkeys(fu.COUNT_FIELDS, 0)
    calendar = []
    for day in days:
        date_value = day['date']
        upcoming = day['status'] == 'UPCOMING'
        observations = []
        # Jour régularisé (justifié, excusé, « présent ») : aucune observation à rapporter.
        regularized = aa.is_regularized((corrections.get(date_value) or (None,))[0])
        if not upcoming and not regularized and date_value in raw_days:
            _evaluation, _status, _scans, found = obs.observations_for_day(
                row, raw_days[date_value], lessons=profile['byDay'].get(day['day'], []) if day['day'] else [],
                grace=ctx['grace'], employment=ctx['employment'], daily_start=ctx['dailyStart'],
                personnel_type=ctx['personnelType'], school=ctx['school'].code,
            )
            observations = [{'type': kind, 'time': time, 'detail': text} for kind, text, time in found]
        is_special = date_value in special
        if day['expected'] and not is_special:
            fu._add(counts, day)
        correction = corrections.get(date_value)
        calendar.append({
            'date': date_value,
            'weekday': date_type.fromisoformat(date_value).weekday(),
            'status': day['status'],
            'expected': day['expected'],
            'special': is_special,
            'scans': day['scans'],
            'employment': day['employment'],
            'firstScan': day['firstScan'],
            'lastScan': day['lastScan'],
            'expectedAt': day['firstLessonStart'],
            'lateMinutes': day['lateMinutes'],
            'lessons': day['lessons'],
            'observations': observations,
            'decision': {'status': correction[0], 'reason': correction[1], 'decidedBy': authors.get(date_value)} if correction else None,
        })
    return JsonResponse({
        **base,
        'import': {'id': ctx['report'].pk, 'month': ctx['report'].month, 'evaluatedUntil': ctx['cutoff']},
        'person': {
            'staffCode': code,
            'name': summary['name'],
            'employment': summary['employment'],
            'workDays': summary['workDays'],
            'subjects': summary['subjects'],
            'classes': summary['classes'],
            'weeklyLessons': summary['weeklyLessons'],
            'weeklyHours': summary['weeklyHours'],
            'teachingDays': summary['teachingDays'],
            'inTimetable': summary['inTimetable'],
        },
        'rates': fu.with_rates(counts),
        'timetable': profile['byDay'],
        'specialDays': sorted(special),
        'days': calendar,
    })
