"""Vue 360° du personnel : releve de pointage x emploi du temps.

Fonctions pures (sans base de donnees) : les vues de teacher_views.py
leur fournissent l'index EDT, les lignes du releve actif, la date limite
d'evaluation, le seuil de ponctualite et les justifications saisies.

Statuts journaliers (regle cours par cours d'attendance_analysis.evaluate_day) :
- UPCOMING  jour posterieur a la date limite (pas encore connu)
- OFF       ni cours ni pointage ; EXTRA : pointage un jour sans cours
- ABSENT    cours prevus, aucun pointage ou tous les cours manques
- LATE      arrive apres le debut de son 1er cours + delai de grace
- PRESENT   a l'heure a son 1er cours
- JUSTIFIED / EXCUSED / ... : justification saisie dans Irregularites
"""
import re
from collections import Counter
from datetime import datetime

from .attendance_analysis import DAY_FILE_BY_WEEKDAY, evaluate_staff_day, match_timetable_names, norm_name, slot_bounds

WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
ATTENDED = {'PRESENT', 'LATE', 'MISSED'}
JUSTIFIED = {'JUSTIFIED', 'EXCUSED'}


def to_minutes(value):
    """« 7:30 », « 07:30 » -> 450 ; None si illisible."""
    match = re.match(r'^\s*(\d{1,2})[:h.](\d{2})', str(value or ''))
    if not match:
        return None
    hours, minutes = int(match.group(1)), int(match.group(2))
    return hours * 60 + minutes if hours < 24 and minutes < 60 else None


def to_clock(minutes):
    if minutes is None:
        return None
    minutes = int(round(minutes))
    return f'{minutes // 60:02d}:{minutes % 60:02d}'


def build_teachers(index, rows):
    """Personnel du releve, enrichi de l'emploi du temps quand il y figure.

    - Chaque personne pointee a une fiche, qu'elle soit ou non dans l'EDT
      (identifiant : nom EDT si retrouve, sinon son code de pointeuse).
    - Plusieurs orthographes EDT d'une meme personne : une seule fiche.
    - Noms EDT sans correspondance : listes a part (emploi du temps seul).
    """
    matches = match_timetable_names([row.get('name', '') for row in rows], index)
    teachers = []
    claimed = set()
    for row in rows:
        keys = matches.get(norm_name(row.get('name', '')), [])
        teachers.append({'id': keys[0] if keys else row.get('code', ''), 'keys': keys, 'row': row})
        claimed.update(keys)
    teachers.extend({'id': key, 'keys': [key], 'row': None} for key in sorted(index) if key not in claimed)
    return teachers


def timetable_profile(index, keys):
    """Cours par jour (tries par heure), matieres, classes, volume hebdomadaire."""
    by_day = {}
    for day in WEEKDAYS:
        lessons = [lesson for key in keys for lesson in index.get(key, {}).get(day, [])]
        lessons.sort(key=lambda lesson: slot_bounds(lesson['time'])[0] or 0)
        if lessons:
            by_day[day] = lessons
    lessons = [lesson for day_lessons in by_day.values() for lesson in day_lessons]
    weekly_minutes = 0
    for lesson in lessons:
        start, end = slot_bounds(lesson['time'])
        if start is not None and end is not None and end > start:
            weekly_minutes += end - start
    return {
        'byDay': by_day,
        'subjects': [name for name, _ in Counter(lesson['subject'] for lesson in lessons).most_common()],
        'classes': sorted({lesson.get('class', '') for lesson in lessons if lesson.get('class')}),
        'weeklyLessons': len(lessons),
        'weeklyHours': round(weekly_minutes / 60, 1),
        'teachingDays': [day for day in WEEKDAYS if day in by_day],
    }


