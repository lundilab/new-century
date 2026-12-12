"""Importe les exports normalises de NCSS dans les modules RH existants."""
import csv
import hashlib
import json
import logging
import re
import unicodedata
from calendar import monthrange
from datetime import date, time
from http.cookiejar import CookieJar
from pathlib import Path
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urljoin, urlsplit
from urllib.request import HTTPCookieProcessor, Request, build_opener

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.test import RequestFactory

from .models import NcssDepartment, NcssPunch, School, Staff, WeeklyImport
from .schools import allowed_school_codes, canonical_school_code

logger = logging.getLogger(__name__)

NCSS_UNREACHABLE = 'La pointeuse NCSS ne répond pas pour le moment (réseau ou service indisponible). Réessayez dans quelques minutes.'

TARGET_SCHOOLS = frozenset({'NCBS', 'NCIL', 'NCIIBS', 'NCILII'})
AIDE_SCHOOLS = frozenset({'NCBS', 'NCIIBS'})
DEPARTMENT_RULES = (
    ('administration', re.compile(r'administration', re.IGNORECASE)),
    ('driver', re.compile(r'driver', re.IGNORECASE)),
    ('cleaning', re.compile(r'cleaner', re.IGNORECASE)),
    ('collaborator', re.compile(r'primary|enseignant|teacher', re.IGNORECASE)),
)
AIDE_DEPARTMENT = re.compile(
    r'\b(?:kindergartens?|kindergardens?|auxiliar(?:y|ies)|auxillar(?:y|ies))\b',
    re.IGNORECASE,
)
NURSERY_DEPARTMENT = re.compile(r'\bnurser(?:y|ies)\b', re.IGNORECASE)
DATE_COLUMN = re.compile(r'^day-(\d{4}-\d{2}-\d{2})$', re.IGNORECASE)
MONTH_PATTERN = re.compile(r'^\d{4}-(0[1-9]|1[0-2])$')
SCHOOL_PATTERN = re.compile(
    r'\b(NCILBSII|NCILBS2|NCILBS|NCIL2|NCIIBS|NC2BS|NCILII|NCBS|NCIL)\b',
    re.IGNORECASE,
)


class ImportFileError(ValueError):
    """Fichier invalide ou ne contenant aucune ligne importable."""


class NcssSyncError(ValueError):
    """Le service NCSS n'a pas fourni un relevé exploitable."""


def _department_type(department, school_code):
    if school_code in AIDE_SCHOOLS and AIDE_DEPARTMENT.search(department):
        return 'aide'
    department_type = next(
        (personnel_type for personnel_type, pattern in DEPARTMENT_RULES if pattern.search(department)),
        None,
    )
    if department_type is None and school_code in AIDE_SCHOOLS and NURSERY_DEPARTMENT.search(department):
        return 'collaborator'
    return department_type


def _key(value):
    text = unicodedata.normalize('NFKD', str(value or ''))
    text = ''.join(char for char in text if not unicodedata.combining(char)).lower()
    return re.sub(r'[^a-z0-9]+', '', text)


def _month(value):
    value = str(value or '').strip()
    if not MONTH_PATTERN.fullmatch(value):
        raise ImportFileError('Mois invalide : le format attendu est AAAA-MM.')
    return value


def _month_id(value):
    value = str(value or '').strip()
    if value and not value.isdigit():
        raise ImportFileError('monthDataId invalide : un identifiant numerique est attendu.')
    return value


def _find_value(row, *names):
    indexed = {_key(key): value for key, value in row.items()}
    for name in names:
        if _key(name) in indexed:
            return indexed[_key(name)]
    return ''


