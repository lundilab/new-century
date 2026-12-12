"""Analyse d'un releve croise avec l'emploi du temps.

- Absence : aucun scan un jour ou le collaborateur a cours
  (lundi.xlsx ... samedi.xlsx).
- Retard : premier scan apres le seuil de ponctualite.
- Jours sans cours : pointages informatifs, jamais une absence.
- Evolution journaliere : seuls les jours jusqu'a la date limite
  (evaluation_cutoff) sont evalues ; les suivants sont « a venir ».

Correspondance par le nom normalise (sans accents/casse), puis par mots :
la pointeuse donne le nom complet (« NGUM GODLOVE MKONG »), l'EDT un nom
court parfois mal orthographie (« NGUM GODLOVE »).
"""
import logging
import re
import unicodedata
from datetime import datetime
from difflib import SequenceMatcher
from zoneinfo import ZoneInfo

from django.db.models import Q

logger = logging.getLogger(__name__)

SCHOOL_TZ = ZoneInfo("Africa/Dakar")

# Décisions qui RÉGULARISENT une irrégularité (2026-12-01) : justifiée, excusée,
# ou « erreur : présent à l'heure ». Une irrégularité régularisée n'apparaît plus
# dans les rapports, compteurs et listes d'irréguliers d'aucun module ; elle reste
# visible dans le module Irrégularités (journal des décisions).
REGULARIZED_STATUSES = frozenset({"JUSTIFIED", "EXCUSED", "PRESENT"})


def is_regularized(status):
    return status in REGULARIZED_STATUSES


DAY_FILE_BY_WEEKDAY = {
    0: "lundi", 1: "mardi", 2: "mercredi",
    3: "jeudi", 4: "vendredi", 5: "samedi",
}


def norm_name(value):
    text = unicodedata.normalize("NFKD", str(value or ""))
    # Retire les accents ; toute autre ponctuation (’ ' -) devient un espace.
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = re.sub(r"[^a-z0-9]+", " ", text.lower())
    return re.sub(r"\s+", " ", text).strip()


def inactive_staff_codes(school):
    from .models import Staff
    from .schools import canonical_school_code

    school_code = canonical_school_code(school.code if hasattr(school, 'code') else school or '')
    if not school_code:
        return set()
    return set(Staff.objects.filter(school__code=school_code).filter(
        Q(is_active=False) | Q(is_hidden=True),
    ).values_list('staff_code', flat=True))


def visible_report_rows(rows, school):
    """Masque les lignes des personnes désactivées sans modifier les relevés historiques."""
    inactive_codes = inactive_staff_codes(school)
    return [row for row in rows or [] if row.get('code') not in inactive_codes]


def teacher_names(cell_text):
    """Noms d'enseignants d'une case : 'MATHS (NGANTCHA ALAIN)'.

    Co-enseignement « (BAH AND TANYI) », « (A & B) », « (A / B) » : deux noms.
    """
    names = set()
    for chunk in re.findall(r"\(([^)]*)\)", str(cell_text or "")):
        for part in re.split(r"\s+(?:and|et)\s+|[&/,]", chunk, flags=re.IGNORECASE):
            cleaned = re.sub(r"[^A-Za-z\s\-']", " ", part)
            cleaned = re.sub(r"\s+", " ", cleaned).strip()
            if len(cleaned) >= 3:
                names.add(norm_name(cleaned))
    return names


def _same_word(a, b):
    """Mots equivalents : identiques, prefixe (STEPH/STEPHEN) ou faute legere."""
    if a == b:
        return True
    if len(a) < 4 or len(b) < 4:
        return False
    if a.startswith(b) or b.startswith(a):
        return True
    # Rejet rapide : un ratio >= 0.8 exige des longueurs proches (min/max >= 2/3).
    if 3 * min(len(a), len(b)) < 2 * max(len(a), len(b)):
        return False
    matcher = SequenceMatcher(None, a, b)
    return matcher.real_quick_ratio() >= 0.8 and matcher.quick_ratio() >= 0.8 and matcher.ratio() >= 0.8


def match_timetable_names(staff_names, index):
    return _match_timetable_names(staff_names, index)


# Force d'une correspondance de mot (nom EDT -> nom de la pointeuse).
EXACT, PREFIX, FUZZY = 3, 2, 1
# Mot EDT trop court pour etre rapproche (ex. « a », « jr »).
MIN_WORD = 3


def _word_quality(word, other, reserved=frozenset()):
    """EXACT, PREFIX (debut de mot, 3 lettres mini : TAME/TAMEH, GUI/GUIBOCK),
    FUZZY (faute legere : COLINS/COLLINS) ou 0.

    reserved : mots ecrits tels quels ailleurs dans l'EDT. « NGU » n'est pas
    un debut de « NGUM » si l'EDT ecrit aussi « NGUM GODLOVE » : c'est un autre
    enseignant.
    """
    if word == other:
        return EXACT
    if min(len(word), len(other)) >= MIN_WORD and (other.startswith(word) or word.startswith(other)):
        # Mot de la pointeuse plus long et ecrit tel quel ailleurs dans l'EDT : autre personne.
        return 0 if len(other) > len(word) and other in reserved else PREFIX
    return FUZZY if _same_word(word, other) else 0


