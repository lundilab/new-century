"""Releve de pointage decoupe par semaine (lundi -> dimanche).

Alimente le module Pointeuses (statistiques hebdomadaires des collaborateurs
qui ont pointe : arrivees, departs, heures sur place...) et le module
Irregularites (absences, retards, departs anticipes, oublis de pointage
par semaine). Meme moteur cours par cours que l'import (evaluate_day).
"""
from datetime import date, timedelta

from .attendance_analysis import (
    DAY_FILE_BY_WEEKDAY,
    employment_on,
    evaluate_staff_day,
    irregularities_for_day,
    lessons_for_day,
    match_timetable_names,
    norm_name,
    session_counts,
    session_punctuality_rate,
    work_days_on,
)

SESSION_FIELDS = ('sessions', 'onTimeSessions', 'lateSessions', 'missedSessions')

ATTENDED = {'PRESENT', 'LATE', 'MISSED'}
JUSTIFIED = {'JUSTIFIED', 'EXCUSED'}


def _minutes(clock):
    if not clock:
        return None
    hours, minutes = clock.split(':')
    return int(hours) * 60 + int(minutes)


def _clock(minutes):
    if minutes is None:
        return None
    minutes = int(round(minutes))
    return f'{minutes // 60:02d}:{minutes % 60:02d}'


def _mean(values):
    values = [value for value in values if value is not None]
    return sum(values) / len(values) if values else None


def last_working_day(dates):
    """Dernier jour ouvre (lundi-samedi) d'une semaine : le dimanche n'est
    jamais travaille, il ne doit pas empecher une semaine d'etre complete."""
    working = [value for value in dates if date.fromisoformat(value).weekday() < 6]
    return (working or dates)[-1]


def week_ranges(dates):
    """Semaines (lundi-dimanche) couvrant les dates du releve, bornees au mois."""
    weeks = {}
    for value in sorted(dates):
        day = date.fromisoformat(value)
        monday = day - timedelta(days=day.weekday())
        weeks.setdefault(monday, []).append(value)
    return [
        {'index': position, 'monday': monday.isoformat(), 'start': days[0], 'end': days[-1], 'dates': days}
        for position, (monday, days) in enumerate(sorted(weeks.items()), start=1)
    ]


def _day_entry(row, names, index, value, cutoff, grace, correction, employment=None, daily_start=None):
    weekday = date.fromisoformat(value).weekday()
    day_key = DAY_FILE_BY_WEEKDAY.get(weekday)
    source = next((item for item in row.get('days', []) if item.get('date') == value), {})
    scans = source.get('scans') or []
    lessons = lessons_for_day(index, names, day_key)
    if cutoff is None or value > cutoff:
        return {'date': value, 'weekday': weekday, 'status': 'UPCOMING', 'scans': len(scans), 'lessons': len(lessons),
                'firstScan': None, 'lastScan': None, 'lateMinutes': 0, 'earlyLeaveMinutes': 0, 'missingPunch': False,
                'missedLessons': 0, 'workedMinutes': None, 'expected': False, 'overtimeMinutes': 0, 'irregularities': [],
                **session_counts({})}
    evaluation = evaluate_staff_day(scans, lessons, grace, employment, row.get('code', ''), value, day_key, daily_start)
    first, last = _minutes(evaluation['firstScan']), _minutes(evaluation['lastScan'])
    found = irregularities_for_day(row.get('code', ''), row.get('name', ''), value, weekday, day_key, evaluation)
    status = correction[0] if correction else evaluation['status']
    return {
        'date': value,
        'weekday': weekday,
        'status': status,
        'detectedStatus': evaluation['status'],
        'scans': len(scans),
        # Heures de pointage du jour (colonnes « Pointages » / « Suivi » des Irregularites).
        'scanTimes': list(scans),
        'lessons': len(lessons),
        'expected': evaluation['expected'],
        'contractDay': evaluation['contractDay'],
        'overtimeMinutes': evaluation['overtimeMinutes'],
        'firstLesson': evaluation['firstLesson'],
        'firstScan': evaluation['firstScan'],
        'lastScan': evaluation['lastScan'],
        'lateMinutes': evaluation['lateMinutes'],
        'earlyLeaveMinutes': evaluation['earlyLeaveMinutes'],
        'missingPunch': evaluation['missingPunch'],
        'missedLessons': evaluation['missedLessons'],
        'workedMinutes': last - first if first is not None and last is not None and last > first else None,
        # Ponctualite par seance : chaque cours de l'EDT compte (en plus du jour).
        **session_counts(evaluation, correction[0] if correction else None),
        'irregularities': [
            {
                'type': item['status'], 'minutes': item['minutes'], 'detail': item['reason'], 'lessonTime': item.get('lessonTime'),
                'status': correction[0] if correction else 'PENDING',
                'reason': correction[1] if correction else '',
                'correctionId': correction[2] if correction else None,
                # Qui a pris la décision (nom, rôle, date) : affiché dans Irrégularités.
                'decidedBy': correction[3] if correction and len(correction) > 3 else None,
            }
            for item in found
        ],
    }


