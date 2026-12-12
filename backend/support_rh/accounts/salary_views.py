import re
from calendar import monthrange
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from django.db import transaction
from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from . import attendance_analysis
from .employment import display_employment, has_employment_status, load_employment
from .models import (
    DefaultSalary,
    Department,
    MonthlySalary,
    MonthlySalaryRevision,
    NcssPunch,
    SalaryArrears,
    StaffBankAccountChange,
    StaffBonus,
    StaffMember,
    StaffPayrollRate,
    StaffPayrollRateRevision,
    WeeklyImport,
)
from .schools import SCHOOL_FORBIDDEN, can_access_school, canonical_school_code, resolve_school
from .views import authenticated_role, error_response, read_json

MONTH_PATTERN = re.compile(r'^\d{4}-(0[1-9]|1[0-2])$')
PERSONNEL_TYPES = {'collaborator', 'aide', 'administration', 'driver', 'cleaning'}
EMPLOYMENT_TYPES = {'permanent', 'vacataire', 'vacant'}
MAX_AMOUNT = Decimal('9999999999.99')
# Retenue sur salaire (en %) lorsqu'elle est activée pour l'école.
SALARY_DEDUCTION_RATE = Decimal('5.5')


def _deduction_rate(school):
    """Taux configuré pour l'école, ou None lorsque sa retenue est désactivée."""
    return SALARY_DEDUCTION_RATE if school.salary_deduction_enabled else None


def _deduction_amount(salary_amount, rate):
    """Retenue du mois = salaire × taux / 100, arrondie au centime."""
    if rate is None or salary_amount is None:
        return None
    return (salary_amount * rate / Decimal('100')).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)


def _pay_breakdown(school, salary_amount, arrears):
    """(arriérés, retenue, total à payer), les deux règles étant indépendantes."""
    rate = _deduction_rate(school)
    included_arrears = arrears if school.salary_arrears_enabled else None
    if rate is not None:
        deduction = _deduction_amount(salary_amount, rate)
    else:
        deduction = None
    arrears_amount = included_arrears.amount if included_arrears else Decimal('0')
    if salary_amount is None:
        total = arrears_amount if included_arrears else None
    else:
        total = salary_amount - (deduction or Decimal('0')) + arrears_amount
    return (
        arrears,
        {'rate': str(rate), 'amount': str(deduction)} if deduction is not None else None,
        total,
    )


SALARY_POLICY_FIELDS = {
    'deductionEnabled': 'salary_deduction_enabled',
    'prorataEnabled': 'salary_prorata_enabled',
    'arrearsEnabled': 'salary_arrears_enabled',
}


def _absence_divisor(school, personnel_type=None):
    divisors = school.salary_absence_divisors
    if personnel_type and isinstance(divisors, dict) and personnel_type in divisors:
        return divisors[personnel_type]
    return school.salary_absence_divisor


def _salary_policy_payload(school, personnel_type=None):
    rate = _deduction_rate(school)
    payload = {
        'department': school.code,
        'deductionEnabled': school.salary_deduction_enabled,
        'deductionRate': str(rate) if rate is not None else None,
        'prorataEnabled': school.salary_prorata_enabled,
        'arrearsEnabled': school.salary_arrears_enabled,
    }
    if _presence_based_school(school):
        payload['absenceDivisor'] = _absence_divisor(school, personnel_type)
        if personnel_type:
            payload['personnelType'] = personnel_type
    return payload


@require_POST
def salary_policy(request):
    """Met à jour les règles de paie indépendantes et persistées par école."""
    _, error = authenticated_role(request, module='salary', actions=('manage_salary',))
    if error:
        return error
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    department_value = payload.get('department')
    if not isinstance(department_value, str) or not department_value.strip():
        return error_response('Établissement requis.', 400)
    options = {key: value for key, value in payload.items() if key in SALARY_POLICY_FIELDS}
    divisor_provided = 'absenceDivisor' in payload
    personnel_type = payload.get('personnelType')
    if personnel_type is not None and (
        not isinstance(personnel_type, str) or personnel_type not in PERSONNEL_TYPES
    ):
        return error_response('Type de personnel invalide.', 400)
    if (
        not options and not divisor_provided
    ) or set(payload) - {'department', *SALARY_POLICY_FIELDS, 'absenceDivisor', 'personnelType'}:
        return error_response('Règles de paie invalides.', 400)
    if any(not isinstance(value, bool) for value in options.values()):
        return error_response('Chaque règle doit être activée ou désactivée.', 400)
    school, error = resolve_school(request.user, department_value)
    if error:
        return error
    if divisor_provided:
        if not _presence_based_school(school):
            return error_response('Le diviseur d’absence ne s’applique qu’à NCBS et NC2BS.', 400)
        divisor = payload['absenceDivisor']
        if divisor is not None and (
            isinstance(divisor, bool) or not isinstance(divisor, int) or divisor < 1
        ):
            return error_response('Le diviseur doit être un nombre entier supérieur à zéro.', 400)
    else:
        divisor = _absence_divisor(school, personnel_type)
    prorata_enabled = options.get('prorataEnabled', school.salary_prorata_enabled)
    if _presence_based_school(school) and prorata_enabled and not divisor:
        return error_response('Saisissez un diviseur d’absence avant d’activer cette règle.', 400)
    with transaction.atomic():
        school = Department.objects.select_for_update().get(pk=school.pk)
        for key, value in options.items():
            setattr(school, SALARY_POLICY_FIELDS[key], value)
        update_fields = [SALARY_POLICY_FIELDS[key] for key in options]
        if divisor_provided:
            if personnel_type:
                divisors = dict(school.salary_absence_divisors or {})
                divisors[personnel_type] = divisor
                school.salary_absence_divisors = divisors
                update_fields.append('salary_absence_divisors')
            else:
                school.salary_absence_divisor = divisor
                update_fields.append('salary_absence_divisor')
        school.save(update_fields=update_fields)
    return JsonResponse(_salary_policy_payload(school, personnel_type))


@require_POST
def salary_deduction_policy(request):
    """Active ou désactive la retenue de 5,5 % pour toute une école."""
    _, error = authenticated_role(request, module='salary', actions=('manage_salary',))
    if error:
        return error
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    department_value = payload.get('department')
    if not isinstance(department_value, str) or not department_value.strip():
        return error_response('Établissement requis.', 400)
    enabled = payload.get('enabled')
    if not isinstance(enabled, bool):
        return error_response('Choisissez si la retenue doit être appliquée.', 400)
    department, error = resolve_school(request.user, department_value)
    if error:
        return error
    with transaction.atomic():
        department = Department.objects.select_for_update().get(pk=department.pk)
        department.salary_deduction_enabled = enabled
        department.save(update_fields=['salary_deduction_enabled'])
    rate = SALARY_DEDUCTION_RATE if enabled else None
    return JsonResponse({
        'department': department.code,
        'deductionEnabled': enabled,
        'deductionRate': str(rate) if rate is not None else None,
    })
PAYROLL_PROBLEMS = {
    'missing_attendance': 'Relevé de présence du mois absent.',
    'missing_attendance_row': 'Collaborateur absent du relevé de présence.',
    'daily_payroll_rule': 'Pointage journalier sans horaire de cours : règle de paie à définir.',
    'missing_payroll_rate': 'Taux horaire non renseigné.',
    'missing_timetable': 'Emploi du temps introuvable pour cet établissement.',
    'unmatched_timetable_name': 'Nom du collaborateur non rapproché dans l’emploi du temps.',
    'missing_evaluated_days': 'Aucune journée de présence exploitable pour ce mois.',
}


def _month_error(month):
    if not isinstance(month, str) or not MONTH_PATTERN.fullmatch(month):
        return 'Mois invalide (AAAA-MM).'
    try:
        datetime.strptime(month, '%Y-%m')
    except ValueError:
        return 'Mois invalide (AAAA-MM).'
    return None


def _presence_based_school(school):
    return canonical_school_code(school.code) in attendance_analysis.NO_TIMETABLE_SCHOOLS


def _presence_based(person):
    """NCBS / NCIIBS : paie fixe basée sur les jours de présence/absence."""
    return _presence_based_school(person.school)


def _is_hourly(person):
    """Payé à l'heure : vacataire d'une école avec emploi du temps (séances de
    cours).

    Permanents de NCIL / NCILII, Administration, chauffeurs et entretien de ces
    écoles, ainsi que tout le personnel de NCBS / NCIIBS : salaire fixe.
    """
    if _presence_based(person):
        return False
    return (person.personnel_type == 'collaborator' and person.employment_type != 'permanent'
            and has_employment_status('collaborator', person.school.code))


