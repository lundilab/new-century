"""Module Suivi : evolution du personnel d'une ecole et d'une categorie.

Periode : un mois (decoupe semaine par semaine) ou une annee scolaire
(septembre -> aout, mois par mois). Chaque jour ou une presence etait
attendue (cours a l'EDT, jour de presence d'un permanent, jour ouvre de
l'administration) est classe :

- present  : PRESENT, LATE, MISSED (cours manques), EXCUSED (retard excuse)
             et correction « present » ;
- retard   : LATE, au-dela du delai choisi dans le module (minutes apres le
             debut du 1er cours ou de la journee) ;
- absent   : ABSENT ;
- justifie : JUSTIFIED (absence justifiee).

Les jours speciaux de l'utilisateur (ReportSpecialDays, partages avec le
module Rapports) sont exclus : ni attendus, ni absences, ni retards.

Les pourcentages sont rapportes aux jours attendus. Meme moteur que les
autres modules (teacher_stats.teacher_days), seul le delai de retard change.
"""
import logging

from . import attendance_analysis as aa
from . import teacher_stats as ts
from .attendance_weeks import week_ranges
from .employment import has_employment_status, load_report_employment
from .models import AttendanceCorrection, WeeklyImport

logger = logging.getLogger(__name__)

PRESENT_STATUSES = ts.ATTENDED | {'EXCUSED'}
COUNT_FIELDS = ('expected', 'present', 'late', 'absent', 'justified', 'lateMinutes')
MAX_LATE_MINUTES = 180


def school_year_of(month):
    """« 2026-10 » -> 2026 (annee scolaire 2026-2027)."""
    year, number = (int(part) for part in month.split('-'))
    return year if number >= 9 else year - 1


def school_year_months(start_year):
    return [f'{start_year}-{number:02d}' for number in range(9, 13)] + [f'{start_year + 1}-{number:02d}' for number in range(1, 9)]


def _percent(value, total):
    return round(value / total * 100, 1) if total else None


def with_rates(counts):
    expected = counts['expected']
    return {
        **counts,
        'presenceRate': _percent(counts['present'], expected),
        'absenceRate': _percent(counts['absent'], expected),
        'lateRate': _percent(counts['late'], expected),
        'justifiedRate': _percent(counts['justified'], expected),
    }


def _empty():
    return dict.fromkeys(COUNT_FIELDS, 0)


def _add(target, day):
    """Ajoute un jour attendu ; retourne sa classe (present / absent / justified) ou None."""
    status = day['status']
    if status in PRESENT_STATUSES:
        kind = 'present'
    elif status == 'ABSENT':
        kind = 'absent'
    elif status == 'JUSTIFIED':
        kind = 'justified'
    else:
        return None
    target['expected'] += 1
    target[kind] += 1
    if status == 'LATE':
        target['late'] += 1
        target['lateMinutes'] += day['lateMinutes']
    return kind


def _report_staff_days(report, late_minutes, daily_start):
    """(ligne du releve, statuts d'emploi, jours evalues) pour chaque personne pointee."""
    try:
        index = {} if daily_start else aa.build_timetable_index(report.school.code, report.personnel_type)
    except Exception:  # EDT illisible : suivi calcule sans cours
        logger.exception('Emploi du temps illisible (%s)', report.school.code)
        index = {}
    corrections = {}
    for item in AttendanceCorrection.objects.filter(weekly_import=report).select_related('staff_member'):
        corrections.setdefault(item.staff_member.staff_code, {})[item.date.isoformat()] = (item.status, item.reason)
    employment = load_report_employment(report)
    rows = aa.visible_report_rows(report.rows, report.school)
    cutoff = aa.evaluation_cutoff(rows)
    for teacher in ts.build_teachers(index, rows):
        row = teacher['row']
        if row is None:
            continue
        profile = ts.timetable_profile(index, teacher['keys'])
        days = ts.teacher_days(row, profile['byDay'], cutoff, late_minutes, corrections.get(row.get('code')),
                               employment, daily_start)
        yield row, employment, days, cutoff


