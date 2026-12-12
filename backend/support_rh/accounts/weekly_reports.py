"""Rapports hebdomadaires : instantane d'une semaine terminee.

Une semaine est terminee quand le fichier de pointage couvre tous ses jours
ouvres (lundi-samedi : etat « complete ») et que son dimanche est passe. Son rapport (v1) est
genere automatiquement a la premiere consultation qui suit ; il fige les
indicateurs, les irregularites avec leur decision finale et le journal des
decisions (justifications, validations). Si des decisions sont prises
ensuite sur cette semaine, le rapport est signale « a mettre a jour » et une
nouvelle version peut etre generee ; les precedentes restent consultables.
"""
import logging
from datetime import date

from django.db import IntegrityError, OperationalError, transaction
from django.db.models import Max, Q

from . import attendance_analysis as aa
from .attendance_weeks import build_weeks
from .models import AttendanceCorrection, DecisionLog, PunctualityPolicy, Staff, WeeklyImport, WeeklyReport

logger = logging.getLogger(__name__)

STAFF_FIELDS = ('punchedDays', 'courseDays', 'attendedDays', 'absentDays', 'justifiedDays', 'lateDays', 'lateMinutes',
                'earlyLeaveDays', 'missingPunchDays', 'missedLessons', 'attendanceRate', 'punctualityRate',
                'sessions', 'onTimeSessions', 'lateSessions', 'missedSessions', 'sessionPunctualityRate',
                'averageArrival', 'averageDeparture', 'hoursOnSite', 'overtimeMinutes')


def compute_weeks(report):
    """Semaines d'un releve actif (meme calcul que Pointages / Irregularites)."""
    rows = aa.visible_report_rows(report.rows, report.school)
    policy = PunctualityPolicy.for_scope(report.school.code, report.personnel_type)
    daily_start = aa.daily_start_for(report.personnel_type, policy, report.school.code)
    try:
        index = {} if daily_start else aa.build_timetable_index(report.school.code, report.personnel_type)
    except Exception:  # EDT illisible : semaines calculees sans cours
        logger.exception('Emploi du temps illisible (%s)', report.school.code)
        index = {}
    corrections = {}
    from .views import decision_author

    for item in AttendanceCorrection.objects.filter(weekly_import=report).select_related('staff_member', 'updated_by'):
        corrections.setdefault(item.staff_member.staff_code, {})[item.date.isoformat()] = (
            item.status, item.reason, item.pk, decision_author(item.updated_by, item.updated_by_role, item.updated_at))
    cutoff = aa.evaluation_cutoff(rows)
    from .employment import has_employment_status, load_report_employment

    employment = load_report_employment(report)
    return {
        'index': index,
        'cutoff': cutoff,
        'grace': policy.grace,
        # Sans emploi du temps (pointeuse seule) : heure de debut, sinon None.
        'dailyStart': str(daily_start) if daily_start else None,
        'weeks': build_weeks(
            rows, index, cutoff, policy.grace, corrections, employment,
            include_employment_status=has_employment_status(report.personnel_type, report.school.code),
            daily_start=daily_start,
        ),
    }


def is_closed(week, today):
    return week['state'] == 'complete' and week['end'] < today.isoformat()


def _decisions(school, start, end):
    return DecisionLog.objects.filter(
        school=school, date__gte=start, date__lte=end,
    ).exclude(staff_code__in=_inactive_codes(school)).select_related('decided_by')


def _serialize_decision(item):
    return {
        'id': item.pk,
        'staffCode': item.staff_code,
        'staffName': item.staff_name,
        'date': item.date.isoformat(),
        'previousStatus': item.previous_status,
        'status': item.status,
        'reason': item.reason,
        'decidedBy': item.decided_by.get_full_name() or item.decided_by.get_username(),
        'decidedByRole': item.decided_by_role,
        'decidedAt': item.decided_at.isoformat(),
    }


def build_payload(report, week, grace):
    """Contenu fige du rapport d'une semaine."""
    decisions = list(_decisions(report.school, week['start'], week['end']))
    irregularities = week['irregularities']
    reviewed = [item for item in irregularities if item['status'] != 'PENDING']
    return {
        'school': {'code': report.school.code, 'name': report.school.name},
        'import': {'id': report.pk, 'month': report.month, 'version': report.version, 'filename': report.original_filename},
        'week': {'index': week['index'], 'start': week['start'], 'end': week['end']},
        'graceMinutes': grace,
        'kpis': week['kpis'],
        'days': week['days'],
        'summary': {
            'irregularities': len(irregularities),
            'reviewed': len(reviewed),
            'pending': len(irregularities) - len(reviewed),
            'justified': sum(1 for item in irregularities if item['status'] in ('JUSTIFIED', 'EXCUSED')),
            'unjustified': sum(1 for item in irregularities if item['status'] in ('ABSENT', 'LATE')),
            'cancelled': sum(1 for item in irregularities if item['status'] == 'PRESENT'),
            'decisions': len(decisions),
        },
        'irregularities': irregularities,
        'decisions': [_serialize_decision(item) for item in decisions],
        'staff': [
            {'code': person['code'], 'name': person['name'], 'isTeacher': person['isTeacher'],
             **{key: person['stats'][key] for key in STAFF_FIELDS}}
            for person in week['staff'] if person['isTeacher']
        ],
    }