def _name_score(tt_words, staff_words, reserved=frozenset()):
    """Score d'un nom EDT pour un collaborateur ; 0 si un mot EDT est introuvable.

    Recherche exhaustive : chaque mot EDT est compare a tous les mots du nom
    complet de la pointeuse. Un nom EDT court (un seul mot de moins de 5
    lettres : BAH, KUM, NGU, TANG) n'accepte que l'exact ou le debut de mot.
    """
    if any(len(word) < MIN_WORD for word in tt_words):
        return 0
    single_short = len(tt_words) == 1 and len(tt_words[0]) < 5
    total = 0
    for word in tt_words:
        best = max((_word_quality(word, other, reserved) for other in staff_words), default=0)
        if not best or (single_short and best == FUZZY):
            return 0
        total += best
    return total


def _match_timetable_names(staff_names, index):
    """{nom normalise du releve: [noms EDT]}.

    Pour chaque nom de l'EDT, tous les collaborateurs de la pointeuse sont
    notes (_name_score) ; le meilleur score l'emporte. Egalite : le nom EDT
    n'est attribue a personne (mieux vaut ne rien conclure que declarer absent
    la mauvaise personne), sauf a celui qui porte exactement ce nom.
    Plusieurs orthographes EDT d'une meme personne sont fusionnees.
    """
    keys = [norm_name(name) for name in staff_names]
    words = {key: key.split() for key in keys}
    reserved = frozenset(word for tt_name in index for word in tt_name.split())
    result = {key: set() for key in keys}
    for tt_name in index:
        if tt_name in result:
            result[tt_name].add(tt_name)
            continue
        tt_words = tt_name.split()
        scored = [(score, key) for key in result if (score := _name_score(tt_words, words[key], reserved))]
        if not scored:
            continue
        best = max(score for score, _ in scored)
        winners = [key for score, key in scored if score == best]
        if len(winners) == 1:
            result[winners[0]].add(tt_name)
    return {key: sorted(found) for key, found in result.items()}


def _suggests(word, staff_words):
    """Mot EDT assez long retrouve : exact / debut (4 lettres), faute legere (5 lettres)."""
    best = max((_word_quality(word, other) for other in staff_words), default=0)
    if len(word) >= 4 and best >= PREFIX:
        return True
    # Faute legere : deux mots d'au moins 5 lettres (« bong » n'evoque pas « besong »).
    return len(word) >= 5 and any(len(other) >= 5 and _word_quality(word, other) == FUZZY for other in staff_words)


def timetable_suggestions(staff_names, index, matches):
    """Noms EDT sans titulaire -> collaborateurs possibles (a verifier).

    Un mot EDT retrouve exactement, en debut de mot ou avec une faute legere
    (ex. « tabe colins » -> TABE OTTO AKEM, TABI COLLINS ASHU).
    """
    claimed = {tt_name for found in matches.values() for tt_name in found}
    names = {norm_name(name): name for name in staff_names}
    suggestions = {}
    for tt_name in index:
        if tt_name in claimed:
            continue
        found = []
        for key, name in names.items():
            staff_words = key.split()
            if any(_suggests(word, staff_words) for word in tt_name.split()) or _name_score(tt_name.split(), staff_words):
                found.append(name)
        if found:
            suggestions[tt_name] = sorted(found)[:5]
    return suggestions


def lesson_count(index, tt_name):
    return sum(len(lessons) for lessons in index.get(tt_name, {}).values())


def name_match_report(rows, index):
    """Rapprochement pointeuse <-> EDT, pour verification par la DRH.

    rows : [{code, name}] du releve. Quatre listes :
      matched     : personne de la pointeuse retrouvee dans l'EDT (orthographes EDT) ;
      probable    : nom EDT sans titulaire mais proche d'un nom de la pointeuse (a confirmer) ;
      missing     : nom EDT absent de la pointeuse (aucun pointage possible) ;
      noTimetable : personne de la pointeuse sans aucun cours a l'EDT.
    """
    names = [row.get("name", "") for row in rows]
    matches = match_timetable_names(names, index)
    suggestions = timetable_suggestions(names, index, matches)
    claimed = {tt_name for found in matches.values() for tt_name in found}
    matched, no_timetable = [], []
    for row in rows:
        found = matches.get(norm_name(row.get("name", "")), [])
        item = {"code": row.get("code", ""), "name": row.get("name", "")}
        if found:
            matched.append({**item, "timetableNames": found, "lessons": sum(lesson_count(index, name) for name in found)})
        else:
            no_timetable.append(item)
    unclaimed = sorted(tt_name for tt_name in index if tt_name not in claimed)
    return {
        "matched": matched,
        "probable": [{"timetableName": tt_name, "lessons": lesson_count(index, tt_name), "candidates": suggestions[tt_name]}
                     for tt_name in unclaimed if tt_name in suggestions],
        "missing": [{"timetableName": tt_name, "lessons": lesson_count(index, tt_name)}
                    for tt_name in unclaimed if tt_name not in suggestions],
        "noTimetable": no_timetable,
    }


def today_local():
    return datetime.now(SCHOOL_TZ).date()


