"""Remplacement d'un emploi du temps (un jour ou tout l'EDT) depuis des classeurs.

Deux formats sont reconnus :

- « par jour » (format de l'application) : en-tete DAYS | TIME | classes,
  un creneau par ligne ; une feuille par jour (nommee LUNDI...) ou une seule
  feuille, ou un fichier par jour (lundi.xlsx...) ;
- « par classe » (ex. EMPLOI DE TEMPS_ncil2-6E.xlsx) : une feuille par
  classe, ligne « Periodes » = horaires (7h30-8h15...), puis pour chaque jour
  une ligne matieres suivie d'une ligne enseignants ; les colonnes fusionnees
  sur toute la hauteur sont des pauses.

Les deux sont convertis en grilles jour {columns, slots} puis ecrits avec
timetable.write_day_grid. Les fichiers remplaces sont archives.
"""
import os
import re
import shutil
import unicodedata
from datetime import datetime

from . import timetable

DAY_ALIASES = {
    "LUNDI": "lundi", "MONDAY": "lundi",
    "MARDI": "mardi", "TUESDAY": "mardi",
    "MERCREDI": "mercredi", "WEDNESDAY": "mercredi",
    "JEUDI": "jeudi", "THURSDAY": "jeudi",
    "VENDREDI": "vendredi", "FRIDAY": "vendredi",
    "SAMEDI": "samedi", "SATURDAY": "samedi",
}
DAY_ORDER = [key for key, _label, _english in timetable.DAY_FILES]
MAX_FILES = 20
MAX_FILE_SIZE = 5 * 1024 * 1024


class TimetableFormatError(ValueError):
    """Classeur illisible ou sans emploi du temps reconnaissable."""


def _text(value):
    return "" if value is None else re.sub(r"[ \t]+", " ", str(value)).strip()


def _plain(value):
    text = unicodedata.normalize("NFKD", _text(value))
    return "".join(char for char in text if not unicodedata.combining(char)).upper()


def day_key(value):
    """« LUNDI », « Lundi », « monday », « lundi.xlsx » -> « lundi » (sinon None)."""
    word = re.sub(r"[^A-Z]", "", _plain(value).split(".")[0])
    return DAY_ALIASES.get(word)


def normalize_time(value):
    """« 7h30-8h15 », « 9H00 - 9h45 », « 07:30-08:15 » -> « 07:30-08:15 »."""
    parts = re.findall(r"(\d{1,2})\s*[hH:.]\s*(\d{2})?", _text(value))
    if len(parts) < 2:
        return _text(value)
    return "-".join(f"{int(hour):02d}:{int(minute or 0):02d}" for hour, minute in parts[:2])


def _duration(time_label):
    match = re.findall(r"(\d{2}):(\d{2})", time_label)
    if len(match) < 2:
        return None
    (h1, m1), (h2, m2) = match[:2]
    return (int(h2) * 60 + int(m2)) - (int(h1) * 60 + int(m1))


def _start(time_label):
    match = re.search(r"(\d{2}):(\d{2})", time_label)
    return int(match.group(1)) * 60 + int(match.group(2)) if match else 10_000


def class_code(label, fallback):
    """« CLASSE DE 6ème » -> « 6E » ; « CLASSE DE 2nde C » -> « 2NDE C »."""
    text = _plain(label)
    text = re.sub(r"^.*?CLASSE\s+DE\s+", "", text) if "CLASSE" in text else text
    match = re.fullmatch(r"(\d{1,2})\s*(?:E|EME|IEME|ER|ERE)?", text.strip())
    if match:
        return f"{match.group(1)}E"
    cleaned = re.sub(r"\s+", " ", text).strip()[:16]
    return cleaned or _plain(fallback)[:16] or "CLASSE"


# ---------- format « par classe » ----------

def _find_row(rows, predicate):
    return next((index for index, row in enumerate(rows) if row and predicate(row)), None)


def parse_class_sheet(ws):
    """Feuille d'une classe -> (classe, {jour: {horaire: texte}}, horaires, pauses) ou None."""
    rows = [list(row) for row in ws.iter_rows(values_only=True)]
    header_index = _find_row(rows, lambda row: _plain(row[0]).startswith(("PERIODE", "HORAIRE", "HEURE")))
    if header_index is None:
        return None
    header = rows[header_index]
    columns = [(index, normalize_time(value)) for index, value in enumerate(header) if index > 0 and _text(value)]
    if not columns:
        return None
    label_index = _find_row(rows[:header_index], lambda row: "CLASSE" in _plain(row[0]))
    name = class_code(rows[label_index][0] if label_index is not None else ws.title, ws.title)

    # Colonnes fusionnees de l'en-tete jusqu'en bas du tableau : pauses.
    breaks = set()
    for merged in ws.merged_cells.ranges:
        if merged.min_row == header_index + 1 and merged.min_col == merged.max_col and merged.max_row - merged.min_row >= 3:
            breaks.add(merged.min_col - 1)

    days = {}
    index = header_index + 1
    while index < len(rows):
        row = rows[index]
        key = day_key(row[0]) if row else None
        if not key:
            index += 1
            continue
        teachers = rows[index + 1] if index + 1 < len(rows) and not _text(rows[index + 1][0]) else None
        cells = {}
        for column, time_label in columns:
            if column in breaks:
                continue
            subject = _text(row[column]) if column < len(row) else ""
            teacher = _text(teachers[column]) if teachers and column < len(teachers) else ""
            if subject or teacher:
                cells[time_label] = f"{subject}\n({teacher})" if subject and teacher else (subject or f"({teacher})")
        days[key] = cells
        index += 2 if teachers else 1
    if not days:
        return None
    break_times = {time_label for column, time_label in columns if column in breaks}
    return name, days, [time_label for _column, time_label in columns], break_times


