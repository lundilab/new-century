"""Module Emploi du temps - lecture/ecriture des fichiers DATA_POINTEUSE.

Un emploi du temps par ecole et categorie de personnel, dans
DATA_POINTEUSE/<ECOLE>/<CATEGORIE>/ ou
DATA_POINTEUSE/Emploi de temps <ECOLE>/<CATEGORIE>/.
Les fichiers historiques a la racine de DATA_POINTEUSE sont ceux de NCIL
(utilises tant qu'aucun dossier NCIL ne contient de fichier jour).

Fichiers : lundi.xlsx ... samedi.xlsx
Format : ligne 1 = [DAYS, TIME, 1A, 1B, ... USS], col A fusionnee (jour),
col B = creneau, C..S = classes. Certaines lignes sont des pauses
fusionnees (SHORT BREAK, LONG BREAK, CLUB ACTIVITIES).
"""
import logging
import os
import re
import tempfile
import threading
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from django.conf import settings

try:
    import fcntl
except ImportError:  # Windows : verrou limite au processus courant
    fcntl = None

logger = logging.getLogger(__name__)

DAY_FILES = [
    ("lundi", "Lundi", "MONDAY"),
    ("mardi", "Mardi", "TUESDAY"),
    ("mercredi", "Mercredi", "WEDNESDAY"),
    ("jeudi", "Jeudi", "THURSDAY"),
    ("vendredi", "Vendredi", "FRIDAY"),
    ("samedi", "Samedi", "SATURDAY"),
]
DAY_KEYS = {key for key, _, _ in DAY_FILES}

BREAK_LABELS = ("BREAK", "PAUSE", "CLUB ACTIVITIES", "CLUB")
PERSONNEL_TYPE_FOLDERS = {
    "collaborator": "Collaborateur",
    "administration": "Administration",
    "driver": "Personnel chauffeur",
    "cleaning": "Service d’entretien",
}
LEGACY_PERSONNEL_TYPE_FOLDERS = {
    "cleaning": ("Personnel de nettoyage",),
}


# Ecole proprietaire des fichiers historiques poses a la racine.
LEGACY_SCHOOL = "NCIL"


def base_dir():
    try:
        configured = getattr(settings, "TIMETABLE_DIR", None)
    except Exception:
        configured = None
    configured = configured or os.environ.get("TIMETABLE_DIR", "")
    if configured:
        return Path(configured)
    try:
        base = Path(settings.BASE_DIR)
    except Exception:
        base = Path(__file__).resolve().parent.parent
    return base.parent.parent / "DATA_POINTEUSE"


_process_lock = threading.Lock()
_held = threading.local()


@contextmanager
def school_lock(school=None):
    """Verrou exclusif de l'EDT d'une ecole, partage par tous les processus.

    Toute lecture-modification-ecriture d'un fichier jour se fait sous ce
    verrou : deux enregistrements simultanes ne s'ecrasent pas. Reentrant dans
    un meme fil (remplacer l'EDT = archiver puis ecrire plusieurs jours).
    """
    key = str(school or LEGACY_SCHOOL).upper()
    held = getattr(_held, "keys", None)
    if held is None:
        held = _held.keys = set()
    if key in held:
        yield
        return
    base = base_dir()
    base.mkdir(parents=True, exist_ok=True)
    with _process_lock if fcntl is None else open(base / f".edt-{key}.lock", "a") as handle:
        if fcntl is not None:
            fcntl.flock(handle, fcntl.LOCK_EX)
        held.add(key)
        try:
            yield
        finally:
            held.discard(key)
            if fcntl is not None:
                fcntl.flock(handle, fcntl.LOCK_UN)


def save_atomic(workbook, path):
    """Enregistre via un fichier temporaire puis le renomme : jamais de fichier a moitie ecrit."""
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.stem}-", suffix=".xlsx")
    os.close(fd)
    try:
        workbook.save(temporary)
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise


def _has_day_files(folder):
    return any((folder / f"{day}.xlsx").exists() for day in DAY_KEYS)


def _school_folders(base, code):
    """Dossiers possibles d'une ecole : <ECOLE>/ ou « Emploi de temps <ECOLE> »."""
    from .schools import SCHOOL_CODE_ALIASES

    school_codes = [code, *(alias for alias, canonical in SCHOOL_CODE_ALIASES.items() if canonical == code)]
    folders = [base / school_code for school_code in school_codes]
    if base.is_dir():
        for entry in sorted(base.iterdir()):
            if not entry.is_dir() or entry in folders:
                continue
            words = re.sub(r"[^A-Z0-9]+", " ", entry.name.upper()).split()
            # « Emploi de temps NCILII », « EDT NCILII » ou un ancien alias…
            if words and words[-1] in school_codes and len(words) > 1:
                folders.append(entry)
    return folders


def timetable_dir(school=None, personnel_type=None):
    """Dossier de l'EDT d'une école et, si fourni, de sa catégorie.

    Cherche d'abord un sous-dossier catégoriel dans les différents dossiers
    reconnus pour l'école. Seule la catégorie Collaborateur reprend l'ancien
    EDT de l'école ou, pour NCIL, les fichiers historiques à la racine.
    """
    base = base_dir()
    if not school:
        return base
    if not str(school).isalnum():
        raise ValueError(f"Ecole invalide : {school}")
    code = str(school).upper()
    folders = _school_folders(base, code)
    if personnel_type is None:
        for folder in folders:
            if _has_day_files(folder):
                return folder
        if code == LEGACY_SCHOOL and _has_day_files(base):
            return base
        return next((folder for folder in folders if folder.is_dir()), folders[0])

    category_folder = PERSONNEL_TYPE_FOLDERS.get(personnel_type)
    if category_folder is None:
        raise ValueError(f"Type de personnel invalide : {personnel_type}")
    category_folders = (category_folder, *LEGACY_PERSONNEL_TYPE_FOLDERS.get(personnel_type, ()))
    existing_category_dir = next(
        (folder / name for folder in folders for name in category_folders if (folder / name).is_dir()),
        None,
    )
    if existing_category_dir is not None:
        return existing_category_dir
    school_folder = next(
        (folder for folder in folders if _has_day_files(folder)),
        next((folder for folder in folders if folder.is_dir()), folders[0]),
    )
    category_dir = school_folder / category_folder
    if personnel_type == "collaborator":
        if _has_day_files(school_folder):
            return school_folder
        if code == LEGACY_SCHOOL and _has_day_files(base):
            return base
        # Backward compatibility with school-only timetables used before categories.
        return school_folder
    return category_dir


def timetable_path(day, school=None, personnel_type=None):
    if day not in DAY_KEYS:
        raise ValueError(f"Jour inconnu : {day}")
    return timetable_dir(school, personnel_type) / f"{day}.xlsx"


def _cell_text(value):
    if value is None:
        return ""
    return str(value).strip()