def _staff_week_stats(days):
    evaluated = [day for day in days if day['status'] != 'UPCOMING']
    punched = [day for day in evaluated if day['firstScan']]
    course_days = [day for day in evaluated if day['expected']]
    attended = [day for day in course_days if day['status'] in ATTENDED]
    punctual_base = list(attended)
    on_time = [day for day in punctual_base if day['status'] in ('PRESENT', 'MISSED')]
    worked = [day['workedMinutes'] for day in punched if day['workedMinutes']]
    arrivals = [_minutes(day['firstScan']) for day in punched]
    departures = [_minutes(day['lastScan']) for day in punched if day['lastScan']]
    sessions = {key: sum(day.get(key, 0) for day in evaluated) for key in SESSION_FIELDS}
    return {
        'punchedDays': len(punched),
        'courseDays': len(course_days),
        'attendedDays': len(attended),
        'absentDays': sum(1 for day in course_days if day['status'] == 'ABSENT'),
        'justifiedDays': sum(1 for day in evaluated if day['status'] in JUSTIFIED),
        'lateDays': sum(1 for day in evaluated if day['status'] == 'LATE'),
        'lateMinutes': sum(day['lateMinutes'] for day in evaluated if day['status'] == 'LATE'),
        'earlyLeaveDays': sum(1 for day in evaluated if day['earlyLeaveMinutes'] and day['status'] not in JUSTIFIED),
        'missingPunchDays': sum(1 for day in evaluated if day['missingPunch'] and day['status'] not in JUSTIFIED),
        'missedLessons': sum(day['missedLessons'] for day in evaluated if day['status'] not in JUSTIFIED),
        'attendanceRate': round(len(attended) / len(course_days) * 100, 1) if course_days else None,
        'punctualityRate': round(len(on_time) / len(punctual_base) * 100, 1) if punctual_base else None,
        **sessions,
        'sessionPunctualityRate': session_punctuality_rate(sessions),
        'averageArrival': _clock(_mean(arrivals)),
        'averageDeparture': _clock(_mean(departures)),
        'earliestArrival': _clock(min(arrivals)) if arrivals else None,
        'latestDeparture': _clock(max(departures)) if departures else None,
        'hoursOnSite': round(sum(worked) / 60, 1) if worked else 0,
        'overtimeMinutes': sum(day['overtimeMinutes'] for day in evaluated),
        'overtimeDays': sum(1 for day in evaluated if day['overtimeMinutes']),
    }


