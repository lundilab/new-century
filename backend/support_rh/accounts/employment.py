"""Statut permanent / vacataire des collaborateurs.

- Permanent : vient ses jours contractuels (ex. lundi, mercredi, jeudi) et
  pointe une fois a l'arrivee et une fois au depart ; hors de ces jours ses
  cours sont valides comme un vacataire et le reste = heures supplementaires.
- Vacataire : pointe a chaque passage pour ses cours (present / absent).

Le statut est historise (StaffEmploymentChange) : la DRH peut le changer a
une date donnee sans fausser l'evaluation des jours precedents.
Le fichier des grades (« perm_vaccat.xlsx » : Nom | Fonction | Matiere |
Perm/Vac) initialise les statuts d'une ecole.
"""
import re
from datetime import date

from django.db import transaction

from .attendance_analysis import _same_word, norm_name
from .models import Staff, StaffEmploymentChange

PERMANENT = 'permanent'
VACATAIRE = 'vacataire'
EMPLOYMENT_TYPES = (PERMANENT, VACATAIRE)
WEEKDAYS = ('lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi')
# Statut permanent / vacataire : collaborateurs et service d'entretien
# (« vacant » = vacataire, voir attendance_analysis.FREE_VACANT_TYPES).
# Administration et chauffeurs : attendus chaque jour ouvre, sans statut.
EMPLOYMENT_PERSONNEL_TYPES = ('collaborator', 'cleaning')


def has_employment_status(personnel_type, school_code=''):
    """La catégorie de cette école a-t-elle un statut permanent / vacataire ?

    Décision du 2026-12-01 : seuls les enseignants qui ont un emploi du temps
    (collaborateurs de NCIL et NCILII) sont permanents ou vacataires ; ceux de
    NCBS et NCIIBS (NC2BS) n'ont aucun statut, toutes catégories confondues
    (paie : temps de présence pointé × taux horaire). Ailleurs, le service
    d'entretien garde permanent / vacant (décision du 2026-11-17).
    """
    from .attendance_analysis import NO_TIMETABLE_SCHOOLS
    from .schools import canonical_school_code

    # NCBS / NCIIBS : ni permanent ni vacataire, quelle que soit la catégorie
    # (décision du 2026-12-01 : paie au temps de présence pointé).
    if school_code and canonical_school_code(school_code) in NO_TIMETABLE_SCHOOLS:
        return False
    return personnel_type in ('collaborator', 'cleaning')


def display_employment(staff):
    """Statut affiché d'une personne (écran, PDF), même règle partout (2026-12-01).

    - catégorie à statut (enseignants de NCIL / NCILII, entretien hors NCBS /
      NCIIBS) : son statut enregistré (permanent / vacataire) ;
    - administration et chauffeurs de NCIL / NCILII : « permanent » ;
    - NCBS / NCIIBS : '' (ni permanent ni vacataire).
    """
    school_code = staff.school.code if staff.school_id else ''
    if has_employment_status(staff.personnel_type, school_code):
        return staff.employment_type
    from .attendance_analysis import NO_TIMETABLE_SCHOOLS
    from .schools import canonical_school_code

    if staff.personnel_type in ('administration', 'driver') and canonical_school_code(school_code) not in NO_TIMETABLE_SCHOOLS:
        return PERMANENT
    return ''


# Date d'effet par defaut d'un statut importe : il vaut « depuis toujours ».
IMPORT_EFFECTIVE_FROM = date(2000, 1, 1)


def parse_employment(value):
    """« Perm », « Permanent », « Vac », « Vacataire », « Vacc »… -> statut, sinon ''."""
    text = norm_name(value)
    if re.fullmatch(r'perm(anent[e]?)?s?', text):
        return PERMANENT
    if re.fullmatch(r'vac+(at+(aire)?)?s?', text):
        return VACATAIRE
    return ''


def clean_work_days(value):
    """Liste de jours -> tuple trie lundi…samedi ; ValueError si invalide."""
    if value in (None, ''):
        return ()
    if not isinstance(value, (list, tuple)) or not all(isinstance(day, str) for day in value):
        raise ValueError('Jours contractuels invalides : liste de jours (lundi … samedi).')
    days = {day.strip().lower() for day in value}
    unknown = days - set(WEEKDAYS)
    if unknown:
        raise ValueError(f"Jour inconnu : {', '.join(sorted(unknown))}.")
    return tuple(day for day in WEEKDAYS if day in days)