def _parse_rows(path, original_name):
    path = Path(path)
    if path.suffix.lower() == '.json':
        try:
            payload = json.loads(path.read_text(encoding='utf-8-sig'))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ImportFileError('Le fichier JSON est illisible.') from exc
        if isinstance(payload, list):
            root = {}
            source_rows = payload
        elif isinstance(payload, dict):
            root = payload
            source_rows = payload.get('rows')
        else:
            raise ImportFileError('Le JSON doit contenir une liste rows.')
        if not isinstance(source_rows, list):
            raise ImportFileError('Le JSON doit contenir une liste rows.')
        month_value = root.get('month') or root.get('mois')
        month_id = _month_id(root.get('monthDataId') or root.get('month_id'))
        rows = [row for row in source_rows if isinstance(row, dict)]
        if len(rows) != len(source_rows):
            raise ImportFileError('Chaque ligne JSON doit etre un objet.')
    elif path.suffix.lower() == '.csv':
        try:
            text = path.read_text(encoding='utf-8-sig')
        except UnicodeDecodeError as exc:
            raise ImportFileError('Le CSV doit etre encode en UTF-8.') from exc
        first_line = text.splitlines()[0] if text.splitlines() else ''
        delimiter = ';' if first_line.count(';') >= first_line.count(',') else ','
        rows = list(csv.DictReader(text.splitlines(), delimiter=delimiter))
        month_value = ''
        month_id = ''
    else:
        raise ImportFileError('Formats acceptes : CSV ou JSON.')

    date_columns = {}
    if rows:
        for column in rows[0]:
            match = DATE_COLUMN.fullmatch(str(column or '').strip())
            if match:
                try:
                    parsed_date = date.fromisoformat(match.group(1))
                except ValueError as exc:
                    raise ImportFileError(f'Date de colonne invalide : {column}.') from exc
                if parsed_date in date_columns:
                    raise ImportFileError(f'Date de colonne en double : {column}.')
                date_columns[parsed_date] = column
    if not date_columns:
        raise ImportFileError('Aucune colonne day-AAAA-MM-JJ trouvee.')

    inferred_month = min(date_columns).strftime('%Y-%m')
    if month_value:
        month_value = _month(month_value)
        if month_value != inferred_month:
            raise ImportFileError('Le mois du fichier ne correspond pas aux colonnes journalieres.')
    else:
        name_match = re.search(r'TOUT[_-](\d{4}-\d{2})', original_name, re.IGNORECASE)
        month_value = _month(name_match.group(1) if name_match else inferred_month)
    if any(day.strftime('%Y-%m') != month_value for day in date_columns):
        raise ImportFileError('Toutes les colonnes journalieres doivent appartenir au meme mois.')
    expected_days = monthrange(int(month_value[:4]), int(month_value[5:]))[1]
    if any(day.day > expected_days for day in date_columns):
        raise ImportFileError('Une date de colonne est invalide pour ce mois.')
    return rows, month_value, month_id, sorted(date_columns.items())


def read_export(path, original_name):
    rows, month, month_id, date_columns = _parse_rows(path, original_name)
    from .views import scan_values

    accepted = []
    for line_number, row in enumerate(rows, start=2):
        school_raw = str(_find_value(row, 'Ecole', 'School', 'schoolCode') or '').strip()
        school_match = SCHOOL_PATTERN.search(school_raw)
        school_code = canonical_school_code(school_match.group(1)) if school_match else ''
        department = str(_find_value(row, 'Departement', 'Department', 'departmentName') or '').strip()
        code = str(_find_value(row, 'Code', 'Staff Code', 'staffNumber', 'Matricule') or '').strip()
        name = str(_find_value(row, 'Nom', 'Name', 'staffName') or '').strip()
        department_type = _department_type(department, school_code)
        reason = ''
        if school_code not in TARGET_SCHOOLS:
            reason = 'ecole non ciblee'
        elif not department or department_type is None:
            reason = 'departement non cible'
        elif not code or not name:
            reason = 'code ou nom manquant'
        elif len(code) > 80 or len(name) > 180 or len(department) > 120:
            reason = 'valeur trop longue'
        if reason:
            logger.warning('Ligne %d ignoree (%s).', line_number, reason)
            continue

        scans_by_date = {}
        for day, column in date_columns:
            value = row.get(column, '')
            # Tous les pointages du jour (arrivee ET depart), jamais le seul premier.
            scans_by_date[day.isoformat()] = scan_values(value)
        row_month_id = _month_id(row.get('monthDataId') or row.get('month_id') or month_id)
        accepted.append({
            'school': school_code,
            'schoolName': school_code,
            'department': department,
            'departmentId': str(row.get('departmentId') or row.get('remoteId') or '').strip(),
            'personnelType': department_type,
            'code': code,
            'name': name,
            'days': scans_by_date,
            'monthDataId': row_month_id,
        })
    if not accepted:
        raise ImportFileError('Aucune ligne valide a importer.')
    return accepted, month, month_id