def read_day_grid(day, school=None, personnel_type=None):
    """Lit un fichier jour -> {columns, slots, merged}.

    slots = [{time, kind, label, cells: {classe: texte}}]
    kind = 'course' | 'break' | 'empty'
    """
    from openpyxl import load_workbook

    path = timetable_path(day, school, personnel_type)
    if not path.exists():
        raise FileNotFoundError(f"Fichier introuvable : {path.name}")
    wb = load_workbook(path, data_only=True)
    ws = wb.active
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        return {"columns": [], "slots": [], "merged": []}
    header = [_cell_text(c) for c in rows[0]]
    try:
        time_idx = header.index("TIME")
    except ValueError:
        time_idx = 1
    columns = [h for h in header[time_idx + 1:] if h]
    merged = [str(r) for r in ws.merged_cells.ranges]
    slots = []
    for row in rows[1:]:
        time_label = _cell_text(row[time_idx] if time_idx < len(row) else "")
        if not time_label:
            continue
        cells = {}
        for offset, col in enumerate(columns):
            idx = time_idx + 1 + offset
            cells[col] = _cell_text(row[idx] if idx < len(row) else "")
        non_empty = {c: v for c, v in cells.items() if v}
        values = list(non_empty.values())
        first = values[0] if values else ""
        upper = first.upper()
        # Pause : libelle explicite (SHORT BREAK...), ou meme texte sans
        # enseignant dans presque toutes les classes (grandes grilles seulement :
        # avec 2 classes, un meme cours dans les deux n'est pas une pause).
        names_teacher = any("(" in value for value in values)
        is_break = bool(values) and not names_teacher and (
            any(label in upper for label in BREAK_LABELS)
            or (len(columns) >= 5 and len(set(values)) == 1 and len(values) >= len(columns) - 2)
        )
        if not values:
            kind, label = "empty", ""
        elif is_break:
            kind, label = "break", first
        else:
            kind, label = "course", ""
        slots.append({"time": time_label, "kind": kind, "label": label, "cells": cells})
    wb.close()
    return {"columns": columns, "slots": slots, "merged": merged}
def write_cell(day, slot_time, class_code, value, school=None, personnel_type=None):
    """Ecrit une cellule en preservant la mise en forme.

    Si la cellule appartient a une plage fusionnee (pause), la plage est
    defusionnee et la valeur d'origine propagee avant d'appliquer la
    nouvelle valeur - on peut ainsi transformer une pause en cours.
    """
    with school_lock(school):
        _write_cell(day, slot_time, class_code, value, school, personnel_type)

def _write_cell(day, slot_time, class_code, value, school, personnel_type=None):
    from openpyxl import load_workbook

    path = timetable_path(day, school, personnel_type)
    if not path.exists():
        raise FileNotFoundError(f"Fichier introuvable : {path.name}")
    wb = load_workbook(path)
    ws = wb.active
    header = [_cell_text(c.value) for c in ws[1]]
    try:
        time_idx = header.index("TIME") + 1  # 1-based
    except ValueError:
        time_idx = 2
    col_idx = None
    for idx, cell in enumerate(ws[1], start=1):
        if _cell_text(cell.value) == class_code:
            col_idx = idx
            break
    if col_idx is None:
        wb.close()
        raise ValueError(f"Classe inconnue : {class_code}")
    target_row = None
    for row in ws.iter_rows(min_row=2):
        if _cell_text(row[time_idx - 1].value) == slot_time:
            target_row = row[0].row
            break
    if target_row is None:
        wb.close()
        raise ValueError(f"Creneau introuvable : {slot_time}")
    for merged in list(ws.merged_cells.ranges):
        if (
            merged.min_row <= target_row <= merged.max_row
            and merged.min_col <= col_idx <= merged.max_col
            and merged.min_col > 1
        ):
            origin = ws.cell(row=merged.min_row, column=merged.min_col).value
            ws.unmerge_cells(str(merged))
            for r in range(merged.min_row, merged.max_row + 1):
                for c in range(merged.min_col, merged.max_col + 1):
                    if ws.cell(row=r, column=c).value is None:
                        ws.cell(row=r, column=c).value = origin
            break
    cell = ws.cell(row=target_row, column=col_idx)
    text = (value or "").strip()
    cell.value = text if text else None
    if text:
        cell.data_type = "s"  # texte saisi : jamais interprete comme formule
    save_atomic(wb, path)
    wb.close()