def _attendance_for(person, month, cache):
    """Relevé actif (et semaines calculées) de la catégorie de la personne, mis en cache."""
    key = (person.school_id, person.personnel_type)
    if key not in cache:
        report = WeeklyImport.objects.filter(
            school_id=person.school_id, month=month, personnel_type=person.personnel_type, status='active',
        ).first()
        computed = None
        if report:
            from .weekly_reports import compute_weeks

            computed = compute_weeks(report)
        cache[key] = (report, computed)
    return cache[key]


def _staff_days(person, computed):
    for week in (computed or {}).get('weeks', []):
        row = next((item for item in week['staff'] if item['code'] == person.staff_code), None)
        yield from (row or {}).get('days', [])


def _presence_calculation(person, rate, report, computed):
    """NCBS / NCIIBS : heures = somme des durées arrivée -> départ de chaque jour
    évalué ; un jour à un seul pointage ne compte aucune heure (signalé)."""
    result = {
        'status': 'issue', 'problem': None, 'message': '', 'amount': None, 'basis': 'presence',
        'rate': str(rate.amount) if rate else None, 'scheduledHours': 0, 'workedHours': 0,
        'justifiedHours': 0, 'unpaidHours': 0, 'presenceDays': 0, 'singlePunchDays': 0,
        'evaluatedUntil': computed['cutoff'] if computed else None,
        'attendanceImport': report.version if report else None,
    }
    if not report:
        result['problem'] = 'missing_attendance'
    elif not any(row.get('code') == person.staff_code for row in report.rows):
        result['problem'] = 'missing_attendance_row'
    else:
        minutes = 0
        for day in _staff_days(person, computed):
            if day['status'] == 'UPCOMING':
                continue
            if day.get('workedMinutes'):
                minutes += day['workedMinutes']
                result['presenceDays'] += 1
            elif day.get('scanTimes'):
                result['singlePunchDays'] += 1
        hours = (Decimal(minutes) / 60).quantize(Decimal('0.01'))
        result['workedHours'] = float(hours)
        if not rate:
            result['problem'] = 'missing_payroll_rate'
        else:
            result.update({'status': 'ready', 'amount': str((rate.amount * hours).quantize(Decimal('0.01')))})
    if result['problem']:
        result['message'] = PAYROLL_PROBLEMS[result['problem']]
    return result


def _hourly_calculation(person, rate, month, cache):
    report, computed = _attendance_for(person, month, cache)
    if _presence_based(person):
        return _presence_calculation(person, rate, report, computed)
    return {**_payroll_calculation(person, rate, report, computed), 'basis': 'lessons'}


def _clean_hours(value):
    """Heures envoyées par l'écran : nombre >= 0 (décimal pour NCBS), sinon None."""
    if value is None or isinstance(value, bool):
        return None
    try:
        hours = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    return hours.quantize(Decimal('0.01')) if hours.is_finite() and hours >= 0 else None


def _default_key(person):
    """(catégorie, statut) du salaire par défaut d'une personne (2026-12-01) :
    statut permanent / vacataire (« vacant » à l'entretien) là où il existe."""
    if not has_employment_status(person.personnel_type, person.school.code):
        return person.personnel_type, ''
    return person.personnel_type, ('permanent' if person.employment_type == 'permanent' else 'vacataire')


def _defaults_by_key(school):
    return {(item.personnel_type, item.employment): item for item in DefaultSalary.objects.filter(school=school)}


def _default_for(person):
    """Salaire par défaut (DefaultSalary) de la catégorie et du statut de la personne, ou None."""
    personnel_type, employment = _default_key(person)
    return DefaultSalary.objects.filter(school_id=person.school_id, personnel_type=personnel_type,
                                        employment=employment).first()


def _fixed_default_for(person):
    """Montant par défaut fixe ; les anciens taux horaires NCBS/NC2BS restent distincts."""
    return None if _presence_based(person) else _default_for(person)


class _DefaultRate:
    """Taux horaire par défaut (catégorie + statut), quand la personne n'a pas de taux propre."""

    def __init__(self, default):
        self.amount = default.amount
        self.effective_from = None
        self.from_default = True


def _effective_rate(rate, default):
    """Taux propre de la personne, sinon taux horaire par défaut, sinon None."""
    if rate:
        return rate
    return _DefaultRate(default) if default else None


def _fixed_state(salary, default):
    """(montant du mois, à revalider) d'un salaire fixe — jamais un montant figé
    quand il vient du salaire par défaut (2026-12-01) :

    - aucun salaire du mois : salaire par défaut actuel ;
    - salaire issu du défaut, non validé : salaire par défaut ACTUEL ;
    - salaire issu du défaut, validé, défaut changé depuis (à partir du mois du
      changement) : nouveau défaut, à revalider ; les mois antérieurs restent ;
    - montant saisi à la main pour la personne : ce montant.
    """
    default_amount = default.amount if default else None
    salary_base = None
    if salary and salary.worked_hours is None:
        salary_base = salary.base_amount if salary.base_amount is not None else salary.amount
    if salary and salary.from_default and default_amount is not None:
        if not salary.approved_at:
            return default_amount, False
        changed_since = salary.month >= timezone.localtime(default.updated_at).strftime('%Y-%m')
        if salary_base != default_amount and changed_since:
            return default_amount, True
        return salary_base, False
    if salary:
        return salary_base, False
    return default_amount, False


def _fixed_prorata(person, month, base_amount, report, computed, employment_history):
    """Calcul mensuel des absences non régularisées pour un salaire fixe.

    NCBS / NC2BS comptent les jours attendus et appliquent leur diviseur d’école.
    Les permanents collaborateurs suivent leurs jours contractuels (lundi-samedi
    par défaut) ; l'administration suit lundi-vendredi. Les présences et les
    corrections JUSTIFIED/EXCUSED comptent comme jours payables. Les permanents
    collaborateurs et l'administration sont calculés sur des unités évaluées,
    plafonnées à 12 ou 20 et diminuées des absences non régularisées.
    """
    if _presence_based(person):
        return _presence_fixed_prorata(person, month, base_amount, report, computed)

    result = {
        'enabled': person.school.salary_prorata_enabled,
        'applicable': False,
        'applied': False,
        'attendanceAvailable': report is not None,
        'evaluatedUntil': computed.get('cutoff') if computed else None,
        'expectedDays': 0,
        'absentDays': 0,
        'payableDays': 0,
        'denominatorDays': 0,
        'expectedDates': [],
        'absentDates': [],
        'factor': '1',
        'amount': str(base_amount) if base_amount is not None else None,
        'warning': None,
    }
    if person.personnel_type not in {'collaborator', 'administration'}:
        return result

    year, month_number = int(month[:4]), int(month[5:])
    expected_dates = []
    unit_divisor = 20 if person.personnel_type == 'administration' else None
    permanent_collaborator = False
    for number in range(1, monthrange(year, month_number)[1] + 1):
        current = date(year, month_number, number)
        if person.personnel_type == 'administration':
            expected = current.weekday() < 5
        else:
            history = (employment_history or {}).get(person.staff_code)
            if history:
                if attendance_analysis.employment_on(
                    employment_history, person.staff_code, current.isoformat(),
                ) != 'permanent':
                    continue
                permanent_collaborator = person.personnel_type == 'collaborator'
                work_days = attendance_analysis.work_days_on(
                    employment_history, person.staff_code, current.isoformat(),
                )
                weekdays = {('lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi').index(day)
                            for day in work_days} if work_days else set(range(6))
            elif person.employment_type == 'permanent':
                permanent_collaborator = person.personnel_type == 'collaborator'
                weekdays = set(range(6))
            else:
                continue
            expected = current.weekday() in weekdays
        if expected:
            expected_dates.append(current.isoformat())

    if not expected_dates:
        return result
    result['applicable'] = True
    result['expectedDays'] = len(expected_dates)
    if permanent_collaborator:
        unit_divisor = 12
    result['denominatorDays'] = unit_divisor or len(expected_dates)
    result['expectedDates'] = expected_dates
    if not report:
        result['warning'] = 'missing_attendance'
        result['payableDays'] = len(expected_dates)
        return result

    report_rows = report.rows or []
    has_row = any(row.get('code') == person.staff_code for row in report_rows)
    if not has_row:
        absence_dates = expected_dates
        present_dates = []
        result['warning'] = 'missing_attendance_row'
    else:
        evaluated = {}
        for week in (computed or {}).get('weeks', []):
            staff_row = next((item for item in week['staff'] if item['code'] == person.staff_code), None)
            for day in (staff_row or {}).get('days', []):
                evaluated[day['date']] = day
        cutoff = (computed or {}).get('cutoff')
        absence_dates = []
        present_dates = []
        for day in expected_dates:
            if not cutoff or day > cutoff:
                continue
            entry = evaluated.get(day)
            status = entry.get('status') if entry else 'ABSENT'
            scans = entry.get('scanTimes') if entry else []
            if status == 'UPCOMING':
                continue
            if status in {'PRESENT', 'LATE', 'JUSTIFIED', 'EXCUSED'} or (
                status != 'ABSENT' and status != 'UPCOMING' and scans
            ):
                present_dates.append(day)
            else:
                absence_dates.append(day)

    absent_days = len(absence_dates)
    result['absentDays'] = absent_days
    result['absentDates'] = absence_dates
    if unit_divisor:
        evaluated_days = len(present_dates) + len(absence_dates)
        result['payableDays'] = max(0, min(unit_divisor, evaluated_days) - absent_days)
    else:
        result['payableDays'] = len(expected_dates) - absent_days
    factor = Decimal(result['payableDays']) / Decimal(result['denominatorDays'])
    result['factor'] = str(factor)
    if result['enabled'] and base_amount is not None:
        payable = (base_amount * factor).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        result['amount'] = str(payable)
        result['applied'] = True
    return result


