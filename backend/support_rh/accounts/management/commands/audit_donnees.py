"""Audit de coherence des donnees (lecture seule, ne modifie rien).

  python manage.py audit_donnees                 # releves actifs, tous les mois
  python manage.py audit_donnees --month 2026-10 # un mois
  python manage.py audit_donnees --month 2026-10 --ncss   # + comparaison avec la pointeuse

Trois controles :
1. Rapports vs Irregularites : meme personne, meme jour, memes absences /
   retards / cours manques / departs anticipes / anomalies de pointage.
2. Base vs pointeuse NCSS (--ncss) : personnes et pointages du releve actif
   compares a ce que renvoie NCSS pour le mois (lecture seule).
3. Statuts et jours : permanents sans jours, collaborateurs pointes hors EDT,
   codes dans plusieurs ecoles, categorie incoherente, jours speciaux
   differents d'un compte a l'autre pour la meme ecole et le meme mois.
"""
from collections import Counter, defaultdict

from django.core.management.base import BaseCommand, CommandError

from accounts import attendance_analysis as aa
from accounts import observation_report as obs
from accounts.employment import EMPLOYMENT_PERSONNEL_TYPES, load_report_employment
from accounts.models import AttendanceCorrection, PunctualityPolicy, ReportSpecialDays, Staff, WeeklyImport

# Irregularites et Rapports nomment differemment les anomalies de pointage.
IRREGULARITY_FAMILY = {'MISSING_PUNCH': 'POINTAGE'}
REPORT_FAMILY = {'SINGLE_PUNCH': 'POINTAGE', 'NO_END': 'POINTAGE'}


def _index(report, daily_start):
    if daily_start:
        return {}
    try:
        return aa.build_timetable_index(report.school.code, report.personnel_type)
    except Exception:  # EDT illisible : signale par le controle 3
        return {}