def evaluation_cutoff(rows, today=None):
    """Dernier jour evaluable d'un releve (ISO), ou None si aucun pointage.

    = dernier jour ou le fichier contient au moins un pointage, sans
    depasser aujourd'hui. Les pointages du jour courant sont pris en compte,
    mais les personnes sans pointage ce jour-la ne sont pas declarees absentes
    tant que la journee n'est pas terminee.
    """
    today = today or today_local()
    last = max(
        (day.get("date", "") for row in rows for day in row.get("days", [])
         if day.get("scans") or day.get("firstScan")),
        default=None,
    )
    if not last:
        return None
    return min(last, today.isoformat())


def build_timetable_index(school=None, personnel_type=None):
    """{nom: {jour: [{time, subject, class}]}} — cases de cours de l'EDT de l'ecole.

    Collaborateurs : les noms EDT qui designent une personne de la pointeuse
    Administration de la meme ecole (et aucun collaborateur) sont retires.
    Un agent administratif qui donne des cours n'est pas un collaborateur :
    il reste suivi dans sa categorie, chaque jour ouvre.
    """
    index = _read_timetable_index(school, personnel_type)
    if index and school and personnel_type == "collaborator":
        index = _without_administration(school, index)
    return index


def administration_timetable_names(school, index):
    """Noms EDT (cles de index) portes par l'administration de l'ecole."""
    from .models import Staff

    def names(personnel_type):
        return list(Staff.objects.filter(
            school__code=school, personnel_type=personnel_type, is_active=True, is_hidden=False,
        )
                    .values_list("name", flat=True))

    administration = names("administration")
    if not administration:
        return set()
    admin_keys = {key for keys in match_timetable_names(administration, index).values() for key in keys}
    # Un nom EDT qui correspond aussi a un collaborateur pointe reste au collaborateur.
    collaborator_keys = {key for keys in match_timetable_names(names("collaborator"), index).values() for key in keys}
    return admin_keys - collaborator_keys


def _without_administration(school, index):
    removed = administration_timetable_names(school, index)
    return {name: days for name, days in index.items() if name not in removed} if removed else index


def _read_timetable_index(school=None, personnel_type=None):
    from . import timetable as tt

    index = {}
    for day_key, _label, _english in tt.DAY_FILES:
        try:
            grid = tt.read_day_grid(day_key, school, personnel_type)
        except FileNotFoundError:
            continue
        for slot in grid["slots"]:
            if slot["kind"] != "course":
                continue
            for class_code, text in slot["cells"].items():
                if not text:
                    continue
                first_line = str(text).split("\n")[0].strip()
                # « MATHS (NGANTCHA ALAIN) » sur une ligne : la matiere est « MATHS ».
                subject = re.sub(r"\([^)]*\)", "", first_line).strip() or first_line
                for name in teacher_names(text):
                    index.setdefault(name, {}).setdefault(day_key, []).append(
                        {"time": slot["time"], "subject": subject, "class": class_code})
    return index


def _minutes(scan):
    try:
        parsed = datetime.strptime(scan, "%H:%M")
    except (TypeError, ValueError):
        return None
    return parsed.hour * 60 + parsed.minute


def slot_bounds(time_label):
    """« 7:30 - 8:15 » -> (450, 495) ; (None, None) si illisible."""
    parts = re.split(r"\s*[-–]\s*", str(time_label or ""), maxsplit=1)
    start = _minutes(parts[0].strip()) if parts and parts[0].strip() else None
    end = _minutes(parts[1].strip()) if len(parts) > 1 else None
    return start, end


def lessons_for_day(index, names, day_key):
    """Cours d'un enseignant (toutes ses orthographes EDT) tries par heure."""
    if not day_key:
        return []
    lessons = [lesson for name in names for lesson in index.get(name, {}).get(day_key, [])]
    lessons.sort(key=lambda lesson: slot_bounds(lesson["time"])[0] or 0)
    return lessons


def _clock(minutes):
    return f"{minutes // 60:02d}:{minutes % 60:02d}" if minutes is not None else None


PERMANENT = "permanent"
VACATAIRE = "vacataire"
# Double badge (« 11:21 / 11:22 ») : pointages a moins de 5 min fusionnes.
DUPLICATE_SCAN_MINUTES = 5


def scan_intervals(scans):
    """Pointages lus par passage -> presences [(entree, sortie|None)].

    Permanent hors de ses jours : les pointages se lisent par paires, un
    nombre impair laisse la derniere sortie inconnue.
    """
    minutes = []
    for scan in scans or []:
        value = _minutes(scan)
        if value is None:
            continue
        if minutes and value - minutes[-1] < DUPLICATE_SCAN_MINUTES:
            continue
        minutes.append(value)
    return [(minutes[i], minutes[i + 1] if i + 1 < len(minutes) else None) for i in range(0, len(minutes), 2)]


def _lesson_range(lesson):
    start, end = slot_bounds(lesson["time"])
    if start is None:
        return None
    return start, end if end is not None and end > start else start + 45


def _merged(ranges):
    merged = []
    for start, end in sorted(ranges):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def overtime_minutes(intervals, lessons):
    """Temps pointe (passages complets) en dehors des cours de l'EDT."""
    ranges = _merged([item for item in map(_lesson_range, lessons) if item])
    total = 0
    for start, end in intervals:
        if end is None:
            continue
        inside = sum(max(0, min(end, b) - max(start, a)) for a, b in ranges)
        total += end - start - inside
    return total


