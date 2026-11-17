"""
ورود فهرست مشترکین هدف از خط فرمان، با همان سرویس صفحه (energy/targets.py)، برای فایل بزرگ‌تر از سقف
بارگذاری مرورگر. فایل در پوشه‌ی خصوصی کپی و یک دسته ساخته و همین‌جا اجرا می‌شود.

    manage.py energy_import_targets --company <کد شرکت> --contract residential --user <نام کاربری> <فایل>
"""
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from accounts.models import CustomUser
from companies.models import Company
from energy import targets
from energy.models import CONTRACT_CHOICES, TargetImportBatch


def _chunks(path, size=1024 * 1024):
    with open(path, 'rb') as fh:
        while True:
            block = fh.read(size)
            if not block:
                return
            yield block


class Command(BaseCommand):
    help = 'ورود فایل اکسل فهرست مشترکین هدف شرکت گاز برای یک شرکت'

    def add_arguments(self, parser):
        parser.add_argument('file')
        parser.add_argument('--company', required=True, help='کد شرکت')
        parser.add_argument('--contract', required=True, choices=[c for c, _l in CONTRACT_CHOICES])
        parser.add_argument('--user', required=True, help='نام کاربری ثبت‌کننده (برای ممیزی)')

    def handle(self, *args, **options):
        path = Path(options['file'])
        if not path.is_file():
            raise CommandError('فایل پیدا نشد.')
        company = Company.objects.filter(code=options['company'], is_active=True).first()
        if company is None:
            raise CommandError('شرکت فعال با این کد پیدا نشد.')
        user = CustomUser.objects.filter(username=options['user'], is_active=True).first()
        if user is None:
            raise CommandError('کاربر فعال با این نام پیدا نشد.')
        try:
            batch = targets.create_batch(company, user, options['contract'], path.name, _chunks(path), max_bytes=0)
        except targets.ActiveImportExists as exc:
            raise CommandError('یک دسته‌ی دیگر برای این شرکت در جریان است.') from exc
        except targets.ImportFileError as exc:
            raise CommandError(str(exc)) from exc
        from accounts.audit_utils import log_audit_event
        log_audit_event('energy', 'CREATE', user=user, company_id=company.pk, target_model='TargetImportBatch',
                        target_object_id=str(batch.pk), target_repr=batch.file_name[:200],
                        details={'event': 'TARGET_IMPORT_UPLOAD', 'channel': 'command', 'contract': batch.contract,
                                 'file_size': batch.file_size, 'sha256': batch.file_sha256})
        self.stdout.write(f'batch {batch.pk} created; processing...')
        targets.run_batch(batch.pk)
        batch = TargetImportBatch.objects.get(pk=batch.pk)
        self.stdout.write(
            f'batch {batch.pk}: {batch.status}; rows {batch.rows_total} (ok {batch.rows_ok}, '
            f'error {batch.rows_error}, warnings {batch.warnings_count}); targets +{batch.targets_created} '
            f'~{batch.targets_updated} ={batch.targets_unchanged}; consumption +{batch.consumption_created} '
            f'~{batch.consumption_updated} ={batch.consumption_unchanged}')
        if batch.status != TargetImportBatch.STATUS_DONE:
            raise CommandError(batch.error_message or 'ورود کامل نشد.')