def grids_from_class_workbooks(workbooks):
    """Fusionne les classes de plusieurs classeurs -> {jour: {columns, slots}}."""
    classes = {}
    times = []
    break_times = set()
    for wb in workbooks:
        for ws in wb.worksheets:
            parsed = parse_class_sheet(ws)
            if not parsed:
                continue
            name, days, sheet_times, sheet_breaks = parsed
            classes[name] = days  # meme classe dans deux fichiers : la derniere lue
            times += [time_label for time_label in sheet_times if time_label not in times]
            break_times |= sheet_breaks
    if not classes:
        return {}
    times.sort(key=_start)
    columns = list(classes)
    grids = {}
    for key in DAY_ORDER:
        if not any(key in days for days in classes.values()):
            continue
        slots = []
        for time_label in times:
            if time_label in break_times:
                label = "SHORT BREAK" if (_duration(time_label) or 0) <= 20 else "LONG BREAK"
                slots.append({"time": time_label, "cells": dict.fromkeys(columns, label)})
                continue
            slots.append({"time": time_label, "cells": {name: classes[name].get(key, {}).get(time_label, "") for name in columns}})
        grids[key] = {"columns": columns, "slots": slots}
    return grids


# ---------- format « par jour » ----------

def parse_day_sheet(ws):
    """Feuille au format de l'application -> {columns, slots} ou None."""
    rows = list(ws.iter_rows(values_only=True))
    header_index = _find_row(rows[:10], lambda row: any(_plain(value) == "TIME" for value in row))
    if header_index is None:
        return None
    header = [_text(value) for value in rows[header_index]]
    time_index = next(index for index, value in enumerate(header) if _plain(value) == "TIME")
    columns = [value for value in header[time_index + 1:] if value]
    slots = []
    for row in rows[header_index + 1:]:
        time_label = _text(row[time_index]) if time_index < len(row) else ""
        if not time_label:
            continue
        cells = {}
        for offset, name in enumerate(columns):
            position = time_index + 1 + offset
            cells[name] = _text(row[position]) if position < len(row) else ""
        slots.append({"time": normalize_time(time_label), "cells": cells})
    if not columns or not slots:
        return None
    # Pause fusionnee : seule la premiere case porte le texte, on le recopie.
    for slot in slots:
        values = [value for value in slot["cells"].values() if value]
        if len(values) == 1 and any(word in values[0].upper() for word in timetable.BREAK_LABELS):
            slot["cells"] = dict.fromkeys(columns, values[0])
    return {"columns": columns, "slots": slots}


def grids_from_day_workbooks(named_workbooks, target_day=None):
    """[(nom de fichier, classeur)] -> {jour: grille}. Une feuille sans jour = target_day."""
    grids = {}
    for filename, wb in named_workbooks:
        for ws in wb.worksheets:
            grid = parse_day_sheet(ws)
            if not grid:
                continue
            first_cell = _text(next(ws.iter_rows(min_row=2, max_row=2, max_col=1, values_only=True), [None])[0])
            key = day_key(ws.title) or day_key(filename) or day_key(first_cell) or target_day
            if key:
                grids[key] = grid
    return grids


# ---------- lecture, apercu, ecriture ----------

def load_workbooks(files):
    """[(nom, fichier telecharge)] -> [(nom, classeur openpyxl)]."""
    from openpyxl import load_workbook

    if not files:
        raise TimetableFormatError("Aucun fichier envoyé.")
    if len(files) > MAX_FILES:
        raise TimetableFormatError(f"Trop de fichiers (maximum {MAX_FILES}).")
    workbooks = []
    for name, handle in files:
        if not str(name).lower().endswith((".xlsx", ".xlsm")):
            raise TimetableFormatError(f"{name} : seuls les classeurs .xlsx sont acceptés.")
        if getattr(handle, "size", 0) > MAX_FILE_SIZE:
            raise TimetableFormatError(f"{name} : fichier trop volumineux (5 Mo maximum).")
        try:
            workbooks.append((name, load_workbook(handle, data_only=True)))
        except Exception as exc:  # zip corrompu, xml invalide...
            raise TimetableFormatError(f"{name} : classeur illisible.") from exc
    return workbooks


