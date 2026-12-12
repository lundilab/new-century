"""Module Rapports : observations jour par jour de la pointeuse.

Une ligne par personne et par jour ou une irregularite est observee :
absence, pointage unique, double badge sans heure de fin, retard, depart
anticipe, cours manque. Les regles sont celles du moteur unique
(attendance_analysis.evaluate_staff_day) :

- Permanent : jours de presence coches par la DRH ; ces jours-la il pointe
  a l'arrivee et au depart (absence, retard, oubli de pointage).
- Vacataire : juge sur ses cours de l'EDT (absent / cours manques, retard au
  1er cours) ; un seul pointage n'est pas une faute pour lui.
- Administration : attendue chaque jour ouvre (lundi -> vendredi).
- Chauffeurs / service d’entretien : sans EDT ni jours de presence, seules les
  anomalies de pointage d'un jour pointe sont observables.
"""
from datetime import date

from . import attendance_analysis as aa
from .employment import EMPLOYMENT_PERSONNEL_TYPES, has_employment_status

TYPE_ORDER = ('ABSENT', 'MISSED_LESSON', 'LATE', 'EARLY_LEAVE', 'SINGLE_PUNCH', 'NO_END')
TYPE_LABELS = {
    'ABSENT': 'Absence',
    'MISSED_LESSON': 'Cours manqué',
    'LATE': 'Retard',
    'EARLY_LEAVE': 'Départ anticipé',
    'SINGLE_PUNCH': 'Pointé 1 seule fois',
    'NO_END': 'Sans heure de fin',
}


def _minutes_text(minutes):
    return f'{minutes // 60} h {minutes % 60:02d}' if minutes >= 60 else f'{minutes} min'


def _expected_reason(evaluation, daily_start, employment):
    if evaluation.get('contractDay'):
        return 'jour de présence du permanent'
    if daily_start:
        return 'jour ouvré'
    if employment == aa.PERMANENT and evaluation.get('contractDay'):
        return 'jour de présence du permanent'
    count = len(evaluation['lessons'])
    return f'{count} cours prévu(s) à l’EDT' if count else 'présence attendue'


def _start(time_label):
    """« 7:30 - 8:25 » -> « 07:30 » ; '' si illisible."""
    start, _end = aa.slot_bounds(time_label)
    return f'{start // 60:02d}:{start % 60:02d}' if start is not None else ''


def _same_passage(scans):
    """Plusieurs badges en quelques minutes (double badge) : un seul passage."""
    if len(scans) < 2:
        return False
    first, last = aa._minutes(scans[0]), aa._minutes(scans[-1])
    return first is not None and last is not None and last - first < aa.DUPLICATE_SCAN_MINUTES * 2


def _punch_anomaly(scans):
    """Anomalie de pointage d'un jour pointe : (type, texte, heure) ou None."""
    if len(scans) == 1:
        return 'SINGLE_PUNCH', f'Pointé 1 seule fois à {scans[0]}, pas d’heure de départ.', scans[0]
    if _same_passage(scans):
        return 'NO_END', f'Pointé {len(scans)} fois ({" – ".join(scans)}) en quelques minutes, sans heure de fin.', ' – '.join(scans)
    return None