def _last_decision_id(school, week):
    return _decisions(school, week['start'], week['end']).aggregate(last=Max('pk'))['last'] or 0


def create_report(report, week, grace, user=None):
    """Nouvelle version du rapport de la semaine (v1 si aucune)."""
    with transaction.atomic():
        last = (WeeklyReport.objects.select_for_update().filter(school=report.school, week_start=week['start'])
                .aggregate(last=Max('version'))['last'] or 0)
        return WeeklyReport.objects.create(
            school=report.school,
            weekly_import=report,
            month=report.month,
            week_index=week['index'],
            week_start=date.fromisoformat(week['start']),
            week_end=date.fromisoformat(week['end']),
            version=last + 1,
            generated_by=user,
            last_decision_id=_last_decision_id(report.school, week),
            payload=build_payload(report, week, grace),
        )


def ensure_reports(school, today=None):
    """Genere la v1 des semaines terminees qui n'ont pas encore de rapport."""
    today = today or aa.today_local()
    created = []
    for report in WeeklyImport.objects.filter(school=school, status='active', personnel_type='collaborator').select_related('school'):
        existing = {value.isoformat() for value in WeeklyReport.objects.filter(school=school, month=report.month).values_list('week_start', flat=True)}
        missing = [start for start in _closed_week_starts(report, today) if start not in existing]
        if not missing:
            continue
        computed = compute_weeks(report)
        for week in computed['weeks']:
            if week['start'] in missing and is_closed(week, today):
                try:
                    created.append(create_report(report, week, computed['grace']))
                except IntegrityError:  # generation concurrente : deja creee
                    pass
                except OperationalError:  # base occupee : sera genere a la prochaine consultation
                    logger.warning('Rapport %s %s reporte (base occupee)', school.code, week['start'])
    return created


def _closed_week_starts(report, today):
    """Debuts de semaine potentiellement terminees (avant tout calcul couteux)."""
    from .attendance_weeks import last_working_day, week_ranges

    dates = sorted({day.get('date') for row in report.rows for day in row.get('days', []) if day.get('date')})
    cutoff = aa.evaluation_cutoff(report.rows) or ''
    return [week['start'] for week in week_ranges(dates)
            if week['end'] < today.isoformat() and last_working_day(week['dates']) <= cutoff]


def pending_decisions(item):
    """Decisions prises sur la semaine apres la generation de ce rapport."""
    return _decisions(item.school, item.week_start, item.week_end).filter(pk__gt=item.last_decision_id).count()


def serialize_report(item, versions=None, detail=False):
    payload = item.payload or {}
    hidden_codes = _inactive_codes(item.school)
    if detail:
        payload = dict(payload)
        payload['staff'] = [
            person for person in payload.get('staff', [])
            if person.get('code') not in hidden_codes
        ]
        payload['irregularities'] = [
            entry for entry in payload.get('irregularities', [])
            if entry.get('staffCode') not in hidden_codes
        ]
    new_decisions = pending_decisions(item)
    data = {
        'id': item.pk,
        'school': item.school.code,
        'month': item.month,
        'weekIndex': item.week_index,
        'weekStart': item.week_start.isoformat(),
        'weekEnd': item.week_end.isoformat(),
        'version': item.version,
        'generatedAt': item.generated_at.isoformat(),
        'generatedBy': (item.generated_by.get_full_name() or item.generated_by.get_username()) if item.generated_by else None,
        'automatic': item.generated_by is None,
        'kpis': payload.get('kpis', {}),
        'summary': payload.get('summary', {}),
        'newDecisions': new_decisions,
        'outdated': new_decisions > 0,
    }
    if versions is not None:
        data['versions'] = versions
    if detail:
        data['payload'] = payload
    return data


def _inactive_codes(school):
    return set(Staff.objects.filter(school=school).filter(
        Q(is_active=False) | Q(is_hidden=True),
    ).values_list('staff_code', flat=True))