def _evaluate_off_contract_day(scans, lessons, result):
    """Un permanent n'est pas tenu d'assister aux cours hors jours contractuels."""
    intervals = scan_intervals(scans)
    result["expected"] = False
    result["lessons"] = []
    result["firstLesson"] = ""
    result["mode"] = "off_contract"
    if intervals:
        result["overtimeMinutes"] = overtime_minutes(intervals, lessons)
    result["status"] = "EXTRA" if intervals else "OFF"
    return result


class LessonGrace(int):
    """Délai de grâce (minutes) qui porte aussi les règles d'arrivée des
    enseignants avec emploi du temps (décision du 2026-12-01) :

    - lead : VACATAIRES, arrivée attendue N minutes avant leur 1er cours ;
    - permanent_start : PERMANENTS, heure d'arrivée fixe (minutes depuis
      minuit, ex. 430 = 07:10) au lieu du début du 1er cours ; None = cours.

    Reste un int partout ailleurs (présence journalière, JSON, comparaisons).
    """

    def __new__(cls, value=0, lead=0, permanent_start=None):
        grace = super().__new__(cls, int(value or 0))
        grace.lead = int(lead or 0)
        grace.permanent_start = permanent_start
        return grace


def lesson_lead(grace_minutes):
    """Avance avant le cours : vacataires seulement."""
    return getattr(grace_minutes, 'lead', 0) or 0


def permanent_start(grace_minutes):
    """Heure fixe d'arrivée des permanents (minutes), ou None."""
    return getattr(grace_minutes, 'permanent_start', None)


def _evaluate_vacataire_day(scans, lessons, grace_minutes, result):
    """Vacataire : présence et retard évalués sur la journée de cours."""
    valid_lessons = [(lesson, _lesson_range(lesson)) for lesson in lessons]
    valid_lessons = [(lesson, bounds) for lesson, bounds in valid_lessons if bounds]
    result["expected"] = bool(valid_lessons)
    if not valid_lessons:
        result["status"] = "EXTRA" if scans else "OFF"
        return result
    if not scans:
        result["status"] = "ABSENT"
        result["missedLessons"] = len(valid_lessons)
        result["lessons"] = [
            {"time": lesson["time"], "class": lesson.get("class", ""), "subject": lesson.get("subject", ""),
             "result": "missed", "lateMinutes": 0, "minutes": bounds[1] - bounds[0]}
            for lesson, bounds in valid_lessons
        ]
        return result

    first = _minutes(scans[0])
    first_lesson = min(valid_lessons, key=lambda item: item[1][0])
    # Arrivée attendue : début du 1er cours, moins l'avance réglée (0 par défaut).
    expected = first_lesson[1][0] - lesson_lead(grace_minutes)
    late_minutes = max(0, first - expected) if first is not None else 0
    is_late = first is not None and first > expected + grace_minutes
    result["expectedArrival"] = _clock(expected) if lesson_lead(grace_minutes) else None
    result["status"] = "LATE" if is_late else "PRESENT"
    result["lateMinutes"] = late_minutes if is_late else 0
    result["firstLesson"] = first_lesson[0]["time"]
    result["lessons"] = [
        {"time": lesson["time"], "class": lesson.get("class", ""), "subject": lesson.get("subject", ""),
         "result": "late" if is_late and lesson is first_lesson[0] else "ok",
         "lateMinutes": late_minutes if is_late and lesson is first_lesson[0] else 0,
         "minutes": bounds[1] - bounds[0]}
        for lesson, bounds in valid_lessons
    ]
    return result


# Personnel sans emploi du temps (regles du 2026-11-02 et du 2026-11-17) : la
# pointeuse fait foi. Pas d'EDT pour l'Administration, les chauffeurs et le
# service d'entretien, ni pour les collaborateurs de NCBS et NCIIBS (NC2BS).
DAILY_PRESENCE_TYPES = frozenset({"aide", "administration", "driver", "cleaning"})
NO_TIMETABLE_SCHOOLS = frozenset({"NCBS", "NCIIBS"})
DAILY_PRESENCE_WEEKDAYS = frozenset(range(5))  # lundi -> vendredi
# Categories ou un « vacataire » (appele « vacant ») n'a pas de jours imposes :
# jamais absent, seuls ses pointages incomplets sont signales.
FREE_VACANT_TYPES = frozenset({"cleaning"})


class DailyRule(str):
    """Heure d'arrivee attendue (« HH:MM ») du personnel sans EDT.

    Reste une chaine (affichee, comparee, serialisee comme avant) ; porte en
    plus la regle du statut « vacataire / vacant » de la categorie.
    """

    vacant_free = False

    def __new__(cls, value, vacant_free=False):
        rule = super().__new__(cls, value)
        rule.vacant_free = vacant_free
        return rule

    def __reduce__(self):
        return (DailyRule, (str(self), self.vacant_free))


def daily_start_for(personnel_type, policy, school=None):
    """Regle « sans emploi du temps » d'une categorie d'une ecole, ou None.

    None : collaborateurs d'une ecole avec EDT (NCIL, NCILII), juges sur leurs
    cours. Sinon l'heure de debut de journee de la politique de ponctualite
    (retard = arrivee apres cette heure + delai de grace), et pour chaque
    personne (evaluate_staff_day) :
    - permanent : attendu ses jours coches par la DRH ;
    - vacataire (collaborateurs), aides, Administration, chauffeurs : lundi -> vendredi ;
    - vacant du service d'entretien : jamais absent, controle s'il pointe.
    """
    from .schools import canonical_school_code

    no_timetable = personnel_type in DAILY_PRESENCE_TYPES or (
        personnel_type == "collaborator" and canonical_school_code(school or "") in NO_TIMETABLE_SCHOOLS
    )
    if not no_timetable:
        return None
    vacant_free = (
        personnel_type in FREE_VACANT_TYPES
        and canonical_school_code(school or "") not in NO_TIMETABLE_SCHOOLS
    )
    return DailyRule(policy.standard_start.strftime("%H:%M"), vacant_free=vacant_free)