def _presence_fixed_prorata(person, month, base_amount, report, computed):
    divisor = _absence_divisor(person.school, person.personnel_type)
    result = {
        'enabled': person.school.salary_prorata_enabled,
        'applicable': False,
        'applied': False,
        'attendanceAvailable': report is not None,
        'evaluatedUntil': computed.get('cutoff') if computed else None,
        'expectedDays': 0,
        'absentDays': 0,
        'payableDays': 0,
        'denominatorDays': divisor or 0,
        'expectedDates': [],
        'absentDates': [],
        'factor': '1',
        'amount': str(base_amount) if base_amount is not None else None,
        'warning': None,
    }
    if not report:
        result['warning'] = 'missing_attendance'
        return result

    cutoff = (computed or {}).get('cutoff')
    expected_dates = []
    absent_dates = []
    has_row = any(row.get('code') == person.staff_code for row in report.rows or [])
    if has_row:
        for day in _staff_days(person, computed):
            day_date = day.get('date')
            status = day.get('status')
            if not day_date or (cutoff and day_date > cutoff) or status in {'OFF', 'UPCOMING'}:
                continue
            if day.get('expected') is False:
                continue
            expected_dates.append(day_date)
            present = bool(day.get('scanTimes') or day.get('workedMinutes')) or status in {
                'PRESENT', 'LATE', 'JUSTIFIED', 'EXCUSED', 'EXTRA',
            }
            if not present:
                absent_dates.append(day_date)
    else:
        result['warning'] = 'missing_attendance_row'
        year, month_number = int(month[:4]), int(month[5:])
        for number in range(1, monthrange(year, month_number)[1] + 1):
            current = date(year, month_number, number)
            day_date = current.isoformat()
            if current.weekday() < 5 and (not cutoff or day_date <= cutoff):
                expected_dates.append(day_date)
                absent_dates.append(day_date)

    absent_days = len(absent_dates)
    evaluated_days = len(expected_dates)
    result.update({
        'applicable': True,
        'expectedDays': evaluated_days,
        'absentDays': absent_days,
        'payableDays': max(0, (divisor or evaluated_days) - absent_days),
        'expectedDates': expected_dates,
        'absentDates': absent_dates,
    })
    if not divisor:
        if result['enabled']:
            result['warning'] = 'missing_absence_divisor'
        return result
    result['payableDays'] = max(0, divisor - absent_days)
    factor = Decimal(result['payableDays']) / Decimal(divisor)
    result['factor'] = str(factor)
    if result['enabled'] and base_amount is not None:
        result['amount'] = str(
            (base_amount * factor).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP),
        )
        result['applied'] = True
    return result


def _employment_label(staff):
    """Statut affiché (voir employment.display_employment) ; « vacant » pour l'entretien."""
    label = display_employment(staff)
    return 'vacant' if label == 'vacataire' and staff.personnel_type == 'cleaning' else label


def _user_label(user):
    return (user.get_full_name() or user.get_username()) if user else ''


def _serialize_salary(salary):
    return {
        'amount': str(salary.amount),
        'baseAmount': str(salary.base_amount) if salary.base_amount is not None else None,
        'workedHours': float(salary.worked_hours) if salary.worked_hours is not None else None,
        'approved': salary.approved_at is not None,
        'approvedAt': salary.approved_at.isoformat() if salary.approved_at else None,
        'approvedBy': _user_label(salary.approved_by),
        'updatedAt': salary.updated_at.isoformat(),
        'updatedBy': _user_label(salary.updated_by),
    }


def _serialize_revision(revision):
    return {
        'previousAmount': str(revision.previous_amount) if revision.previous_amount is not None else None,
        'previousReason': revision.previous_reason,
        'amount': str(revision.amount),
        'reason': revision.reason,
        'changedAt': revision.changed_at.isoformat(),
        'changedBy': _user_label(revision.changed_by),
    }


def _serialize_payroll_rate(rate):
    return {
        'amount': str(rate.amount),
        'effectiveFrom': rate.effective_from.isoformat(),
        'updatedAt': rate.updated_at.isoformat(),
        'updatedBy': _user_label(rate.updated_by),
    }


def _serialize_payroll_rate_revision(revision):
    return {
        'previousAmount': str(revision.previous_amount) if revision.previous_amount is not None else None,
        'previousReason': revision.previous_reason,
        'amount': str(revision.amount),
        'reason': revision.reason,
        'changedAt': revision.changed_at.isoformat(),
        'changedBy': _user_label(revision.changed_by),
    }


def _payroll_calculation(person, rate, report, computed):
    result = {
        'status': 'issue',
        'problem': None,
        'message': '',
        'amount': None,
        'rate': str(rate.amount) if rate else None,
        'scheduledHours': 0,
        'workedHours': 0,
        'justifiedHours': 0,
        'unpaidHours': 0,
        'evaluatedUntil': computed['cutoff'] if computed else None,
        'attendanceImport': report.version if report else None,
    }
    if not report:
        result['problem'] = 'missing_attendance'
    elif computed['dailyStart']:
        result['problem'] = 'daily_payroll_rule'
    elif not computed['index']:
        result['problem'] = 'missing_timetable'
    else:
        report_row = next((row for row in report.rows if row.get('code') == person.staff_code), None)
        if not report_row:
            result['problem'] = 'missing_attendance_row'
        else:
            matches = attendance_analysis.match_timetable_names([person.name], computed['index'])
            names = matches.get(attendance_analysis.norm_name(person.name), [])
            if not names:
                result['problem'] = 'unmatched_timetable_name'
            else:
                attended = 0
                justified = 0
                scheduled = 0
                evaluated_days = 0
                for week in computed['weeks']:
                    staff_row = next((row for row in week['staff'] if row['code'] == person.staff_code), None)
                    if not staff_row:
                        continue
                    for day in staff_row['days']:
                        if day['status'] == 'UPCOMING' or not day['expected']:
                            continue
                        evaluated_days += 1
                        lessons = day['lessons']
                        scheduled += lessons
                        if day['status'] in {'JUSTIFIED', 'EXCUSED'}:
                            justified += lessons
                        else:
                            attended += day['onTimeSessions'] + day['lateSessions']
                if not evaluated_days:
                    result['problem'] = 'missing_evaluated_days'
                else:
                    payable = attended
                    result.update({
                        'scheduledHours': scheduled,
                        'workedHours': attended,
                        'justifiedHours': justified,
                        'unpaidHours': max(0, scheduled - attended),
                    })
                    if not rate:
                        result['problem'] = 'missing_payroll_rate'
                    else:
                        result.update({
                            'status': 'ready',
                            'amount': str((rate.amount * payable).quantize(Decimal('0.01'))),
                        })
    if result['problem']:
        result['message'] = PAYROLL_PROBLEMS[result['problem']]
    return result


