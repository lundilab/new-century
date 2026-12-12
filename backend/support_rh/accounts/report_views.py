"""API des rapports hebdomadaires (module Rapports)."""
from django.http import JsonResponse
from django.views.decorators.http import require_GET, require_POST

from . import weekly_reports as wr
from .models import WeeklyReport
from .schools import resolve_school, scope_by_school
from .views import authenticated_role, error_response


def _school(request):
    return resolve_school(request.user, request.GET.get('school'))


@require_GET
def weekly_reports(request):
    """Rapports de l'ecole : la derniere version de chaque semaine terminee.

    Les semaines terminees sans rapport sont generees a cette occasion
    (« en fin de semaine », sans tache planifiee).
    """
    _, error = authenticated_role(request, module='reports')
    if error:
        return error
    school, error = _school(request)
    if error:
        return error
    wr.ensure_reports(school)
    reports = list(WeeklyReport.objects.filter(school=school).select_related('school', 'generated_by'))
    month = request.GET.get('month', '').strip()
    latest = {}
    versions = {}
    for item in reports:  # tries par semaine decroissante puis version decroissante
        versions.setdefault(item.week_start, []).append({'id': item.pk, 'version': item.version, 'generatedAt': item.generated_at.isoformat()})
        latest.setdefault(item.week_start, item)
    items = [wr.serialize_report(item, versions=versions[item.week_start]) for item in latest.values() if not month or item.month == month]
    return JsonResponse({
        'school': {'code': school.code, 'name': school.name},
        'months': sorted({item.month for item in reports}, reverse=True),
        'reports': items,
    })


@require_GET
def weekly_report_detail(request, report_id):
    _, error = authenticated_role(request, module='reports')
    if error:
        return error
    try:
        item = scope_by_school(WeeklyReport.objects.select_related('school', 'generated_by'), request.user).get(pk=report_id)
    except WeeklyReport.DoesNotExist:
        return error_response('Rapport introuvable.', 404)
    versions = [
        {'id': other.pk, 'version': other.version, 'generatedAt': other.generated_at.isoformat()}
        for other in WeeklyReport.objects.filter(school=item.school, week_start=item.week_start)
    ]
    return JsonResponse(wr.serialize_report(item, versions=versions, detail=True))


@require_POST
def weekly_report_regenerate(request, report_id):
    """Nouvelle version d'un rapport (decisions prises apres sa generation)."""
    _, error = authenticated_role(request, module='reports', actions=('manage_staff',))
    if error:
        return error
    try:
        item = scope_by_school(WeeklyReport.objects.select_related('school', 'weekly_import'), request.user).get(pk=report_id)
    except WeeklyReport.DoesNotExist:
        return error_response('Rapport introuvable.', 404)
    source = item.weekly_import
    if source.status != 'active':
        # Le releve a ete remplace : la semaine est recalculee sur la version active.
        source = source.school.weekly_imports.filter(month=item.month, status='active').first()
        if source is None:
            return error_response('Aucun relevé actif pour ce mois.', 409)
    computed = wr.compute_weeks(source)
    week = next((week for week in computed['weeks'] if week['start'] == item.week_start.isoformat()), None)
    if week is None:
        return error_response('Semaine introuvable dans le relevé actif.', 409)
    created = wr.create_report(source, week, computed['grace'], request.user)
    return JsonResponse(wr.serialize_report(created, detail=True), status=201)


STATUS_CODES = {
    'PRESENT': 'P', 'LATE': 'R', 'ABSENT': 'A', 'JUSTIFIED': 'J', 'EXCUSED': 'E',
    'EXTRA': 'S', 'OFF': '', 'UPCOMING': '…',
}


@require_GET
def import_export(request, import_id):
    """Donnees du releve a jour pour l'export (meme structure que le fichier importe).

    Feuille 1 : Staff Code | Name | MM-JJ… avec les pointages (reimportable).
    Feuille 2 : statut effectif de chaque jour (justifications comprises).
    Feuille 3 : irregularites et decisions.
    """
    from .models import DecisionLog, WeeklyImport
    from .attendance_analysis import visible_report_rows

    _, error = authenticated_role(request, module='reports')
    if error:
        return error
    try:
        report = scope_by_school(WeeklyImport.objects.select_related('school'), request.user).get(pk=import_id)
    except WeeklyImport.DoesNotExist:
        return error_response('Relevé introuvable.', 404)
    if report.status != 'active':
        # « A jour » : version active du meme mois (apres un ou plusieurs reimports).
        report = WeeklyImport.objects.select_related('school').filter(
            school=report.school,
            month=report.month,
            personnel_type=report.personnel_type,
            status='active',
        ).first() or report
    computed = wr.compute_weeks(report)
    rows = visible_report_rows(report.rows, report.school)
    visible_codes = {row.get('code') for row in rows}
    hidden_codes = {row.get('code') for row in report.rows} - visible_codes
    dates = sorted({day['date'] for row in rows for day in row['days']})
    header = ['Staff Code', 'Name', *[value[5:] for value in dates]]
    status_by_code = {}
    for week in computed['weeks']:
        for person in week['staff']:
            for day in person['days']:
                status_by_code.setdefault(person['code'], {})[day['date']] = day['status']
    punches = []
    statuses = []
    for row in rows:
        days = {day['date']: day for day in row['days']}
        punches.append([row['code'], row['name'], *['\n'.join(days.get(value, {}).get('scans') or []) for value in dates]])
        staff_status = status_by_code.get(row['code'], {})
        statuses.append([row['code'], row['name'], *[STATUS_CODES.get(staff_status.get(value, 'OFF'), '') for value in dates]])
    irregularities = [item for week in computed['weeks'] for item in week['irregularities']]
    decisions = {}
    for item in DecisionLog.objects.filter(
        weekly_import__school=report.school, weekly_import__month=report.month,
    ).exclude(staff_code__in=hidden_codes).select_related('decided_by'):
        decisions[(item.staff_code, item.date.isoformat())] = item
    rows = []
    for item in sorted(irregularities, key=lambda value: (value['date'], value['staffName'])):
        decision = decisions.get((item['staffCode'], item['date']))
        rows.append({
            'staffCode': item['staffCode'], 'staffName': item['staffName'], 'date': item['date'],
            'type': item['type'], 'minutes': item['minutes'], 'detail': item['detail'],
            'status': item['status'], 'reason': item['reason'],
            'decidedBy': (decision.decided_by.get_full_name() or decision.decided_by.get_username()) if decision else '',
            'decidedAt': decision.decided_at.isoformat() if decision else '',
        })
    extension = report.original_filename.rsplit('.', 1)[-1].lower() if '.' in report.original_filename else 'xlsx'
    return JsonResponse({
        'filename': report.original_filename,
        'extension': extension,
        'school': report.school.code,
        'month': report.month,
        'version': report.version,
        'evaluatedUntil': computed['cutoff'],
        'header': header,
        'punches': punches,
        'statuses': statuses,
        'statusLegend': {code: label for label, code in STATUS_CODES.items() if code},
        'irregularities': rows,
    })


@require_GET
def import_changes(request, import_id):
    """Modifications du releve (reimports et decisions), par personne > mois > semaine > jour."""
    from .file_changes import file_changes
    from .models import WeeklyImport

    _, error = authenticated_role(request, module='reports')
    if error:
        return error
    try:
        report = scope_by_school(WeeklyImport.objects.select_related('school'), request.user).get(pk=import_id)
    except WeeklyImport.DoesNotExist:
        return error_response('Relevé introuvable.', 404)
    return JsonResponse(file_changes(report))