def _day_scans(value):
    """Pointages d'un jour : liste (format actuel) ou texte « 07:45\\n17:00 »."""
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    return [part.strip() for part in re.split(r'[\n,;]+', str(value or '')) if part.strip()]


def _internal_monthly_import(user, payload):
    from .views import weekly_imports

    request = RequestFactory().post(
        '/api/rh/weekly-imports/',
        data=json.dumps(payload),
        content_type='application/json',
    )
    request.user = user
    # Synchronisation NCSS : la pointeuse fait foi sur tout le mois (remplacement
    # autorise quel que soit le role ; justifications reportees sur la version n+1).
    request.ncss_sync = True
    response = weekly_imports(request)
    try:
        result = json.loads(response.content)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ImportFileError('Le module Pointeuses a renvoye une reponse invalide.') from exc
    if response.status_code != 201:
        raise ImportFileError(result.get('error', 'Echec de la mise a jour du module Pointeuses.'))
    return result


def import_records(records, month, month_id, user, filename):
    month = _month(month)
    month_id = _month_id(month_id)
    if not records:
        raise ImportFileError('Aucune ligne valide a importer.')

    schools = {}
    departments = {}
    grouped = {}
    department_by_code = {}
    seen_codes = {}
    accepted_records = []
    allowed_schools = allowed_school_codes(user)
    for row in records:
        school_code = canonical_school_code(row['school'])
        if allowed_schools is not None and school_code not in allowed_schools:
            raise ImportFileError(f'Votre compte ne peut pas importer les donnees de {school_code}.')
        department_name = row['department'].strip()
        personnel_type = row['personnelType']
        if school_code not in TARGET_SCHOOLS or _department_type(department_name, school_code) != personnel_type:
            raise ImportFileError('Le fichier contient une ecole ou un departement hors perimetre.')
        school = schools.get(school_code)
        if school is None:
            school, created = School.objects.get_or_create(
                code=school_code,
                defaults={'name': row.get('schoolName') or school_code, 'source_system': 'ncss'},
            )
            if not created and school.source_system != 'ncss':
                school.source_system = 'ncss'
                school.save(update_fields=['source_system'])
            schools[school_code] = school

        dept_key = (school.pk, department_name.casefold())
        department = departments.get(dept_key)
        remote_id = str(row.get('departmentId') or '').strip()
        if department is None:
            department, _ = NcssDepartment.objects.get_or_create(
                school=school,
                name=department_name[:120],
                defaults={'remote_id': remote_id, 'personnel_type': personnel_type},
            )
            if remote_id and department.remote_id != remote_id:
                department.remote_id = remote_id
                department.personnel_type = personnel_type
                department.save(update_fields=['remote_id', 'personnel_type'])
            departments[dept_key] = department

        code = row['code']
        prior_school = seen_codes.get(code)
        if prior_school:
            logger.warning('Ligne ignoree : le code collaborateur est duplique.')
            continue
        seen_codes[code] = school_code
        department_by_code[code] = department
        accepted_records.append(row)
        group_key = (school_code, personnel_type)
        grouped.setdefault(group_key, {})[code] = row

    if not grouped:
        raise ImportFileError('Aucune ligne importable apres suppression des doublons.')
    records = accepted_records

    day_count = monthrange(int(month[:4]), int(month[5:]))[1]
    headers = [f'{int(month[5:]):02d}-{day:02d}' for day in range(1, day_count + 1)]
    results = []
    with transaction.atomic():
        for (school_code, personnel_type), people in grouped.items():
            source_rows = [
                ['Staff Code', 'Name', *headers],
                *[
                    [
                        person['code'],
                        person['name'],
                        *['\n'.join(_day_scans(person['days'].get(f'{month}-{day:02d}'))) for day in range(1, day_count + 1)],
                    ]
                    for person in sorted(people.values(), key=lambda item: item['code'])
                ],
            ]
            checksum = hashlib.sha256(
                json.dumps(source_rows, ensure_ascii=False, separators=(',', ':')).encode(),
            ).hexdigest()
            active = WeeklyImport.objects.filter(
                school=schools[school_code],
                month=month,
                personnel_type=personnel_type,
                status='active',
            ).first()
            if active and active.ncss_checksum == checksum:
                from .views import serialize_import_summary

                result = {
                    'import': serialize_import_summary(active),
                    'rowsImported': len(people),
                    'summary': active.summary,
                    'unchanged': True,
                }
            else:
                result = _internal_monthly_import(user, {
                    'department': school_code,
                    'filename': filename[:255],
                    'weekStart': f'{month}-01',
                    'personnelType': personnel_type,
                    # Pas de fusion « semaine en cours » : NCSS donne le mois entier, a jour.
                    'mode': 'replace',
                    'rows': source_rows,
                })
                WeeklyImport.objects.filter(pk=result['import']['id']).update(ncss_checksum=checksum)
                result['unchanged'] = False
            results.append(result)

        staff_by_code = Staff.objects.in_bulk(department_by_code, field_name='staff_code')
        for code, department in department_by_code.items():
            staff = staff_by_code.get(code)
            if staff is None:
                continue
            staff.ncss_department = department
            staff.save(update_fields=['ncss_department'])

        punches = []
        for row in records:
            staff = staff_by_code.get(row['code'])
            if staff is None or staff.school.code != row['school']:
                continue
            for day in range(1, day_count + 1):
                date_value = f'{month}-{day:02d}'
                scans = _day_scans(row['days'].get(date_value))
                arrival = scans[0] if scans else ''
                punches.append(NcssPunch(
                    staff=staff,
                    date=date.fromisoformat(date_value),
                    heure_arrivee=time.fromisoformat(arrival) if arrival else None,
                    month=month,
                    month_id=row.get('monthDataId') or month_id,
                ))
        NcssPunch.objects.bulk_create(
            punches,
            update_conflicts=True,
            unique_fields=['staff', 'date'],
            update_fields=['heure_arrivee', 'month', 'month_id'],
        )
        for (school_code, personnel_type), people in grouped.items():
            NcssPunch.objects.filter(
                month=month,
                staff__school=schools[school_code],
                staff__personnel_type=personnel_type,
            ).exclude(staff__staff_code__in=people).delete()
        deactivated = []
        if month == current_month():
            # Liste ACTUELLE de la pointeuse (2026-12-01) : une personne qui n'y est
            # plus pour son école et sa catégorie devient inactive (fiche et
            # historique conservés) ; si elle y revient, l'import la réactive.
            for (school_code, personnel_type), people in grouped.items():
                gone = Staff.objects.filter(
                    school=schools[school_code], personnel_type=personnel_type,
                    is_active=True, is_hidden=False,
                ).exclude(staff_code__in=people)
                deactivated.extend(f'{school_code} · {code} · {name}' for code, name in gone.values_list('staff_code', 'name'))
                gone.update(is_active=False)
    return {
        'month': month,
        'rowsImported': sum(len(people) for people in grouped.values()),
        'imports': results,
        'deactivatedStaff': deactivated,
    }