def evaluate_daily_presence(scans, weekday, start, grace_minutes=10, expected=None, employment="", contract_day=None):
    """Journee du personnel sans emploi du temps.

    expected : None = attendu du lundi au vendredi ; True / False impose le
    jour (permanent : ses jours coches ; vacant : jamais attendu).
    - jour non attendu : EXTRA s'il a pointe, OFF sinon (un vacant qui pointe
      une seule fois reste signale : oubli de pointage) ;
    - aucun pointage : ABSENT ;
    - arrivee apres start + grace : LATE (retard compte depuis start) ;
    - une seule presence sans sortie : oubli de pointage (depart inconnu).
    """
    intervals = scan_intervals(scans)
    first = intervals[0][0] if intervals else None
    last = next((end for _start, end in reversed(intervals) if end is not None), None)
    result = {
        "status": "OFF", "lessons": [], "lateMinutes": 0, "missedLessons": 0,
        "earlyLeaveMinutes": 0, "missingPunch": False, "overtimeMinutes": 0,
        "firstLesson": start, "firstScan": _clock(first), "lastScan": _clock(last),
        "employment": employment or "", "contractDay": contract_day,
        "expected": weekday in DAILY_PRESENCE_WEEKDAYS if expected is None else expected, "mode": "daily",
    }
    if not result["expected"]:
        result["status"] = "EXTRA" if intervals else "OFF"
        # Vacant (jamais attendu) : venu mais sans heure de depart.
        result["missingPunch"] = bool(intervals) and last is None and expected is False and contract_day is None
        return result
    if first is None:
        result["status"] = "ABSENT"
        return result
    start_minutes = _minutes(start)
    if start_minutes is not None and first > start_minutes + grace_minutes:
        result["status"] = "LATE"
        result["lateMinutes"] = first - start_minutes
    else:
        result["status"] = "PRESENT"
    result["missingPunch"] = last is None
    return result


def evaluate_day(scans, lessons, grace_minutes=10, employment="", contract_day=None):
    """Evalue une journee selon le statut du collaborateur.

    - Vacataire : presence / absence et retard a l'echelle de la journee.
    - Permanent, jour contractuel (contract_day=True) : il pointe a l'arrivee
      et au depart ; regle « permanent » ci-dessous. Sans cours a l'EDT, il
      doit quand meme venir : ABSENT sans pointage, PRESENT sinon.
    - Permanent hors de ses jours (contract_day=False) : aucune présence n'est
      exigée, même s'il a des cours à l'EDT ; les pointages complets peuvent
      compter en heures supplémentaires.
    - Permanent sans jours saisis (contract_day=None) ou statut non renseigne :
      regle « permanent », jamais absent un jour sans cours.

    Regle « permanent » : arrivee = premier pointage, depart = dernier.
    Pour chaque cours :
    - ok      arrive au plus tard debut + delai de grace, et pas parti avant le debut
    - late    arrive pendant le cours, au-dela du delai de grace
    - missed  arrive apres la fin du cours, ou parti avant son debut
    Vacataire : ABSENT sans pointage sur un jour de cours, LATE si la premiere
    arrivee depasse le debut du premier cours + grace, PRESENT sinon.
    Permanent : ABSENT (aucun pointage ou tous les cours manques), LATE (apres
    debut du 1er cours + grace), PRESENT sinon. Indicateurs : depart anticipe
    (avant la fin du dernier cours), oubli de pointage (un seul passage :
    un pointage, ou un double badge de quelques minutes sans heure de fin).
    """
    scans = scans or []
    # Un seul passage (un pointage, ou un double badge de quelques minutes :
    # 07:29 / 07:30) : l'arrivee est connue, pas le depart (oubli de pointage).
    passages = scan_intervals(scans)
    single_passage = len(passages) == 1 and passages[0][1] is None
    first = _minutes(scans[0]) if scans else None
    last = _minutes(scans[-1]) if len(scans) > 1 and not single_passage else None
    result = {
        "status": "OFF", "lessons": [], "lateMinutes": 0, "missedLessons": 0,
        "earlyLeaveMinutes": 0, "missingPunch": False, "overtimeMinutes": 0,
        "firstLesson": lessons[0]["time"] if lessons and contract_day is not False else "",
        "firstScan": _clock(first), "lastScan": _clock(last),
        "employment": employment or "", "contractDay": contract_day,
        # Hors jours contractuels, l'EDT ne rend pas la présence obligatoire.
        "expected": bool(lessons),
        "mode": "day",
    }
    if employment == VACATAIRE:
        return _evaluate_vacataire_day(scans, lessons, grace_minutes, result)
    if employment == PERMANENT and contract_day is False:
        return _evaluate_off_contract_day(scans, lessons, result)
    if not lessons:
        if employment == PERMANENT and contract_day:
            result["expected"] = True
            result["status"] = "PRESENT" if scans else "ABSENT"
            result["missingPunch"] = bool(scans) and single_passage
        else:
            result["status"] = "EXTRA" if scans else "OFF"
        return result
    for lesson in lessons:
        start, end = slot_bounds(lesson["time"])
        if start is None:
            continue
        end = end if end is not None and end > start else start + 45
        late = 0
        if first is None or first >= end or (last is not None and last <= start):
            outcome = "missed"
        elif first > start + grace_minutes:
            outcome, late = "late", first - start
        else:
            outcome = "ok"
        result["lessons"].append({
            "time": lesson["time"], "class": lesson.get("class", ""), "subject": lesson.get("subject", ""),
            "result": outcome, "lateMinutes": late, "minutes": end - start,
        })
    evaluated = result["lessons"]
    result["missedLessons"] = sum(1 for lesson in evaluated if lesson["result"] == "missed")
    if first is None or (evaluated and result["missedLessons"] == len(evaluated)):
        result["status"] = "ABSENT"
        return result
    first_start = slot_bounds(evaluated[0]["time"])[0] if evaluated else None
    # Permanent sur un jour contractuel : heure fixe d'arrivée si elle est réglée.
    if first_start is not None and employment == PERMANENT and permanent_start(grace_minutes) is not None:
        first_start = permanent_start(grace_minutes)
        result["expectedArrival"] = _clock(first_start)
    if first_start is not None and first > first_start + grace_minutes:
        result["status"] = "LATE"
        result["lateMinutes"] = first - first_start
    else:
        result["status"] = "PRESENT"
    if single_passage:
        result["missingPunch"] = True
    elif evaluated:
        last_start, last_end = slot_bounds(evaluated[-1]["time"])
        last_end = last_end if last_end is not None and last_start is not None and last_end > last_start else (last_start or 0) + 45
        if last is not None and last < last_end:
            result["earlyLeaveMinutes"] = last_end - last
    return result


