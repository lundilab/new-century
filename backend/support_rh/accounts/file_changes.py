"""Modifications d'un releve mensuel, rangees selon l'emploi du temps.

Deux sources de modification pour une personne et un jour :
- un reimport (version n+1) qui change ses pointages ;
- une decision de la DRH sur une irregularite (justification, validation...).

Chaque jour modifie est presente avec les cours de l'EDT de la personne ce
jour-la (et leur resultat apres modification), regroupe par personne, puis
mois > semaine > jour.
"""
import logging
from datetime import date

from . import attendance_analysis as aa
from .attendance_weeks import week_ranges
from .employment import load_report_employment
from .models import AttendanceCorrection, DecisionLog, PunctualityPolicy, WeeklyImport

logger = logging.getLogger(__name__)


def _imported_by(report):
    user = report.imported_by
    return (user.get_full_name() or user.get_username()) if user else ''


def _scans_by_day(report):
    rows = aa.visible_report_rows(report.rows, report.school)
    return {
        row['code']: {day['date']: list(day.get('scans') or []) for day in row.get('days', [])}
        for row in rows
    }


def _punch_changes(versions):
    """[(code, nom, date, changement)] entre chaque version et la precedente."""
    found = []
    for previous, current in zip(versions, versions[1:], strict=False):
        before = _scans_by_day(previous)
        for row in aa.visible_report_rows(current.rows, current.school):
            old_days = before.get(row['code'])
            for day in row.get('days', []):
                old = (old_days or {}).get(day['date'], [])
                new = list(day.get('scans') or [])
                if old == new:
                    continue
                found.append((row['code'], row['name'], day['date'], {
                    'kind': 'punches', 'version': current.version,
                    'at': current.imported_at.isoformat(), 'by': _imported_by(current),
                    'addedStaff': old_days is None,
                    'before': old, 'after': new,
                }))
    return found


def _decision_changes(versions):
    if not versions:
        return []
    hidden_codes = aa.inactive_staff_codes(versions[0].school)
    return [
        (item.staff_code, item.staff_name, item.date.isoformat(), {
            'kind': 'decision', 'version': item.weekly_import.version,
            'at': item.decided_at.isoformat(),
            'by': item.decided_by.get_full_name() or item.decided_by.get_username(),
            'before': item.previous_status, 'after': item.status, 'reason': item.reason,
        })
        for item in DecisionLog.objects.filter(weekly_import__in=versions)
        .exclude(staff_code__in=hidden_codes).select_related('decided_by', 'weekly_import')
    ]


def file_changes(report):
    """Modifications de toutes les versions du mois jusqu'a celle-ci."""
    versions = list(
        WeeklyImport.objects.filter(
            school=report.school, month=report.month, personnel_type=report.personnel_type, version__lte=report.version,
        ).select_related('imported_by').order_by('version')
    )
    changes = _punch_changes(versions) + _decision_changes(versions)
    policy = PunctualityPolicy.for_scope(report.school.code, report.personnel_type)
    daily_start = aa.daily_start_for(report.personnel_type, policy, report.school.code)
    try:
        index = {} if daily_start else aa.build_timetable_index(report.school.code, report.personnel_type)
    except Exception:  # EDT illisible : les modifications restent consultables
        logger.exception('Emploi du temps illisible (%s)', report.school.code)
        index = {}
    rows = aa.visible_report_rows(report.rows, report.school)
    matches = aa.match_timetable_names([row['name'] for row in rows], index)
    names_by_code = {row['code']: row['name'] for row in rows}
    scans = _scans_by_day(report)
    grace = policy.grace
    employment = load_report_employment(report)
    corrections = {
        (item.staff_member.staff_code, item.date.isoformat()): item.status
        for item in AttendanceCorrection.objects.filter(weekly_import=report).select_related('staff_member')
    }
    all_dates = sorted({day['date'] for row in report.rows for day in row.get('days', [])} | {item[2] for item in changes})
    week_of = {value: week for week in week_ranges(all_dates) for value in week['dates']}

    people = {}
    for code, name, value, change in changes:
        person = people.setdefault(code, {
            'code': code, 'name': names_by_code.get(code, name),
            'employment': aa.employment_on(employment, code, '9999-12-31'),
            'timetableNames': matches.get(aa.norm_name(names_by_code.get(code, name)), []),
            'days': {},
        })
        person['days'].setdefault(value, []).append(change)

    result = []
    for person in people.values():
        months = {}
        for value, day_changes in sorted(person['days'].items()):
            weekday = date.fromisoformat(value).weekday()
            day_key = aa.DAY_FILE_BY_WEEKDAY.get(weekday)
            lessons = aa.lessons_for_day(index, person['timetableNames'], day_key)
            day_scans = scans.get(person['code'], {}).get(value, [])
            evaluation = aa.evaluate_staff_day(day_scans, lessons, grace, employment, person['code'], value, day_key, daily_start)
            for change in day_changes:
                if change['kind'] == 'punches':
                    previous = aa.evaluate_staff_day(change['before'], lessons, grace, employment, person['code'], value, day_key, daily_start)
                    change['statusBefore'] = previous['status']
                    change['statusAfter'] = aa.evaluate_staff_day(change['after'], lessons, grace, employment, person['code'], value, day_key, daily_start)['status']
            day_changes.sort(key=lambda item: item['at'])
            week = week_of[value]
            month = months.setdefault(value[:7], {'month': value[:7], 'weeks': {}})
            month['weeks'].setdefault(week['index'], {'index': week['index'], 'start': week['start'], 'end': week['end'], 'days': []})['days'].append({
                'date': value, 'weekday': weekday,
                # Statut detecte par le croisement EDT, puis statut retenu apres decision.
                'scans': day_scans, 'detectedStatus': evaluation['status'],
                'status': corrections.get((person['code'], value), evaluation['status']),
                'lessons': evaluation['lessons'] or [
                    {'time': lesson['time'], 'subject': lesson.get('subject', ''), 'class': lesson.get('class', ''), 'result': ''}
                    for lesson in lessons
                ],
                'changes': day_changes,
            })
        result.append({
            'code': person['code'], 'name': person['name'], 'employment': person['employment'],
            'isTeacher': bool(person['timetableNames']),
            'changeCount': sum(len(items) for items in person['days'].values()),
            'months': [{'month': month['month'], 'weeks': list(month['weeks'].values())} for month in months.values()],
        })
    result.sort(key=lambda item: item['name'])
    return {
        'import': {'id': report.pk, 'school': report.school.code, 'month': report.month, 'version': report.version,
                   'personnelType': report.personnel_type},
        'versions': [{'version': item.version, 'importedAt': item.imported_at.isoformat(), 'importedBy': _imported_by(item),
                      'filename': item.original_filename, 'status': item.status} for item in versions],
        'total': len(changes),
        'people': result,
    }
