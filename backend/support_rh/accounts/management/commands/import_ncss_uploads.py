import shutil
import uuid
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from accounts.ncss_import import ImportFileError, NcssSyncError, import_export_file, system_import_user


class Command(BaseCommand):
    help = 'Importe les exports TOUT CSV/JSON de NCSS presents dans le dossier uploads.'

    def handle(self, *args, **options):
        upload_dir = Path(settings.NCSS_UPLOAD_DIR)
        if not upload_dir.exists():
            self.stdout.write(f'Dossier inexistant : {upload_dir}')
            return
        files = sorted(
            item for item in upload_dir.iterdir()
            if item.is_file() and item.suffix.lower() in ('.csv', '.json')
        )
        if not files:
            self.stdout.write('Aucun fichier CSV/JSON a importer.')
            return
        try:
            user = system_import_user()
        except NcssSyncError as exc:
            raise CommandError(str(exc)) from exc

        processed = upload_dir / 'processed'
        processed.mkdir(parents=True, exist_ok=True)
        for path in files:
            try:
                result = import_export_file(path, path.name, user)
            except ImportFileError as exc:
                raise CommandError(f'{path.name} : {exc}') from exc
            destination = processed / f'{uuid.uuid4().hex}{path.suffix.lower()}'
            try:
                shutil.move(str(path), str(destination))
            except OSError as exc:
                raise CommandError(f'Import termine, archivage impossible pour {path.name}.') from exc
            self.stdout.write(
                self.style.SUCCESS(
                    f'{path.name} : {result["rowsImported"]} lignes, {result["month"]}'
                )
            )