def session_counts(evaluation, correction_status=None):
    """Seances (cours de l'EDT) d'un jour : a l'heure, en retard, manquees.

    Correction de la DRH : justifie / excuse = seances non comptees,
    « Absent » = toutes manquees, « Present » = toutes a l'heure.
    """
    lessons = evaluation.get("lessons") or []
    if correction_status in ("JUSTIFIED", "EXCUSED") or not lessons:
        return {"sessions": 0, "onTimeSessions": 0, "lateSessions": 0, "missedSessions": 0}
    if correction_status == "ABSENT":
        results = ["missed"] * len(lessons)
    elif correction_status == "PRESENT":
        results = ["ok"] * len(lessons)
    else:
        results = [lesson["result"] for lesson in lessons]
    return {
        "sessions": len(results),
        "onTimeSessions": results.count("ok"),
        "lateSessions": results.count("late"),
        "missedSessions": results.count("missed"),
    }


def session_punctuality_rate(counts):
    """Seances a l'heure / seances assurees (a l'heure + en retard) ; None sans seance assuree."""
    held = counts.get("onTimeSessions", 0) + counts.get("lateSessions", 0)
    return round(counts.get("onTimeSessions", 0) / held * 100, 1) if held else None


def _duration(minutes):
    return f"{minutes // 60}h{minutes % 60:02d}" if minutes >= 60 else f"{minutes} min"


def irregularities_for_day(code, name, date_value, weekday, day_key, evaluation):
    """Irregularites d'un jour evalue : absence, cours manque, retard, depart anticipe, oubli."""
    base = {
        "staffCode": code, "staffName": name, "date": date_value, "weekday": weekday,
        "expected": evaluation["firstLesson"], "firstScan": evaluation["firstScan"],
        "lastScan": evaluation["lastScan"], "lessons": len(evaluation["lessons"]),
        "missedLessons": evaluation["missedLessons"], "hasCourse": bool(evaluation["lessons"]),
        "employment": evaluation.get("employment", ""),
    }
    if evaluation.get("status") == "UPCOMING":
        return []
    if evaluation.get("inProgress"):
        # Journee en cours : seul un retard deja constate est une irregularite.
        items = (_daily_irregularities(base, day_key, evaluation) if evaluation.get("mode") == "daily"
                 else _lesson_irregularities(base, day_key, evaluation))
        return [item for item in items if item["status"] == "LATE"]
    if evaluation.get("mode") == "daily":
        return _daily_irregularities(base, day_key, evaluation)
    return _lesson_irregularities(base, day_key, evaluation)