def day_overview(school=None, personnel_type=None):
    """Resume des 6 fichiers journaliers pour l'accueil du module."""
    days = []
    for key, label, english in DAY_FILES:
        path = timetable_path(key, school, personnel_type)
        entry = {"day": key, "label": label, "english": english,
                 "file": f"{key}.xlsx", "exists": path.exists()}
        if path.exists():
            try:
                grid = read_day_grid(key, school, personnel_type)
                entry["slots"] = len(grid["slots"])
                entry["classes"] = len(grid["columns"])
                entry["courses"] = sum(1 for s in grid["slots"] if s["kind"] == "course")
                entry["breaks"] = sum(1 for s in grid["slots"] if s["kind"] == "break")
                entry["mtime"] = datetime.fromtimestamp(
                    path.stat().st_mtime).isoformat(timespec="seconds")
            except Exception:  # fichier illisible : jour affiche vide, cause dans les logs
                logger.exception("Emploi du temps illisible : %s", path)
                entry["slots"] = 0
                entry["classes"] = 0
                entry["courses"] = 0
                entry["breaks"] = 0
        days.append(entry)
    return days


MAX_SLOTS = 40
MAX_CELL_LENGTH = 500


def _plain_text(value, limit):
    return str(value).strip()[:limit]


def write_day_grid(day, school, columns, slots, personnel_type=None):
    """(Re)ecrit tout un fichier jour : en-tete DAYS | TIME | classes, un creneau par ligne.

    Le texte est toujours enregistre comme texte (jamais comme formule).
    """
    with school_lock(school):
        _write_day_grid(day, school, columns, slots, personnel_type)

def _write_day_grid(day, school, columns, slots, personnel_type=None):
    import openpyxl
    from openpyxl import load_workbook
    from openpyxl.styles import Alignment, Border, Font, Side
    from openpyxl.utils import get_column_letter

    path = timetable_path(day, school, personnel_type)
    path.parent.mkdir(parents=True, exist_ok=True)
    wb = load_workbook(path) if path.exists() else openpyxl.Workbook()
    ws = wb.active
    ws.delete_rows(1, ws.max_row)
    ws.delete_cols(1, ws.max_column)
    thin = Side(style="thin", color="999999")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    center = Alignment(horizontal="center", vertical="center", wrap_text=True)
    bold = Font(bold=True)
    header = ["DAYS", "TIME"] + columns
    for j, h in enumerate(header, start=1):
        c = ws.cell(row=1, column=j, value=h)
        c.data_type = "s"
        c.font = bold
        c.alignment = center
        c.border = border
    meta = next((d for d in DAY_FILES if d[0] == day), (day, day, day.upper()))
    for i, slot in enumerate(slots):
        r = i + 2
        if not isinstance(slot, dict):
            continue
        time_label = _plain_text(slot.get("time", ""), 40)
        cells = slot.get("cells", {}) if isinstance(slot.get("cells"), dict) else {}
        time_cell = ws.cell(row=r, column=2, value=time_label or None)
        time_cell.alignment = center
        if time_label:
            time_cell.data_type = "s"
        ws.cell(row=r, column=2).border = border
        ws.cell(row=r, column=1).border = border
        for j, col in enumerate(columns, start=3):
            v = _plain_text(cells.get(col, "") or "", MAX_CELL_LENGTH)
            cell = ws.cell(row=r, column=j, value=v if v else None)
            if v:
                cell.data_type = "s"  # jamais de formule (texte commencant par « = »)
            cell.alignment = center
            cell.border = border
        nlines = max([1] + [len(str(cells.get(c, "")).split("\n")) for c in columns])
        ws.row_dimensions[r].height = max(18, 13 * nlines)
    last = len(slots) + 1
    if last >= 2:
        ws.merge_cells(start_row=2, start_column=1, end_row=last, end_column=1)
        dc = ws.cell(row=2, column=1, value=meta[2])
        dc.alignment = Alignment(horizontal="center", vertical="center", text_rotation=90)
        dc.font = bold
    ws.column_dimensions["A"].width = 4
    ws.column_dimensions["B"].width = 14
    for j in range(3, 3 + len(columns)):
        ws.column_dimensions[get_column_letter(j)].width = 13
    ws.freeze_panes = "C2"
    save_atomic(wb, path)
    wb.close()