@require_http_methods(['GET', 'POST'])
def monthly_salaries(request):
    if request.method == 'POST':
        role, error = authenticated_role(request, module='salary', actions=('manage_salary',))
    else:
        role, error = authenticated_role(request, module='salary')
    if error:
        return error

    if request.method == 'GET':
        month = request.GET.get('month', '').strip()
        if month_error := _month_error(month):
            return error_response(month_error, 400)
        department_code = canonical_school_code(request.GET.get('department', '').strip())
        if not department_code:
            return error_response('Établissement requis.', 400)
        if not can_access_school(request.user, department_code):
            return error_response(SCHOOL_FORBIDDEN, 403)
        try:
            department = Department.objects.get(code=department_code)
        except Department.DoesNotExist:
            return error_response('Établissement inconnu.', 400)

        personnel_type = request.GET.get('personnelType', '').strip()
        if personnel_type and personnel_type not in PERSONNEL_TYPES:
            return error_response('Type de personnel invalide.', 400)
        employment = request.GET.get('employment', '').strip()
        if employment and employment not in EMPLOYMENT_TYPES:
            return error_response('Statut professionnel invalide.', 400)

        month_start = date.fromisoformat(f'{month}-01')
        staff = StaffMember.objects.select_related('school').filter(
            school=department, is_active=True, is_hidden=False,
        )
        if personnel_type:
            staff = staff.filter(personnel_type=personnel_type)
        if employment == 'permanent':
            staff = staff.filter(employment_type='permanent')
        elif employment in {'vacataire', 'vacant'}:
            staff = staff.exclude(employment_type='permanent')
            staff = staff.filter(personnel_type='cleaning') if employment == 'vacant' else staff.exclude(personnel_type='cleaning')
        staff = list(staff.order_by('name', 'staff_code').distinct())

        salaries = {
            salary.staff_id: salary
            for salary in (
                MonthlySalary.objects.filter(staff__in=staff, month=month)
                .select_related('updated_by', 'approved_by')
                .prefetch_related('revisions__changed_by')
            )
        }
        rates = {}
        for rate in (
            StaffPayrollRate.objects.filter(staff__in=staff, effective_from__lte=month_start)
            .select_related('updated_by')
            .prefetch_related('revisions__changed_by')
            .order_by('staff_id', '-effective_from')
        ):
            rates.setdefault(rate.staff_id, rate)
        attendance_cache = {}
        employment_history = load_employment(staff)
        # Salaire par défaut de chaque catégorie de l'école (pré-remplit les salaires fixes).
        defaults = _defaults_by_key(department)
        bonus_rows = StaffBonus.objects.filter(
            staff_member__in=staff,
            awarded_on__year=int(month[:4]),
            awarded_on__month=int(month[5:]),
        ).order_by('awarded_on', 'pk')
        bonuses_by_staff = {}
        arrears_by_staff = {item.staff_id: item for item in SalaryArrears.objects.filter(staff__in=staff, month=month)}
        arrears_total = Decimal('0')
        deduction_total = Decimal('0')
        for bonus in bonus_rows:
            bonuses_by_staff.setdefault(bonus.staff_member_id, []).append({
                'id': bonus.pk,
                'type': bonus.bonus_type,
                'title': bonus.title,
                'amount': str(bonus.amount),
                'awardedOn': bonus.awarded_on.isoformat(),
                'note': bonus.note,
            })

        rows = []
        salary_total = Decimal('0')
        bonus_total = Decimal('0')
        configured = 0
        for person in staff:
            salary = salaries.get(person.pk)
            payroll_rate = rates.get(person.pk)
            bonuses = bonuses_by_staff.get(person.pk, [])
            person_bonus_total = sum((Decimal(item['amount']) for item in bonuses), Decimal('0'))
            calculation = None
            hourly = _is_hourly(person)
            stored_default = defaults.get(_default_key(person))
            default = stored_default if hourly or not _presence_based(person) else None
            legacy_hourly_salary = bool(
                _presence_based(person) and salary and salary.worked_hours is not None
            )
            if hourly:
                # Sans taux propre : taux horaire par défaut de la catégorie / du statut.
                calculation = _hourly_calculation(person, _effective_rate(payroll_rate, default), month, attendance_cache)
                calculation['rateFromDefault'] = payroll_rate is None and default is not None
            calculated_amount = Decimal(calculation['amount']) if calculation and calculation['amount'] is not None else None
            fixed_amount, fixed_outdated = (None, False) if hourly else _fixed_state(salary, default)
            fixed_outdated = fixed_outdated or legacy_hourly_salary
            prorata = None
            prorata_outdated = False
            if hourly:
                salary_amount = salary.amount if salary and salary.approved_at else calculated_amount
            else:
                approved_fixed = bool(salary and salary.approved_at and not fixed_outdated)
                report, computed = _attendance_for(person, month, attendance_cache)
                prorata = _fixed_prorata(
                    person, month, fixed_amount, report, computed, employment_history,
                )
                prorata_outdated = bool(
                    approved_fixed
                    and prorata['applied']
                    and prorata['amount'] is not None
                    and Decimal(prorata['amount']) != salary.amount
                )
                salary_amount = (
                    salary.amount if approved_fixed and not prorata_outdated
                    else Decimal(prorata['amount']) if prorata['amount'] is not None
                    else fixed_amount
                )
            if salary_amount is not None:
                configured += 1
                salary_total += salary_amount
            bonus_total += person_bonus_total
            arrears, deduction, total_amount = _pay_breakdown(
                department, salary_amount, arrears_by_staff.get(person.pk),
            )
            if arrears and department.salary_arrears_enabled:
                arrears_total += arrears.amount
            if deduction:
                deduction_total += Decimal(deduction['amount'])
            rows.append({
                'id': person.pk,
                'code': person.staff_code,
                'name': person.name,
                'department': person.school.code,
                'personnelType': person.personnel_type,
                'employment': _employment_label(person),
                'hourly': hourly,
                # Salaire validé dont le calcul a changé depuis (taux, présences,
                # salaire par défaut) : à revalider.
                'outdated': fixed_outdated or bool(
                    hourly and salary and salary.approved_at and calculation and calculation.get('status') == 'ready'
                    and (Decimal(calculation['amount']) != salary.amount
                         or _clean_hours(calculation['workedHours']) != salary.worked_hours)
                ) or bool(not hourly and prorata_outdated),
                # Salaire fixe du mois, calculé à chaque affichage (jamais mis en cache).
                'fixedAmount': str(fixed_amount) if fixed_amount is not None else None,
                'payableAmount': str(salary_amount) if salary_amount is not None else None,
                'prorata': prorata,
                'legacyHourlySalary': legacy_hourly_salary,
                'hasStatus': has_employment_status(person.personnel_type, person.school.code),
                'deductionEnabled': department.salary_deduction_enabled,
                'prorataEnabled': department.salary_prorata_enabled,
                'absenceDivisor': _absence_divisor(department, person.personnel_type)
                if _presence_based_school(department) else None,
                'arrearsEnabled': department.salary_arrears_enabled,
                # Salaire fixe pré-rempli : montant enregistré, sinon défaut de la catégorie.
                'defaultAmount': str(default.amount) if default and not hourly else None,
                # Taux horaire par défaut (catégorie + statut), si la personne est payée à l'heure.
                'defaultRate': str(stored_default.amount) if stored_default and (hourly or _presence_based(person)) else None,
                'separateFixedSalary': _presence_based(person),
                'active': person.is_active,
                'salary': _serialize_salary(salary) if salary else None,
                'revisions': [_serialize_revision(revision) for revision in salary.revisions.all()] if salary else [],
                'payRate': _serialize_payroll_rate(payroll_rate) if payroll_rate else None,
                'payRateRevisions': [
                    _serialize_payroll_rate_revision(revision)
                    for revision in payroll_rate.revisions.all()
                ] if payroll_rate else [],
                'calculation': calculation,
                'bonuses': bonuses,
                'bonusTotal': str(person_bonus_total),
                # Numéro de compte (verrouillé une fois saisi) et arriérés du mois.
                'bankAccount': person.bank_account,
                'arrears': {'amount': str(arrears.amount), 'reason': arrears.reason} if arrears else None,
                'deductionRate': str(_deduction_rate(department)) if _deduction_rate(department) else None,
                'deduction': deduction,
                # Retenue et arriérés peuvent être appliqués simultanément.
                'totalAmount': str(total_amount) if total_amount is not None else None,
            })
        return JsonResponse({
            'department': department.code,
            'departmentName': department.name,
            'month': month,
            'rows': rows,
            'total': len(rows),
            'configured': configured,
            'salaryTotal': str(salary_total),
            'bonusTotal': str(bonus_total),
            'arrearsTotal': str(arrears_total),
            'deductionEnabled': department.salary_deduction_enabled,
            'deductionRate': str(_deduction_rate(department)) if _deduction_rate(department) else None,
            'prorataEnabled': department.salary_prorata_enabled,
            'absenceDivisor': _absence_divisor(department, personnel_type)
            if _presence_based_school(department) else None,
            'arrearsEnabled': department.salary_arrears_enabled,
            'deductionTotal': str(deduction_total),
            'bonusesIncluded': False,
        })

    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    staff_code = payload.get('staffCode')
    department_code = payload.get('department')
    month = payload.get('month')
    reason = payload.get('reason', '')
    amount_value = payload.get('amount')
    if not all(isinstance(value, str) and value.strip() for value in (staff_code, department_code, month)):
        return error_response('Collaborateur, établissement et mois sont requis.', 400)
    if not isinstance(reason, str):
        return error_response('Justification invalide.', 400)
    if month_error := _month_error(month):
        return error_response(month_error, 400)
    reason = reason.strip()
    worked_hours = payload.get('workedHours')
    if worked_hours is not None and (
        isinstance(worked_hours, bool) or not isinstance(worked_hours, int) or worked_hours < 0
    ):
        return error_response('Nombre d’heures invalide.', 400)
    try:
        amount = Decimal(str(amount_value))
    except (InvalidOperation, ValueError):
        return error_response('Montant de salaire invalide.', 400)
    if not amount.is_finite() or amount < Decimal('0') or amount > MAX_AMOUNT:
        return error_response('Le salaire mensuel doit être compris entre 0 et 9 999 999 999,99 FCFA.', 400)
    if amount.as_tuple().exponent < -2:
        return error_response('Le montant ne peut pas comporter plus de deux décimales.', 400)
    department_code = canonical_school_code(department_code.strip())
    if not can_access_school(request.user, department_code):
        return error_response(SCHOOL_FORBIDDEN, 403)
    try:
        person = StaffMember.objects.select_related('school').get(
            staff_code=staff_code.strip(), is_active=True, is_hidden=False,
        )
    except StaffMember.DoesNotExist:
        return error_response('Collaborateur introuvable.', 404)
    if person.school.code != department_code:
        return error_response(f'{person.name} n’appartient pas à l’établissement {department_code}.', 400)
    if _is_hourly(person):
        return error_response('Le salaire d’un vacataire est calculé à partir de ses présences et validé globalement.', 400)
    if amount == 0:
        return error_response('Le salaire fixe mensuel doit être supérieur à zéro.', 400)
    if worked_hours is not None:
        return error_response('Les heures travaillées sont calculées à partir des présences.', 400)

    # Montant égal au salaire par défaut : il le suit ; sinon montant propre à la personne.
    default = _fixed_default_for(person)
    from_default = default is not None and amount == default.amount
    with transaction.atomic():
        salary, created = MonthlySalary.objects.select_for_update().get_or_create(
            staff=person,
            month=month,
            defaults={
                'amount': amount,
                'base_amount': amount,
                'reason': reason,
                'worked_hours': None,
                'from_default': from_default,
                'updated_by': request.user,
            },
        )
        if created:
            previous_amount = None
            previous_reason = ''
        else:
            previous_amount = salary.amount
            previous_reason = salary.reason
            if (previous_amount != amount or previous_reason != reason or salary.worked_hours is not None
                    or salary.from_default != from_default):
                salary.amount = amount
                salary.base_amount = amount
                salary.reason = reason
                salary.worked_hours = None
                salary.from_default = from_default
                salary.approved_at = None
                salary.approved_by = None
                salary.updated_by = request.user
                salary.save(update_fields=[
                    'amount', 'base_amount', 'reason', 'worked_hours', 'from_default', 'approved_at', 'approved_by',
                    'updated_by', 'updated_at',
                ])
        if created or previous_amount != amount or previous_reason != reason:
            MonthlySalaryRevision.objects.create(
                salary=salary,
                previous_amount=previous_amount,
                previous_reason=previous_reason,
                amount=amount,
                reason=reason,
                changed_by=request.user,
            )
    salary = MonthlySalary.objects.select_related('updated_by', 'approved_by').get(pk=salary.pk)
    return JsonResponse({
        'staffCode': person.staff_code,
        'month': month,
        'salary': _serialize_salary(salary),
    }, status=201 if created else 200)