def _lesson_irregularities(base, day_key, evaluation):
    """Irregularites d'un jour juge sur l'emploi du temps (ou le contrat)."""
    by_lesson = evaluation.get("mode") == "lessons"
    who = "Vacataire" if evaluation.get("employment") == VACATAIRE else "Hors jours contractuels"
    items = []
    if evaluation["status"] == "ABSENT":
        if not evaluation["lessons"]:
            reason = f"Absent — jour contractuel ({day_key}), aucun pointage."
        elif not evaluation["firstScan"]:
            reason = (f"{who} : absent à ses {len(evaluation['lessons'])} cours ({day_key})." if by_lesson
                      else f"Absent — cours attendu ({evaluation['firstLesson']}, {day_key}).")
        else:
            reason = f"Absent à ses {len(evaluation['lessons'])} cours (pointage {evaluation['firstScan']}, hors horaires de cours)."
        items.append({**base, "status": "ABSENT", "minutes": 0, "reason": reason})
        return items
    if by_lesson:
        for lesson in evaluation["lessons"]:
            if lesson["result"] == "missed":
                place = ", ".join(part for part in (lesson.get("class"), lesson.get("subject")) if part)
                items.append({**base, "status": "MISSED_LESSON", "minutes": lesson.get("minutes", 0),
                              "lessonTime": lesson["time"],
                              "reason": f"{who} : absent au cours de {lesson['time']}{f' ({place})' if place else ''}."})
        if evaluation["missingPunch"]:
            items.append({**base, "status": "MISSING_PUNCH", "minutes": 0,
                          "reason": "Hors jours contractuels : une sortie manque, heures supplémentaires non comptées."})
        return items
    if evaluation["status"] == "LATE":
        missed = f", {evaluation['missedLessons']} cours manqué(s)" if evaluation["missedLessons"] else ""
        items.append({**base, "status": "LATE", "minutes": evaluation["lateMinutes"],
                      "reason": f"Retard de {_duration(evaluation['lateMinutes'])} (arrivée {evaluation['firstScan']}, "
                                f"{'attendue ' + evaluation['expectedArrival'] + ', ' if evaluation.get('expectedArrival') else ''}"
                                f"1er cours {evaluation['firstLesson']}){missed}."})
    if evaluation["earlyLeaveMinutes"]:
        items.append({**base, "status": "EARLY_LEAVE", "minutes": evaluation["earlyLeaveMinutes"],
                      "reason": f"Départ {_duration(evaluation['earlyLeaveMinutes'])} avant la fin du dernier cours (sortie {evaluation['lastScan']})."})
    if evaluation["missingPunch"]:
        items.append({**base, "status": "MISSING_PUNCH", "minutes": 0,
                      "reason": f"Un seul pointage ({evaluation['firstScan']}) : heure de départ inconnue."})
    return items


def _daily_irregularities(base, day_key, evaluation):
    """Absence, retard et oubli de pointage du personnel present chaque jour."""
    if evaluation["status"] == "ABSENT":
        expected = "jour de présence du permanent" if evaluation.get("contractDay") else "présence attendue chaque jour ouvré"
        return [{**base, "status": "ABSENT", "minutes": 0,
                 "reason": f"Absent — {expected} ({day_key}), aucun pointage."}]
    items = []
    if evaluation["status"] == "LATE":
        items.append({**base, "status": "LATE", "minutes": evaluation["lateMinutes"],
                      "reason": f"Retard de {_duration(evaluation['lateMinutes'])} (arrivée {evaluation['firstScan']}, début de journée {evaluation['firstLesson']})."})
    if evaluation["missingPunch"]:
        items.append({**base, "status": "MISSING_PUNCH", "minutes": 0,
                      "reason": f"Un seul pointage ({evaluation['firstScan']}) : heure de départ inconnue."})
    return items


def _entry_on(employment, code, date_value):
    """Ligne d'historique (date, statut[, jours]) en vigueur a une date."""
    history = (employment or {}).get(code)
    if not history:
        return None
    current = history[0]
    for entry in history:
        if entry[0] > date_value:
            break
        current = entry
    return current


def employment_on(employment, code, date_value):
    """Statut (permanent / vacataire) d'un collaborateur a une date.

    employment : {code: [(effective_from ISO, statut, jours), ...]} trie par
    date (voir employment.load_employment). Avant le premier changement, le
    premier statut connu s'applique ; sans historique : vacataire (defaut).
    """
    entry = _entry_on(employment, code, date_value)
    return entry[1] if entry else VACATAIRE


def work_days_on(employment, code, date_value):
    """Jours contractuels (lundi…samedi) d'un permanent a une date, () si aucun."""
    entry = _entry_on(employment, code, date_value)
    return tuple(entry[2]) if entry and len(entry) > 2 and entry[1] == PERMANENT else ()


def _in_progress(result):
    """Journee en cours (aujourd'hui) : resultat provisoire, meme regle partout.

    Personne n'est absent avant la fin de la journee ; un depart ou une sortie
    ne peut pas encore manquer. Seul un retard deja constate compte. Sans
    pointage, la journee est « a venir » (UPCOMING) : ni presence ni absence.
    """
    if not result["firstScan"]:
        return {**result, "status": "UPCOMING", "expected": False, "missingPunch": False,
                "earlyLeaveMinutes": 0, "missedLessons": 0, "overtimeMinutes": 0, "inProgress": True}
    status = "PRESENT" if result["status"] == "ABSENT" else result["status"]
    return {**result, "status": status, "missingPunch": False, "earlyLeaveMinutes": 0,
            "missedLessons": 0, "overtimeMinutes": 0, "inProgress": True}


def evaluate_staff_day(scans, lessons, grace_minutes, employment, code, date_value, day_key, daily_start=None):
    """Journee d'une personne ; aujourd'hui, resultat provisoire (voir _in_progress)."""
    result = _evaluate_staff_day(scans, lessons, grace_minutes, employment, code, date_value, day_key, daily_start)
    if date_value == today_local().isoformat():
        return _in_progress(result)
    return result