def load_employment(staff_queryset):
    """{staff_code: [(effective_from ISO, statut, jours), ...]} trie par date."""
    history = {}
    changes = (StaffEmploymentChange.objects.filter(staff__in=staff_queryset)
               .select_related('staff').order_by('effective_from', 'changed_at'))
    for change in changes:
        history.setdefault(change.staff.staff_code, []).append(
            (change.effective_from.isoformat(), change.employment_type, tuple(change.work_days or ())))
    return history


def load_school_employment(school, personnel_type=None):
    if personnel_type and not has_employment_status(personnel_type, school.code):
        return {}
    staff = Staff.objects.filter(school=school)
    if personnel_type:
        staff = staff.filter(personnel_type=personnel_type)
    return load_employment(staff)


def load_report_employment(report):
    """Statuts d'emploi applicables au relevé (aucun pour l'Administration et les chauffeurs)."""
    if not has_employment_status(report.personnel_type, report.school.code):
        return {}
    return load_school_employment(report.school, report.personnel_type)


def serialize_change(change):
    return {
        'id': change.pk,
        'employment': change.employment_type,
        'workDays': list(change.work_days or []),
        'effectiveFrom': change.effective_from.isoformat(),
        'source': change.source,
        'comment': change.comment,
        'changedBy': (change.changed_by.get_full_name() or change.changed_by.get_username()) if change.changed_by else '',
        'changedAt': change.changed_at.isoformat(),
    }


def set_employment(staff, employment, effective_from, user=None, comment='', source='manual', work_days=None,
                   replace_history=False):
    """Enregistre un statut (et les jours d'un permanent) a partir d'une date.

    Met a jour le statut actuel du collaborateur. Un second changement le
    meme jour remplace le premier. Un vacataire n'a pas de jours contractuels.

    replace_history : correction (« ses jours etaient faux ») et non changement
    de contrat. Le nouveau statut remplace tout l'historique : il s'applique
    a tous les mois, passes compris. Il prend la date du plus ancien statut
    connu ; les anciennes lignes sont resumees dans son commentaire (trace).
    """
    if employment not in EMPLOYMENT_TYPES:
        raise ValueError('Statut invalide : permanent ou vacataire.')
    days = list(clean_work_days(work_days)) if employment == PERMANENT else []
    # Saisie DRH : un permanent vient ses jours coches. (Le fichier des grades,
    # lui, ne donne pas les jours : le permanent reste juge en vacataire
    # tant qu'ils ne sont pas coches.)
    if employment == PERMANENT and not days and source == 'manual':
        raise ValueError('Cochez au moins un jour de présence pour un permanent.')
    with transaction.atomic():
        if replace_history:
            previous = list(staff.employment_changes.order_by('effective_from', 'changed_at'))
            if previous:
                effective_from = previous[0].effective_from
                trace = ' ; '.join(
                    f"{item.effective_from.isoformat()} {item.employment_type}"
                    f"{' ' + ','.join(item.work_days) if item.work_days else ''}" for item in previous)
                comment = f"{comment} [Correction, remplace : {trace}]".strip()
                staff.employment_changes.exclude(effective_from=effective_from).delete()
        change, _ = StaffEmploymentChange.objects.update_or_create(
            staff=staff, effective_from=effective_from,
            defaults={'employment_type': employment, 'work_days': days, 'source': source,
                      'comment': comment[:300], 'changed_by': user},
        )
        latest = staff.employment_changes.order_by('-effective_from', '-changed_at').first()
        current = (latest.employment_type, list(latest.work_days or [])) if latest else (VACATAIRE, [])
        if (staff.employment_type, list(staff.work_days or [])) != current:
            staff.employment_type, staff.work_days = current
            staff.save(update_fields=['employment_type', 'work_days'])
    return change


def _shared_words(a, b):
    """Mots de a retrouves dans b (orthographes approchantes acceptees)."""
    return sum(1 for word in a if any(_same_word(word, other) for other in b))