@require_POST
def validate_salaries(request):
    role, error = authenticated_role(request, module='salary', actions=('manage_salary',))
    if error:
        return error

    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    department_code = payload.get('department')
    month = payload.get('month')
    items = payload.get('rows')
    if not isinstance(department_code, str) or not department_code.strip():
        return error_response('Établissement requis.', 400)
    if month_error := _month_error(month):
        return error_response(month_error, 400)
    if not isinstance(items, list) or not items or len(items) > 1000:
        return error_response('Aucun salaire à valider ou sélection trop importante.', 400)

    department_code = canonical_school_code(department_code.strip())
    if not can_access_school(request.user, department_code):
        return error_response(SCHOOL_FORBIDDEN, 403)
    try:
        department = Department.objects.get(code=department_code)
    except Department.DoesNotExist:
        return error_response('Établissement inconnu.', 400)

    cleaned = []
    seen_codes = set()
    for item in items:
        if not isinstance(item, dict):
            return error_response('Ligne de salaire invalide.', 400)
        code = item.get('staffCode')
        amount_value = item.get('amount')
        raw_hours = item.get('workedHours')
        worked_hours = _clean_hours(raw_hours)
        if not isinstance(code, str) or not code.strip() or code.strip() in seen_codes:
            return error_response('Collaborateur invalide ou dupliqué.', 400)
        if raw_hours is not None and worked_hours is None:
            return error_response('Nombre d’heures invalide.', 400)
        try:
            amount = Decimal(str(amount_value))
        except (InvalidOperation, ValueError):
            return error_response('Montant de salaire invalide.', 400)
        if not amount.is_finite() or amount < Decimal('0') or amount > MAX_AMOUNT:
            return error_response('Le salaire doit être compris entre 0 et 9 999 999 999,99 FCFA.', 400)
        if amount.as_tuple().exponent < -2:
            return error_response('Le montant ne peut pas comporter plus de deux décimales.', 400)
        seen_codes.add(code.strip())
        cleaned.append((code.strip(), amount, worked_hours))

    people = {
        person.staff_code: person
        for person in StaffMember.objects.select_related('school').filter(
            staff_code__in=seen_codes, school=department,
        )
    }
    if len(people) != len(cleaned):
        return error_response('Un ou plusieurs collaborateurs ne font pas partie de cet établissement.', 400)

    hourly_people = [
        person for person in people.values()
        if _is_hourly(person)
    ]
    attendance_cache = {}
    employment_history = load_employment(people.values())
    rates = {}
    if hourly_people:
        month_start = date.fromisoformat(f'{month}-01')
        for rate in StaffPayrollRate.objects.filter(
            staff__in=hourly_people,
            effective_from__lte=month_start,
        ).order_by('staff_id', '-effective_from'):
            rates.setdefault(rate.staff_id, rate)

    defaults = _defaults_by_key(department)
    validated_rows = []
    for code, submitted_amount, submitted_hours in cleaned:
        person = people[code]
        if (
            _presence_based(person)
            and department.salary_prorata_enabled
            and not _absence_divisor(department, person.personnel_type)
        ):
            return error_response('Saisissez un diviseur d’absence avant de valider la paie.', 400)
        if person in hourly_people:
            calculation = _hourly_calculation(
                person, _effective_rate(rates.get(person.pk), defaults.get(_default_key(person))), month, attendance_cache)
            if calculation['status'] != 'ready':
                return error_response(calculation['message'] or 'Calcul de paie indisponible.', 400)
            expected_amount = Decimal(calculation['amount'])
            expected_hours = Decimal(str(calculation['workedHours'])).quantize(Decimal('0.01'))
            if submitted_hours != expected_hours or submitted_amount != expected_amount:
                return error_response(
                    'Les présences ou le taux ont changé. Actualisez le module avant de valider la paie.',
                    409,
                )
            validated_rows.append((code, expected_amount, None, expected_hours, False))
        else:
            if submitted_hours is not None:
                return error_response('Les heures travaillées ne s’appliquent qu’au personnel payé à l’heure.', 400)
            if submitted_amount <= 0:
                return error_response('Le salaire fixe mensuel doit être supérieur à zéro.', 400)
            report, computed = _attendance_for(person, month, attendance_cache)
            prorata = _fixed_prorata(
                person, month, submitted_amount, report, computed, employment_history,
            )
            payable_amount = Decimal(prorata['amount']) if prorata['amount'] is not None else submitted_amount
            validated_rows.append((code, payable_amount, submitted_amount, None, None))

    now = timezone.now()
    with transaction.atomic():
        for code, amount, base_amount, worked_hours, from_default in validated_rows:
            person = people[code]
            salary, created = MonthlySalary.objects.select_for_update().get_or_create(
                staff=person,
                month=month,
                defaults={
                    'amount': amount,
                    'base_amount': base_amount,
                    'worked_hours': worked_hours,
                    'approved_at': now,
                    'approved_by': request.user,
                    'updated_by': request.user,
                },
            )
            previous_amount = salary.amount if not created else None
            previous_reason = salary.reason if not created else ''
            if from_default is None:
                # Salaire fixe validé : issu du défaut s'il en a le montant et
                # n'était pas déjà un montant saisi à la main pour la personne.
                default = defaults.get(_default_key(person)) if not _presence_based(person) else None
                from_default = (default is not None and base_amount == default.amount
                                and (created or salary.from_default or salary.base_amount == base_amount))
            changed = (created or salary.amount != amount or salary.base_amount != base_amount
                       or salary.worked_hours != worked_hours)
            salary.from_default = from_default
            salary.amount = amount
            salary.base_amount = base_amount
            salary.worked_hours = worked_hours
            salary.reason = ''
            salary.approved_at = now
            salary.approved_by = request.user
            salary.updated_by = request.user
            salary.save(update_fields=[
                'amount', 'base_amount', 'worked_hours', 'reason', 'from_default', 'approved_at', 'approved_by',
                'updated_by', 'updated_at',
            ])
            if changed:
                MonthlySalaryRevision.objects.create(
                    salary=salary,
                    previous_amount=previous_amount,
                    previous_reason=previous_reason,
                    amount=amount,
                    reason='',
                    changed_by=request.user,
                )
    return JsonResponse({'validated': len(cleaned), 'approvedAt': now.isoformat()})


