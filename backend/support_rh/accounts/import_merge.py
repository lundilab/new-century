"""Reimport d'un releve du meme mois : mise a jour de la semaine en cours seulement.

Le fichier de la pointeuse est cumulatif (il contient le mois depuis le 1er).
Le reimporter ne doit pas ecraser les semaines precedentes deja enregistrees
(et deja justifiees / rapportees) : seule la semaine en cours est mise a jour.

Regle :
- semaine en cours = semaine (lundi -> dimanche) du dernier pointage du
  nouveau fichier ; elle et les jours suivants viennent du nouveau fichier ;
- jours anterieurs : donnees de la version precedente, a condition que
  l'ancien fichier les couvrait (sinon ils sont repris du nouveau fichier :
  un export arrete un mercredi ne fait pas perdre jeudi et vendredi) ;
- collaborateur absent de l'ancien fichier : ajoute ; absent du nouveau :
  ses donnees anterieures sont conservees.
"""
from datetime import date, timedelta


def last_punch_date(rows):
    """Dernier jour (ISO) portant au moins un pointage, ou None."""
    return max(
        (day.get('date', '') for row in rows for day in row.get('days', []) if day.get('scans') or day.get('firstScan')),
        default=None,
    )


def _empty_day(value):
    return {'date': value, 'scans': [], 'firstScan': None, 'status': 'ABSENT'}


def merge_monthly_rows(previous_rows, new_rows):
    """Fusionne deux releves du meme mois. Retourne (lignes, informations)."""
    new_last = last_punch_date(new_rows)
    previous_last = last_punch_date(previous_rows) or ''
    if new_last is None:
        # Nouveau fichier sans aucun pointage : rien a mettre a jour.
        return previous_rows, {'mode': 'week', 'updatedFrom': None, 'keptUntil': previous_last or None, 'addedStaff': [], 'changedDays': 0}
    boundary = date.fromisoformat(new_last)
    boundary = (boundary - timedelta(days=boundary.weekday())).isoformat()

    previous_by_code = {row['code']: row for row in previous_rows}
    new_by_code = {row['code']: row for row in new_rows}
    dates = sorted({day['date'] for row in (*previous_rows, *new_rows) for day in row.get('days', [])})

    def kept(value):
        return value < boundary and value <= previous_last

    merged = []
    changed = 0
    order = [row['code'] for row in previous_rows] + [row['code'] for row in new_rows if row['code'] not in previous_by_code]
    for code in order:
        old = previous_by_code.get(code)
        new = new_by_code.get(code)
        old_days = {day['date']: day for day in old['days']} if old else {}
        new_days = {day['date']: day for day in new['days']} if new else {}
        days = []
        for value in dates:
            if kept(value) and value in old_days:
                entry = old_days[value]
            elif value in new_days:
                entry = new_days[value]
                if old_days.get(value, {}).get('scans') != entry.get('scans'):
                    changed += 1
            else:
                entry = old_days.get(value) or _empty_day(value)
            days.append(entry)
        merged.append({'code': code, 'name': (new or old)['name'], 'days': days})
    return merged, {
        'mode': 'week',
        'updatedFrom': boundary,
        'keptUntil': min((date.fromisoformat(boundary) - timedelta(days=1)).isoformat(), previous_last) if previous_last else None,
        'addedStaff': [code for code in new_by_code if code not in previous_by_code],
        'changedDays': changed,
    }
