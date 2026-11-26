import re
import subprocess
import unicodedata
from collections import defaultdict
from datetime import date
from decimal import Decimal, InvalidOperation
from difflib import SequenceMatcher
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from accounts.models import School, Staff, StaffPayrollRate, StaffPayrollRateRevision
from accounts.schools import canonical_school_code


TITLE_TOKENS = {'M', 'MME', 'MR', 'MRS', 'MS', 'DR', 'PR'}
PDF_RATE_ROW = re.compile(
    r'^\s*(\d+)\s+(.+?)\s{2,}.+?\s{2,}(Vacataire|Part-Time)\s+([\d ]+?)\s*(?:FCFA|XAF|F)\b',
    re.IGNORECASE,
)


def normalized_name(value):
    ascii_name = unicodedata.normalize('NFKD', str(value or '')).encode('ascii', 'ignore').decode()
    tokens = re.findall(r'[A-Z0-9]+', ascii_name.upper())
    return ' '.join(sorted(token for token in tokens if token not in TITLE_TOKENS))


PDF_NAME_ALIASES = {
    normalized_name(source): normalized_name(target)
    for source, target in (
        ('TEMGOUA Auréole Rosmery', 'TEMGOUA Auréole Rasmary'),
        ('MEPOUI BALLA Joséphine', 'MEPOUI BALLA Joséphine A’aliya’ah'),
        ('MANEYEM TAHANG Agathe', 'MANEYEM FAHANG Agathe'),
        ('NSOUGUI BINGAN Jeannette', 'NSOUGUI Bingan Jeannette Laure'),
        ('Mbanwei Robert Asanga', 'MBANWEI ROBERT'),
        ('Sama Fabrice Ngum', 'SAMA FABRICE'),
        ('Batuo Presley Esong', 'BATUO PRESLEY'),
        ('Kunuwo Angelbert', 'KUNUWO Angelbel'),
        ('Bontsebe Anne Bertille', 'NGO Anne Bertille Epse BONTSEBE'),
        ('Ngwayi Etienne Nguyap', 'NGWAYI NYUGAP ETIENNE'),
        ('Ashu-Agboko Franklin', 'ASHU-AGBOKO FRANLIN'),
        ('Fenso Njike Jeannette', 'FENSO NJIKE Jeannette Merveille'),
        ('Zogo Andela Clement', 'ZOG ANDELA CLEMEMT'),
        ('Mbarga Bibega Luc', 'MBARGA BISEGA LUC'),
    )
}