def _evaluate_staff_day(scans, lessons, grace_minutes, employment, code, date_value, day_key, daily_start=None):
    """evaluate_day avec le statut et le contrat du collaborateur ce jour-la.

    - Permanent, un de ses jours coches : regle « jour contractuel ».
    - Permanent, un autre jour : juge comme un vacataire sur ses cours de
      l'EDT ; le temps pointe hors de ces cours = heures supplementaires.
    - Vacataire (defaut), ou permanent dont les jours ne sont pas encore
      coches : presence / absence et retard selon les cours de la journee.
    - daily_start (« HH:MM », voir daily_start_for) : personnel sans EDT,
      attendu chaque jour ouvre ; le statut et les cours sont ignores.
    """
    if daily_start:
        weekday = datetime.fromisoformat(date_value).weekday()
        days = work_days_on(employment, code, date_value)
        if days:
            # Permanent : attendu ses jours coches seulement (samedi compris s'il est coche).
            return evaluate_daily_presence(scans, weekday, daily_start, grace_minutes, expected=day_key in days,
                                           employment=PERMANENT, contract_day=day_key in days)
        status = employment_on(employment, code, date_value) if employment else ""
        if getattr(daily_start, "vacant_free", False):
            # Vacant du service d'entretien : jamais absent, controle s'il pointe.
            return evaluate_daily_presence(scans, weekday, daily_start, grace_minutes, expected=False, employment=status)
        return evaluate_daily_presence(scans, weekday, daily_start, grace_minutes, employment=status)
    days = work_days_on(employment, code, date_value)
    if days:
        return evaluate_day(scans, lessons, grace_minutes, PERMANENT, day_key in days)
    return evaluate_day(scans, lessons, grace_minutes, VACATAIRE)


def analyze_rows(rows, grace_minutes=10, cutoff=None, school=None, employment=None, personnel_type=None,
                 daily_start=None):
    """Analyse les lignes normalisees d'un releve avec l'EDT de l'ecole.

    Le retard se mesure par rapport au debut de chaque cours.
    cutoff : date ISO limite (incluse) ; les jours posterieurs sont « a
    venir » et ignores. None = tout evaluer, '' = rien d'evaluable.
    employment : historique des statuts (et jours contractuels) par code.
    overtime : heures supplementaires des permanents hors de leurs jours.
    daily_start : personnel present chaque jour (voir daily_start_for) ; pas d'EDT.
    """
    try:
        index = {} if daily_start else build_timetable_index(school, personnel_type)
        matched = True
    except Exception:  # EDT illisible : analyse sans cours plutot qu'une erreur 500
        logger.exception('Emploi du temps illisible (%s, %s)', school, personnel_type)
        index = {}
        matched = False
    grace = grace_minutes if isinstance(grace_minutes, LessonGrace) else int(grace_minutes or 0)
    irregularities = []
    overtime = []
    per_day = {}
    upcoming = set()
    matches = match_timetable_names([row.get("name", "") for row in rows], index)
    current_date = today_local().isoformat()

    for row in rows:
        code = row.get("code", "")
        name = row.get("name", "")
        names = matches.get(norm_name(name), [])
        for day in row.get("days", []):
            date_value = day.get("date", "")
            is_current_day = date_value == current_date
            if cutoff is not None and date_value > cutoff:
                upcoming.add(date_value)
                continue
            if is_current_day and not (day.get("scans") or day.get("firstScan")):
                upcoming.add(date_value)
                continue
            try:
                weekday = datetime.fromisoformat(date_value).weekday()
            except ValueError:
                continue
            day_key = DAY_FILE_BY_WEEKDAY.get(weekday)
            evaluation = evaluate_staff_day(day.get("scans") or [], lessons_for_day(index, names, day_key), grace,
                                            employment, code, date_value, day_key, daily_start)
            cell = per_day.setdefault(date_value, {"date": date_value, "expected": 0, "present": 0, "absent": 0, "late": 0})
            if evaluation["overtimeMinutes"]:
                overtime.append({"staffCode": code, "staffName": name, "date": date_value,
                                 "minutes": evaluation["overtimeMinutes"], "firstScan": evaluation["firstScan"],
                                 "lastScan": evaluation["lastScan"], "lessons": len(evaluation["lessons"])})
            if evaluation["expected"]:
                cell["expected"] += 1
                if evaluation["status"] == "ABSENT":
                    cell["absent"] += 1
                else:
                    cell["present"] += 1
                if evaluation["status"] == "LATE":
                    cell["late"] += 1
            # Journee en cours : evaluate_staff_day ne garde que les retards constates.
            irregularities.extend(irregularities_for_day(code, name, date_value, weekday, day_key, evaluation))
    daily = [per_day[key] for key in sorted(per_day)]
    for entry in daily:
        expected = entry["expected"] or 0
        entry["rate"] = round(entry["present"] / expected * 100, 1) if expected else 100.0
    irregularities.sort(key=lambda r: (r["date"], r["staffName"], r["status"]))
    # Sans EDT (presence quotidienne), aucun nom n'a a etre rapproche.
    unmatched = [] if daily_start else sorted(
        {row.get("name", "") for row in rows if not matches.get(norm_name(row.get("name", "")))})
    return {"irregularities": irregularities,
            "dailySummary": daily, "timetableMatched": matched,
            "timetableUnmatched": unmatched, "overtime": overtime,
            "evaluatedUntil": cutoff or None, "upcomingDays": sorted(upcoming)}