def _buckets(period, reports, months):
    """Tranches de l'evolution : semaines du mois, ou mois de l'annee scolaire."""
    if period == 'month':
        dates = sorted({day.get('date') for report in reports for row in report.rows for day in row.get('days', []) if day.get('date')})
        return [
            {'key': f'S{week["index"]}', 'label': f'S{week["index"]}', 'start': week['start'], 'end': week['end'], 'dates': set(week['dates'])}
            for week in week_ranges(dates)
        ]
    available = {report.month for report in reports}
    return [{'key': month, 'label': month, 'start': f'{month}-01', 'end': f'{month}-31', 'month': month,
             'available': month in available} for month in months]


def _bucket_of(buckets, period, date_value):
    if period == 'month':
        return next((bucket['key'] for bucket in buckets if date_value in bucket['dates']), None)
    return date_value[:7]


def build_followup(school, personnel_type, period, months, late_minutes, daily_start, special_days=frozenset()):
    reports = list(WeeklyImport.objects.filter(
        school=school, status='active', personnel_type=personnel_type, month__in=months,
    ).select_related('school').order_by('month'))
    with_status = has_employment_status(personnel_type, school.code)
    buckets = _buckets(period, reports, months)
    bucket_totals = {bucket['key']: _empty() for bucket in buckets}
    staff = {}
    evaluated = []
    for report in reports:
        cutoff = aa.evaluation_cutoff(report.rows)
        for row, employment, days, _cutoff in _report_staff_days(report, late_minutes, daily_start):
            code = row.get('code', '')
            person = staff.setdefault(code, {
                'staffCode': code, 'name': row.get('name', ''), 'employment': '', 'workDays': [],
                'totals': _empty(), 'buckets': {}, 'absences': [], 'lates': [], 'justifiedDays': [],
            })
            if with_status:
                person['employment'] = aa.employment_on(employment, code, '9999-12-31')
                person['workDays'] = list(aa.work_days_on(employment, code, '9999-12-31')) if person['employment'] == aa.PERMANENT else []
            for day in days:
                # Jour special (coche dans Rapports ou Suivi) : rien n'est compte.
                if not day['expected'] or day['date'] in special_days:
                    continue
                kind = _add(person['totals'], day)
                if kind is None:
                    continue
                key = _bucket_of(buckets, period, day['date'])
                _add(person['buckets'].setdefault(key, _empty()), day)
                if key in bucket_totals:
                    _add(bucket_totals[key], day)
                if kind == 'absent':
                    person['absences'].append({'date': day['date'], 'expectedAt': day['firstLessonStart'] or ''})
                elif kind == 'justified':
                    person['justifiedDays'].append({'date': day['date'], 'reason': day['reason']})
                if day['status'] == 'LATE':
                    person['lates'].append({'date': day['date'], 'minutes': day['lateMinutes'],
                                            'arrival': day['firstScan'] or '', 'expectedAt': day['firstLessonStart'] or ''})
        evaluated.append({'month': report.month, 'version': report.version, 'evaluatedUntil': cutoff})

    people = []
    for person in staff.values():
        if not person['totals']['expected']:
            continue
        people.append({
            **{key: value for key, value in person.items() if key not in ('totals', 'buckets')},
            **with_rates(person['totals']),
            'buckets': {key: with_rates(counts) for key, counts in person['buckets'].items()},
        })
    people.sort(key=lambda item: item['name'].casefold())
    totals = _empty()
    for counts in bucket_totals.values():
        for field in COUNT_FIELDS:
            totals[field] += counts[field]
    return {
        'imports': evaluated,
        'buckets': [
            {key: value for key, value in bucket.items() if key != 'dates'} | with_rates(bucket_totals[bucket['key']])
            for bucket in buckets
        ],
        'totals': with_rates(totals) | {
            'staff': len(people),
            'absentStaff': sum(1 for item in people if item['absent']),
            'lateStaff': sum(1 for item in people if item['late']),
        },
        'staff': people,
    }