@require_POST
def payroll_rate(request):
    role, error = authenticated_role(request, module='salary', actions=('manage_salary',))
    if error:
        return error

    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    staff_code = payload.get('staffCode')
    department_code = payload.get('department')
    effective_from = payload.get('effectiveFrom')
    reason = payload.get('reason', '')
    amount_value = payload.get('amount')
    if not all(isinstance(value, str) and value.strip() for value in (staff_code, department_code, effective_from)):
        return error_response('Collaborateur, établissement et date d’effet sont requis.', 400)
    if not isinstance(reason, str):
        return error_response('Taux invalide.', 400)
    try:
        effective_date = date.fromisoformat(effective_from.strip())
    except ValueError:
        return error_response('Date d’effet invalide (AAAA-MM-JJ).', 400)
    reason = reason.strip()
    try:
        amount = Decimal(str(amount_value))
    except (InvalidOperation, ValueError):
        return error_response('Taux horaire invalide.', 400)
    if not amount.is_finite() or amount < Decimal('0.01') or amount > MAX_AMOUNT:
        return error_response('Le taux horaire doit être compris entre 0,01 et 9 999 999 999,99 FCFA.', 400)
    if amount.as_tuple().exponent < -2:
        return error_response('Le taux ne peut pas comporter plus de deux décimales.', 400)
    department_code = canonical_school_code(department_code.strip())
    if not can_access_school(request.user, department_code):
        return error_response(SCHOOL_FORBIDDEN, 403)
    try:
        person = StaffMember.objects.select_related('school').get(
            staff_code=staff_code.strip(), is_active=True, is_hidden=False,
        )
    except StaffMember.DoesNotExist:
        return error_response('Collaborateur introuvable.', 404)
    if person.school.code != department_code:
        return error_response(f'{person.name} n’appartient pas à l’établissement {department_code}.', 400)

    with transaction.atomic():
        rate, created = StaffPayrollRate.objects.select_for_update().get_or_create(
            staff=person,
            effective_from=effective_date,
            defaults={'amount': amount, 'reason': reason, 'updated_by': request.user},
        )
        if created:
            previous_amount = None
            previous_reason = ''
        else:
            previous_amount = rate.amount
            previous_reason = rate.reason
            if previous_amount != amount or previous_reason != reason:
                rate.amount = amount
                rate.reason = reason
                rate.updated_by = request.user
                rate.save(update_fields=['amount', 'reason', 'updated_by', 'updated_at'])
        if created or previous_amount != amount or previous_reason != reason:
            StaffPayrollRateRevision.objects.create(
                payroll_rate=rate,
                previous_amount=previous_amount,
                previous_reason=previous_reason,
                amount=amount,
                reason=reason,
                changed_by=request.user,
            )
        reopened = []
        if created or previous_amount != amount:
            # Un nouveau taux change les salaires calculés : ceux déjà validés à
            # partir du mois d'effet repassent « à valider » (le montant validé
            # reste dans l'historique, le calcul reprend le nouveau taux).
            stale = MonthlySalary.objects.select_for_update().filter(
                staff=person, month__gte=effective_date.strftime('%Y-%m'), approved_at__isnull=False,
            )
            reopened = sorted(stale.values_list('month', flat=True))
            stale.update(approved_at=None, approved_by=None, updated_by=request.user, updated_at=timezone.now())
    rate = StaffPayrollRate.objects.select_related('updated_by').get(pk=rate.pk)
    return JsonResponse({
        'staffCode': person.staff_code,
        'effectiveFrom': effective_date.isoformat(),
        'payRate': _serialize_payroll_rate(rate),
        'reopenedMonths': reopened,
    }, status=201 if created else 200)


MAX_SHEET_MONTHS = 12
NOT_PAID_STATUSES = {'JUSTIFIED', 'EXCUSED'}


def _sheet_days(person, month, computed):
    """Journees du mois d'une personne : pointages + calcul des heures du jour.

    Meme regle que _payroll_calculation : une seance de cours faite (a l'heure
    ou en retard) = une heure payee ; jour justifie = heures justifiees, non payees.
    """
    evaluated = {}
    if computed:
        for week in computed['weeks']:
            row = next((item for item in week['staff'] if item['code'] == person.staff_code), None)
            for day in (row or {}).get('days', []):
                evaluated[day['date']] = day
    arrivals = {
        punch.date.isoformat(): punch.heure_arrivee.strftime('%H:%M')
        for punch in NcssPunch.objects.filter(staff=person, month=month)
        if punch.heure_arrivee
    }
    hourly = _is_hourly(person)
    year, month_number = int(month[:4]), int(month[5:])
    days = []
    for number in range(1, monthrange(year, month_number)[1] + 1):
        current = date(year, month_number, number)
        iso = current.isoformat()
        day = evaluated.get(iso)
        scans = list(day.get('scanTimes') or []) if day else []
        if not scans and arrivals.get(iso):
            scans = [arrivals[iso]]
        status = day['status'] if day else ('PRESENT' if scans else 'OFF')
        expected = bool(day and day.get('expected'))
        counted = expected and status != 'UPCOMING'
        lessons = day.get('lessons', 0) if day else 0
        justified = lessons if counted and status in NOT_PAID_STATUSES else 0
        if _presence_based(person):
            # NCBS / NCIIBS : durée de présence pointée du jour (arrivée -> départ).
            minutes = day.get('workedMinutes') if day and status != 'UPCOMING' else None
            paid = round(minutes / 60, 2) if minutes else 0
        else:
            paid = (day['onTimeSessions'] + day['lateSessions']) if counted and not justified else 0
        days.append({
            'date': iso,
            'weekday': current.weekday(),
            'scans': scans,
            'status': status,
            'expected': expected,
            'firstLesson': day.get('firstLesson', '') if day else '',
            'lessons': lessons if counted else 0,
            'paidHours': paid if hourly else None,
            'justifiedHours': justified,
            'missedSessions': day.get('missedSessions', 0) if counted else 0,
            'lateMinutes': day.get('lateMinutes', 0) if day else 0,
            'workedMinutes': day.get('workedMinutes') if day else None,
            'notes': [item['detail'] for item in (day or {}).get('irregularities', []) if item.get('detail')],
        })
    return days