class Command(BaseCommand):
    help = "Audit de coherence des donnees (lecture seule) : Rapports/Irregularites, base/NCSS, statuts et jours."

    def add_arguments(self, parser):
        parser.add_argument('--month', help='Mois AAAA-MM (par defaut : tous les releves actifs).')
        parser.add_argument('--ncss', action='store_true', help='Compare aussi la base a la pointeuse NCSS (lecture seule).')
        parser.add_argument('--exemples', type=int, default=5, help="Nombre d'exemples affiches par anomalie.")

    def handle(self, *args, month=None, ncss=False, exemples=5, **options):
        if ncss and not month:
            raise CommandError('--ncss demande un mois (--month AAAA-MM).')
        reports = WeeklyImport.objects.filter(status='active').select_related('school').order_by('month', 'school__code', 'personnel_type')
        if month:
            reports = reports.filter(month=month)
        reports = list(reports)
        if not reports:
            raise CommandError('Aucun relevé actif pour ce périmètre.')
        self.examples = exemples
        self.problems = 0
        policy_for = PunctualityPolicy.resolver()
        self._title('1. Rapports vs Irrégularités (même moteur, mêmes jours)')
        for report in reports:
            self._compare_modules(report, policy_for(report.school.code, report.personnel_type))
        if ncss:
            self._title(f'2. Base vs pointeuse NCSS ({month}, lecture seule)')
            self._compare_ncss(reports, month)
        self._title('3. Statuts et jours')
        self._check_status(reports)
        self.stdout.write('')
        if self.problems:
            self.stdout.write(self.style.WARNING(f'{self.problems} point(s) à examiner.'))
        else:
            self.stdout.write(self.style.SUCCESS('Aucune incohérence détectée.'))

    # -- sortie -------------------------------------------------------------
    def _title(self, text):
        self.stdout.write('')
        self.stdout.write(self.style.MIGRATE_HEADING(text))

    def _ok(self, text):
        self.stdout.write(f'  ✓ {text}')

    def _warn(self, text, examples=()):
        self.problems += 1
        self.stdout.write(self.style.WARNING(f'  ! {text}'))
        for example in list(examples)[:self.examples]:
            self.stdout.write(f'      - {example}')

    # -- 1. Rapports vs Irregularites --------------------------------------
    def _compare_modules(self, report, policy):
        label = f'{report.school.code} · {report.personnel_type} · {report.month} (v{report.version})'
        daily_start = aa.daily_start_for(report.personnel_type, policy, report.school.code)
        employment = load_report_employment(report)
        report_rows = aa.visible_report_rows(report.rows, report.school)
        analysis = aa.analyze_rows(
            report_rows, grace_minutes=policy.grace, cutoff=aa.evaluation_cutoff(report_rows) or '',
            school=report.school.code, employment=employment, personnel_type=report.personnel_type, daily_start=daily_start,
        )
        irregular = defaultdict(set)
        for item in analysis['irregularities']:
            irregular[(item['staffCode'], item['date'])].add(IRREGULARITY_FAMILY.get(item['status'], item['status']))
        rows, _cutoff = obs.build_observations(
            report, index=_index(report, daily_start), grace=policy.grace, employment=employment,
            daily_start=daily_start, corrections={},
        )
        observed = defaultdict(set)
        for row in rows:
            observed[(row['staffCode'], row['date'])].update(REPORT_FAMILY.get(kind, kind) for kind in row['types'])
        only_irr, only_rep = [], []
        for key in sorted(set(irregular) | set(observed)):
            missing = irregular[key] - observed[key]
            extra = observed[key] - irregular[key]
            # Rapports precise un depart anticipe en « sans heure de fin » (double badge) : meme fait.
            if missing == {'EARLY_LEAVE'} and 'POINTAGE' in extra:
                missing, extra = set(), extra - {'POINTAGE'}
            if missing:
                only_irr.append(f'{key[0]} {key[1]} : {", ".join(sorted(missing))} (Irrégularités seulement)')
            if extra:
                only_rep.append(f'{key[0]} {key[1]} : {", ".join(sorted(extra))} (Rapports seulement)')
        # Chauffeurs / service d’entretien : sans regle de presence, Rapports liste leurs
        # anomalies de pointage, que le module Irregularites ignore (voulu).
        if report.personnel_type not in EMPLOYMENT_PERSONNEL_TYPES and not daily_start and not only_irr \
                and all(item.endswith(': POINTAGE (Rapports seulement)') for item in only_rep):
            self._ok(f'{label} : {len(only_rep)} anomalie(s) de pointage listée(s) dans Rapports seulement (voulu : pas de règle de présence)')
            return
        if only_irr or only_rep:
            self._warn(f'{label} : {len(only_irr)} écart(s) côté Irrégularités, {len(only_rep)} côté Rapports', only_irr + only_rep)
        else:
            self._ok(f'{label} : {sum(len(v) for v in irregular.values())} irrégularité(s), identiques dans les deux modules')

    # -- 2. Base vs NCSS ----------------------------------------------------
    def _compare_ncss(self, reports, month):
        from accounts.ncss_import import NcssClient, NcssSyncError

        try:
            records, _month, _id = NcssClient().fetch(month)
        except NcssSyncError as exc:
            self._warn(f'Pointeuse NCSS injoignable : {exc}')
            return
        remote = defaultdict(dict)
        for record in records:
            remote[(record['school'], record['personnelType'])][record['code']] = record
        stored = {(report.school.code, report.personnel_type): report for report in reports}
        for key in sorted(set(remote) | set(stored)):
            label = f'{key[0]} · {key[1]}'
            report = stored.get(key)
            if report is None:
                self._warn(f'{label} : {len(remote[key])} personne(s) chez NCSS, aucun relevé actif en base (synchroniser)')
                continue
            if key not in remote:
                self._warn(f'{label} : relevé en base (v{report.version}) mais aucune personne chez NCSS')
                continue
            local = {row['code']: row for row in report.rows}
            missing = sorted(set(remote[key]) - set(local))
            extra = sorted(set(local) - set(remote[key]))
            days = []
            for code in sorted(set(local) & set(remote[key])):
                local_days = {day['date']: day.get('scans') or [] for day in local[code].get('days', [])}
                for date_value, scans in sorted(remote[key][code]['days'].items()):
                    if (local_days.get(date_value) or []) != (scans or []):
                        days.append(f'{code} {date_value} : base {local_days.get(date_value) or "—"} / NCSS {scans or "—"}')
            if missing or extra or days:
                self._warn(
                    f'{label} : {len(missing)} absent(s) de la base, {len(extra)} absent(s) de NCSS, {len(days)} jour(s) différent(s)',
                    [f'manque en base : {code}' for code in missing] + [f'pas chez NCSS : {code}' for code in extra] + days,
                )
            else:
                self._ok(f'{label} : {len(local)} personne(s), pointages identiques à NCSS')

    # -- 3. Statuts et jours ------------------------------------------------
    def _check_status(self, reports):
        codes = defaultdict(set)
        for report in reports:
            for row in report.rows:
                codes[row['code']].add((report.school.code, report.personnel_type))
        multi = {code: places for code, places in codes.items() if len(places) > 1}
        if multi:
            self._warn(f'{len(multi)} code(s) présents dans plusieurs écoles / catégories le même mois',
                       [f'{code} : {", ".join(" ".join(p) for p in sorted(places))}' for code, places in sorted(multi.items())])
        else:
            self._ok('chaque code n’apparaît que dans une école et une catégorie')

        staff = Staff.objects.filter(staff_code__in=codes).select_related('school')
        wrong = [f'{p.staff_code} : fiche {p.school.code}/{p.personnel_type}, relevé {", ".join(" ".join(x) for x in sorted(codes[p.staff_code]))}'
                 for p in staff if (p.school.code, p.personnel_type) not in codes[p.staff_code]]
        if wrong:
            self._warn(f'{len(wrong)} fiche(s) dont l’école ou la catégorie diffère du relevé', wrong)
        else:
            self._ok('fiches du personnel cohérentes avec les relevés (école, catégorie)')

        no_days = Staff.objects.filter(is_active=True, personnel_type__in=EMPLOYMENT_PERSONNEL_TYPES, employment_type='permanent', work_days=[])
        # NCBS / NCIIBS : collaborateurs sans statut (pas d'emploi du temps).
        no_days = no_days.exclude(personnel_type='collaborator', school__code__in=aa.NO_TIMETABLE_SCHOOLS)
        if no_days.exists():
            self._warn(f'{no_days.count()} permanent(s) sans jours de présence cochés (jugés comme vacataires)',
                       [f'{p.staff_code} {p.name} ({p.school.code})' for p in no_days.order_by('school__code', 'name')])
        else:
            self._ok('tous les permanents ont leurs jours de présence')

        policy = PunctualityPolicy.current()
        for report in reports:
            if report.personnel_type != 'collaborator':
                continue
            index = _index(report, None)
            if not index:
                self._warn(f'{report.school.code} · {report.month} : aucun emploi du temps, absences et retards non calculables ({len(report.rows)} collaborateurs)')
                continue
            matches = aa.match_timetable_names([row['name'] for row in report.rows], index)
            outside = [f"{row['code']} {row['name']}" for row in report.rows if not matches.get(aa.norm_name(row['name']))]
            if outside:
                self._warn(f'{report.school.code} · {report.month} : {len(outside)} collaborateur(s) pointé(s) hors EDT (jamais absents)', outside)
            else:
                self._ok(f'{report.school.code} · {report.month} : tous les collaborateurs pointés sont dans l’EDT')
        del policy

        special = defaultdict(dict)
        for item in ReportSpecialDays.objects.select_related('school', 'user'):
            special[(item.school.code, item.month)][item.user.get_username()] = tuple(sorted(item.dates or []))
        diverging = {key: users for key, users in special.items() if len(set(users.values())) > 1}
        if diverging:
            self._warn(f'{len(diverging)} école(s)/mois avec des jours spéciaux différents selon le compte (rapports différents)',
                       [f'{key[0]} {key[1]} : ' + ' ; '.join(f'{user} {list(days)}' for user, days in users.items()) for key, users in diverging.items()])
        else:
            self._ok('jours spéciaux identiques pour tous les comptes')

        corrections = Counter(
            AttendanceCorrection.objects.exclude(weekly_import__status='active').values_list('weekly_import__status', flat=True)
        )
        if corrections:
            self._warn(f'{sum(corrections.values())} justification(s) rattachée(s) à un relevé non actif (non reportée(s))',
                       [f'{status} : {count}' for status, count in corrections.items()])
        else:
            self._ok('toutes les justifications sont rattachées au relevé actif')