def observations_for_day(row, day, *, lessons, grace, employment, daily_start, personnel_type, school=''):
    """Observations d'un jour d'une personne : liste de (type, texte, heure).

    Source unique : les irregularites du moteur (les memes que le module
    Irregularites). Rapports ne fait que preciser les anomalies de pointage :
    « pointe une seule fois » ou « double badge sans heure de fin ».
    Seule difference voulue : chauffeurs et service d’entretien (ni EDT ni jours de
    presence) n'ont aucune irregularite au moteur ; leurs anomalies de
    pointage d'un jour pointe sont tout de meme listees.

    heure : retard = arrivee ; cours manque = heure(s) du cours ; pointage
    unique / sans fin = pointage(s) ; depart anticipe = depart ; absence =
    heure attendue (1er cours, ou debut de journee de l'administration).
    """
    code = row.get('code', '')
    date_value = day.get('date', '')
    weekday = date.fromisoformat(date_value).weekday()
    day_key = aa.DAY_FILE_BY_WEEKDAY.get(weekday)
    scans = list(day.get('scans') or [])
    evaluation = aa.evaluate_staff_day(scans, lessons, grace, employment, code, date_value, day_key, daily_start)
    with_status = has_employment_status(personnel_type, school)
    status = aa.employment_on(employment, code, date_value) if with_status else ''
    items = aa.irregularities_for_day(code, row.get('name', ''), date_value, weekday, day_key, evaluation)
    kinds = {item['status'] for item in items}
    found = []
    if 'ABSENT' in kinds:
        reason = _expected_reason(evaluation, daily_start, status)
        expected_at = _start(evaluation['firstLesson']) if evaluation['lessons'] else (daily_start or '')
        if scans:
            found.append(('ABSENT', f'Absent : pointé à {" – ".join(scans)}, en dehors de ses cours ({reason}).', expected_at))
        else:
            found.append(('ABSENT', f'Absent : aucun pointage ce jour ({reason}).', expected_at))
        return evaluation, status, scans, found
    missed = [item for item in items if item['status'] == 'MISSED_LESSON']
    if missed:
        times = [item.get('lessonTime') or '' for item in missed]
        found.append(('MISSED_LESSON', f'{len(missed)} cours manqué(s) : {", ".join(times)}.', ', '.join(_start(time) for time in times)))
    if 'LATE' in kinds:
        expected_at = evaluation['firstLesson'].split('-')[0].strip() if evaluation['firstLesson'] else '—'
        found.append(('LATE', f'Retard de {_minutes_text(evaluation["lateMinutes"])} : arrivé à {evaluation["firstScan"]} (attendu à {expected_at}).', evaluation['firstScan']))
    anomaly = _punch_anomaly(scans)
    if 'MISSING_PUNCH' in kinds or ('EARLY_LEAVE' in kinds and anomaly and anomaly[0] == 'NO_END'):
        found.append(anomaly or ('NO_END', f'{len(scans)} pointages ({" – ".join(scans)}) : la dernière sortie manque.', scans[-1] if scans else ''))
    elif 'EARLY_LEAVE' in kinds:
        found.append(('EARLY_LEAVE', f'Départ anticipé : parti à {evaluation["lastScan"]}, {_minutes_text(evaluation["earlyLeaveMinutes"])} avant la fin du dernier cours.', evaluation['lastScan']))
    elif not items and not daily_start and personnel_type not in EMPLOYMENT_PERSONNEL_TYPES and anomaly:
        # Chauffeurs / service d’entretien : aucune regle de presence, anomalie de pointage seule.
        found.append(anomaly)
    return evaluation, status, scans, found


def build_observations(report, *, index, grace, employment, daily_start, corrections, employment_filter=''):
    """Lignes du tableau du module Rapports pour un releve actif."""
    rows = aa.visible_report_rows(report.rows, report.school)
    cutoff = aa.evaluation_cutoff(rows) or ''
    matches = aa.match_timetable_names([row.get('name', '') for row in rows], index)
    work_days_of = {}
    result = []
    for row in rows:
        names = matches.get(aa.norm_name(row.get('name', '')), [])
        for day in row.get('days', []):
            date_value = day.get('date', '')
            if not date_value or date_value > cutoff:
                continue
            weekday = date.fromisoformat(date_value).weekday()
            lessons = aa.lessons_for_day(index, names, aa.DAY_FILE_BY_WEEKDAY.get(weekday))
            evaluation, status, scans, found = observations_for_day(
                row, day, lessons=lessons, grace=grace, employment=employment,
                daily_start=daily_start, personnel_type=report.personnel_type, school=report.school.code,
            )
            if not found or (employment_filter and status != employment_filter):
                continue
            code = row.get('code', '')
            correction = corrections.get((code, date_value))
            # Irrégularité régularisée (justifiée, excusée, « présent ») : plus dans le rapport.
            if correction and aa.is_regularized(correction[0]):
                continue
            if code not in work_days_of:
                work_days_of[code] = list(aa.work_days_on(employment, code, '9999-12-31'))
            result.append({
                'staffCode': code,
                'name': row.get('name', ''),
                'employment': status,
                'workDays': work_days_of[code] if status == aa.PERMANENT else [],
                'date': date_value,
                'weekday': weekday,
                'types': [kind for kind, _text, _time in found],
                'observation': ' '.join(text for _kind, text, _time in found),
                # Une observation breve par type, avec son heure (vue agregee du module).
                'events': [{'type': kind, 'time': time, 'detail': text} for kind, text, time in found],
                'scans': scans,
                'lessons': len(evaluation['lessons']),
                'followUp': {
                    'status': correction[0], 'reason': correction[1],
                    'decidedBy': correction[2] if len(correction) > 2 else None,
                } if correction else None,
            })
    result.sort(key=lambda item: (item['name'].casefold(), item['date']))
    return result, cutoff


def summarize(rows):
    by_type = dict.fromkeys(TYPE_ORDER, 0)
    for row in rows:
        for kind in set(row['types']):
            by_type[kind] += 1
    return {'rows': len(rows), 'people': len({row['staffCode'] for row in rows}), 'byType': by_type}