def _sheet_month(person, month):
    report = WeeklyImport.objects.filter(
        school=person.school, month=month, personnel_type=person.personnel_type, status='active',
    ).first()
    computed = None
    if report:
        from .weekly_reports import compute_weeks

        computed = compute_weeks(report)
    month_start = date.fromisoformat(f'{month}-01')
    rate = (StaffPayrollRate.objects.filter(staff=person, effective_from__lte=month_start)
            .select_related('updated_by').order_by('-effective_from').first())
    salary = MonthlySalary.objects.filter(staff=person, month=month).select_related('updated_by', 'approved_by').first()
    days = _sheet_days(person, month, computed)
    hourly = _is_hourly(person)
    calculation = None
    prorata = None
    default = _default_for(person) if hourly else _fixed_default_for(person)
    if hourly:
        calculation = _hourly_calculation(person, _effective_rate(rate, default), month,
                                          {(person.school_id, person.personnel_type): (report, computed)})
        calculation['rateFromDefault'] = rate is None and default is not None
    if not hourly:
        base_amount, fixed_outdated = _fixed_state(salary, default)
        legacy_hourly_salary = bool(
            _presence_based(person) and salary and salary.worked_hours is not None
        )
        fixed_outdated = fixed_outdated or legacy_hourly_salary
        approved_fixed = bool(salary and salary.approved_at and not fixed_outdated)
        prorata = _fixed_prorata(
            person, month, base_amount, report, computed, load_employment([person]),
        )
        prorata_outdated = bool(
            approved_fixed
            and prorata['applied']
            and prorata['amount'] is not None
            and Decimal(prorata['amount']) != salary.amount
        )
        amount = (
            salary.amount if approved_fixed and not prorata_outdated
            else Decimal(prorata['amount']) if prorata['amount'] is not None
            else base_amount
        )
        if prorata['applicable']:
            expected_dates = set(prorata['expectedDates'])
            absent_dates = set(prorata['absentDates'])
            for day in days:
                if day['date'] not in expected_dates:
                    continue
                day['expected'] = True
                if day['date'] in absent_dates:
                    day['status'] = 'ABSENT'
                elif report and prorata['evaluatedUntil'] and day['date'] > prorata['evaluatedUntil']:
                    day['status'] = 'UPCOMING'
    elif salary and salary.approved_at:
        amount, fixed_outdated = salary.amount, False
        base_amount = None
    else:
        amount = Decimal(calculation['amount']) if calculation and calculation['amount'] is not None else None
        fixed_outdated = False
        base_amount = None

    counted = [day for day in days if day['expected'] and day['status'] != 'UPCOMING']
    worked_minutes = sum(day['workedMinutes'] or 0 for day in days)
    totals = {
        'punchedDays': sum(1 for day in days if day['scans']),
        'expectedDays': len(counted),
        'absentDays': sum(1 for day in counted if day['status'] == 'ABSENT'),
        'justifiedDays': sum(1 for day in counted if day['status'] in NOT_PAID_STATUSES),
        'lateDays': sum(1 for day in counted if day['status'] == 'LATE'),
        'scheduledHours': sum(day['lessons'] for day in counted),
        # Présence (NCBS / NCIIBS) : même total que le calcul (minutes cumulées, puis arrondi).
        'paidHours': ((calculation or {}).get('workedHours') if _presence_based(person) and calculation
                      else round(sum(day['paidHours'] or 0 for day in days), 2)) if hourly else None,
        'justifiedHours': sum(day['justifiedHours'] for day in days),
        'missedSessions': sum(day['missedSessions'] for day in days),
        'hoursOnSite': round(worked_minutes / 60, 1),
    }
    if prorata and prorata['applicable']:
        totals['expectedDays'] = prorata['expectedDays']
        totals['absentDays'] = prorata['absentDays']
    if hourly:
        formula = {
            'type': 'hourly',
            # « lessons » : séances de cours (NCIL, NCILII) ; « presence » : temps pointé (NCBS, NCIIBS).
            'basis': 'presence' if _presence_based(person) else 'lessons',
            'singlePunchDays': (calculation or {}).get('singlePunchDays', 0),
            'hours': float(salary.worked_hours) if salary and salary.approved_at and salary.worked_hours is not None
            else (calculation or {}).get('workedHours', totals['paidHours']),
            # Taux propre de la personne, sinon taux horaire par défaut (catégorie + statut).
            'rate': str(_effective_rate(rate, default).amount) if _effective_rate(rate, default) else None,
            'rateFromDefault': rate is None and default is not None,
        }
    else:
        formula = {
            'type': 'fixed', 'hours': None, 'rate': None,
            'baseAmount': str(base_amount) if base_amount is not None else None,
            'defaultAmount': str(default.amount) if default else None,
            # Montant du mois pris du salaire par défaut (suit le défaut actuel).
            'fromDefault': default is not None and (not salary or salary.from_default),
            'outdated': fixed_outdated or prorata_outdated,
            'prorataEnabled': bool(prorata and prorata['enabled']),
            'prorataApplied': bool(prorata and prorata['applied']),
            'expectedDays': prorata['expectedDays'] if prorata else 0,
            'absentDays': prorata['absentDays'] if prorata else 0,
            'payableDays': prorata['payableDays'] if prorata else 0,
            'denominatorDays': prorata['denominatorDays'] if prorata else 0,
        }
    bonuses = StaffBonus.objects.filter(
        staff_member=person, awarded_on__year=month_start.year, awarded_on__month=month_start.month,
    ).order_by('awarded_on', 'pk')
    arrears, deduction, total_amount = _pay_breakdown(
        person.school, amount, SalaryArrears.objects.filter(staff=person, month=month).first(),
    )
    return {
        'month': month,
        'attendanceAvailable': report is not None,
        'attendanceVersion': report.version if report else None,
        'evaluatedUntil': computed['cutoff'] if computed else None,
        'timetableMode': bool(computed and not computed['dailyStart']),
        'days': days,
        'totals': totals,
        'payRate': _serialize_payroll_rate(rate) if rate else None,
        'salary': _serialize_salary(salary) if salary else None,
        'calculation': calculation,
        'formula': formula,
        'prorata': prorata,
        'amount': str(amount) if amount is not None else None,
        'arrears': {'amount': str(arrears.amount), 'reason': arrears.reason} if arrears else None,
        'deduction': deduction,
        'deductionEnabled': person.school.salary_deduction_enabled,
        'arrearsEnabled': person.school.salary_arrears_enabled,
        'prorataEnabled': person.school.salary_prorata_enabled,
        'totalAmount': str(total_amount) if total_amount is not None else None,
        'bonuses': [{
            'title': bonus.title, 'type': bonus.bonus_type, 'amount': str(bonus.amount),
            'awardedOn': bonus.awarded_on.isoformat(),
        } for bonus in bonuses],
    }


@require_GET
def staff_payroll_sheet(request):
    """Fiche de paie d'une personne : pointages jour par jour et calcul du
    salaire, pour un ou plusieurs mois (?months=2026-10,2026-11)."""
    _, error = authenticated_role(request, module='salary')
    if error:
        return error
    staff_code = request.GET.get('staffCode', '').strip()
    department_code = canonical_school_code(request.GET.get('department', '').strip())
    months = sorted({item.strip() for item in request.GET.get('months', '').split(',') if item.strip()})
    if not staff_code or not department_code:
        return error_response('Collaborateur et établissement requis.', 400)
    if not months or len(months) > MAX_SHEET_MONTHS:
        return error_response(f'Choisissez entre 1 et {MAX_SHEET_MONTHS} mois.', 400)
    for month in months:
        if month_error := _month_error(month):
            return error_response(month_error, 400)
    if not can_access_school(request.user, department_code):
        return error_response(SCHOOL_FORBIDDEN, 403)
    person = StaffMember.objects.select_related('school').filter(
        staff_code=staff_code, school__code=department_code, is_active=True, is_hidden=False,
    ).first()
    if person is None:
        return error_response('Collaborateur introuvable dans cet établissement.', 404)
    sheets = [_sheet_month(person, month) for month in months]
    amounts = [Decimal(sheet['totalAmount']) for sheet in sheets if sheet['totalAmount'] is not None]
    return JsonResponse({
        'staff': {
            'code': person.staff_code,
            'name': person.name,
            'department': person.school.code,
            'personnelType': person.personnel_type,
            'employment': _employment_label(person),
            'hourly': _is_hourly(person),
            'bankAccount': person.bank_account,
            'active': person.is_active,
        },
        'months': sheets,
        'total': {
            'amount': str(sum(amounts, Decimal('0'))),
            'monthsWithAmount': len(amounts),
            'paidHours': sum(sheet['totals']['paidHours'] or 0 for sheet in sheets) if _is_hourly(person) else None,
            'absentDays': sum(sheet['totals']['absentDays'] for sheet in sheets),
            'hoursOnSite': round(sum(sheet['totals']['hoursOnSite'] for sheet in sheets), 1),
        },
    })