def import_export_file(path, original_name, user):
    records, month, month_id = read_export(path, original_name)
    return import_records(records, month, month_id, user, original_name)


def _name(node):
    for key in ('name', 'departmentName', 'department_name', 'deptName', 'schoolName', 'text', 'label', 'title'):
        value = node.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ''


def _remote_id(node):
    for key in ('id', 'departmentId', 'department_id', 'deptId', 'dept_id', 'remoteId', 'value'):
        value = node.get(key)
        if isinstance(value, (str, int)) and str(value).strip().isdigit():
            return str(value).strip()
    return ''


def discover_departments(payload):
    """Parcourt l'arbre de /department/list sans utiliser d'identifiants fixes."""
    found = {}

    def walk(node, inherited_school=''):
        if isinstance(node, list):
            for child in node:
                walk(child, inherited_school)
            return
        if not isinstance(node, dict):
            return
        label = _name(node)
        code_value = str(node.get('schoolCode') or node.get('school_code') or node.get('school') or '').strip()
        match = SCHOOL_PATTERN.search(code_value or label)
        if not match:
            match = SCHOOL_PATTERN.search(str(node.get('code') or ''))
        school_code = canonical_school_code(match.group(1)) if match else canonical_school_code(inherited_school)
        if school_code not in TARGET_SCHOOLS:
            school_code = ''

        department_type = _department_type(label, school_code)
        remote_id = _remote_id(node)
        if school_code and department_type and remote_id and label:
            found[(school_code, remote_id)] = {
                'school': school_code,
                'schoolName': school_code,
                'department': label,
                'departmentId': remote_id,
                'personnelType': department_type,
            }

        child_keys = ('children', 'childList', 'departments', 'subDepartments', 'items', 'rows', 'data', 'nodes', 'list')
        for key in child_keys:
            child = node.get(key)
            if isinstance(child, (list, dict)):
                walk(child, school_code or inherited_school)

    walk(payload)
    return list(found.values())


