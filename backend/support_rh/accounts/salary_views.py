import re
from calendar import monthrange
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.db.models import Q
from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from . import attendance_analysis
from .models import (
    Department,
    MonthlySalary,
    MonthlySalaryRevision,
    NcssPunch,
    StaffBonus,
    StaffMember,
    StaffPayrollRate,
    StaffPayrollRateRevision,
    WeeklyImport,
)
from .schools import SCHOOL_FORBIDDEN, can_access_school, canonical_school_code
from .views import authenticated_role, error_response, read_json

MONTH_PATTERN = re.compile(r'^\d{4}-(0[1-9]|1[0-2])$')
PERSONNEL_TYPES = {'collaborator', 'administration', 'driver', 'cleaning'}
EMPLOYMENT_TYPES = {'permanent', 'vacataire', 'vacant'}
MAX_AMOUNT = Decimal('9999999999.99')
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


def _employment_label(staff):
    if staff.employment_type == 'permanent':
        return 'permanent'
    return 'vacant' if staff.personnel_type == 'cleaning' else 'vacataire'


def _user_label(user):
    return (user.get_full_name() or user.get_username()) if user else ''


def _serialize_salary(salary):
    return {
        'amount': str(salary.amount),
        'workedHours': salary.worked_hours,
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
        attendance_report = None
        if personnel_type in {'', 'collaborator'}:
            attendance_report = WeeklyImport.objects.filter(
                school=department,
                month=month,
                personnel_type='collaborator',
                status='active',
            ).first()
        attendance_codes = {
            row.get('code') for row in attendance_report.rows if row.get('code')
        } if attendance_report else set()
        staff = StaffMember.objects.select_related('school').filter(school=department).filter(
            Q(is_active=True)
            | Q(monthly_salaries__month=month)
            | Q(payroll_rates__effective_from__lte=month_start)
            | Q(staff_code__in=attendance_codes)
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
        attendance_computed = None
        if attendance_report:
            from .weekly_reports import compute_weeks

            attendance_computed = compute_weeks(attendance_report)
        bonus_rows = StaffBonus.objects.filter(
            staff_member__in=staff,
            awarded_on__year=int(month[:4]),
            awarded_on__month=int(month[5:]),
        ).order_by('awarded_on', 'pk')
        bonuses_by_staff = {}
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
            if (
                person.personnel_type == 'collaborator'
                and person.employment_type != 'permanent'
                and (payroll_rate or attendance_report)
            ):
                calculation = _payroll_calculation(
                    person, payroll_rate, attendance_report, attendance_computed,
                )
            calculated_amount = Decimal(calculation['amount']) if calculation and calculation['amount'] is not None else None
            salary_amount = (
                salary.amount if salary and salary.approved_at
                else calculated_amount if calculated_amount is not None
                else salary.amount if salary and not (
                    person.personnel_type == 'collaborator'
                    and person.employment_type != 'permanent'
                )
                else None
            )
            if salary_amount is not None:
                configured += 1
                salary_total += salary_amount
            bonus_total += person_bonus_total
            rows.append({
                'id': person.pk,
                'code': person.staff_code,
                'name': person.name,
                'department': person.school.code,
                'personnelType': person.personnel_type,
                'employment': _employment_label(person),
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
        person = StaffMember.objects.select_related('school').get(staff_code=staff_code.strip())
    except StaffMember.DoesNotExist:
        return error_response('Collaborateur introuvable.', 404)
    if person.school.code != department_code:
        return error_response(f'{person.name} n’appartient pas à l’établissement {department_code}.', 400)
    if person.personnel_type == 'collaborator' and person.employment_type != 'permanent':
        return error_response('Le salaire d’un vacataire est calculé à partir de ses présences et validé globalement.', 400)
    if amount == 0:
        return error_response('Le salaire fixe mensuel doit être supérieur à zéro.', 400)
    if worked_hours is not None:
        return error_response('Les heures travaillées sont calculées à partir des présences.', 400)

    with transaction.atomic():
        salary, created = MonthlySalary.objects.select_for_update().get_or_create(
            staff=person,
            month=month,
            defaults={
                'amount': amount,
                'reason': reason,
                'worked_hours': None,
                'updated_by': request.user,
            },
        )
        if created:
            previous_amount = None
            previous_reason = ''
        else:
            previous_amount = salary.amount
            previous_reason = salary.reason
            if previous_amount != amount or previous_reason != reason or salary.worked_hours is not None:
                salary.amount = amount
                salary.reason = reason
                salary.worked_hours = None
                salary.approved_at = None
                salary.approved_by = None
                salary.updated_by = request.user
                salary.save(update_fields=[
                    'amount', 'reason', 'worked_hours', 'approved_at', 'approved_by',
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
        worked_hours = item.get('workedHours')
        if not isinstance(code, str) or not code.strip() or code.strip() in seen_codes:
            return error_response('Collaborateur invalide ou dupliqué.', 400)
        if worked_hours is not None and (
            isinstance(worked_hours, bool) or not isinstance(worked_hours, int) or worked_hours < 0
        ):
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
        if person.personnel_type == 'collaborator' and person.employment_type != 'permanent'
    ]
    report = None
    computed = None
    rates = {}
    if hourly_people:
        month_start = date.fromisoformat(f'{month}-01')
        report = WeeklyImport.objects.filter(
            school=department,
            month=month,
            personnel_type='collaborator',
            status='active',
        ).first()
        if report:
            from .weekly_reports import compute_weeks

            computed = compute_weeks(report)
        for rate in StaffPayrollRate.objects.filter(
            staff__in=hourly_people,
            effective_from__lte=month_start,
        ).order_by('staff_id', '-effective_from'):
            rates.setdefault(rate.staff_id, rate)

    validated_rows = []
    for code, submitted_amount, submitted_hours in cleaned:
        person = people[code]
        if person in hourly_people:
            calculation = _payroll_calculation(person, rates.get(person.pk), report, computed)
            if calculation['status'] != 'ready':
                return error_response(calculation['message'] or 'Calcul de paie indisponible.', 400)
            expected_amount = Decimal(calculation['amount'])
            expected_hours = calculation['workedHours']
            if submitted_hours != expected_hours or submitted_amount != expected_amount:
                return error_response(
                    'Les présences ou le taux ont changé. Actualisez le module avant de valider la paie.',
                    409,
                )
            validated_rows.append((code, expected_amount, expected_hours))
        else:
            if submitted_hours is not None:
                return error_response('Les heures travaillées ne s’appliquent qu’aux vacataires.', 400)
            if submitted_amount <= 0:
                return error_response('Le salaire fixe mensuel doit être supérieur à zéro.', 400)
            validated_rows.append((code, submitted_amount, None))

    now = timezone.now()
    with transaction.atomic():
        for code, amount, worked_hours in validated_rows:
            person = people[code]
            salary, created = MonthlySalary.objects.select_for_update().get_or_create(
                staff=person,
                month=month,
                defaults={
                    'amount': amount,
                    'worked_hours': worked_hours,
                    'approved_at': now,
                    'approved_by': request.user,
                    'updated_by': request.user,
                },
            )
            previous_amount = salary.amount if not created else None
            previous_reason = salary.reason if not created else ''
            changed = created or salary.amount != amount or salary.worked_hours != worked_hours
            salary.amount = amount
            salary.worked_hours = worked_hours
            salary.reason = ''
            salary.approved_at = now
            salary.approved_by = request.user
            salary.updated_by = request.user
            salary.save(update_fields=[
                'amount', 'worked_hours', 'reason', 'approved_at', 'approved_by',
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
        person = StaffMember.objects.select_related('school').get(staff_code=staff_code.strip())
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
    rate = StaffPayrollRate.objects.select_related('updated_by').get(pk=rate.pk)
    return JsonResponse({
        'staffCode': person.staff_code,
        'effectiveFrom': effective_date.isoformat(),
        'payRate': _serialize_payroll_rate(rate),
    }, status=201 if created else 200)


MAX_SHEET_MONTHS = 12
NOT_PAID_STATUSES = {'JUSTIFIED', 'EXCUSED'}


def _is_hourly(person):
    return person.personnel_type == 'collaborator' and person.employment_type != 'permanent'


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
    if hourly:
        calculation = _payroll_calculation(person, rate, report, computed) if (rate or report) else None
    if salary and salary.approved_at:
        amount = salary.amount
    elif hourly:
        amount = Decimal(calculation['amount']) if calculation and calculation['amount'] is not None else None
    else:
        amount = salary.amount if salary else None

    counted = [day for day in days if day['expected'] and day['status'] != 'UPCOMING']
    worked_minutes = sum(day['workedMinutes'] or 0 for day in days)
    totals = {
        'punchedDays': sum(1 for day in days if day['scans']),
        'expectedDays': len(counted),
        'absentDays': sum(1 for day in counted if day['status'] == 'ABSENT'),
        'justifiedDays': sum(1 for day in counted if day['status'] in NOT_PAID_STATUSES),
        'lateDays': sum(1 for day in counted if day['status'] == 'LATE'),
        'scheduledHours': sum(day['lessons'] for day in counted),
        'paidHours': sum(day['paidHours'] or 0 for day in days) if hourly else None,
        'justifiedHours': sum(day['justifiedHours'] for day in days),
        'missedSessions': sum(day['missedSessions'] for day in days),
        'hoursOnSite': round(worked_minutes / 60, 1),
    }
    if hourly:
        formula = {
            'type': 'hourly',
            'hours': salary.worked_hours if salary and salary.approved_at and salary.worked_hours is not None
            else (calculation or {}).get('workedHours', totals['paidHours']),
            'rate': str(rate.amount) if rate else None,
        }
    else:
        formula = {'type': 'fixed', 'hours': None, 'rate': None}
    bonuses = StaffBonus.objects.filter(
        staff_member=person, awarded_on__year=month_start.year, awarded_on__month=month_start.month,
    ).order_by('awarded_on', 'pk')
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
        'amount': str(amount) if amount is not None else None,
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
        staff_code=staff_code, school__code=department_code,
    ).first()
    if person is None:
        return error_response('Collaborateur introuvable dans cet établissement.', 404)
    sheets = [_sheet_month(person, month) for month in months]
    amounts = [Decimal(sheet['amount']) for sheet in sheets if sheet['amount'] is not None]
    return JsonResponse({
        'staff': {
            'code': person.staff_code,
            'name': person.name,
            'department': person.school.code,
            'personnelType': person.personnel_type,
            'employment': _employment_label(person),
            'hourly': _is_hourly(person),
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