def build_grids(files, scope, day=None):
    """Grilles a ecrire : {jour: grille} (un seul jour si scope == 'day')."""
    workbooks = load_workbooks(files)
    grids = grids_from_class_workbooks([wb for _name, wb in workbooks])
    source = "classes"
    if not grids:
        grids = grids_from_day_workbooks(workbooks, target_day=day if scope == "day" else None)
        source = "days"
    if not grids:
        raise TimetableFormatError(
            "Aucun emploi du temps reconnu : attendu une feuille par classe (ligne « Périodes », "
            "une ligne matières + une ligne enseignants par jour) ou le format de l'application (DAYS | TIME | classes)."
        )
    if scope == "day":
        if day not in grids:
            raise TimetableFormatError(f"Le fichier ne contient pas d'emploi du temps pour {day}.")
        grids = {day: grids[day]}
    else:
        # Remplacement global : un jour absent du nouvel EDT n'a plus de cours.
        sample = next(iter(grids.values()))
        for key in DAY_ORDER:
            grids.setdefault(key, {"columns": sample["columns"], "slots": [
                {"time": slot["time"], "cells": dict.fromkeys(sample["columns"], "")} for slot in sample["slots"]
            ]})
    for key, grid in grids.items():
        if len(grid["slots"]) > timetable.MAX_SLOTS:
            raise TimetableFormatError(f"{key} : trop de créneaux (maximum {timetable.MAX_SLOTS}).")
        grid["columns"] = [str(name)[:40] for name in grid["columns"]][:30]
    return grids, source


def summarize(grids, source):
    from .attendance_analysis import teacher_names

    days = []
    teachers = set()
    for key in DAY_ORDER:
        grid = grids.get(key)
        if not grid:
            continue
        lessons = 0
        for slot in grid["slots"]:
            values = [value for value in slot["cells"].values() if value]
            if values and not any(word in values[0].upper() for word in timetable.BREAK_LABELS):
                lessons += len(values)
                for value in values:
                    teachers |= teacher_names(value)
        days.append({"day": key, "classes": len(grid["columns"]), "slots": len(grid["slots"]), "lessons": lessons})
    columns = next(iter(grids.values()))["columns"] if grids else []
    return {"source": source, "days": days, "classes": columns, "teachers": sorted(teachers)}


def archive_current(days, school, personnel_type=None):
    """Copie les fichiers jour existants dans _archives/<horodatage>/ avant remplacement."""
    folder = timetable.timetable_dir(school, personnel_type)
    existing = [
        timetable.timetable_path(key, school, personnel_type)
        for key in days if timetable.timetable_path(key, school, personnel_type).exists()
    ]
    if not existing:
        return None
    target = folder / "_archives" / datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    target.mkdir(parents=True, exist_ok=True)
    for path in existing:
        shutil.copy2(path, target / path.name)
    return str(target)


def replace_timetable(grids, school, personnel_type=None):
    """Ecrit les grilles (apres archivage). Retourne le dossier d'archive ou None."""
    with timetable.school_lock(school):
        archive = archive_current(list(grids), school, personnel_type)
        for key, grid in grids.items():
            timetable.write_day_grid(key, school, grid["columns"], grid["slots"], personnel_type)
    return archive


ARCHIVE_NAME = re.compile(r"^\d{8}-\d{6}(?:-\d{6})?$")


def list_archives(school, personnel_type=None):
    """Versions archivees de l'EDT, de la plus recente a la plus ancienne."""
    folder = timetable.timetable_dir(school, personnel_type) / "_archives"
    if not folder.is_dir():
        return []
    archives = []
    for entry in sorted(folder.iterdir(), reverse=True):
        if not entry.is_dir() or not ARCHIVE_NAME.match(entry.name):
            continue
        days = [key for key in DAY_ORDER if (entry / f"{key}.xlsx").exists()]
        if days:
            created = datetime.strptime(entry.name[:15], "%Y%m%d-%H%M%S")
            archives.append({"name": entry.name, "days": days, "createdAt": created.isoformat(timespec="seconds")})
    return archives


def restore_archive(name, school, personnel_type=None):
    """Remet les fichiers d'une archive (l'EDT actuel est archive d'abord : restauration annulable)."""
    if not ARCHIVE_NAME.match(str(name or "")):
        raise TimetableFormatError("Version archivée invalide.")
    source = timetable.timetable_dir(school, personnel_type) / "_archives" / name
    days = [key for key in DAY_ORDER if (source / f"{key}.xlsx").exists()]
    if not days:
        raise TimetableFormatError("Version archivée introuvable.")
    with timetable.school_lock(school):
        backup = archive_current(days, school, personnel_type)
        for key in days:
            target = timetable.timetable_path(key, school, personnel_type)
            target.parent.mkdir(parents=True, exist_ok=True)
            # Copie a cote puis renommage : le fichier jour n'est jamais partiel.
            partial = target.with_name(f".{target.name}.restore")
            shutil.copy2(source / f"{key}.xlsx", partial)
            os.replace(partial, target)
    return days, backup