class _MonthOptions:
    def __init__(self):
        from html.parser import HTMLParser

        class Parser(HTMLParser):
            def __init__(self, owner):
                super().__init__()
                self.owner = owner
                self.in_select = False
                self.in_option = False
                self.current = None

            def handle_starttag(self, tag, attrs):
                attrs = dict(attrs)
                if tag == 'select' and attrs.get('id') == 'fq-monthDataId':
                    self.in_select = True
                elif tag == 'option' and self.in_select:
                    self.in_option = True
                    self.current = {'value': attrs.get('value', ''), 'selected': 'selected' in attrs, 'text': ''}

            def handle_data(self, data):
                if self.in_option:
                    self.current['text'] += data

            def handle_endtag(self, tag):
                if tag == 'option' and self.in_option:
                    self.owner.options.append(self.current)
                    self.current = None
                    self.in_option = False
                elif tag == 'select' and self.in_select:
                    self.in_select = False

        self.options = []
        self.parser = Parser(self)

    def feed(self, html):
        self.parser.feed(html)


def _month_from_option(text):
    match = re.search(r'(\d{4})\D+(\d{1,2})', text or '')
    if match:
        year, month = int(match.group(1)), int(match.group(2))
        if 1 <= month <= 12:
            return f'{year}-{month:02d}'
    reverse_match = re.search(r'(\d{1,2})\D+(\d{4})', text or '')
    if reverse_match:
        month, year = int(reverse_match.group(1)), int(reverse_match.group(2))
        if 1 <= month <= 12:
            return f'{year}-{month:02d}'
    months = {
        'janvier': 1, 'january': 1, 'fevrier': 2, 'february': 2, 'mars': 3, 'march': 3,
        'avril': 4, 'april': 4, 'mai': 5, 'may': 5, 'juin': 6, 'june': 6,
        'juillet': 7, 'july': 7, 'aout': 8, 'august': 8, 'septembre': 9, 'september': 9,
        'octobre': 10, 'october': 10, 'novembre': 11, 'november': 11, 'decembre': 12, 'december': 12,
    }
    clean = _key(text)
    year_match = re.search(r'\d{4}', clean)
    month = next((value for name, value in months.items() if _key(name) in clean), None)
    return f'{year_match.group()}-{month:02d}' if year_match and month else ''