def _clean_amount(value):
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None, 'Montant invalide.'
    if not amount.is_finite() or amount <= 0 or amount > MAX_AMOUNT:
        return None, 'Le montant doit être supérieur à zéro.'
    if amount.as_tuple().exponent < -2:
        return None, 'Le montant ne peut pas comporter plus de deux décimales.'
    return amount, None


def _salary_school(request, code):
    department_code = canonical_school_code(str(code or '').strip())
    if not department_code:
        return None, error_response('Établissement requis.', 400)
    if not can_access_school(request.user, department_code):
        return None, error_response(SCHOOL_FORBIDDEN, 403)
    school = Department.objects.filter(code=department_code).first()
    if school is None:
        return None, error_response('Établissement inconnu.', 400)
    return school, None


def _default_slots(school):
    """Cases de salaire par défaut d'une école : (catégorie, statut, nature).

    nature « monthly » = salaire mensuel fixe ; « hourly » = taux horaire
    (vacataires de NCIL / NCILII et taux historiques NCBS / NCIIBS).
    """
    if canonical_school_code(school.code) in attendance_analysis.NO_TIMETABLE_SCHOOLS:
        return [(personnel_type, '', 'hourly') for personnel_type in ('collaborator', 'administration', 'driver', 'cleaning')]
    return [
        ('collaborator', 'permanent', 'monthly'), ('collaborator', 'vacataire', 'hourly'),
        ('administration', '', 'monthly'), ('driver', '', 'monthly'),
        ('cleaning', 'permanent', 'monthly'), ('cleaning', 'vacataire', 'monthly'),
    ]


def _defaults_payload(school):
    amounts = {(item.personnel_type, item.employment): item
               for item in DefaultSalary.objects.filter(school=school).select_related('updated_by')}
    active = list(StaffMember.objects.filter(
        school=school, is_active=True, is_hidden=False,
    ).values_list('personnel_type', 'employment_type'))

    def count(personnel_type, employment):
        return sum(1 for kind, status in active if kind == personnel_type and (
            not employment or (status == 'permanent') == (employment == 'permanent')))

    return {
        'department': school.code,
        'defaults': [{
            'personnelType': personnel_type,
            'employment': employment,
            'kind': kind,
            'amount': str(amounts[(personnel_type, employment)].amount) if (personnel_type, employment) in amounts else None,
            'staffCount': count(personnel_type, employment),
            'updatedAt': amounts[(personnel_type, employment)].updated_at.isoformat() if (personnel_type, employment) in amounts else None,
            'updatedBy': _user_label(amounts[(personnel_type, employment)].updated_by) if (personnel_type, employment) in amounts else '',
        } for personnel_type, employment, kind in _default_slots(school)],
    }


@require_http_methods(['GET', 'POST'])
def default_salaries(request):
    """Salaire par défaut de chaque catégorie ET statut d'une école : salaire
    mensuel (salaires fixes) ou taux horaire (personnes payées à l'heure).

    GET ?department= ; POST {department, personnelType, employment, amount} :
    amount vide ou null retire ce salaire par défaut.
    """
    if request.method == 'GET':
        _, error = authenticated_role(request, module='salary')
        if error:
            return error
        school, error = _salary_school(request, request.GET.get('department'))
        return error or JsonResponse(_defaults_payload(school))
    _, error = authenticated_role(request, module='salary', actions=('manage_salary',))
    if error:
        return error
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    school, error = _salary_school(request, payload.get('department'))
    if error:
        return error
    personnel_type = str(payload.get('personnelType', '')).strip()
    employment = str(payload.get('employment', '') or '').strip()
    if (personnel_type, employment) not in {(kind, status) for kind, status, _nature in _default_slots(school)}:
        return error_response('Catégorie ou statut invalide pour cette école.', 400)
    if payload.get('amount') in (None, ''):
        DefaultSalary.objects.filter(school=school, personnel_type=personnel_type, employment=employment).delete()
        return JsonResponse(_defaults_payload(school))
    amount, amount_error = _clean_amount(payload.get('amount'))
    if amount_error:
        return error_response(amount_error, 400)
    DefaultSalary.objects.update_or_create(
        school=school, personnel_type=personnel_type, employment=employment,
        defaults={'amount': amount, 'updated_by': request.user},
    )
    return JsonResponse(_defaults_payload(school))


ACCOUNT_PATTERN = re.compile(r'^[A-Za-z0-9][A-Za-z0-9 ./-]{3,63}$')


def _salary_person(request, payload):
    school, error = _salary_school(request, payload.get('department'))
    if error:
        return None, error
    person = StaffMember.objects.filter(
        staff_code=str(payload.get('staffCode', '')).strip(), school=school,
        is_active=True, is_hidden=False,
    ).first()
    if person is None:
        return None, error_response('Collaborateur introuvable dans cet établissement.', 404)
    return person, None


@require_POST
def bank_account(request):
    """Numéro de compte bancaire d'une personne (paie).

    {department, staffCode, account, unlock} : une fois saisi, le numéro est
    verrouillé ; le corriger exige unlock=true (Fondateur, DRH : droit
    manage_salary). Chaque changement est historisé.
    """
    _, error = authenticated_role(request, module='salary', actions=('manage_salary',))
    if error:
        return error
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    person, error = _salary_person(request, payload)
    if error:
        return error
    account = re.sub(r'\s+', ' ', str(payload.get('account', '') or '')).strip()
    if account and not ACCOUNT_PATTERN.fullmatch(account):
        return error_response('Numéro de compte invalide : 4 à 64 caractères (lettres, chiffres, espaces, - . /).', 400)
    if person.bank_account and not payload.get('unlock'):
        return error_response('Numéro de compte verrouillé : déverrouillez-le pour le corriger.', 409)
    if not account and not person.bank_account:
        return error_response('Saisissez le numéro de compte.', 400)
    if account != person.bank_account:
        with transaction.atomic():
            StaffBankAccountChange.objects.create(
                staff=person, previous_account=person.bank_account, account=account, changed_by=request.user,
            )
            person.bank_account = account
            person.save(update_fields=['bank_account'])
    history = [{
        'previousAccount': change.previous_account, 'account': change.account,
        'changedAt': change.changed_at.isoformat(), 'changedBy': _user_label(change.changed_by),
    } for change in person.bank_account_changes.select_related('changed_by')[:20]]
    return JsonResponse({'staffCode': person.staff_code, 'bankAccount': person.bank_account, 'history': history})


@require_POST
def salary_arrears(request):
    """Arriérés d'une personne pour un mois, conservés même si leur règle est désactivée."""
    _, error = authenticated_role(request, module='salary', actions=('manage_salary',))
    if error:
        return error
    payload = read_json(request)
    if not isinstance(payload, dict):
        return error_response('Requête invalide.', 400)
    person, error = _salary_person(request, payload)
    if error:
        return error
    month = payload.get('month')
    if month_error := _month_error(month):
        return error_response(month_error, 400)
    reason = str(payload.get('reason', '') or '').strip()[:300]
    if payload.get('amount') in (None, '') or str(payload.get('amount')).strip() in ('0', '0.00'):
        SalaryArrears.objects.filter(staff=person, month=month).delete()
        return JsonResponse({'staffCode': person.staff_code, 'month': month, 'arrears': None})
    amount, amount_error = _clean_amount(payload.get('amount'))
    if amount_error:
        return error_response(amount_error, 400)
    arrears, _ = SalaryArrears.objects.update_or_create(
        staff=person, month=month, defaults={'amount': amount, 'reason': reason, 'updated_by': request.user},
    )
    return JsonResponse({'staffCode': person.staff_code, 'month': month,
                         'arrears': {'amount': str(arrears.amount), 'reason': arrears.reason}})