def build_weeks(rows, index, cutoff, grace, corrections=None, employment=None, include_employment_status=True,
                daily_start=None):
    """Semaines du releve avec, pour chacune, KPI, jours et collaborateurs.

    corrections : {staff_code: {date: (status, reason, id)}}.
    Un collaborateur figure dans une semaine s'il y a pointe ou s'il avait cours.
    daily_start : personnel present chaque jour ouvre (voir daily_start_for).
    """
    corrections = corrections or {}
    matches = match_timetable_names([row.get('name', '') for row in rows], index)
    all_dates = sorted({day.get('date') for row in rows for day in row.get('days', []) if day.get('date')})
    weeks = []
    for week in week_ranges(all_dates):
        evaluated_dates = [value for value in week['dates'] if cutoff and value <= cutoff]
        if not evaluated_dates:
            state = 'upcoming'
        elif cutoff >= last_working_day(week['dates']):
            state = 'complete'
        else:
            state = 'partial'
        staff = []
        per_day = {value: {'date': value, 'punched': 0, 'expected': 0, 'attended': 0, 'absent': 0, 'late': 0, 'arrivals': []} for value in week['dates']}
        for row in rows:
            names = matches.get(norm_name(row.get('name', '')), [])
            staff_corrections = corrections.get(row.get('code'), {})
            days = [_day_entry(row, names, index, value, cutoff, grace, staff_corrections.get(value), employment, daily_start)
                    for value in week['dates']]
            stats = _staff_week_stats(days)
            if not stats['punchedDays'] and not stats['courseDays']:
                continue
            for day in days:
                bucket = per_day[day['date']]
                if day['status'] == 'UPCOMING':
                    continue
                if day['firstScan']:
                    bucket['punched'] += 1
                    bucket['arrivals'].append(_minutes(day['firstScan']))
                if day['expected']:
                    bucket['expected'] += 1
                    if day['status'] in ATTENDED:
                        bucket['attended'] += 1
                    if day['status'] == 'ABSENT':
                        bucket['absent'] += 1
                if day['status'] == 'LATE':
                    bucket['late'] += 1
            staff.append({
                'code': row.get('code'),
                'name': row.get('name'),
                'employment': employment_on(employment, row.get('code', ''), '9999-12-31') if include_employment_status else '',
                'workDays': list(work_days_on(employment, row.get('code', ''), '9999-12-31')) if include_employment_status else [],
                'isTeacher': bool(names),
                'days': days,
                'stats': stats,
            })
        staff.sort(key=lambda item: (not item['isTeacher'], item['name']))
        irregular = [
            {**item, 'staffCode': person['code'], 'staffName': person['name'], 'employment': person['employment'], 'workDays': person['workDays'],
             'date': day['date'], 'weekday': day['weekday'],
             'firstScan': day['firstScan'], 'lastScan': day['lastScan'], 'scans': day.get('scanTimes', []),
             'firstLesson': day.get('firstLesson', ''), 'lessons': day['lessons']}
            for person in staff for day in person['days'] for item in day['irregularities']
        ]
        type_counts = {}
        for item in irregular:
            key = item['type'] if item['status'] == 'PENDING' else 'JUSTIFIED'
            type_counts[key] = type_counts.get(key, 0) + 1
        course_total = sum(person['stats']['courseDays'] for person in staff)
        attended_total = sum(person['stats']['attendedDays'] for person in staff)
        on_time_total = sum(1 for person in staff for day in person['days'] if day['status'] in ('PRESENT', 'MISSED') and day['expected'])
        week_sessions = {key: sum(person['stats'][key] for person in staff) for key in SESSION_FIELDS}
        arrivals = [value for bucket in per_day.values() for value in bucket['arrivals']]
        departures = [_minutes(day['lastScan']) for person in staff for day in person['days'] if day['lastScan']]
        days_summary = []
        for value in week['dates']:
            bucket = per_day[value]
            days_summary.append({
                'date': value,
                'weekday': date.fromisoformat(value).weekday(),
                'upcoming': not (cutoff and value <= cutoff),
                'punched': bucket['punched'],
                'expected': bucket['expected'],
                'attended': bucket['attended'],
                'absent': bucket['absent'],
                'late': bucket['late'],
                'averageArrival': _clock(_mean(bucket['arrivals'])),
            })
        weeks.append({
            'index': week['index'],
            'start': week['start'],
            'end': week['end'],
            'state': state,
            'evaluatedUntil': evaluated_dates[-1] if evaluated_dates else None,
            'kpis': {
                'staffPunched': sum(1 for person in staff if person['stats']['punchedDays']),
                'teachersExpected': sum(1 for person in staff if person['stats']['courseDays']),
                'attendanceRate': round(attended_total / course_total * 100, 1) if course_total else None,
                'punctualityRate': round(on_time_total / attended_total * 100, 1) if attended_total else None,
                **week_sessions,
                'sessionPunctualityRate': session_punctuality_rate(week_sessions),
                'averageArrival': _clock(_mean(arrivals)),
                'averageDeparture': _clock(_mean(departures)),
                'hoursOnSite': round(sum(person['stats']['hoursOnSite'] for person in staff), 1),
                'overtimeMinutes': sum(person['stats']['overtimeMinutes'] for person in staff),
                'irregularities': type_counts,
            },
            'days': days_summary,
            'staff': staff,
            'irregularities': irregular,
        })
    return weeks