class Command(BaseCommand):
    help = 'Importe les taux horaires des documents de paie, avec rapprochement exact des noms.'

    def add_arguments(self, parser):
        parser.add_argument('--nc2il-workbook', help='Classeur 2025-2026 NC2IL (rattaché à NCILII).')
        parser.add_argument('--ncil-workbook', help='Classeur 2026-2027 NCIL.')
        parser.add_argument('--nc2il-pdf', help='Fiche PDF 2025-2026 NC2IL (rattachée à NCILII).')
        parser.add_argument('--ncil-pdf', help='Fiche PDF 2026-2027 NCIL.')
        parser.add_argument('--apply', action='store_true', help='Enregistre les taux. Sans cette option, affiche uniquement le résultat.')

    def handle(self, *args, **options):
        sources = []
        for school_code, year, workbook_option, pdf_option in (
            ('NCILII', date(2025, 9, 1), 'nc2il_workbook', 'nc2il_pdf'),
            ('NCIL', date(2026, 9, 1), 'ncil_workbook', 'ncil_pdf'),
        ):
            for option, kind in ((workbook_option, 'workbook'), (pdf_option, 'pdf')):
                if options[option]:
                    sources.append((school_code, Path(options[option]), year, kind))
        if not sources:
            raise CommandError('Fournissez au moins un classeur ou PDF de paie.')

        apply_changes = options['apply']
        changed_count = 0
        issue_count = 0
        for school_code, path, effective_from, kind in sources:
            if not path.is_file():
                raise CommandError(f'Document introuvable : {path}')
            school = School.objects.filter(code=canonical_school_code(school_code)).first()
            if not school:
                raise CommandError(f'Établissement introuvable : {school_code}')
            source_name, source_rows = self._read_pdf(path) if kind == 'pdf' else self._read_workbook(path)
            staff_by_name = defaultdict(list)
            for staff in Staff.objects.filter(school=school, personnel_type='collaborator'):
                staff_by_name[normalized_name(staff.name)].append(staff)

            self.stdout.write(f'\n{path.name} · {school.code} · effet au {effective_from.isoformat()}')
            mapped = []
            seen = {}
            for source_row, name, rate, source_employment in source_rows:
                matches = staff_by_name.get(normalized_name(name), [])
                if not matches and kind == 'pdf':
                    alias = PDF_NAME_ALIASES.get(normalized_name(name))
                    matches = staff_by_name.get(alias, []) if alias else []
                if len(matches) != 1:
                    issue_count += 1
                    if not matches:
                        candidates = self._nearby_staff(name, staff_by_name)
                        suggestion = f'; candidats proches : {candidates}' if candidates else ''
                        self.stdout.write(self.style.WARNING(
                            f'À analyser — ligne {source_row} : {name} (aucun nom exact dans {school.code}{suggestion})'
                        ))
                    else:
                        candidates = ', '.join(f'{item.staff_code} {item.name}' for item in matches)
                        self.stdout.write(self.style.WARNING(f'À analyser — ligne {source_row} : {name} (plusieurs correspondances : {candidates})'))
                    continue
                staff = matches[0]
                if source_employment and staff.employment_type != 'vacataire':
                    issue_count += 1
                    self.stdout.write(self.style.WARNING(
                        f'À vérifier — ligne {source_row} : {name} est « {source_employment} » dans le document, '
                        f'mais {staff.staff_code} est « {staff.employment_type} » dans l’application.'
                    ))
                    continue
                if staff.pk in seen:
                    issue_count += 1
                    self.stdout.write(self.style.WARNING(
                        f'À analyser — doublon pour {staff.staff_code} : lignes {seen[staff.pk]} et {source_row}.'
                    ))
                    continue
                seen[staff.pk] = source_row
                mapped.append((staff, rate))

            for staff, rate_amount in mapped:
                existing = StaffPayrollRate.objects.filter(staff=staff, effective_from=effective_from).first()
                if not apply_changes:
                    action = 'à créer' if not existing else ('inchangé' if existing.amount == rate_amount else 'à mettre à jour')
                    self.stdout.write(f'{action} — {staff.staff_code} {staff.name} : {rate_amount} FCFA/h')
                    continue
                reason = f'Import {path.name}' + (f' · feuille {source_name}' if kind == 'workbook' else '')
                rate, created = StaffPayrollRate.objects.get_or_create(
                    staff=staff,
                    effective_from=effective_from,
                    defaults={'amount': rate_amount, 'reason': reason},
                )
                if created:
                    StaffPayrollRateRevision.objects.create(
                        payroll_rate=rate,
                        amount=rate.amount,
                        reason=rate.reason,
                    )
                    changed_count += 1
                elif rate.amount != rate_amount or rate.reason != reason:
                    previous_amount, previous_reason = rate.amount, rate.reason
                    rate.amount = rate_amount
                    rate.reason = reason
                    rate.save(update_fields=['amount', 'reason', 'updated_at'])
                    StaffPayrollRateRevision.objects.create(
                        payroll_rate=rate,
                        previous_amount=previous_amount,
                        previous_reason=previous_reason,
                        amount=rate.amount,
                        reason=rate.reason,
                    )
                    changed_count += 1
                else:
                    self.stdout.write(f'inchangé — {staff.staff_code} {staff.name} : {rate_amount} FCFA/h')
            self.stdout.write(f'{len(mapped)} correspondance(s) sans ambiguïté, {len(source_rows) - len(mapped)} ligne(s) à vérifier.')

        if apply_changes:
            self.stdout.write(self.style.SUCCESS(f'{changed_count} taux enregistré(s), {issue_count} correspondance(s) à analyser.'))
        else:
            self.stdout.write(f'Prévisualisation seulement : {issue_count} correspondance(s) à analyser. Relancez avec --apply après vérification.')

    def _nearby_staff(self, name, staff_by_name):
        source_tokens = set(normalized_name(name).split())
        ranked = []
        seen = set()
        for candidates in staff_by_name.values():
            for staff in candidates:
                if staff.pk in seen:
                    continue
                seen.add(staff.pk)
                staff_tokens = set(normalized_name(staff.name).split())
                token_overlap = len(source_tokens & staff_tokens) / max(1, len(source_tokens | staff_tokens))
                source_name = ' '.join(sorted(source_tokens))
                staff_name = ' '.join(sorted(staff_tokens))
                score = max(token_overlap, SequenceMatcher(None, source_name, staff_name).ratio())
                if score >= 0.45:
                    ranked.append((score, staff))
        ranked.sort(key=lambda item: (-item[0], item[1].name))
        return ', '.join(
            f'{staff.staff_code} {staff.name} ({score:.0%})'
            for score, staff in ranked[:2]
        )

    def _read_workbook(self, path):
        from openpyxl import load_workbook

        try:
            workbook = load_workbook(path, read_only=True, data_only=True)
        except (OSError, ValueError) as error:
            raise CommandError(f'Impossible de lire le classeur {path.name} : {error}') from error
        try:
            sheet_name = next((name for name in ('PARAMETRES', 'PARAMETERS') if name in workbook.sheetnames), None)
            if not sheet_name:
                raise CommandError(f'{path.name} ne contient pas de feuille PARAMETRES ou PARAMETERS.')
            sheet = workbook[sheet_name]
            rows = []
            for row_number in range(8, sheet.max_row + 1):
                name = sheet.cell(row_number, 2).value
                amount = sheet.cell(row_number, 6).value
                if not isinstance(name, str) or not name.strip():
                    continue
                try:
                    rate = Decimal(str(amount))
                except (InvalidOperation, TypeError, ValueError):
                    continue
                if rate.is_finite() and rate > 0:
                    rows.append((row_number, name.strip(), rate.quantize(Decimal('0.01')), None))
            if not rows:
                raise CommandError(f'Aucun taux horaire valide trouvé dans {path.name}.')
            return sheet_name, rows
        finally:
            workbook.close()

    def _read_pdf(self, path):
        try:
            result = subprocess.run(
                ['pdftotext', '-layout', str(path), '-'],
                check=True,
                capture_output=True,
                text=True,
            )
        except FileNotFoundError as error:
            raise CommandError('pdftotext est requis pour lire les fiches PDF (paquet poppler-utils).') from error
        except subprocess.CalledProcessError as error:
            detail = error.stderr.strip() or 'erreur inconnue'
            raise CommandError(f'Impossible de lire {path.name} : {detail}') from error

        rows = []
        for line in result.stdout.splitlines():
            match = PDF_RATE_ROW.match(line)
            if not match:
                continue
            source_row, name, employment, raw_rate = match.groups()
            try:
                rate = Decimal(raw_rate.replace(' ', ''))
            except InvalidOperation:
                continue
            if rate.is_finite() and rate > 0:
                rows.append((int(source_row), name.strip(), rate.quantize(Decimal('0.01')), 'vacataire'))
        if not rows:
            raise CommandError(f'Aucune ligne avec un taux horaire valide trouvée dans {path.name}.')
        return 'PDF', rows