def teacher_days(row, lessons_by_day, cutoff, grace, corrections=None, employment=None, daily_start=None):
    """Une entree par jour du releve, evaluee cours par cours (selon le statut du jour).

    daily_start : personnel attendu chaque jour ouvre (Administration), sans EDT.
    """
    corrections = corrections or {}
    days = []
    for entry in row.get('days', []):
        date_value = entry.get('date', '')
        try:
            weekday = datetime.fromisoformat(date_value).weekday()
        except ValueError:
            continue
        day_key = DAY_FILE_BY_WEEKDAY.get(weekday)
        lessons = lessons_by_day.get(day_key, []) if day_key else []
        scans = entry.get('scans') or []
        evaluation = evaluate_staff_day(scans, lessons, grace, employment, row.get('code', ''), date_value, day_key, daily_start)
        correction = corrections.get(date_value)
        upcoming = cutoff is None or date_value > cutoff
        if upcoming:
            status = 'UPCOMING'
        elif correction:
            status = correction[0]
        else:
            status = evaluation['status']
        first = to_minutes(evaluation['firstScan'])
        last = to_minutes(evaluation['lastScan'])
        # Hors jours contractuels, l'EDT n'est pas une heure de présence attendue.
        first_course = slot_bounds(evaluation['firstLesson'])[0] if evaluation['firstLesson'] else to_minutes(daily_start)
        days.append({
            'date': date_value,
            'weekday': weekday,
            'day': day_key,
            'lessons': [{'time': item['time'], 'class': item['class'], 'subject': item['subject'], 'result': None if upcoming else item['result'], 'lateMinutes': item['lateMinutes']} for item in evaluation['lessons']],
            'scans': scans,
            'employment': evaluation['employment'],
            'contractDay': evaluation['contractDay'],
            'expected': not upcoming and evaluation['expected'],
            'overtimeMinutes': 0 if upcoming else evaluation['overtimeMinutes'],
            'firstScan': evaluation['firstScan'],
            'lastScan': evaluation['lastScan'],
            'firstLessonStart': to_clock(first_course),
            'status': status,
            'detectedLate': not upcoming and evaluation['status'] == 'LATE',
            'lateMinutes': evaluation['lateMinutes'] if status == 'LATE' else 0,
            'missedLessons': 0 if upcoming else evaluation['missedLessons'],
            'earlyLeaveMinutes': 0 if upcoming or correction else evaluation['earlyLeaveMinutes'],
            'missingPunch': not upcoming and not correction and evaluation['missingPunch'],
            # Minutes entre l'arrivee et le debut du premier cours (positif = en avance).
            'marginMinutes': first_course - first if first is not None and first_course is not None else None,
            'workedMinutes': last - first if first is not None and last is not None and last > first else None,
            'reason': correction[1] if correction else '',
        })
    return days


def _mean(values):
    values = [value for value in values if value is not None]
    return sum(values) / len(values) if values else None


def aggregate(days):
    """Indicateurs du mois evalue (jours UPCOMING exclus)."""
    evaluated = [day for day in days if day['status'] != 'UPCOMING']
    # Jours ou une presence etait attendue : cours a l'EDT ou jour contractuel.
    course_days = [day for day in evaluated if day['expected']]
    attended = [day for day in course_days if day['status'] in ATTENDED]
    scanned = [day for day in evaluated if day['firstScan']]
    # Ponctualite (comme le classement) : jours ou une presence etait attendue
    # seulement ; retards excuses / absences justifiees exclus, une correction
    # « Present » compte comme ponctuelle. Un jour sans cours n'est ni a
    # l'heure ni en retard (sinon une personne hors EDT serait « 100 % »).
    punctual_base = [day for day in scanned if day['expected'] and day['status'] not in JUSTIFIED | {'ABSENT'}]
    on_time = [day for day in punctual_base if day['status'] != 'LATE']
    late = [day for day in evaluated if day['status'] == 'LATE']
    counts = Counter(day['status'] for day in days)
    by_weekday = {}
    for weekday in WEEKDAYS:
        same = [day for day in course_days if day['day'] == weekday]
        if not same:
            continue
        came = [day for day in same if day['status'] in ATTENDED]
        by_weekday[weekday] = {
            'courseDays': len(same),
            'attended': len(came),
            'rate': round(len(came) / len(same) * 100, 1),
            'averageArrival': to_clock(_mean(to_minutes(day['firstScan']) for day in same)),
        }
    return {
        'evaluatedDays': len(evaluated),
        # Jours ou la personne a pointe : 0 = jamais pointe sur la periode.
        'punchedDays': len(scanned),
        'upcomingDays': counts.get('UPCOMING', 0),
        'courseDays': len(course_days),
        'attendedDays': len(attended),
        'attendanceRate': round(len(attended) / len(course_days) * 100, 1) if course_days else None,
        'punctualityRate': round(len(on_time) / len(punctual_base) * 100, 1) if punctual_base else None,
        'absences': counts.get('ABSENT', 0),
        'justified': sum(counts.get(status, 0) for status in JUSTIFIED),
        'lateDays': len(late),
        'lateMinutesTotal': sum(day['lateMinutes'] for day in late),
        'averageLateMinutes': round(_mean(day['lateMinutes'] for day in late), 1) if late else 0,
        'averageArrival': to_clock(_mean(to_minutes(day['firstScan']) for day in scanned)),
        'averageDeparture': to_clock(_mean(to_minutes(day['lastScan']) for day in scanned)),
        'averageWorkedHours': round(_mean(day['workedMinutes'] for day in scanned) / 60, 2) if any(day['workedMinutes'] for day in scanned) else None,
        # Jour contractuel sans cours a l'EDT : pas de marge mesurable (None).
        'averageMarginMinutes': round(margin, 1) if (margin := _mean(day['marginMinutes'] for day in attended)) is not None else None,
        'extraDays': counts.get('EXTRA', 0),
        'overtimeMinutes': sum(day['overtimeMinutes'] for day in evaluated),
        'overtimeDays': sum(1 for day in evaluated if day['overtimeMinutes']),
        'earlyLeaveDays': sum(1 for day in evaluated if day['earlyLeaveMinutes']),
        'missingPunchDays': sum(1 for day in evaluated if day['missingPunch']),
        'missedLessons': sum(day['missedLessons'] for day in evaluated if day['status'] not in JUSTIFIED),
        'statusCounts': dict(counts),
        'byWeekday': by_weekday,
    }