def match_staff(name, staff_list):
    """Collaborateur de l'ecole designe par un nom du fichier des grades.

    Le fichier ecrit « Ngantcha Chamba Alain », la pointeuse « NGANTCHA ALAIN » :
    au moins deux mots communs (dans les deux sens), ou nom identique.
    Plusieurs candidats : le plus de mots communs l'emporte, sinon ambigu (None).
    """
    words = norm_name(re.sub(r'^(mrs?|mme|mlle|dr|m)\.?\s+', '', str(name or '').strip(), flags=re.IGNORECASE)).split()
    if not words:
        return None, []
    scored = []
    for person in staff_list:
        other = norm_name(person.name).split()
        if words == other:
            return person, [person]
        score = min(_shared_words(words, other), _shared_words(other, words))
        if score >= 2:
            scored.append((score, person))
    if not scored:
        return None, []
    scored.sort(key=lambda item: -item[0])
    best = [person for score, person in scored if score == scored[0][0]]
    return (best[0] if len(best) == 1 else None), [person for _, person in scored]


def parse_grade_rows(rows):
    """Lignes du fichier des grades -> [{name, role, subject, employment, line}].

    Colonnes attendues : Nom | Fonction | Matiere | Perm/Vac (en-tete facultatif).
    La colonne du statut est reperee par sa valeur ; les lignes sans statut
    reconnaissable (en-tete, lignes vides) sont ignorees.
    """
    entries = []
    for line, row in enumerate(rows, start=1):
        cells = [str(cell or '').strip() for cell in (row if isinstance(row, list) else [])]
        status_index = next((index for index, cell in enumerate(cells) if index > 0 and parse_employment(cell)), None)
        if status_index is None or not cells[0]:
            continue
        middle = cells[1:status_index]
        entries.append({
            'line': line,
            'name': cells[0],
            'role': middle[0] if len(middle) >= 1 else '',
            'subject': middle[1] if len(middle) >= 2 else '',
            'employment': parse_employment(cells[status_index]),
        })
    return entries


def import_grades(school, rows, user=None, personnel_type='collaborator'):
    """Applique le fichier des grades aux collaborateurs de l'ecole.

    Le statut importe vaut depuis toujours (IMPORT_EFFECTIVE_FROM) sauf si la
    DRH a deja saisi un changement : on ne l'ecrase pas, on le signale.
    """
    entries = parse_grade_rows(rows)
    staff_list = list(Staff.objects.filter(
        school=school, is_active=True, is_hidden=False, personnel_type=personnel_type,
    ))
    # Collaborateurs dont la DRH a deja saisi le statut : lus en une requete.
    manual = set(StaffEmploymentChange.objects.filter(staff__in=staff_list, source='manual').values_list('staff_id', flat=True))
    applied, unchanged, unmatched, ambiguous, kept = [], [], [], [], []
    seen = set()
    # Tout ou rien : une erreur en cours de fichier n'en applique pas la moitie.
    with transaction.atomic():
        _apply_grades(entries, staff_list, manual, user, applied, unchanged, unmatched, ambiguous, kept, seen)
    return {
        'entries': len(entries),
        'applied': applied,
        'unchanged': unchanged,
        'keptManual': kept,
        'unmatched': unmatched,
        'ambiguous': ambiguous,
    }


def _apply_grades(entries, staff_list, manual, user, applied, unchanged, unmatched, ambiguous, kept, seen):
    for entry in entries:
        person, candidates = match_staff(entry['name'], staff_list)
        if person is None:
            target = ambiguous if candidates else unmatched
            target.append({**entry, 'candidates': [{'code': item.staff_code, 'name': item.name} for item in candidates]})
            continue
        if person.pk in seen:
            ambiguous.append({**entry, 'candidates': [{'code': person.staff_code, 'name': person.name}]})
            continue
        seen.add(person.pk)
        item = {**entry, 'staffCode': person.staff_code, 'staffName': person.name}
        if person.pk in manual:
            kept.append({**item, 'current': person.employment_type})
            continue
        if person.employment_type == entry['employment']:
            unchanged.append(item)
        else:
            applied.append({**item, 'previous': person.employment_type})
        set_employment(person, entry['employment'], IMPORT_EFFECTIVE_FROM, user=user, comment='Fichier des grades', source='import')
        if entry['subject'] and not person.subject:
            person.subject = entry['subject'][:120]
            person.save(update_fields=['subject'])