class NcssClient:
    """Client serveur de NCSS ; le cookie ne quitte jamais Django.

    Aucune session n'est conservee d'une synchronisation a l'autre : chaque
    client ouvre une session neuve, en memoire seulement, et se connecte avec
    NCSS_USERNAME / NCSS_PASSWORD. Une ancienne session NCSS pouvait garder un
    autre mois ou d'autres filtres selectionnes et fausser les donnees.
    """

    def __init__(self):
        self.base_url = getattr(settings, 'NCSS_BASE_URL', 'http://www.yunatt.com:82').rstrip('/') + '/'
        self.jar = CookieJar()
        self.opener = build_opener(HTTPCookieProcessor(self.jar))
        self.session_cookie = getattr(settings, 'NCSS_SESSION_COOKIE', '').strip()
        self.username = getattr(settings, 'NCSS_USERNAME', '').strip()
        self.password = getattr(settings, 'NCSS_PASSWORD', '')
        self.authenticated = False

    def _request(self, path, data=None, *, content_type='application/json'):
        url = urljoin(self.base_url, path.lstrip('/'))
        body = None if data is None else urlencode(data, doseq=True).encode()
        headers = {'Accept': 'application/json, text/html;q=0.9'}
        if body is not None:
            headers['Content-Type'] = content_type
        if self.session_cookie and not (self.username and self.password):
            headers['Cookie'] = self.session_cookie.removeprefix('Cookie:').strip()
        request = Request(url, data=body, headers=headers)
        try:
            with self._open(request) as response:
                final_path = urlsplit(response.geturl()).path.rstrip('/').lower()
                if re.search(r'/(?:login|tologin)(?:/|$)', final_path):
                    if path.rstrip('/').lower() == 'login/emaillogin':
                        raise NcssSyncError(
                            'Connexion NCSS refusee : verifiez NCSS_USERNAME et NCSS_PASSWORD.'
                        )
                    raise NcssSyncError(
                        'Session NCSS absente ou expiree : la connexion a redirige vers la page de login. '
                        'Configurez NCSS_USERNAME/NCSS_PASSWORD ou NCSS_SESSION_COOKIE cote serveur.'
                    )
                payload = response.read()
        except HTTPError as exc:
            response_path = urlsplit(exc.url).path
            raise NcssSyncError(
                f'NCSS a retourne une erreur HTTP {exc.code} pour {response_path}.'
            ) from exc
        except (URLError, TimeoutError) as exc:
            # Detail reseau (hote, adresse) dans les journaux seulement.
            logger.warning('Connexion NCSS impossible : %s', exc)
            raise NcssSyncError(NCSS_UNREACHABLE) from exc
        return payload

    def _open(self, request, attempts=2):
        """Ouvre la requete ; une coupure ou un delai depasse (frequents vers
        yunatt.com) est retente une fois apres une courte pause."""
        for attempt in range(1, attempts + 1):
            try:
                return self.opener.open(request, timeout=30)
            except HTTPError:
                raise
            except (URLError, TimeoutError) as exc:
                if attempt == attempts:
                    raise
                logger.info('NCSS ne repond pas (%s), nouvelle tentative.', exc)
                sleep(2)

    def _login(self):
        if not self.username and not self.password:
            return
        if not self.username or not self.password:
            raise NcssSyncError('Configurez ensemble NCSS_USERNAME et NCSS_PASSWORD.')
        if self.authenticated:
            return
        self._request(
            'login/emailLogin',
            data=[('email', self.username), ('password', self.password)],
            content_type='application/x-www-form-urlencoded; charset=UTF-8',
        )
        self.authenticated = True

    def fetch(self, month='', allowed_schools=None, school=None, personnel_type=None):
        """Pointages NCSS du mois (mois en cours par defaut), tous pointages du jour.

        school / personnel_type : restreignent la synchronisation a une ecole
        et / ou une categorie (sinon : toutes les ecoles, toutes les categories).
        """
        self._login()
        page = self._request('cardRecord/monthIndex').decode('utf-8', errors='replace')
        options = _MonthOptions()
        options.feed(page)
        if not options.options:
            raise NcssSyncError(
                'La page NCSS ne contient pas la liste fq-monthDataId. Verifiez la session NCSS et la page mensuelle.'
            )
        months = {}
        for option in options.options:
            option_month = _month_from_option(option['text']) or _month_from_option(option['value'])
            if option_month:
                months[option_month] = option['value']
        # Jamais le mois « selectionne » dans la session NCSS (dernier mois
        # consulte sur le site) : le mois demande, sinon le mois en cours.
        target_month = _month(month) if month else current_month()
        month_data_id = months.get(target_month, '')
        if not month_data_id:
            raise NcssSyncError(f'Le mois {target_month} est absent de la liste des mois NCSS.')
        if not month_data_id.isdigit():
            raise NcssSyncError(f'monthDataId invalide pour le mois {target_month} dans la reponse NCSS.')

        try:
            department_payload = json.loads(self._request(
                'department/list',
                data={},
                content_type='application/x-www-form-urlencoded; charset=UTF-8',
            ))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise NcssSyncError('Reponse invalide de /department/list (session NCSS a verifier).') from exc
        departments = discover_departments(department_payload)
        if allowed_schools is not None:
            departments = [item for item in departments if item['school'] in allowed_schools]
        if school:
            departments = [item for item in departments if item['school'] == school]
        if personnel_type:
            departments = [item for item in departments if item['personnelType'] == personnel_type]
        if not departments:
            raise NcssSyncError('Aucun departement NCSS ne correspond a cette ecole / categorie.')

        records = []
        from .views import scan_values

        for department in departments:
            offset = 0
            total = None
            while total is None or offset < total:
                form = [
                    ('limit', '50'),
                    ('offset', str(offset)),
                    ('monthDataId', month_data_id),
                    ('search', ''),
                    ('departmentIds', department['departmentId']),
                ]
                raw = self._request(
                    'cardRecord/queryForMonth',
                    data=form,
                    content_type='application/x-www-form-urlencoded; charset=UTF-8',
                )
                try:
                    page_data = json.loads(raw)
                    page_total = int(page_data['total'])
                    page_rows = page_data['rows']
                except (UnicodeDecodeError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
                    raise NcssSyncError('Reponse invalide de /cardRecord/queryForMonth.') from exc
                if page_total < 0 or not isinstance(page_rows, list):
                    raise NcssSyncError('Pagination NCSS invalide.')
                if total is not None and total != page_total:
                    logger.warning('Le total NCSS a change pendant la pagination (%s -> %s).', total, page_total)
                total = page_total
                for source in page_rows:
                    if not isinstance(source, dict):
                        continue
                    code = str(source.get('staffNumber') or '').strip()
                    name = str(source.get('staffName') or '').strip()
                    days = {}
                    for key, value in source.items():
                        match = DATE_COLUMN.fullmatch(str(key))
                        if not match:
                            continue
                        try:
                            parsed_date = date.fromisoformat(match.group(1))
                        except ValueError:
                            continue
                        if parsed_date.strftime('%Y-%m') != target_month:
                            continue
                        # Tous les pointages du jour : le depart du soir compte.
                        days[parsed_date.isoformat()] = scan_values(value)
                    if code and name:
                        records.append({
                            **department,
                            'code': code,
                            'name': name,
                            'days': days,
                            'monthDataId': month_data_id,
                        })
                    else:
                        logger.warning('Ligne NCSS ignoree : code ou nom manquant.')
                if not page_rows:
                    if offset < total:
                        logger.warning('NCSS a renvoye une page vide avant la fin (offset=%d, total=%d).', offset, total)
                    break
                offset += len(page_rows)
        if not records:
            raise NcssSyncError('Aucun collaborateur reçu de NCSS pour le mois demande.')
        return records, target_month, month_data_id


def current_month():
    """Mois en cours a l'heure de l'ecole (Africa/Dakar), AAAA-MM."""
    from .attendance_analysis import today_local

    return today_local().strftime('%Y-%m')


def sync_ncss(month, user, school=None, personnel_type=None):
    """Synchronise NCSS : general (tout) ou restreint a une ecole / categorie."""
    client = NcssClient()
    allowed_schools = allowed_school_codes(user)
    records, target_month, month_data_id = client.fetch(month, allowed_schools, school, personnel_type)
    if allowed_schools is not None:
        records = [row for row in records if row['school'] in allowed_schools]
    if not records:
        raise NcssSyncError('Aucune ecole NCSS autorisee et importable pour ce compte.')
    return import_records(
        records,
        target_month,
        month_data_id,
        user,
        f'NCSS_{target_month}.json',
    )


def system_import_user():
    username = getattr(settings, 'NCSS_IMPORT_USERNAME', '').strip()
    users = get_user_model().objects.filter(is_superuser=True)
    user = users.filter(username=username).first() if username else users.first()
    if user is None:
        raise NcssSyncError('Creez un compte Fondateur avant de lancer une synchronisation NCSS.')
    return user
